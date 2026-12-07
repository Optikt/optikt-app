import { db } from '$lib/server/db';
import type { CasheaPlan } from '$lib/server/db/schema/cashea';
import {
	clearDefaultCasheaPlans,
	findCasheaPlanByCode,
	findCasheaPlanById,
	findCasheaPlanByName,
	findCurrentDefaultCasheaPlan,
	insertCasheaPlan,
	updateCasheaPlan
} from '$lib/server/db/queries/cashea/plans';
import { buildChangedFields, hasChangedFields } from '$lib/shared/buildChangedFields';
import { isAdminRole } from '$lib/shared/enums/roles';
import { auditService } from '$lib/server/audit/auditService';
import type { ActionContext } from '$lib/server/actionContext';
import type {
	CasheaPlanIdInput,
	CreateCasheaPlanInput,
	ToggleCasheaPlanActiveInput,
	UpdateCasheaPlanInput
} from '$lib/schemas/cashea';

export type CasheaPlanCoreResult =
	{ success: true; plan: CasheaPlan } | { success: false; error: string };

const AUDIT_EXCLUDE = ['createdAt', 'updatedAt'];

function requirePlanManager(ctx: ActionContext): string | null {
	if (!ctx.userId || !isAdminRole(ctx.role)) {
		return 'No tienes permisos para administrar planes de Cashea';
	}
	return null;
}

function normalizeInstallments(arr: readonly number[]): number[] {
	return [...new Set(arr)].sort((a, b) => a - b);
}

export async function createCasheaPlanCore(
	data: CreateCasheaPlanInput,
	ctx: ActionContext
): Promise<CasheaPlanCoreResult> {
	const roleError = requirePlanManager(ctx);
	if (roleError) return { success: false, error: roleError };

	const code = data.code.trim().toUpperCase();
	const name = data.name.trim();
	const allowedInstallments = normalizeInstallments(data.allowedInstallments);

	if (!allowedInstallments.includes(data.defaultInstallments)) {
		return {
			success: false,
			error: 'Las cuotas por defecto deben estar incluidas en las cuotas permitidas'
		};
	}
	if (data.isDefault && !data.isActive) {
		return {
			success: false,
			error: 'Un plan inactivo no puede marcarse como predeterminado'
		};
	}

	const [existingCode, existingName] = await Promise.all([
		findCasheaPlanByCode(code),
		findCasheaPlanByName(name)
	]);
	if (existingCode) {
		return { success: false, error: `Ya existe un plan Cashea con el código ${code}` };
	}
	if (existingName) {
		return { success: false, error: 'Ya existe un plan Cashea con este nombre' };
	}

	const { plan, previousDefaultBefore, clearedDefaults } = await db.transaction(async (tx) => {
		const prev = data.isDefault ? await findCurrentDefaultCasheaPlan(tx) : null;
		const cleared = data.isDefault ? await clearDefaultCasheaPlans(undefined, tx) : [];
		const created = await insertCasheaPlan(
			{
				code,
				name,
				description: data.description?.trim() ? data.description.trim() : null,
				techServiceRatePct: data.techServiceRatePct,
				factoringRatePct: data.factoringRatePct,
				ivaRatePct: data.ivaRatePct,
				islrRetentionRatePct: data.islrRetentionRatePct,
				allowedInstallments,
				defaultInstallments: data.defaultInstallments,
				defaultInitialPct: data.defaultInitialPct ?? null,
				isDefault: data.isDefault,
				isActive: data.isActive,
				sortOrder: data.sortOrder
			},
			tx
		);
		return { plan: created, previousDefaultBefore: prev, clearedDefaults: cleared };
	});

	const clearedPrior = previousDefaultBefore
		? clearedDefaults.find((p) => p.id === previousDefaultBefore.id)
		: undefined;
	if (previousDefaultBefore && clearedPrior) {
		await auditService.logUpdate(
			'cashea_plan',
			previousDefaultBefore.id,
			previousDefaultBefore,
			clearedPrior,
			ctx,
			{ excludeFields: AUDIT_EXCLUDE }
		);
	}
	await auditService.logCreate('cashea_plan', plan, ctx, { excludeFields: AUDIT_EXCLUDE });

	return { success: true, plan };
}

export async function updateCasheaPlanCore(
	data: UpdateCasheaPlanInput,
	ctx: ActionContext
): Promise<CasheaPlanCoreResult> {
	const roleError = requirePlanManager(ctx);
	if (roleError) return { success: false, error: roleError };

	const existing = await findCasheaPlanById(data.id);
	if (!existing) {
		return { success: false, error: 'Plan Cashea no encontrado' };
	}

	const nextCode = data.code !== undefined ? data.code.trim().toUpperCase() : existing.code;
	const nextName = data.name !== undefined ? data.name.trim() : existing.name;
	const normalizedAllowed =
		data.allowedInstallments !== undefined
			? normalizeInstallments(data.allowedInstallments)
			: undefined;
	const nextAllowed = normalizedAllowed ?? existing.allowedInstallments;
	const nextDefaultInstallments = data.defaultInstallments ?? existing.defaultInstallments;
	const nextIsActive = data.isActive ?? existing.isActive;
	const nextIsDefault = data.isDefault ?? existing.isDefault;

	if (!nextAllowed.includes(nextDefaultInstallments)) {
		return {
			success: false,
			error: 'Las cuotas por defecto deben estar incluidas en las cuotas permitidas'
		};
	}

	if (existing.isDefault && !nextIsActive) {
		return {
			success: false,
			error: 'Asigna otro plan predeterminado antes de desactivar este plan'
		};
	}

	if (existing.isDefault && data.isDefault === false) {
		return {
			success: false,
			error: 'Debe existir un plan predeterminado activo; asigna otro plan como predeterminado'
		};
	}

	if (nextIsDefault && !nextIsActive) {
		return {
			success: false,
			error: 'No se puede marcar como predeterminado un plan inactivo'
		};
	}

	if (nextCode !== existing.code) {
		const dupCode = await findCasheaPlanByCode(nextCode);
		if (dupCode && dupCode.id !== existing.id) {
			return { success: false, error: `Ya existe un plan Cashea con el código ${nextCode}` };
		}
	}

	if (nextName.toLowerCase() !== existing.name.toLowerCase()) {
		const dupName = await findCasheaPlanByName(nextName);
		if (dupName && dupName.id !== existing.id) {
			return { success: false, error: 'Ya existe un plan Cashea con este nombre' };
		}
	}

	const changes = buildChangedFields(
		existing,
		{
			code: data.code !== undefined ? nextCode : undefined,
			name: data.name !== undefined ? nextName : undefined,
			description: data.description,
			techServiceRatePct: data.techServiceRatePct,
			factoringRatePct: data.factoringRatePct,
			ivaRatePct: data.ivaRatePct,
			islrRetentionRatePct: data.islrRetentionRatePct,
			allowedInstallments: normalizedAllowed,
			defaultInstallments: data.defaultInstallments,
			defaultInitialPct: data.defaultInitialPct,
			isDefault: data.isDefault,
			isActive: data.isActive,
			sortOrder: data.sortOrder
		},
		{ emptyToNull: ['description'] }
	);

	if (!hasChangedFields(changes)) {
		return { success: true, plan: existing };
	}

	const { updated, previousDefaultBefore, clearedDefaults } = await db.transaction(async (tx) => {
		const prev = changes.isDefault === true ? await findCurrentDefaultCasheaPlan(tx) : null;
		const cleared =
			changes.isDefault === true ? await clearDefaultCasheaPlans(existing.id, tx) : [];
		const row = await updateCasheaPlan(existing.id, changes, tx);
		return { updated: row, previousDefaultBefore: prev, clearedDefaults: cleared };
	});

	if (!updated) {
		return { success: false, error: 'Error actualizando el plan Cashea' };
	}

	const clearedPrior =
		previousDefaultBefore && previousDefaultBefore.id !== existing.id
			? clearedDefaults.find((p) => p.id === previousDefaultBefore.id)
			: undefined;
	if (previousDefaultBefore && clearedPrior) {
		await auditService.logUpdate(
			'cashea_plan',
			previousDefaultBefore.id,
			previousDefaultBefore,
			clearedPrior,
			ctx,
			{ excludeFields: AUDIT_EXCLUDE }
		);
	}
	await auditService.logUpdate('cashea_plan', existing.id, existing, updated, ctx, {
		excludeFields: AUDIT_EXCLUDE
	});

	return { success: true, plan: updated };
}

export async function setDefaultCasheaPlanCore(
	data: CasheaPlanIdInput,
	ctx: ActionContext
): Promise<CasheaPlanCoreResult> {
	const roleError = requirePlanManager(ctx);
	if (roleError) return { success: false, error: roleError };

	const existing = await findCasheaPlanById(data.id);
	if (!existing) {
		return { success: false, error: 'Plan Cashea no encontrado' };
	}
	if (!existing.isActive) {
		return {
			success: false,
			error: 'No se puede marcar como predeterminado un plan inactivo'
		};
	}
	if (existing.isDefault) {
		return { success: true, plan: existing };
	}

	const { updated, previousDefaultBefore, clearedDefaults } = await db.transaction(async (tx) => {
		const prev = await findCurrentDefaultCasheaPlan(tx);
		const cleared = await clearDefaultCasheaPlans(existing.id, tx);
		const row = await updateCasheaPlan(existing.id, { isDefault: true }, tx);
		return { updated: row, previousDefaultBefore: prev, clearedDefaults: cleared };
	});

	if (!updated) {
		return { success: false, error: 'Error actualizando plan predeterminado' };
	}

	const clearedPrior =
		previousDefaultBefore && previousDefaultBefore.id !== existing.id
			? clearedDefaults.find((p) => p.id === previousDefaultBefore.id)
			: undefined;
	if (previousDefaultBefore && clearedPrior) {
		await auditService.logUpdate(
			'cashea_plan',
			previousDefaultBefore.id,
			previousDefaultBefore,
			clearedPrior,
			ctx,
			{ excludeFields: AUDIT_EXCLUDE }
		);
	}
	await auditService.logUpdate('cashea_plan', existing.id, existing, updated, ctx, {
		excludeFields: AUDIT_EXCLUDE
	});

	return { success: true, plan: updated };
}

export async function toggleCasheaPlanActiveCore(
	data: ToggleCasheaPlanActiveInput,
	ctx: ActionContext
): Promise<CasheaPlanCoreResult> {
	return updateCasheaPlanCore({ id: data.id, isActive: data.isActive }, ctx);
}
