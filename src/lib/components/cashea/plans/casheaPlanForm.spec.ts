import { describe, expect, it } from 'vitest';
import {
	buildCasheaPlanPayload,
	createEmptyCasheaPlanDraft,
	draftFromCasheaPlan,
	getCasheaPlanMissingItems,
	hasCasheaPlanChanges,
	isBlankNumeric,
	parsePct,
	simulateSampleOrder,
	suggestPlanCodeFromName
} from './casheaPlanForm';

describe('casheaPlanForm helpers', () => {
	it('generates clean uppercase ASCII codes from Spanish names', () => {
		expect(suggestPlanCodeFromName('Estándar (5% + 4%)')).toBe('ESTANDAR_5_4');
		expect(suggestPlanCodeFromName('Club de los 6 / Promo Sep')).toBe('CLUB_DE_LOS_6_PROMO_SEP');
	});

	it('handles Svelte 5 <input type="number"> number and null bindings without string .trim() crashes', () => {
		expect(isBlankNumeric(null)).toBe(true);
		expect(isBlankNumeric('')).toBe(true);
		expect(isBlankNumeric(0)).toBe(false);
		expect(parsePct(0)).toBe(0);
		expect(parsePct(5.5)).toBe(5.5);
		expect(parsePct(null)).toBeNull();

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

		const zeroDraft = draftFromCasheaPlan(basePlan);
		expect(zeroDraft.defaultInitialPct).toBe(0);
		expect(getCasheaPlanMissingItems(zeroDraft)).toEqual([]);
		expect(simulateSampleOrder(zeroDraft).initialAmountUsd).toBe(0);

		const nullDraft = draftFromCasheaPlan({ ...basePlan, defaultInitialPct: null });
		expect(nullDraft.defaultInitialPct).toBeNull();
		expect(getCasheaPlanMissingItems(nullDraft)).toEqual([]);

		// Simulating clearing a required percentage field in the browser (`bind:value` writes `null`)
		nullDraft.techServiceRatePct = null;
		expect(getCasheaPlanMissingItems(nullDraft)).toContain('% Servicio tecnológico (0–100)');
	});

	it('rejects defaultInitialPct >= 100 and simulates $100 order accurately', () => {
		const draft = createEmptyCasheaPlanDraft();
		expect(getCasheaPlanMissingItems(draft)).toEqual([
			'Nombre del plan (mín. 2 caracteres)',
			'Código válido (2–50 caracteres: A-Z, 0-9, _)'
		]);

		draft.name = 'Estándar';
		draft.code = 'STANDARD_5_4';
		expect(getCasheaPlanMissingItems(draft)).toEqual([]);

		draft.defaultInitialPct = 100;
		expect(getCasheaPlanMissingItems(draft)).toContain(
			'% Inicial sugerida menor a 100% (o dejar vacío)'
		);

		draft.defaultInitialPct = 40;
		const preview = simulateSampleOrder(draft);
		expect(preview.initialAmountUsd).toBe(40);
		expect(preview.financedAmountUsd).toBe(60);
		expect(preview.techServiceTotalUsd).toBe(5.7);
		expect(preview.totalFactoringFeeUsd).toBe(2.4);
		expect(preview.totalExpectedNetUsd).toBe(51.9);
	});

	it('detects dirty state accurately when editing an existing plan', () => {
		const plan = {
			id: 'p1',
			code: 'STANDARD_5_4',
			name: 'Estándar (5% + 4%)',
			description: 'Plan presencial',
			techServiceRatePct: 5,
			factoringRatePct: 4,
			ivaRatePct: 16,
			islrRetentionRatePct: 2,
			allowedInstallments: [3, 6],
			defaultInstallments: 3,
			defaultInitialPct: 40,
			isDefault: true,
			isActive: true,
			sortOrder: 10,
			createdAt: '2026-12-01T00:00:00.000Z',
			updatedAt: '2026-12-01T00:00:00.000Z'
		};

		const draft = draftFromCasheaPlan(plan);
		expect(hasCasheaPlanChanges(plan, draft)).toBe(false);

		// Pure surrounding whitespace does not count as a change
		draft.name = '  Estándar (5% + 4%)  ';
		draft.code = ' standard_5_4 ';
		expect(hasCasheaPlanChanges(plan, draft)).toBe(false);

		// Real field edits are detected
		draft.factoringRatePct = 3.5;
		expect(hasCasheaPlanChanges(plan, draft)).toBe(true);
		expect(buildCasheaPlanPayload(draft).factoringRatePct).toBe(3.5);

		draft.factoringRatePct = 4;
		draft.defaultInitialPct = null;
		expect(hasCasheaPlanChanges(plan, draft)).toBe(true);

		draft.defaultInitialPct = 40;
		draft.allowedInstallments = [3, 6, 9];
		expect(hasCasheaPlanChanges(plan, draft)).toBe(true);
	});
});
