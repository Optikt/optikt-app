import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { casheaTranches } from '$lib/server/db/schema/cashea';
import { sales } from '$lib/server/db/schema/sales';
import { resetDb } from '$lib/testing/integration/db';
import {
	createCustomer,
	createInventoryLot,
	createMaterial,
	createProduct,
	createSupplier,
	createUser
} from '$lib/testing/integration/factories';
import { seedDefaultCasheaPlans, findCasheaPlanByCode } from '$lib/server/db/queries/cashea/plans';
import { findCasheaOrderBySaleId } from '$lib/server/db/queries/cashea/orders';
import { findSaleById } from '$lib/server/db/queries/sales/reads';
import { createSaleCore } from '$lib/server/sales/createSale';
import { updateSaleCore } from '$lib/server/sales/updateSale';
import { cancelSaleCore } from '$lib/server/sales/cancelSale';
import { addSalePaymentCore } from '$lib/server/sales/addSalePayment';
import { voidSalePaymentCore } from '$lib/server/sales/voidSalePayment';
import { DiscountType, PaymentMethod, RefundStatus, SaleStatus, UserRole } from '$lib/shared/enums';
import { SaleItemType } from '$lib/shared/enums/lensTypes';
import { CasheaOrderStatus, CasheaTrancheStatus } from '$lib/shared/enums/casheaTypes';
import type { ActionContext } from '$lib/server/actionContext';

function ctx(userId: string): ActionContext {
	return { userId, role: UserRole.ADMIN, ipAddress: '127.0.0.1', userAgent: null };
}

async function seedStockProduct(stock = 5, currentSalePrice = 100) {
	const supplier = await createSupplier();
	const material = await createMaterial();
	const product = await createProduct({
		supplierId: supplier.id,
		materialId: material.id,
		currentSalePrice,
		stock
	});
	await createInventoryLot({
		productId: product.id,
		quantityInitial: stock,
		quantityAvailable: stock
	});
	return product;
}

describe('Cashea order lifecycle integration (create / update / cancel / voidPayment)', () => {
	beforeEach(async () => {
		await resetDb();
		await seedDefaultCasheaPlans();
	});

	it('handles create -> toggle Cashea off -> toggle back on without UNIQUE(sale_id) collision', async () => {
		const seller = await createUser({ role: UserRole.ADMIN });
		const customer = await createCustomer();
		const product = await seedStockProduct(5, 100);
		const stdPlan = (await findCasheaPlanByCode('STANDARD_5_4'))!;

		const created = await createSaleCore(
			{
				customerId: customer.id,
				saleDate: '2026-12-07',
				discount: 0,
				discountType: DiscountType.FIXED,
				snapshotTaxRate: 16,
				isCashea: true,
				cashea: {
					planId: stdPlan.id,
					installmentsCount: 6,
					initialAmountUsd: 40,
					casheaReference: 'CSH-001'
				},
				items: [
					{
						itemType: SaleItemType.PRODUCT,
						productId: product.id,
						quantity: 1,
						unitPrice: 100,
						discount: 0,
						discountType: DiscountType.FIXED
					}
				]
			},
			ctx(seller.id)
		);
		expect(created.success).toBe(true);
		if (!created.success) throw new Error(created.error);
		expect(created.sale.casheaFinancedAmountUsd).toBe(60);

		const order1 = await findCasheaOrderBySaleId(created.sale.id);
		expect(order1?.tranches).toHaveLength(2);
		expect(order1?.financedAmountUsd).toBe(60);

		// Turn Cashea OFF (deletes unsettled cashea_orders row)
		const off = await updateSaleCore(
			{ id: created.sale.id, reason: 'Cambió a contado', isCashea: false },
			ctx(seller.id)
		);
		expect(off.success).toBe(true);
		expect((await findSaleById(created.sale.id))?.casheaFinancedAmountUsd).toBe(0);
		expect(await findCasheaOrderBySaleId(created.sale.id)).toBeNull();

		// Turn Cashea back ON (must succeed with no 23505)
		const backOn = await updateSaleCore(
			{
				id: created.sale.id,
				reason: 'Reactiva Cashea',
				isCashea: true,
				cashea: { planId: stdPlan.id, installmentsCount: 3, initialAmountUsd: 40 }
			},
			ctx(seller.id)
		);
		expect(backOn.success).toBe(true);
		expect((await findSaleById(created.sale.id))?.casheaFinancedAmountUsd).toBe(60);
		expect((await findCasheaOrderBySaleId(created.sale.id))?.tranches).toHaveLength(1);
	});

	it('protects SETTLED tranches on update and cancels only PENDING tranches on sale cancel', async () => {
		const seller = await createUser({ role: UserRole.ADMIN });
		const customer = await createCustomer();
		const product = await seedStockProduct(5, 100);
		const stdPlan = (await findCasheaPlanByCode('STANDARD_5_4'))!;

		const created = await createSaleCore(
			{
				customerId: customer.id,
				saleDate: '2026-12-07',
				discount: 0,
				discountType: DiscountType.FIXED,
				snapshotTaxRate: 16,
				isCashea: true,
				cashea: { planId: stdPlan.id, installmentsCount: 6, initialAmountUsd: 40 },
				items: [
					{
						itemType: SaleItemType.PRODUCT,
						productId: product.id,
						quantity: 1,
						unitPrice: 100,
						discount: 0,
						discountType: DiscountType.FIXED
					}
				]
			},
			ctx(seller.id)
		);
		if (!created.success) throw new Error(created.error);
		const order = (await findCasheaOrderBySaleId(created.sale.id))!;

		// Simulate Tranche 1 settled in a closed weekly batch
		await db
			.update(casheaTranches)
			.set({ status: CasheaTrancheStatus.SETTLED })
			.where(eq(casheaTranches.id, order.tranches[0].id));

		// Attempting to turn off Cashea must fail
		const badEdit = await updateSaleCore(
			{ id: created.sale.id, reason: 'Intentar quitar', isCashea: false },
			ctx(seller.id)
		);
		expect(badEdit.success).toBe(false);

		// Cancel sale: Tranche 1 stays SETTLED, Tranche 2 becomes CANCELLED, sales.casheaFinancedAmountUsd = 0
		const cancelled = await cancelSaleCore(
			{ id: created.sale.id, reason: 'Devolución', refundStatus: RefundStatus.NO_PAYMENT },
			ctx(seller.id)
		);
		expect(cancelled.success).toBe(true);
		const afterOrder = (await findCasheaOrderBySaleId(created.sale.id))!;
		expect(afterOrder.status).toBe(CasheaOrderStatus.CANCELLED);
		expect(afterOrder.tranches[0].status).toBe(CasheaTrancheStatus.SETTLED);
		expect(afterOrder.tranches[1].status).toBe(CasheaTrancheStatus.CANCELLED);
		expect((await findSaleById(created.sale.id))?.casheaFinancedAmountUsd).toBe(0);
	});

	it('reopens COMPLETED Cashea sale only when voiding a payment leaves store initial unpaid', async () => {
		const seller = await createUser({ role: UserRole.ADMIN });
		const customer = await createCustomer();
		const product = await seedStockProduct(5, 100);
		const stdPlan = (await findCasheaPlanByCode('STANDARD_5_4'))!;

		const created = await createSaleCore(
			{
				customerId: customer.id,
				saleDate: '2026-12-07',
				discount: 0,
				discountType: DiscountType.FIXED,
				snapshotTaxRate: 16,
				isCashea: true,
				cashea: { planId: stdPlan.id, installmentsCount: 3, initialAmountUsd: 40 },
				items: [
					{
						itemType: SaleItemType.PRODUCT,
						productId: product.id,
						quantity: 1,
						unitPrice: 100,
						discount: 0,
						discountType: DiscountType.FIXED
					}
				]
			},
			ctx(seller.id)
		);
		if (!created.success) throw new Error(created.error);

		const pay1 = await addSalePaymentCore(
			{
				saleId: created.sale.id,
				paymentMethod: PaymentMethod.EFECTIVO_BS,
				paymentDate: '2026-12-07',
				amount: 1600,
				usdBcvAmount: 40,
				bcvRate: 40
			},
			ctx(seller.id)
		);
		if (!pay1.success) throw new Error(pay1.error);

		// Mark sale COMPLETED
		await db
			.update(sales)
			.set({ status: SaleStatus.COMPLETED, completedAt: '2026-12-07T16:00:00.000Z' })
			.where(eq(sales.id, created.sale.id));

		// Void the $40 initial -> remainingStoreDebt = 100 - 0 - 60 = $40 > 0.01 -> reverts to PENDING
		const voided = await voidSalePaymentCore(
			{ id: pay1.payment.id, saleId: created.sale.id, reason: 'Error de monto' },
			ctx(seller.id)
		);
		expect(voided.success).toBe(true);
		const afterSale = await findSaleById(created.sale.id);
		expect(afterSale?.status).toBe(SaleStatus.PENDING);
		expect(afterSale?.completedAt).toBeNull();
	});
});
