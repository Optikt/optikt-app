import { db } from '$lib/server/db';
import type { DbOrTx } from '$lib/server/db/types';
import type { CasheaOrder, CasheaPlan } from '$lib/server/db/schema/cashea';
import { CasheaTrancheStatus, type CasheaInstallmentCount } from '$lib/shared/enums/casheaTypes';
import { r2 } from '$lib/shared/casheaCalculations';
import { toCaracasISODate } from '$lib/dates';
import { auditService } from '$lib/server/audit/auditService';
import type { AuditContext } from '$lib/server/audit/types';
import type { SaleCasheaConfigInput, UpdateSaleCasheaConfigInput } from '$lib/schemas/cashea';
import {
	findCasheaPlanById,
	findCurrentDefaultCasheaPlan,
	seedDefaultCasheaPlans
} from '$lib/server/db/queries/cashea/plans';
import {
	cancelPendingCasheaTranchesForOrder,
	deleteUnsettledCasheaOrder,
	findCasheaOrderBySaleId,
	insertCasheaOrderWithTranches,
	lockCasheaOrderBySaleId,
	replaceCasheaOrderAndTranches,
	updateCasheaOrderMetadata,
	type CasheaOrderWithTranches
} from '$lib/server/db/queries/cashea/orders';
import {
	CasheaOrderValidationError,
	MIN_CASHEA_FINANCED_USD,
	assertStoreOverpaymentGuard,
	buildPreparedCasheaOrder,
	stripCasheaTranches,
	type PreparedCasheaOrder
} from './orderPayload';

export { CasheaOrderValidationError, MIN_CASHEA_FINANCED_USD, type PreparedCasheaOrder };

const CASHEA_AUDIT_EXCLUDE = ['createdAt', 'updatedAt'];

export type CasheaOrderAuditAction =
	| { kind: 'none' }
	| { kind: 'created'; after: CasheaOrder }
	| { kind: 'updated'; before: CasheaOrder; after: CasheaOrder }
	| { kind: 'deleted'; before: CasheaOrder };

async function resolveActivePlan(
	planId: string | undefined,
	executor: DbOrTx
): Promise<CasheaPlan> {
	if (planId) {
		const found = await findCasheaPlanById(planId, executor);
		if (!found) throw new CasheaOrderValidationError('Plan de Cashea no encontrado');
		if (!found.isActive) {
			throw new CasheaOrderValidationError('El plan de Cashea seleccionado está inactivo');
		}
		return found;
	}

	let fallback = await findCurrentDefaultCasheaPlan(executor);
	if (!fallback) {
		await seedDefaultCasheaPlans(executor);
		fallback = await findCurrentDefaultCasheaPlan(executor);
	}
	if (!fallback) {
		throw new CasheaOrderValidationError('No hay un plan de Cashea activo predeterminado');
	}
	return fallback;
}

export async function prepareCasheaOrderForCreate(
	params: {
		orderDateOrTimestamp: string;
		orderTotalUsd: number;
		config?: Partial<SaleCasheaConfigInput>;
	},
	executor: DbOrTx = db
): Promise<PreparedCasheaOrder> {
	const plan = await resolveActivePlan(params.config?.planId, executor);
	const installmentsCount =
		params.config?.installmentsCount ?? (plan.defaultInstallments as CasheaInstallmentCount);

	if (!plan.allowedInstallments.includes(installmentsCount)) {
		throw new CasheaOrderValidationError(
			`El plan "${plan.name}" no permite la modalidad de ${installmentsCount} cuotas`
		);
	}

	const initialAmountUsd =
		params.config?.initialAmountUsd !== undefined
			? params.config.initialAmountUsd
			: r2(params.orderTotalUsd * ((plan.defaultInitialPct ?? 40) / 100));

	return buildPreparedCasheaOrder({
		planId: plan.id,
		snapshotPlanName: plan.name,
		techServiceRatePct: plan.techServiceRatePct,
		factoringRatePct: plan.factoringRatePct,
		ivaRatePct: plan.ivaRatePct,
		islrRetentionRatePct: plan.islrRetentionRatePct,
		installmentsCount,
		orderDateOrTimestamp: params.orderDateOrTimestamp,
		orderTotalUsd: params.orderTotalUsd,
		initialAmountUsd,
		casheaReference: params.config?.casheaReference?.trim() || null
	});
}

export async function persistCasheaOrderOnCreate(
	saleId: string,
	prepared: PreparedCasheaOrder,
	executor: DbOrTx
): Promise<CasheaOrderWithTranches> {
	return insertCasheaOrderWithTranches(
		{ ...prepared.orderValues, saleId },
		prepared.tranchesValues.map((t) => ({ ...t, saleId })),
		executor
	);
}

export async function syncCasheaOrderOnSaleUpdate(
	params: {
		saleId: string;
		previousIsCashea: boolean;
		nextIsCashea: boolean;
		previousCreatedAt: string;
		nextCreatedAt: string;
		previousTotalUsd: number;
		nextTotalUsd: number;
		paidAmountBcvUsd: number;
		config?: UpdateSaleCasheaConfigInput;
		now: string;
	},
	executor: DbOrTx
): Promise<{ casheaFinancedAmountUsd: number; auditAction: CasheaOrderAuditAction }> {
	await lockCasheaOrderBySaleId(params.saleId, executor);
	const existing = await findCasheaOrderBySaleId(params.saleId, executor);
	const hasSettled = Boolean(
		existing?.tranches.some((t) => t.status === CasheaTrancheStatus.SETTLED)
	);

	if (!params.nextIsCashea) {
		if (hasSettled) {
			throw new CasheaOrderValidationError(
				'No se puede quitar Cashea porque ya tiene al menos un tramo conciliado en un lote semanal.'
			);
		}
		assertStoreOverpaymentGuard(params.paidAmountBcvUsd, 0, params.nextTotalUsd);
		if (!existing) return { casheaFinancedAmountUsd: 0, auditAction: { kind: 'none' } };
		await deleteUnsettledCasheaOrder(existing.id, executor);
		return {
			casheaFinancedAmountUsd: 0,
			auditAction: { kind: 'deleted', before: stripCasheaTranches(existing) }
		};
	}

	if (!existing) {
		// Preserve legacy pre-module Cashea sales (isCashea = true, no cashea_orders row)
		// on unrelated edits unless the caller explicitly configures Cashea or toggles OFF -> ON.
		if (params.previousIsCashea && !params.config) {
			assertStoreOverpaymentGuard(params.paidAmountBcvUsd, 0, params.nextTotalUsd);
			return { casheaFinancedAmountUsd: 0, auditAction: { kind: 'none' } };
		}
		const prepared = await prepareCasheaOrderForCreate(
			{
				orderDateOrTimestamp: params.nextCreatedAt,
				orderTotalUsd: params.nextTotalUsd,
				config: params.config
			},
			executor
		);
		assertStoreOverpaymentGuard(
			params.paidAmountBcvUsd,
			prepared.financedAmountUsd,
			params.nextTotalUsd
		);
		const created = await persistCasheaOrderOnCreate(params.saleId, prepared, executor);
		return {
			casheaFinancedAmountUsd: created.financedAmountUsd,
			auditAction: { kind: 'created', after: stripCasheaTranches(created) }
		};
	}

	const beforeOrder = stripCasheaTranches(existing);
	const nextOrderDate = toCaracasISODate(params.nextCreatedAt);
	const planChanged =
		params.config?.planId !== undefined && params.config.planId !== existing.planId;
	const installmentsCount =
		params.config?.installmentsCount ?? (existing.installmentsCount as CasheaInstallmentCount);
	const nextInitialAmountUsd =
		params.config?.initialAmountUsd !== undefined
			? r2(params.config.initialAmountUsd)
			: Math.abs(params.nextTotalUsd - existing.orderTotalUsd) > 0.001
				? r2(params.nextTotalUsd - existing.financedAmountUsd)
				: existing.initialAmountUsd;
	const nextRef =
		params.config?.casheaReference !== undefined
			? params.config.casheaReference.trim() || null
			: existing.casheaReference;

	const financialChanged =
		planChanged ||
		installmentsCount !== existing.installmentsCount ||
		Math.abs(nextInitialAmountUsd - existing.initialAmountUsd) > 0.001 ||
		Math.abs(params.nextTotalUsd - existing.orderTotalUsd) > 0.001 ||
		nextOrderDate !== existing.orderDate;

	if (hasSettled) {
		if (financialChanged) {
			throw new CasheaOrderValidationError(
				'No se pueden modificar los montos, fecha ni el plan Cashea porque ya tiene al menos un tramo conciliado.'
			);
		}
		if (nextRef !== existing.casheaReference) {
			const updated = await updateCasheaOrderMetadata(
				existing.id,
				{ casheaReference: nextRef, updatedAt: params.now },
				executor
			);
			return {
				casheaFinancedAmountUsd: existing.financedAmountUsd,
				auditAction: { kind: 'updated', before: beforeOrder, after: updated }
			};
		}
		return { casheaFinancedAmountUsd: existing.financedAmountUsd, auditAction: { kind: 'none' } };
	}

	if (!financialChanged) {
		assertStoreOverpaymentGuard(
			params.paidAmountBcvUsd,
			existing.financedAmountUsd,
			params.nextTotalUsd
		);
		if (nextRef !== existing.casheaReference) {
			const updated = await updateCasheaOrderMetadata(
				existing.id,
				{ casheaReference: nextRef, updatedAt: params.now },
				executor
			);
			return {
				casheaFinancedAmountUsd: existing.financedAmountUsd,
				auditAction: { kind: 'updated', before: beforeOrder, after: updated }
			};
		}
		return { casheaFinancedAmountUsd: existing.financedAmountUsd, auditAction: { kind: 'none' } };
	}

	let rateSource = {
		planId: existing.planId,
		name: existing.snapshotPlanName,
		techServiceRatePct: existing.snapshotTechServiceRatePct,
		factoringRatePct: existing.snapshotFactoringRatePct,
		ivaRatePct: existing.snapshotIvaRatePct,
		islrRetentionRatePct: existing.snapshotIslrRetentionRatePct
	};

	if (planChanged) {
		const newPlan = await resolveActivePlan(params.config!.planId, executor);
		if (!newPlan.allowedInstallments.includes(installmentsCount)) {
			throw new CasheaOrderValidationError(
				`El plan "${newPlan.name}" no permite la modalidad de ${installmentsCount} cuotas`
			);
		}
		rateSource = {
			planId: newPlan.id,
			name: newPlan.name,
			techServiceRatePct: newPlan.techServiceRatePct,
			factoringRatePct: newPlan.factoringRatePct,
			ivaRatePct: newPlan.ivaRatePct,
			islrRetentionRatePct: newPlan.islrRetentionRatePct
		};
	} else if (installmentsCount !== existing.installmentsCount) {
		const currentPlan = await findCasheaPlanById(existing.planId, executor);
		if (currentPlan && !currentPlan.allowedInstallments.includes(installmentsCount)) {
			throw new CasheaOrderValidationError(
				`El plan "${existing.snapshotPlanName}" no permite la modalidad de ${installmentsCount} cuotas`
			);
		}
	}

	const prepared = buildPreparedCasheaOrder({
		planId: rateSource.planId,
		snapshotPlanName: rateSource.name,
		techServiceRatePct: rateSource.techServiceRatePct,
		factoringRatePct: rateSource.factoringRatePct,
		ivaRatePct: rateSource.ivaRatePct,
		islrRetentionRatePct: rateSource.islrRetentionRatePct,
		installmentsCount,
		orderDateOrTimestamp: params.nextCreatedAt,
		orderTotalUsd: params.nextTotalUsd,
		initialAmountUsd: nextInitialAmountUsd,
		casheaReference: nextRef
	});

	assertStoreOverpaymentGuard(
		params.paidAmountBcvUsd,
		prepared.financedAmountUsd,
		params.nextTotalUsd
	);

	const updated = await replaceCasheaOrderAndTranches(
		existing.id,
		{ ...prepared.orderValues, updatedAt: params.now },
		prepared.tranchesValues.map((t) => ({ ...t, saleId: params.saleId })),
		executor
	);

	return {
		casheaFinancedAmountUsd: updated.financedAmountUsd,
		auditAction: { kind: 'updated', before: beforeOrder, after: stripCasheaTranches(updated) }
	};
}

export async function cancelCasheaOrderOnSaleCancel(
	saleId: string,
	meta: { cancelledById: string; cancellationNotes: string; now: string },
	executor: DbOrTx
): Promise<{ before: CasheaOrder; after: CasheaOrder } | null> {
	await lockCasheaOrderBySaleId(saleId, executor);
	const existing = await findCasheaOrderBySaleId(saleId, executor);
	if (!existing) return null;

	const updated = await cancelPendingCasheaTranchesForOrder(existing.id, meta, executor);
	return { before: stripCasheaTranches(existing), after: stripCasheaTranches(updated) };
}

export async function logCasheaOrderAudit(
	action: CasheaOrderAuditAction,
	ctx: AuditContext
): Promise<void> {
	if (action.kind === 'created') {
		await auditService.logCreate('cashea_order', action.after, ctx, {
			excludeFields: CASHEA_AUDIT_EXCLUDE
		});
	} else if (action.kind === 'updated') {
		await auditService.logUpdate(
			'cashea_order',
			action.after.id,
			action.before,
			action.after,
			ctx,
			{
				excludeFields: CASHEA_AUDIT_EXCLUDE
			}
		);
	} else if (action.kind === 'deleted') {
		await auditService.logDelete('cashea_order', action.before, ctx, {
			excludeFields: CASHEA_AUDIT_EXCLUDE
		});
	}
}
