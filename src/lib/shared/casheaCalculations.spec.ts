import { describe, expect, it } from 'vitest';
import {
	r2,
	resolveCasheaTruncationRule,
	computeCasheaCycleDates,
	computeCasheaIslrUsd,
	computeCasheaOrderBreakdown,
	computeCasheaBatchTotals
} from './casheaCalculations';

describe('r2 symmetric currency rounding', () => {
	it('rounds positive and negative values symmetrically and never returns -0', () => {
		expect(r2(1.005)).toBe(1.01);
		expect(r2(-1.005)).toBe(-1.01);
		expect(r2(-0.01)).toBe(-0.01);
		expect(Object.is(r2(-0.001), 0)).toBe(true);
		expect(Object.is(r2(0), 0)).toBe(true);
	});
});

describe('computeCasheaCycleDates & resolveCasheaTruncationRule', () => {
	it('switches from LEGACY_HALF to POST_2026_10_19 on 2026-10-19 exact cutoff', () => {
		expect(resolveCasheaTruncationRule('2026-10-18')).toBe('LEGACY_HALF');
		expect(resolveCasheaTruncationRule('2026-10-19')).toBe('POST_2026_10_19');
	});

	it('keeps Sunday 22:30 VET (02:30Z Monday UTC) inside the ending Monday-Sunday cycle', () => {
		const cycle = computeCasheaCycleDates('2026-11-30T02:30:00.000Z', 0);
		expect(cycle).toEqual({
			orderDate: '2026-11-29',
			cycleStartDate: '2026-11-23',
			cycleEndDate: '2026-11-29',
			expectedPayoutDate: '2026-12-01'
		});
	});
});

describe('computeCasheaIslrUsd', () => {
	it('rounds half-cent .XX5 down like Excel ROUND(MAX(0, base*0.02 - 0.0001), 2)', () => {
		// $55.00 @ 5% -> base = $2.75 -> 2.75 * 2% = 0.055 -> must be 0.05, not 0.06
		expect(computeCasheaIslrUsd(2.75, 2)).toBe(0.05);
		// $105.00 @ 4% -> base = $4.20 -> 4.20 * 2% = 0.084 -> 0.08
		expect(computeCasheaIslrUsd(4.2, 2)).toBe(0.08);
		// Zero base clamps to 0 without going negative
		expect(Object.is(computeCasheaIslrUsd(0, 2), 0)).toBe(true);
	});
});

describe('computeCasheaOrderBreakdown', () => {
	it('matches Excel Registro_Ordenes Row 6 (2026-08-26, 6 Cuotas, Venezuela Creo en Ti 4%+2.4%, $105 total, $20 initial)', () => {
		const row6 = computeCasheaOrderBreakdown({
			orderDate: '2026-08-26',
			orderTotalUsd: 105,
			initialAmountUsd: 20,
			installmentsCount: 6,
			techServiceRatePct: 4,
			factoringRatePct: 2.4,
			ivaRatePct: 16,
			islrRetentionRatePct: 2
		});

		expect(row6).toMatchObject({
			orderDate: '2026-08-26',
			truncationRule: 'LEGACY_HALF',
			tranchesCount: 2,
			orderTotalUsd: 105,
			initialAmountUsd: 20,
			financedAmountUsd: 85,
			techServiceBaseUsd: 4.2,
			techServiceIvaUsd: 0.67,
			techServiceIslrRetainedUsd: 0.08,
			techServiceTotalUsd: 4.79,
			totalFactoringFeeUsd: 2.04,
			totalExpectedNetUsd: 78.17
		});

		expect(row6.tranches).toEqual([
			{
				trancheNumber: 1,
				installmentsCovered: 3,
				cycleOffsetWeeks: 0,
				cycleStartDate: '2026-08-24',
				cycleEndDate: '2026-08-30',
				expectedPayoutDate: '2026-09-01',
				grossAmountUsd: 42.5,
				techServiceBaseUsd: 4.2,
				techServiceIvaUsd: 0.67,
				techServiceIslrRetainedUsd: 0.08,
				techServiceTotalUsd: 4.79,
				factoringFeeUsd: 1.02,
				expectedNetUsd: 36.69
			},
			{
				trancheNumber: 2,
				installmentsCovered: 3,
				cycleOffsetWeeks: 6,
				cycleStartDate: '2026-10-05',
				cycleEndDate: '2026-10-11',
				expectedPayoutDate: '2026-10-13',
				grossAmountUsd: 42.5,
				techServiceBaseUsd: 0,
				techServiceIvaUsd: 0,
				techServiceIslrRetainedUsd: 0,
				techServiceTotalUsd: 0,
				factoringFeeUsd: 1.02,
				expectedNetUsd: 41.48
			}
		]);
	});

	it('applies POST_2026_10_19 ROUNDDOWN(financed/6, 2)*3 rule from 2026-10-19 onwards ($85 -> $42.48 / $42.52)', () => {
		const post = computeCasheaOrderBreakdown({
			orderDate: '2026-10-19',
			orderTotalUsd: 105,
			initialAmountUsd: 20,
			installmentsCount: 6,
			techServiceRatePct: 5,
			factoringRatePct: 4
		});

		expect(post.truncationRule).toBe('POST_2026_10_19');
		expect(post.tranches[0]?.grossAmountUsd).toBe(42.48);
		expect(post.tranches[1]?.grossAmountUsd).toBe(42.52);
		expect(r2(post.tranches[0]!.grossAmountUsd + post.tranches[1]!.grossAmountUsd)).toBe(85);
	});

	it('guards against IEEE-754 binary float truncation bug ($26.88 / 6 = $4.48 -> $13.44, never $13.41)', () => {
		const res = computeCasheaOrderBreakdown({
			orderDate: '2026-11-10',
			orderTotalUsd: 46.88,
			initialAmountUsd: 20,
			installmentsCount: 6,
			techServiceRatePct: 5,
			factoringRatePct: 4
		});

		expect(res.financedAmountUsd).toBe(26.88);
		expect(res.tranches[0]?.grossAmountUsd).toBe(13.44);
		expect(res.tranches[1]?.grossAmountUsd).toBe(13.44);
	});

	it('supports 3 cuotas (Nivel 6 with $0 initial) and 9 cuotas (+0, +6, +12 weeks)', () => {
		const nivel6 = computeCasheaOrderBreakdown({
			orderDate: '2026-11-24',
			orderTotalUsd: 100,
			initialAmountUsd: 0,
			installmentsCount: 3,
			techServiceRatePct: 5,
			factoringRatePct: 4
		});
		expect(nivel6.tranches).toHaveLength(1);
		expect(nivel6.tranches[0]?.grossAmountUsd).toBe(100);
		expect(nivel6.tranches[0]?.techServiceTotalUsd).toBe(5.7);
		expect(nivel6.tranches[0]?.factoringFeeUsd).toBe(4);
		expect(nivel6.tranches[0]?.expectedNetUsd).toBe(90.3);

		const nine = computeCasheaOrderBreakdown({
			orderDate: '2026-11-24',
			orderTotalUsd: 150,
			initialAmountUsd: 50,
			installmentsCount: 9,
			techServiceRatePct: 5,
			factoringRatePct: 4
		});
		expect(nine.tranches).toHaveLength(3);
		expect(nine.tranches.map((t) => t.grossAmountUsd)).toEqual([33.33, 33.33, 33.34]);
		expect(nine.tranches.map((t) => t.cycleOffsetWeeks)).toEqual([0, 6, 12]);
	});
});

describe('computeCasheaBatchTotals (batch-level SUMPRODUCT & settlement reconciliation)', () => {
	it('computes batch-level IVA, ISLR (-0.0001) and SUMPRODUCT factoring without per-tranche rounding drift', () => {
		// Two tranches of $33.35 @ 4% factoring:
		// Individual rounded factoring would be 1.33 + 1.33 = 2.66, whereas Excel SUMPRODUCT is ROUND(1.334 + 1.334, 2) = 2.67.
		// Plus one Tramo 1 with base $2.75 ($55 @ 5%) -> IVA 0.44, ISLR 0.05 -> Tech total 3.14.
		const batch = computeCasheaBatchTotals(
			[
				{
					trancheNumber: 1,
					grossAmountUsd: 33.35,
					techServiceBaseUsd: 2.75,
					snapshotFactoringRatePct: 4,
					snapshotIvaRatePct: 16,
					snapshotIslrRetentionRatePct: 2
				},
				{
					trancheNumber: 2,
					grossAmountUsd: 33.35,
					techServiceBaseUsd: 0,
					snapshotFactoringRatePct: 4,
					snapshotIvaRatePct: 16,
					snapshotIslrRetentionRatePct: 2
				}
			],
			{
				manualAdjustmentUsd: -10,
				actualReceivedUsd: 50.88
			}
		);

		expect(batch).toEqual({
			tranchesCount: 2,
			grossFinancedUsd: 66.7,
			techServiceBaseUsd: 2.75,
			techServiceIvaUsd: 0.44,
			techServiceIslrRetainedUsd: 0.05,
			techServiceTotalUsd: 3.14,
			factoringTotalUsd: 2.67,
			totalCommissionsUsd: 5.81,
			expectedNetUsd: 60.89,
			manualAdjustmentUsd: -10,
			adjustedExpectedNetUsd: 50.89,
			roundingAdjustmentUsd: -0.01,
			casheaCommissionsNetUsd: 5.82
		});
	});
});
