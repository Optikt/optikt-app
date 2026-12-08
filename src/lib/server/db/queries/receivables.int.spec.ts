import { beforeEach, describe, expect, it } from 'vitest';
import { getReceivables } from './receivables';
import { getDashboardStats } from './dashboard';
import { resetDb } from '$lib/testing/integration/db';
import { createSale } from '$lib/testing/integration/factories';
import { SaleStatus } from '$lib/shared/enums';

describe('getReceivables + dashboard pendingPayments (Cashea)', () => {
	beforeEach(async () => {
		await resetDb();
	});

	it('excludes Cashea sales whose store initial is already paid and subtracts financed amount', async () => {
		// $100 Cashea, $40 initial paid + $60 financed -> customer owes $0
		await createSale({
			total: 100,
			paidAmountBcvUsd: 40,
			isCashea: true,
			casheaFinancedAmountUsd: 60,
			status: SaleStatus.PENDING
		});
		// $100 Cashea, $15 initial paid + $60 financed -> customer owes $25
		const partialCashea = await createSale({
			total: 100,
			paidAmountBcvUsd: 15,
			isCashea: true,
			casheaFinancedAmountUsd: 60,
			status: SaleStatus.IN_PROGRESS
		});
		// Regular sale $80 unpaid -> customer owes $80
		const regular = await createSale({
			total: 80,
			paidAmountBcvUsd: 0,
			isCashea: false,
			casheaFinancedAmountUsd: 0,
			status: SaleStatus.READY
		});

		const { rows, summary } = await getReceivables();
		expect(rows.map((r) => r.saleId)).toEqual([regular.id, partialCashea.id]);
		expect(rows[1].casheaFinancedAmountUsd).toBe(60);
		expect(rows[1].balance).toBeCloseTo(25, 6);
		expect(summary.totalCount).toBe(2);
		expect(summary.totalBalance).toBeCloseTo(105, 6);

		const dash = await getDashboardStats();
		expect(dash.pendingPayments.count).toBe(2);
		expect(dash.pendingPayments.amount).toBeCloseTo(105, 6);
	});
});
