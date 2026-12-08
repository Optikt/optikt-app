import { describe, expect, it } from 'vitest';
import type { CasheaOrder, CasheaPlan } from '$lib/server/db/schema/cashea';
import { CasheaOrderStatus } from '$lib/shared/enums/casheaTypes';
import {
	applyInitialPercentToDraft,
	applyPlanToCasheaDraft,
	createInitialCasheaSaleDraft,
	getCasheaSaleDraftErrors,
	hasCasheaDraftChanges,
	previewCasheaSaleDraft,
	syncCasheaDraftForTotal,
	toSaleCasheaConfigInput
} from './casheaSaleDraft';

const stdPlan: CasheaPlan = {
	id: '11111111-1111-4111-8111-111111111111',
	code: 'STANDARD_5_4',
	name: 'Estándar (5% + 4%)',
	description: null,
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

const nivel6Plan: CasheaPlan = {
	...stdPlan,
	id: '22222222-2222-4222-8222-222222222222',
	code: 'NIVEL_6',
	name: 'Nivel 6 / Sin Inicial',
	defaultInitialPct: 0,
	isDefault: false
};

const primeros6Plan: CasheaPlan = {
	...stdPlan,
	id: '33333333-3333-4333-8333-333333333333',
	code: 'PRIMEROS_6',
	name: 'Los Primeros 6',
	defaultInstallments: 6,
	defaultInitialPct: null,
	isDefault: false
};

const plans = [stdPlan, nivel6Plan, primeros6Plan];

const existingOrder: CasheaOrder = {
	id: '44444444-4444-4444-8444-444444444444',
	saleId: '55555555-5555-4555-8555-555555555555',
	planId: stdPlan.id,
	casheaReference: 'CSH-12',
	snapshotPlanName: stdPlan.name,
	snapshotTechServiceRatePct: 4,
	snapshotFactoringRatePct: 2.4,
	snapshotIvaRatePct: 16,
	snapshotIslrRetentionRatePct: 2,
	installmentsCount: 6,
	tranchesCount: 2,
	orderDate: '2026-12-07',
	orderTotalUsd: 100,
	initialAmountUsd: 40,
	financedAmountUsd: 60,
	techServiceBaseUsd: 4,
	techServiceIvaUsd: 0.64,
	techServiceIslrRetainedUsd: 0.08,
	techServiceTotalUsd: 4.56,
	totalFactoringFeeUsd: 1.44,
	totalExpectedNetUsd: 54,
	truncationRule: 'POST_2026_10_19',
	status: CasheaOrderStatus.OPEN,
	isHistoricalBackfill: false,
	notes: null,
	cancelledAt: null,
	cancelledById: null,
	cancellationNotes: null,
	createdAt: '2026-12-07T16:00:00.000Z',
	updatedAt: '2026-12-07T16:00:00.000Z'
};

describe('casheaSaleDraft', () => {
	it('picks default active plan and recalculates suggested initial on total changes while untouched', () => {
		let draft = createInitialCasheaSaleDraft(plans, 100);
		expect(draft.planId).toBe(stdPlan.id);
		expect(draft.installmentsCount).toBe(3);
		expect(draft.initialAmountUsd).toBe(40);
		expect(draft.financedAnchorUsd).toBeNull();

		draft = syncCasheaDraftForTotal(draft, plans, 200);
		expect(draft.initialAmountUsd).toBe(80);

		draft = applyPlanToCasheaDraft(draft, nivel6Plan, 200);
		expect(draft.initialAmountUsd).toBe(0);

		draft = applyPlanToCasheaDraft(draft, primeros6Plan, 200);
		expect(draft.installmentsCount).toBe(6);
		expect(draft.initialAmountUsd).toBe(80); // variable defaults to 40% suggestion

		draft = applyInitialPercentToDraft(draft, 50, 200);
		expect(draft.initialAmountUsd).toBe(100);
		expect(draft.initialTouched).toBe(true);
		// Touched initial stays fixed if total changes
		expect(syncCasheaDraftForTotal(draft, plans, 250).initialAmountUsd).toBe(100);
	});

	it('anchors approved financedAmountUsd in edit mode when items change totalUsd', () => {
		const editDraft = createInitialCasheaSaleDraft(plans, 100, existingOrder);
		expect(editDraft.financedAnchorUsd).toBe(60);
		expect(hasCasheaDraftChanges(existingOrder, true, editDraft, 100, '2026-12-07')).toBe(false);

		// Adding a +$15 treatment raises total to $115 -> financed stays $60, initial becomes $55
		const afterAdd = syncCasheaDraftForTotal(editDraft, plans, 115);
		expect(afterAdd.initialAmountUsd).toBe(55);
		expect(getCasheaSaleDraftErrors(afterAdd, plans, 115, { existing: existingOrder })).toEqual([]);

		// Reducing total to $50 (< anchored $60) surfaces a clear error instead of silent change
		const afterDrop = syncCasheaDraftForTotal(editDraft, plans, 50);
		const errs = getCasheaSaleDraftErrors(afterDrop, plans, 50, { existing: existingOrder });
		expect(errs[0]).toContain('es menor que lo financiado por Cashea');

		// Preserves snapshot rates (4% + 2.4%) in preview when planId unchanged
		const preview = previewCasheaSaleDraft(editDraft, plans, 100, '2026-12-07', existingOrder);
		expect(preview?.techServiceBaseUsd).toBe(4);
		expect(preview?.totalFactoringFeeUsd).toBe(1.44);
	});

	it('validates minimum $1 financed and store overpayment guard', () => {
		const draft = createInitialCasheaSaleDraft(plans, 100);
		draft.initialAmountUsd = 99.5;
		expect(getCasheaSaleDraftErrors(draft, plans, 100)).toContain(
			'El monto financiado por Cashea debe ser al menos $1,00'
		);

		draft.initialAmountUsd = 30; // financed = $70; if $40 already paid -> $40 + $70 = $110 > $100
		expect(getCasheaSaleDraftErrors(draft, plans, 100, { paidAmountBcvUsd: 40 })[0]).toContain(
			'supera el total'
		);

		expect(toSaleCasheaConfigInput(draft)).toEqual({
			planId: stdPlan.id,
			installmentsCount: 3,
			initialAmountUsd: 30,
			casheaReference: ''
		});

		// Empty / incomplete date string never throws inside Svelte $derived
		expect(previewCasheaSaleDraft(draft, plans, 100, '')).toBeNull();
		expect(
			hasCasheaDraftChanges(
				existingOrder,
				true,
				createInitialCasheaSaleDraft(plans, 100, existingOrder),
				100,
				''
			)
		).toBe(false);
	});
});
