import type { CasheaOrder, CasheaPlan } from '$lib/server/db/schema/cashea';
import type { SaleCasheaConfigInput } from '$lib/schemas/cashea';
import {
	computeCasheaOrderBreakdown,
	r2,
	type CasheaOrderCalcResult
} from '$lib/shared/casheaCalculations';
import { SALE_PAID_EPSILON } from '$lib/shared/saleBalance';
import {
	ALLOWED_CASHEA_INSTALLMENTS,
	DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT,
	DEFAULT_CASHEA_IVA_RATE_PCT,
	type CasheaInstallmentCount
} from '$lib/shared/enums/casheaTypes';
import { formatPrice } from '$lib/utils/format';
import { toCaracasISODate } from '$lib/dates';

export type NumericInputValue = number | string | null;

export interface CasheaSaleDraft {
	planId: string;
	installmentsCount: CasheaInstallmentCount;
	initialAmountUsd: NumericInputValue;
	initialTouched: boolean;
	casheaReference: string;
	/** Edit mode: approved Cashea financed amount kept anchored when items change totalUsd. */
	financedAnchorUsd: number | null;
}

export const QUICK_INITIAL_PERCENTS = [0, 40, 50, 60] as const;

export function parseInitialUsd(raw: NumericInputValue): number | null {
	if (raw === null || raw === undefined) return null;
	if (typeof raw === 'string' && raw.trim() === '') return null;
	const num = typeof raw === 'number' ? raw : Number(raw);
	return Number.isFinite(num) ? r2(num) : null;
}

export function findDefaultCasheaPlan(plans: readonly CasheaPlan[]): CasheaPlan | null {
	return (
		plans.find((p) => p.isDefault && p.isActive) ??
		plans.find((p) => p.isActive) ??
		plans[0] ??
		null
	);
}

function defaultInstallmentOf(plan: CasheaPlan | null): CasheaInstallmentCount {
	if (
		plan &&
		(ALLOWED_CASHEA_INSTALLMENTS as readonly number[]).includes(plan.defaultInstallments)
	) {
		return plan.defaultInstallments as CasheaInstallmentCount;
	}
	return 3;
}

function suggestedInitialForPlan(plan: CasheaPlan | null, totalUsd: number): number {
	const pct = plan?.defaultInitialPct ?? 40;
	return r2(Math.max(0, totalUsd) * (pct / 100));
}

export function createInitialCasheaSaleDraft(
	plans: readonly CasheaPlan[],
	totalUsd: number,
	existing?: CasheaOrder | null
): CasheaSaleDraft {
	if (existing) {
		const inst = (ALLOWED_CASHEA_INSTALLMENTS as readonly number[]).includes(
			existing.installmentsCount
		)
			? (existing.installmentsCount as CasheaInstallmentCount)
			: 3;
		return {
			planId: existing.planId,
			installmentsCount: inst,
			initialAmountUsd: r2(existing.initialAmountUsd),
			initialTouched: false,
			casheaReference: existing.casheaReference ?? '',
			financedAnchorUsd: r2(existing.financedAmountUsd)
		};
	}

	const plan = findDefaultCasheaPlan(plans);
	return {
		planId: plan?.id ?? '',
		installmentsCount: defaultInstallmentOf(plan),
		initialAmountUsd: suggestedInitialForPlan(plan, totalUsd),
		initialTouched: false,
		casheaReference: '',
		financedAnchorUsd: null
	};
}

export function applyPlanToCasheaDraft(
	draft: CasheaSaleDraft,
	plan: CasheaPlan,
	totalUsd: number
): CasheaSaleDraft {
	return {
		...draft,
		planId: plan.id,
		installmentsCount: defaultInstallmentOf(plan),
		initialAmountUsd: suggestedInitialForPlan(plan, totalUsd),
		initialTouched: false,
		financedAnchorUsd: null
	};
}

export function applyInitialPercentToDraft(
	draft: CasheaSaleDraft,
	pct: number,
	totalUsd: number
): CasheaSaleDraft {
	return {
		...draft,
		initialAmountUsd: r2(Math.max(0, totalUsd) * (pct / 100)),
		initialTouched: true,
		financedAnchorUsd: null
	};
}

export function syncCasheaDraftForTotal(
	draft: CasheaSaleDraft,
	plans: readonly CasheaPlan[],
	totalUsd: number
): CasheaSaleDraft {
	if (draft.initialTouched) return draft;
	if (draft.financedAnchorUsd !== null) {
		return {
			...draft,
			initialAmountUsd: r2(totalUsd - draft.financedAnchorUsd)
		};
	}
	const plan = plans.find((p) => p.id === draft.planId) ?? findDefaultCasheaPlan(plans);
	return {
		...draft,
		initialAmountUsd: suggestedInitialForPlan(plan, totalUsd)
	};
}

export function getCasheaSaleDraftErrors(
	draft: CasheaSaleDraft,
	plans: readonly CasheaPlan[],
	totalUsd: number,
	opts?: { existing?: CasheaOrder | null; paidAmountBcvUsd?: number }
): string[] {
	const errors: string[] = [];
	const selectedPlan = plans.find((p) => p.id === draft.planId) ?? null;
	const usesExistingHistoricalPlan =
		Boolean(opts?.existing) && draft.planId === opts?.existing?.planId;

	if (!draft.planId || (!selectedPlan && !usesExistingHistoricalPlan)) {
		errors.push('Seleccione un plan de Cashea');
	} else if (selectedPlan && !selectedPlan.allowedInstallments.includes(draft.installmentsCount)) {
		errors.push(`El plan no permite ${draft.installmentsCount} cuotas`);
	}

	const initial = parseInitialUsd(draft.initialAmountUsd);
	if (initial === null) {
		errors.push('Indique la inicial en tienda ($)');
		return errors;
	}

	if (
		draft.financedAnchorUsd !== null &&
		!draft.initialTouched &&
		totalUsd < draft.financedAnchorUsd
	) {
		errors.push(
			`El nuevo total (${formatPrice(totalUsd)}) es menor que lo financiado por Cashea (${formatPrice(draft.financedAnchorUsd)}). Ajusta la inicial o el financiamiento.`
		);
		return errors;
	}

	if (initial < 0) {
		errors.push('La inicial en tienda no puede ser negativa');
		return errors;
	}

	const financed = r2(totalUsd - initial);
	if (financed < 1) {
		errors.push('El monto financiado por Cashea debe ser al menos $1,00');
	}

	const paid = opts?.paidAmountBcvUsd ?? 0;
	if (paid > 0 && paid + financed > totalUsd + SALE_PAID_EPSILON) {
		errors.push(
			`Lo ya cobrado en tienda (${formatPrice(paid)}) + Cashea (${formatPrice(financed)}) supera el total (${formatPrice(totalUsd)})`
		);
	}

	if (draft.casheaReference.trim().length > 100) {
		errors.push('La referencia Cashea no puede superar 100 caracteres');
	}

	return errors;
}

function safeCaracasISODate(value: string): string | null {
	if (!value || !value.trim()) return null;
	try {
		return toCaracasISODate(value);
	} catch {
		return null;
	}
}

export function previewCasheaSaleDraft(
	draft: CasheaSaleDraft,
	plans: readonly CasheaPlan[],
	totalUsd: number,
	orderDateIso: string,
	existing?: CasheaOrder | null
): CasheaOrderCalcResult | null {
	const safeDate = safeCaracasISODate(orderDateIso);
	if (!safeDate) return null;
	const initial = parseInitialUsd(draft.initialAmountUsd);
	if (initial === null || initial < 0) return null;
	if (r2(totalUsd - initial) < 1) return null;

	const keepSnapshot = Boolean(existing) && draft.planId === existing?.planId;
	const plan = plans.find((p) => p.id === draft.planId);
	if (!keepSnapshot && !plan) return null;

	return computeCasheaOrderBreakdown({
		orderDate: safeDate,
		orderTotalUsd: r2(totalUsd),
		initialAmountUsd: initial,
		installmentsCount: draft.installmentsCount,
		techServiceRatePct: keepSnapshot
			? existing!.snapshotTechServiceRatePct
			: plan!.techServiceRatePct,
		factoringRatePct: keepSnapshot ? existing!.snapshotFactoringRatePct : plan!.factoringRatePct,
		ivaRatePct: keepSnapshot
			? existing!.snapshotIvaRatePct
			: (plan?.ivaRatePct ?? DEFAULT_CASHEA_IVA_RATE_PCT),
		islrRetentionRatePct: keepSnapshot
			? existing!.snapshotIslrRetentionRatePct
			: (plan?.islrRetentionRatePct ?? DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT)
	});
}

export function toSaleCasheaConfigInput(draft: CasheaSaleDraft): SaleCasheaConfigInput {
	return {
		planId: draft.planId,
		installmentsCount: draft.installmentsCount,
		initialAmountUsd: parseInitialUsd(draft.initialAmountUsd) ?? 0,
		// Send empty string explicitly so editing can clear an existing casheaReference (server maps '' -> null)
		casheaReference: draft.casheaReference.trim()
	};
}

export function hasCasheaDraftChanges(
	existing: CasheaOrder | null,
	isCashea: boolean,
	draft: CasheaSaleDraft,
	nextTotalUsd: number,
	nextOrderDateIso: string
): boolean {
	if (!isCashea) return existing !== null;
	if (!existing) return true;
	const initial = parseInitialUsd(draft.initialAmountUsd);
	const nextDate = safeCaracasISODate(nextOrderDateIso);
	return (
		draft.planId !== existing.planId ||
		draft.installmentsCount !== existing.installmentsCount ||
		initial === null ||
		Math.abs(initial - existing.initialAmountUsd) > 0.001 ||
		(draft.casheaReference.trim() || null) !== existing.casheaReference ||
		Math.abs(r2(nextTotalUsd) - existing.orderTotalUsd) > 0.001 ||
		(nextDate !== null && nextDate !== existing.orderDate)
	);
}
