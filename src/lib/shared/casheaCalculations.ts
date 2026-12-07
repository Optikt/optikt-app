import { addISODays, isoWeekday, toCaracasISODate } from '$lib/dates';
import {
	CASHEA_TRUNCATION_CUTOFF_DATE,
	DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT,
	DEFAULT_CASHEA_IVA_RATE_PCT,
	type CasheaInstallmentCount,
	type CasheaTruncationRule
} from '$lib/shared/enums/casheaTypes';

export interface CasheaCycleDates {
	orderDate: string;
	cycleStartDate: string;
	cycleEndDate: string;
	expectedPayoutDate: string;
}

export interface CasheaOrderCalcInput {
	orderDate: string;
	orderTotalUsd: number;
	initialAmountUsd: number;
	installmentsCount: CasheaInstallmentCount;
	techServiceRatePct: number;
	factoringRatePct: number;
	ivaRatePct?: number;
	islrRetentionRatePct?: number;
	truncationRuleOverride?: CasheaTruncationRule;
}

export interface CasheaTrancheCalc {
	trancheNumber: number;
	installmentsCovered: number;
	cycleOffsetWeeks: number;
	cycleStartDate: string;
	cycleEndDate: string;
	expectedPayoutDate: string;
	grossAmountUsd: number;
	techServiceBaseUsd: number;
	techServiceIvaUsd: number;
	techServiceIslrRetainedUsd: number;
	techServiceTotalUsd: number;
	factoringFeeUsd: number;
	expectedNetUsd: number;
}

export interface CasheaOrderCalcResult {
	orderDate: string;
	truncationRule: CasheaTruncationRule;
	tranchesCount: number;
	orderTotalUsd: number;
	initialAmountUsd: number;
	financedAmountUsd: number;
	techServiceBaseUsd: number;
	techServiceIvaUsd: number;
	techServiceIslrRetainedUsd: number;
	techServiceTotalUsd: number;
	totalFactoringFeeUsd: number;
	totalExpectedNetUsd: number;
	tranches: CasheaTrancheCalc[];
}

export interface CasheaBatchTrancheInput {
	trancheNumber: number;
	grossAmountUsd: number;
	techServiceBaseUsd: number;
	snapshotFactoringRatePct: number;
	snapshotIvaRatePct?: number;
	snapshotIslrRetentionRatePct?: number;
}

export interface CasheaBatchCalcOptions {
	manualAdjustmentUsd?: number;
	actualReceivedUsd?: number;
}

export interface CasheaBatchCalcResult {
	tranchesCount: number;
	grossFinancedUsd: number;
	techServiceBaseUsd: number;
	techServiceIvaUsd: number;
	techServiceIslrRetainedUsd: number;
	techServiceTotalUsd: number;
	factoringTotalUsd: number;
	totalCommissionsUsd: number;
	expectedNetUsd: number;
	manualAdjustmentUsd: number;
	adjustedExpectedNetUsd: number;
	roundingAdjustmentUsd: number;
	casheaCommissionsNetUsd: number;
}

/** Symmetric 2-decimal currency rounding (handles negative adjustments cleanly and normalizes -0 to 0). */
export function r2(value: number): number {
	if (value === 0) return 0;
	const sign = value < 0 ? -1 : 1;
	const rounded = (sign * Math.round((Math.abs(value) + Number.EPSILON) * 100)) / 100;
	return rounded === 0 ? 0 : rounded;
}

/** Truncate (ROUNDDOWN) to 2 decimals with +1e-9 IEEE-754 guard (e.g. 26.88 / 6 * 100). */
export function floor2(value: number): number {
	if (value <= 0) return 0;
	return Math.floor(value * 100 + 1e-9) / 100;
}

export function resolveCasheaTruncationRule(orderDateIso: string): CasheaTruncationRule {
	const caracasDate = toCaracasISODate(orderDateIso);
	return caracasDate < CASHEA_TRUNCATION_CUTOFF_DATE ? 'LEGACY_HALF' : 'POST_2026_10_19';
}

export function computeCasheaCycleDates(
	orderDateOrTimestamp: string,
	cycleOffsetWeeks = 0
): CasheaCycleDates {
	const orderDate = toCaracasISODate(orderDateOrTimestamp);
	const baseMonday = addISODays(orderDate, -(isoWeekday(orderDate) - 1));
	const cycleStartDate = addISODays(baseMonday, cycleOffsetWeeks * 7);
	return {
		orderDate,
		cycleStartDate,
		cycleEndDate: addISODays(cycleStartDate, 6),
		expectedPayoutDate: addISODays(cycleStartDate, 8)
	};
}

/** Cashea ISLR retention: truncates half-cent .XX5 down (`ROUND(MAX(0, base * rate - 0.0001), 2)`). */
export function computeCasheaIslrUsd(
	techServiceBaseUsd: number,
	islrRetentionRatePct = DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT
): number {
	if (techServiceBaseUsd <= 0 || islrRetentionRatePct <= 0) return 0;
	return r2(Math.max(0, techServiceBaseUsd * (islrRetentionRatePct / 100) - 0.0001));
}

export function computeCasheaOrderBreakdown(input: CasheaOrderCalcInput): CasheaOrderCalcResult {
	const orderDate = toCaracasISODate(input.orderDate);
	const orderTotalUsd = r2(input.orderTotalUsd);
	const initialAmountUsd = r2(input.initialAmountUsd);
	const financedAmountUsd = r2(Math.max(0, orderTotalUsd - initialAmountUsd));
	const ivaRatePct = input.ivaRatePct ?? DEFAULT_CASHEA_IVA_RATE_PCT;
	const islrRetentionRatePct = input.islrRetentionRatePct ?? DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT;
	const truncationRule = input.truncationRuleOverride ?? resolveCasheaTruncationRule(orderDate);
	const tranchesCount = input.installmentsCount / 3;

	const techServiceBaseUsd = r2(orderTotalUsd * (input.techServiceRatePct / 100));
	const techServiceIvaUsd = r2(techServiceBaseUsd * (ivaRatePct / 100));
	const techServiceIslrRetainedUsd = computeCasheaIslrUsd(techServiceBaseUsd, islrRetentionRatePct);
	const techServiceTotalUsd = r2(
		techServiceBaseUsd + techServiceIvaUsd - techServiceIslrRetainedUsd
	);

	const grossTranches: number[] = [];
	if (tranchesCount === 1) {
		grossTranches.push(financedAmountUsd);
	} else if (tranchesCount === 2 && truncationRule === 'LEGACY_HALF') {
		const first = r2(financedAmountUsd / 2);
		grossTranches.push(first, r2(financedAmountUsd - first));
	} else {
		const perTranche = r2(floor2(financedAmountUsd / input.installmentsCount) * 3);
		let allocated = 0;
		for (let k = 1; k < tranchesCount; k++) {
			grossTranches.push(perTranche);
			allocated = r2(allocated + perTranche);
		}
		grossTranches.push(r2(financedAmountUsd - allocated));
	}

	const tranches: CasheaTrancheCalc[] = grossTranches.map((grossAmountUsd, idx) => {
		const trancheNumber = idx + 1;
		const cycleOffsetWeeks = idx * 6;
		const dates = computeCasheaCycleDates(orderDate, cycleOffsetWeeks);
		const isFirst = trancheNumber === 1;
		const trTechTotal = isFirst ? techServiceTotalUsd : 0;
		const factoringFeeUsd = r2(grossAmountUsd * (input.factoringRatePct / 100));

		return {
			trancheNumber,
			installmentsCovered: 3,
			cycleOffsetWeeks,
			cycleStartDate: dates.cycleStartDate,
			cycleEndDate: dates.cycleEndDate,
			expectedPayoutDate: dates.expectedPayoutDate,
			grossAmountUsd,
			techServiceBaseUsd: isFirst ? techServiceBaseUsd : 0,
			techServiceIvaUsd: isFirst ? techServiceIvaUsd : 0,
			techServiceIslrRetainedUsd: isFirst ? techServiceIslrRetainedUsd : 0,
			techServiceTotalUsd: trTechTotal,
			factoringFeeUsd,
			expectedNetUsd: r2(grossAmountUsd - trTechTotal - factoringFeeUsd)
		};
	});

	const totalFactoringFeeUsd = r2(tranches.reduce((acc, t) => acc + t.factoringFeeUsd, 0));
	return {
		orderDate,
		truncationRule,
		tranchesCount,
		orderTotalUsd,
		initialAmountUsd,
		financedAmountUsd,
		techServiceBaseUsd,
		techServiceIvaUsd,
		techServiceIslrRetainedUsd,
		techServiceTotalUsd,
		totalFactoringFeeUsd,
		totalExpectedNetUsd: r2(financedAmountUsd - techServiceTotalUsd - totalFactoringFeeUsd),
		tranches
	};
}

/** Authoritative weekly batch totals matching `Proyeccion_Lotes_Semanales` (batch-level IVA/ISLR and SUMPRODUCT factoring). */
export function computeCasheaBatchTotals(
	tranches: readonly CasheaBatchTrancheInput[],
	opts: CasheaBatchCalcOptions = {}
): CasheaBatchCalcResult {
	let grossFinancedRaw = 0;
	let techBaseRaw = 0;
	let techIvaRaw = 0;
	let techIslrRaw = 0;
	let factoringRaw = 0;

	for (const t of tranches) {
		grossFinancedRaw += t.grossAmountUsd;
		factoringRaw += t.grossAmountUsd * (t.snapshotFactoringRatePct / 100);
		if (t.trancheNumber === 1 && t.techServiceBaseUsd > 0) {
			const ivaPct = t.snapshotIvaRatePct ?? DEFAULT_CASHEA_IVA_RATE_PCT;
			const islrPct = t.snapshotIslrRetentionRatePct ?? DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT;
			techBaseRaw += t.techServiceBaseUsd;
			techIvaRaw += t.techServiceBaseUsd * (ivaPct / 100);
			techIslrRaw += t.techServiceBaseUsd * (islrPct / 100);
		}
	}

	const grossFinancedUsd = r2(grossFinancedRaw);
	const techServiceBaseUsd = r2(techBaseRaw);
	const techServiceIvaUsd = r2(techIvaRaw);
	const techServiceIslrRetainedUsd = techIslrRaw > 0 ? r2(Math.max(0, techIslrRaw - 0.0001)) : 0;
	const techServiceTotalUsd = r2(
		techServiceBaseUsd + techServiceIvaUsd - techServiceIslrRetainedUsd
	);
	const factoringTotalUsd = r2(factoringRaw);
	const totalCommissionsUsd = r2(techServiceTotalUsd + factoringTotalUsd);
	const expectedNetUsd = r2(grossFinancedUsd - totalCommissionsUsd);
	const manualAdjustmentUsd = r2(opts.manualAdjustmentUsd ?? 0);
	const adjustedExpectedNetUsd = r2(expectedNetUsd + manualAdjustmentUsd);
	const roundingAdjustmentUsd =
		opts.actualReceivedUsd !== undefined
			? r2(r2(opts.actualReceivedUsd) - adjustedExpectedNetUsd)
			: 0;

	return {
		tranchesCount: tranches.length,
		grossFinancedUsd,
		techServiceBaseUsd,
		techServiceIvaUsd,
		techServiceIslrRetainedUsd,
		techServiceTotalUsd,
		factoringTotalUsd,
		totalCommissionsUsd,
		expectedNetUsd,
		manualAdjustmentUsd,
		adjustedExpectedNetUsd,
		roundingAdjustmentUsd,
		casheaCommissionsNetUsd: r2(totalCommissionsUsd - roundingAdjustmentUsd)
	};
}
