import {
	findPaymentById,
	voidSalePayment,
	recalcSalePaidAmount
} from '$lib/server/db/queries/sales/payments';
import { findSaleById } from '$lib/server/db/queries/sales/reads';
import { updateSale as updateSaleQuery } from '$lib/server/db/queries/sales/writes';
import { db } from '$lib/server/db';
import { SaleStatus, canManageSaleByOwner } from '$lib/shared/enums';
import { SALE_PAID_EPSILON } from '$lib/shared/saleBalance';
import { auditService } from '$lib/server/audit';
import { eq } from 'drizzle-orm';
import { salePayments } from '$lib/server/db/schema';
import type { VoidPaymentInput } from '$lib/schemas/sales';
import type { ActionContext } from '$lib/server/actionContext';

/**
 * Void a payment and recalculate paid amount.
 * Re-opens sale to PENDING if it was COMPLETED and is now underpaid.
 */
export async function voidSalePaymentCore(data: VoidPaymentInput, ctx: ActionContext) {
	const sale = await findSaleById(data.saleId);
	if (!sale) {
		return { success: false as const, error: 'Venta no encontrada' };
	}

	if (!canManageSaleByOwner(ctx.role, ctx.userId, sale.sellerId)) {
		return { success: false as const, error: 'No tienes permisos para anular pagos de esta venta' };
	}

	const payment = await findPaymentById(data.id);
	if (!payment || payment.saleId !== data.saleId) {
		return { success: false as const, error: 'Pago no encontrado' };
	}

	// All writes in a single transaction: void + recalc + status revert
	const paidAmount = await db.transaction(async (tx) => {
		const voided = await voidSalePayment(
			data.id,
			{ voidedById: ctx.userId, voidReason: data.reason },
			tx
		);
		if (!voided) {
			throw new Error('No se pudo anular el pago');
		}

		const newPaidAmount = await recalcSalePaidAmount(data.saleId, tx);
		const remainingStoreDebt = sale.total - newPaidAmount - sale.casheaFinancedAmountUsd;

		// If sale was COMPLETED but now underpaid in store, revert to PENDING and clear completedAt.
		if (sale.status === SaleStatus.COMPLETED && remainingStoreDebt > SALE_PAID_EPSILON) {
			await updateSaleQuery(data.saleId, { status: SaleStatus.PENDING, completedAt: null }, tx);
		}
		// If sale was READY (fully paid) but now underpaid in store, reopen to IN_PROGRESS.
		else if (sale.status === SaleStatus.READY && remainingStoreDebt > SALE_PAID_EPSILON) {
			await updateSaleQuery(data.saleId, { status: SaleStatus.IN_PROGRESS }, tx);
		}

		return newPaidAmount;
	});

	// Audit logs (best-effort, after transaction succeeds)
	const [voidedPayment] = await db.select().from(salePayments).where(eq(salePayments.id, data.id));
	if (voidedPayment) {
		await auditService.logUpdate('sale_payment', data.id, payment, voidedPayment, ctx, {
			excludeFields: ['createdAt', 'updatedAt']
		});
	}
	const statusChangedByVoid =
		(sale.status === SaleStatus.COMPLETED || sale.status === SaleStatus.READY) &&
		sale.total - paidAmount - sale.casheaFinancedAmountUsd > SALE_PAID_EPSILON;
	if (statusChangedByVoid) {
		const updated = await findSaleById(data.saleId);
		if (updated) {
			await auditService.logUpdate('sale', data.saleId, sale, updated, ctx, {
				excludeFields: ['createdAt', 'updatedAt', 'deletedAt']
			});
		}
	}

	return { success: true as const, paidAmount };
}
