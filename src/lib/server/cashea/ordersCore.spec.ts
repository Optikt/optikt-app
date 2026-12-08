import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CasheaOrder, CasheaPlan, CasheaTranche } from '$lib/server/db/schema/cashea';
import { CasheaOrderStatus, CasheaTrancheStatus } from '$lib/shared/enums/casheaTypes';

const mocks = vi.hoisted(() => ({
	findCasheaPlanById: vi.fn(),
	findCurrentDefaultCasheaPlan: vi.fn(),
	seedDefaultCasheaPlans: vi.fn(),
	findCasheaOrderBySaleId: vi.fn(),
	lockCasheaOrderBySaleId: vi.fn(),
	insertCasheaOrderWithTranches: vi.fn(),
	replaceCasheaOrderAndTranches: vi.fn(),
	updateCasheaOrderMetadata: vi.fn(),
	deleteUnsettledCasheaOrder: vi.fn(),
	cancelPendingCasheaTranchesForOrder: vi.fn()
}));

vi.mock('$lib/server/db/queries/cashea/plans', () => ({
	findCasheaPlanById: mocks.findCasheaPlanById,
	findCurrentDefaultCasheaPlan: mocks.findCurrentDefaultCasheaPlan,
	seedDefaultCasheaPlans: mocks.seedDefaultCasheaPlans
}));

vi.mock('$lib/server/db/queries/cashea/orders', () => ({
	findCasheaOrderBySaleId: mocks.findCasheaOrderBySaleId,
	lockCasheaOrderBySaleId: mocks.lockCasheaOrderBySaleId,
	insertCasheaOrderWithTranches: mocks.insertCasheaOrderWithTranches,
	replaceCasheaOrderAndTranches: mocks.replaceCasheaOrderAndTranches,
	updateCasheaOrderMetadata: mocks.updateCasheaOrderMetadata,
	deleteUnsettledCasheaOrder: mocks.deleteUnsettledCasheaOrder,
	cancelPendingCasheaTranchesForOrder: mocks.cancelPendingCasheaTranchesForOrder
}));

import {
	CasheaOrderValidationError,
	cancelCasheaOrderOnSaleCancel,
	prepareCasheaOrderForCreate,
	syncCasheaOrderOnSaleUpdate
} from './ordersCore';

const fakeTx = {} as never;

function makePlan(overrides: Partial<CasheaPlan> = {}): CasheaPlan {
	return {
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
		updatedAt: '2026-12-01T00:00:00.000Z',
		...overrides
	};
}

function makeOrder(
	overrides: Partial<CasheaOrder> = {},
	tranches: Partial<CasheaTranche>[] = []
): CasheaOrder & { tranches: CasheaTranche[] } {
	const baseOrder: CasheaOrder = {
		id: '22222222-2222-4222-8222-222222222222',
		saleId: '33333333-3333-4333-8333-333333333333',
		planId: '11111111-1111-4111-8111-111111111111',
		casheaReference: null,
		snapshotPlanName: 'Campaña Histórica (4% + 2.4%)',
		snapshotTechServiceRatePct: 4,
		snapshotFactoringRatePct: 2.4,
		snapshotIvaRatePct: 16,
		snapshotIslrRetentionRatePct: 2,
		installmentsCount: 6,
		tranchesCount: 2,
		orderDate: '2026-11-25',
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
		createdAt: '2026-11-25T16:00:00.000Z',
		updatedAt: '2026-11-25T16:00:00.000Z',
		...overrides
	};
	const fullTranches: CasheaTranche[] = (
		tranches.length > 0 ? tranches : [{ trancheNumber: 1, status: CasheaTrancheStatus.PENDING }]
	).map((t, idx) => ({
		id: `44444444-4444-4444-8444-44444444444${idx}`,
		casheaOrderId: baseOrder.id,
		saleId: baseOrder.saleId,
		trancheNumber: idx + 1,
		installmentsCovered: 3,
		cycleOffsetWeeks: idx * 6,
		cycleStartDate: '2026-11-23',
		cycleEndDate: '2026-11-29',
		expectedPayoutDate: '2026-12-01',
		snapshotFactoringRatePct: 2.4,
		snapshotIvaRatePct: 16,
		snapshotIslrRetentionRatePct: 2,
		grossAmountUsd: 30,
		techServiceBaseUsd: idx === 0 ? 4 : 0,
		techServiceIvaUsd: idx === 0 ? 0.64 : 0,
		techServiceIslrRetainedUsd: idx === 0 ? 0.08 : 0,
		techServiceTotalUsd: idx === 0 ? 4.56 : 0,
		factoringFeeUsd: 0.72,
		expectedNetUsd: idx === 0 ? 24.72 : 29.28,
		status: CasheaTrancheStatus.PENDING,
		settlementId: null,
		settledAt: null,
		createdAt: '2026-11-25T16:00:00.000Z',
		updatedAt: '2026-11-25T16:00:00.000Z',
		...t
	}));
	return { ...baseOrder, tranches: fullTranches };
}

describe('ordersCore', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('rejects financed amount < $1.00, inactive plans, and disallowed installments on create', async () => {
		const plan = makePlan();
		mocks.findCasheaPlanById.mockResolvedValue(plan);

		await expect(
			prepareCasheaOrderForCreate(
				{
					orderDateOrTimestamp: '2026-12-07T16:00:00.000Z',
					orderTotalUsd: 50,
					config: { planId: plan.id, installmentsCount: 3, initialAmountUsd: 49.5 }
				},
				fakeTx
			)
		).rejects.toThrow(CasheaOrderValidationError);

		await expect(
			prepareCasheaOrderForCreate(
				{
					orderDateOrTimestamp: '2026-12-07T16:00:00.000Z',
					orderTotalUsd: 100,
					config: { planId: plan.id, installmentsCount: 9, initialAmountUsd: 40 }
				},
				fakeTx
			)
		).rejects.toThrow('no permite la modalidad de 9 cuotas');

		mocks.findCasheaPlanById.mockResolvedValue(makePlan({ isActive: false }));
		await expect(
			prepareCasheaOrderForCreate(
				{
					orderDateOrTimestamp: '2026-12-07T16:00:00.000Z',
					orderTotalUsd: 100,
					config: { planId: plan.id, installmentsCount: 3, initialAmountUsd: 40 }
				},
				fakeTx
			)
		).rejects.toThrow('está inactivo');
	});

	it('falls back to default active plan (seeding if absent) when config is omitted', async () => {
		const plan = makePlan();
		mocks.findCurrentDefaultCasheaPlan.mockResolvedValueOnce(null).mockResolvedValueOnce(plan);
		mocks.seedDefaultCasheaPlans.mockResolvedValue(undefined);

		const prepared = await prepareCasheaOrderForCreate(
			{ orderDateOrTimestamp: '2026-12-07T16:00:00.000Z', orderTotalUsd: 100 },
			fakeTx
		);
		expect(mocks.seedDefaultCasheaPlans).toHaveBeenCalledTimes(1);
		expect(prepared.financedAmountUsd).toBe(60);
		expect(prepared.orderValues.initialAmountUsd).toBe(40);
		expect(prepared.tranchesValues).toHaveLength(1);
	});

	it('deletes unsettled Cashea order when toggling isCashea true -> false', async () => {
		const existing = makeOrder();
		mocks.findCasheaOrderBySaleId.mockResolvedValue(existing);

		const res = await syncCasheaOrderOnSaleUpdate(
			{
				saleId: existing.saleId,
				previousIsCashea: true,
				nextIsCashea: false,
				previousCreatedAt: '2026-11-25T16:00:00.000Z',
				nextCreatedAt: '2026-11-25T16:00:00.000Z',
				previousTotalUsd: 100,
				nextTotalUsd: 100,
				paidAmountBcvUsd: 40,
				now: '2026-12-07T16:00:00.000Z'
			},
			fakeTx
		);

		expect(mocks.deleteUnsettledCasheaOrder).toHaveBeenCalledWith(existing.id, fakeTx);
		expect(res.casheaFinancedAmountUsd).toBe(0);
		expect(res.auditAction.kind).toBe('deleted');
	});

	it('preserves historical snapshot rates on update when planId does not change and blocks overpayment', async () => {
		const existing = makeOrder();
		mocks.findCasheaOrderBySaleId.mockResolvedValue(existing);
		mocks.replaceCasheaOrderAndTranches.mockImplementation(async (_id, orderUpdate, tranches) => ({
			...existing,
			...orderUpdate,
			tranches
		}));

		// Raising financed from $60 -> $70 when $40 already paid in store ($40 + $70 = $110 > $100) must fail
		await expect(
			syncCasheaOrderOnSaleUpdate(
				{
					saleId: existing.saleId,
					previousIsCashea: true,
					nextIsCashea: true,
					previousCreatedAt: '2026-11-25T16:00:00.000Z',
					nextCreatedAt: '2026-11-25T16:00:00.000Z',
					previousTotalUsd: 100,
					nextTotalUsd: 100,
					paidAmountBcvUsd: 40,
					config: { initialAmountUsd: 30 },
					now: '2026-12-07T16:00:00.000Z'
				},
				fakeTx
			)
		).rejects.toThrow('supera el total de la venta');

		// Adding +$15 item without changing planId preserves historical 4% + 2.4% snapshot rates
		// and keeps approved financedAmountUsd ($60) anchored (initial becomes $55)
		const ok = await syncCasheaOrderOnSaleUpdate(
			{
				saleId: existing.saleId,
				previousIsCashea: true,
				nextIsCashea: true,
				previousCreatedAt: '2026-11-25T16:00:00.000Z',
				nextCreatedAt: '2026-11-25T16:00:00.000Z',
				previousTotalUsd: 100,
				nextTotalUsd: 115,
				paidAmountBcvUsd: 40,
				now: '2026-12-07T16:00:00.000Z'
			},
			fakeTx
		);
		expect(ok.casheaFinancedAmountUsd).toBe(60);
		expect(mocks.replaceCasheaOrderAndTranches).toHaveBeenCalledWith(
			existing.id,
			expect.objectContaining({
				snapshotTechServiceRatePct: 4,
				snapshotFactoringRatePct: 2.4,
				initialAmountUsd: 55,
				financedAmountUsd: 60
			}),
			expect.any(Array),
			fakeTx
		);
	});

	it('blocks financial changes when >= 1 tranche is SETTLED but allows casheaReference edits', async () => {
		const existing = makeOrder({}, [
			{ trancheNumber: 1, status: CasheaTrancheStatus.SETTLED },
			{ trancheNumber: 2, status: CasheaTrancheStatus.PENDING }
		]);
		mocks.findCasheaOrderBySaleId.mockResolvedValue(existing);
		mocks.updateCasheaOrderMetadata.mockResolvedValue({ ...existing, casheaReference: 'CSH-NEW' });

		await expect(
			syncCasheaOrderOnSaleUpdate(
				{
					saleId: existing.saleId,
					previousIsCashea: true,
					nextIsCashea: false,
					previousCreatedAt: '2026-11-25T16:00:00.000Z',
					nextCreatedAt: '2026-11-25T16:00:00.000Z',
					previousTotalUsd: 100,
					nextTotalUsd: 100,
					paidAmountBcvUsd: 40,
					now: '2026-12-07T16:00:00.000Z'
				},
				fakeTx
			)
		).rejects.toThrow('tramo conciliado');

		await expect(
			syncCasheaOrderOnSaleUpdate(
				{
					saleId: existing.saleId,
					previousIsCashea: true,
					nextIsCashea: true,
					previousCreatedAt: '2026-11-25T16:00:00.000Z',
					nextCreatedAt: '2026-11-25T16:00:00.000Z',
					previousTotalUsd: 100,
					nextTotalUsd: 120,
					paidAmountBcvUsd: 40,
					now: '2026-12-07T16:00:00.000Z'
				},
				fakeTx
			)
		).rejects.toThrow('tramo conciliado');

		const refOnly = await syncCasheaOrderOnSaleUpdate(
			{
				saleId: existing.saleId,
				previousIsCashea: true,
				nextIsCashea: true,
				previousCreatedAt: '2026-11-25T16:00:00.000Z',
				nextCreatedAt: '2026-11-25T16:00:00.000Z',
				previousTotalUsd: 100,
				nextTotalUsd: 100,
				paidAmountBcvUsd: 40,
				config: { casheaReference: 'CSH-NEW' },
				now: '2026-12-07T16:00:00.000Z'
			},
			fakeTx
		);
		expect(refOnly.auditAction.kind).toBe('updated');
		expect(mocks.updateCasheaOrderMetadata).toHaveBeenCalledTimes(1);
	});

	it('preserves legacy Cashea sales without cashea_orders on unrelated edits', async () => {
		mocks.findCasheaOrderBySaleId.mockResolvedValue(null);

		const res = await syncCasheaOrderOnSaleUpdate(
			{
				saleId: '33333333-3333-4333-8333-333333333333',
				previousIsCashea: true,
				nextIsCashea: true,
				previousCreatedAt: '2026-09-02T16:00:00.000Z',
				nextCreatedAt: '2026-09-02T16:00:00.000Z',
				previousTotalUsd: 100,
				nextTotalUsd: 100,
				paidAmountBcvUsd: 100,
				now: '2026-12-07T16:00:00.000Z'
			},
			fakeTx
		);

		expect(res).toEqual({ casheaFinancedAmountUsd: 0, auditAction: { kind: 'none' } });
		expect(mocks.insertCasheaOrderWithTranches).not.toHaveBeenCalled();
	});

	it('cancels only pending tranches on sale cancellation', async () => {
		const existing = makeOrder();
		mocks.findCasheaOrderBySaleId.mockResolvedValue(existing);
		mocks.cancelPendingCasheaTranchesForOrder.mockResolvedValue({
			...existing,
			status: CasheaOrderStatus.CANCELLED
		});

		const cancelled = await cancelCasheaOrderOnSaleCancel(
			existing.saleId,
			{ cancelledById: 'u1', cancellationNotes: 'Cliente desistió', now: '2026-12-07T16:00:00Z' },
			fakeTx
		);
		expect(cancelled?.after.status).toBe(CasheaOrderStatus.CANCELLED);
	});
});
