import type { CasheaPlan } from '$lib/server/db/schema/cashea';
import {
	ALLOWED_CASHEA_INSTALLMENTS,
	DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT,
	DEFAULT_CASHEA_IVA_RATE_PCT,
	type CasheaInstallmentCount
} from '$lib/shared/enums/casheaTypes';
import {
	computeCasheaOrderBreakdown,
	type CasheaOrderCalcResult
} from '$lib/shared/casheaCalculations';

/** Svelte 5 `<input type="number" bind:value>` writes `number | null` at runtime. */
export type NumericDraftValue = number | string | null;

export interface CasheaPlanDraft {
	name: string;
	code: string;
	description: string;
	techServiceRatePct: NumericDraftValue;
	factoringRatePct: NumericDraftValue;
	ivaRatePct: NumericDraftValue;
	islrRetentionRatePct: NumericDraftValue;
	allowedInstallments: CasheaInstallmentCount[];
	defaultInstallments: CasheaInstallmentCount;
	/** Null or empty string = variable (null); numeric value = explicit suggested % (< 100). */
	defaultInitialPct: NumericDraftValue;
	sortOrder: NumericDraftValue;
	isDefault: boolean;
	isActive: boolean;
}

export function isBlankNumeric(raw: NumericDraftValue | undefined): boolean {
	return raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '');
}

export function parsePct(raw: NumericDraftValue | undefined, max = 100): number | null {
	if (isBlankNumeric(raw)) return null;
	const num = typeof raw === 'number' ? raw : Number(raw);
	if (!Number.isFinite(num) || num < 0 || num > max) return null;
	return num;
}

export function parseSortOrder(raw: NumericDraftValue | undefined): number {
	if (isBlankNumeric(raw)) return 0;
	const num = typeof raw === 'number' ? raw : Number(raw);
	return Number.isFinite(num) && num >= 0 ? Math.min(9999, Math.trunc(num)) : 0;
}

export function createEmptyCasheaPlanDraft(): CasheaPlanDraft {
	return {
		name: '',
		code: '',
		description: '',
		techServiceRatePct: 5,
		factoringRatePct: 4,
		ivaRatePct: DEFAULT_CASHEA_IVA_RATE_PCT,
		islrRetentionRatePct: DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT,
		allowedInstallments: [3, 6],
		defaultInstallments: 3,
		defaultInitialPct: 40,
		sortOrder: 50,
		isDefault: false,
		isActive: true
	};
}

export function draftFromCasheaPlan(plan: CasheaPlan): CasheaPlanDraft {
	const allowed = plan.allowedInstallments.filter((v): v is CasheaInstallmentCount =>
		(ALLOWED_CASHEA_INSTALLMENTS as readonly number[]).includes(v)
	);
	const fallbackInstallment = (allowed[0] ?? 3) as CasheaInstallmentCount;
	const defaultInst = (ALLOWED_CASHEA_INSTALLMENTS as readonly number[]).includes(
		plan.defaultInstallments
	)
		? (plan.defaultInstallments as CasheaInstallmentCount)
		: fallbackInstallment;

	return {
		name: plan.name,
		code: plan.code,
		description: plan.description ?? '',
		techServiceRatePct: plan.techServiceRatePct,
		factoringRatePct: plan.factoringRatePct,
		ivaRatePct: plan.ivaRatePct,
		islrRetentionRatePct: plan.islrRetentionRatePct,
		allowedInstallments: allowed.length > 0 ? allowed : [3],
		defaultInstallments: defaultInst,
		defaultInitialPct: plan.defaultInitialPct,
		sortOrder: plan.sortOrder,
		isDefault: plan.isDefault,
		isActive: plan.isActive
	};
}

export function suggestPlanCodeFromName(name: string): string {
	return name
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.slice(0, 50);
}

export function getCasheaPlanMissingItems(draft: CasheaPlanDraft): string[] {
	const missing: string[] = [];
	if (draft.name.trim().length < 2) missing.push('Nombre del plan (mín. 2 caracteres)');
	if (!/^[A-Z0-9_]{2,50}$/.test(draft.code.trim().toUpperCase())) {
		missing.push('Código válido (2–50 caracteres: A-Z, 0-9, _)');
	}
	if (parsePct(draft.techServiceRatePct) === null) missing.push('% Servicio tecnológico (0–100)');
	if (parsePct(draft.factoringRatePct) === null) missing.push('% Factoring (0–100)');
	if (parsePct(draft.ivaRatePct) === null) missing.push('% IVA (0–100)');
	if (parsePct(draft.islrRetentionRatePct) === null) missing.push('% Retención ISLR (0–100)');
	if (draft.allowedInstallments.length === 0) missing.push('Al menos una modalidad de cuotas');
	if (!draft.allowedInstallments.includes(draft.defaultInstallments)) {
		missing.push('Cuota por defecto incluida en cuotas permitidas');
	}
	if (!isBlankNumeric(draft.defaultInitialPct) && parsePct(draft.defaultInitialPct, 99.99) === null) {
		missing.push('% Inicial sugerida menor a 100% (o dejar vacío)');
	}
	if (draft.isDefault && !draft.isActive) {
		missing.push('Un plan inactivo no puede ser predeterminado');
	}
	return missing;
}

export interface CasheaPlanPayload {
	code: string;
	name: string;
	description: string;
	techServiceRatePct: number;
	factoringRatePct: number;
	ivaRatePct: number;
	islrRetentionRatePct: number;
	allowedInstallments: CasheaInstallmentCount[];
	defaultInstallments: CasheaInstallmentCount;
	defaultInitialPct: number | null;
	sortOrder: number;
	isDefault: boolean;
	isActive: boolean;
}

export function buildCasheaPlanPayload(draft: CasheaPlanDraft): CasheaPlanPayload {
	return {
		code: draft.code.trim().toUpperCase(),
		name: draft.name.trim(),
		description: draft.description.trim(),
		techServiceRatePct: parsePct(draft.techServiceRatePct) ?? 0,
		factoringRatePct: parsePct(draft.factoringRatePct) ?? 0,
		ivaRatePct: parsePct(draft.ivaRatePct) ?? DEFAULT_CASHEA_IVA_RATE_PCT,
		islrRetentionRatePct: parsePct(draft.islrRetentionRatePct) ?? DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT,
		allowedInstallments: [...draft.allowedInstallments].sort((a, b) => a - b),
		defaultInstallments: draft.defaultInstallments,
		defaultInitialPct: isBlankNumeric(draft.defaultInitialPct)
			? null
			: parsePct(draft.defaultInitialPct, 99.99),
		sortOrder: parseSortOrder(draft.sortOrder),
		isDefault: draft.isActive ? draft.isDefault : false,
		isActive: draft.isActive
	};
}

export function hasCasheaPlanChanges(plan: CasheaPlan, draft: CasheaPlanDraft): boolean {
	const next = buildCasheaPlanPayload(draft);
	const currentDesc = plan.description?.trim() ?? '';
	const currentAllowed = [...plan.allowedInstallments].sort((a, b) => a - b);

	return (
		next.code !== plan.code ||
		next.name !== plan.name ||
		next.description !== currentDesc ||
		next.techServiceRatePct !== plan.techServiceRatePct ||
		next.factoringRatePct !== plan.factoringRatePct ||
		next.ivaRatePct !== plan.ivaRatePct ||
		next.islrRetentionRatePct !== plan.islrRetentionRatePct ||
		next.defaultInstallments !== plan.defaultInstallments ||
		next.defaultInitialPct !== plan.defaultInitialPct ||
		next.sortOrder !== plan.sortOrder ||
		next.isDefault !== plan.isDefault ||
		next.isActive !== plan.isActive ||
		next.allowedInstallments.length !== currentAllowed.length ||
		next.allowedInstallments.some((val, idx) => val !== currentAllowed[idx])
	);
}

/** Live simulation over a $100.00 sample order for immediate operator feedback. */
export function simulateSampleOrder(draft: CasheaPlanDraft): CasheaOrderCalcResult {
	const tech = parsePct(draft.techServiceRatePct) ?? 0;
	const factoring = parsePct(draft.factoringRatePct) ?? 0;
	const iva = parsePct(draft.ivaRatePct) ?? DEFAULT_CASHEA_IVA_RATE_PCT;
	const islr = parsePct(draft.islrRetentionRatePct) ?? DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT;
	const parsedInitialPct = !isBlankNumeric(draft.defaultInitialPct)
		? (parsePct(draft.defaultInitialPct, 99.99) ?? 40)
		: 40;
	const safeInitial = Math.min(99.99, Math.max(0, Math.round(100 * parsedInitialPct) / 100));

	return computeCasheaOrderBreakdown({
		orderDate: '2026-12-07',
		orderTotalUsd: 100,
		initialAmountUsd: safeInitial,
		installmentsCount: draft.defaultInstallments,
		techServiceRatePct: tech,
		factoringRatePct: factoring,
		ivaRatePct: iva,
		islrRetentionRatePct: islr
	});
}
