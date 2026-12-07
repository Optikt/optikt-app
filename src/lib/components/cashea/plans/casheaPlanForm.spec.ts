import { describe, expect, it } from 'vitest';
import {
	createEmptyCasheaPlanDraft,
	draftFromCasheaPlan,
	getCasheaPlanMissingItems,
	simulateSampleOrder,
	suggestPlanCodeFromName
} from './casheaPlanForm';

describe('casheaPlanForm helpers', () => {
	it('generates clean uppercase ASCII codes from Spanish names', () => {
		expect(suggestPlanCodeFromName('Estándar (5% + 4%)')).toBe('ESTANDAR_5_4');
		expect(suggestPlanCodeFromName('Club de los 6 / Promo Sep')).toBe('CLUB_DE_LOS_6_PROMO_SEP');
	});

	it('preserves defaultInitialPct = 0 as "0" and null as "" when hydrating draft', () => {
		const basePlan = {
			id: 'p1',
			code: 'NIVEL_6',
			name: 'Nivel 6',
			description: null,
			techServiceRatePct: 5,
			factoringRatePct: 4,
			ivaRatePct: 16,
			islrRetentionRatePct: 2,
			allowedInstallments: [3, 6],
			defaultInstallments: 3,
			defaultInitialPct: 0,
			isDefault: false,
			isActive: true,
			sortOrder: 20,
			createdAt: '2026-12-01T00:00:00.000Z',
			updatedAt: '2026-12-01T00:00:00.000Z'
		};

		expect(draftFromCasheaPlan(basePlan).defaultInitialPct).toBe('0');
		expect(draftFromCasheaPlan({ ...basePlan, defaultInitialPct: null }).defaultInitialPct).toBe(
			''
		);
	});

	it('validates missing/invalid draft fields and simulates $100 order accurately', () => {
		const draft = createEmptyCasheaPlanDraft();
		expect(getCasheaPlanMissingItems(draft)).toEqual([
			'Nombre del plan (mín. 2 caracteres)',
			'Código válido (2–50 caracteres: A-Z, 0-9, _)'
		]);

		draft.name = 'Estándar';
		draft.code = 'STANDARD_5_4';
		expect(getCasheaPlanMissingItems(draft)).toEqual([]);

		const preview = simulateSampleOrder(draft);
		expect(preview.initialAmountUsd).toBe(40);
		expect(preview.financedAmountUsd).toBe(60);
		expect(preview.techServiceTotalUsd).toBe(5.7);
		expect(preview.totalFactoringFeeUsd).toBe(2.4);
		expect(preview.totalExpectedNetUsd).toBe(51.9);
	});
});
