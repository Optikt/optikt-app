import { findSaleById } from '$lib/server/db/queries/sales/reads';
import { lockSaleForGroups } from '$lib/server/db/queries/sales/itemGroups';
import { db } from '$lib/server/db';
import { SaleStatus } from '$lib/shared/enums/salesTypes';
import { isBsPaymentMethod, type PaymentMethod } from '$lib/shared/enums/paymentMethods';
import { SALE_PAID_EPSILON, saleBalance } from '$lib/shared/saleBalance';
import { auditService } from '$lib/server/audit/auditService';
import { composeBusinessTimestamp } from '$lib/dates';
import { formatPrice } from '$lib/utils/format';
import { submitSalePayment } from '$lib/server/payments/salePayments';
import type { AddPaymentInput } from '$lib/schemas/sales';
import type { ActionContext } from '$lib/server/actionContext';

class SalePaymentGuardError extends Error {}

export async function addSalePaymentCore(data: AddPaymentInput, ctx: ActionContext) {
	const sale = await findSaleById(data.saleId);
	if (!sale) {
		return { success: false as const, error: 'Venta no encontrada' };
	}
	if (sale.status === SaleStatus.CANCELLED) {
		return { success: false as const, error: 'No se pueden agregar pagos a una venta cancelada' };
	}

	// Use the user-entered USD BCV amount directly (avoids floating-point drift from back-calculation)
	const method = data.paymentMethod as PaymentMethod;
	const amountBcvUsd = data.usdBcvAmount;

	if (!isBsPaymentMethod(method) && !data.exchangeRate) {
		return { success: false as const, error: 'Tasa de cambio requerida para este método' };
	}

	// All writes in a single transaction: row lock + guard + payment + recalc
	let result: Awaited<ReturnType<typeof submitSalePayment>>;
	try {
		result = await db.transaction(async (tx) => {
			await lockSaleForGroups(data.saleId, tx);
			const freshSale = await findSaleById(data.saleId, {}, tx);
			if (!freshSale) throw new SalePaymentGuardError('Venta no encontrada');
			if (freshSale.status === SaleStatus.CANCELLED) {
				throw new SalePaymentGuardError('No se pueden agregar pagos a una venta cancelada');
			}

			// In Cashea sales, store payments only collect the customer's down payment (initial);
			// exceeding `saleBalance(freshSale)` would double-collect the portion financed by Cashea.
			if (freshSale.casheaFinancedAmountUsd > 0) {
				const storeRemaining = saleBalance(freshSale);
				if (amountBcvUsd > storeRemaining + SALE_PAID_EPSILON) {
					throw new SalePaymentGuardError(
						`El pago supera la inicial pendiente en tienda (${formatPrice(storeRemaining)}). El resto lo paga Cashea.`
					);
				}
			}

			return submitSalePayment(
				{
					saleId: data.saleId,
					paymentMethod: data.paymentMethod,
					amount: data.amount,
					exchangeRate: data.exchangeRate ?? null,
					rateType: data.rateType ?? null,
					// Store payments are always direct store collections (never Cashea payouts)
					isCasheaPayment: false,
					bcvRate: data.bcvRate,
					paymentDate: composeBusinessTimestamp(data.paymentDate),
					usdBcvAmount: amountBcvUsd,
					reference: data.reference ?? null,
					notes: data.notes ?? null,
					createdById: ctx.userId
				},
				tx
			);
		});
	} catch (error) {
		if (error instanceof SalePaymentGuardError) {
			return { success: false as const, error: error.message };
		}
		throw error;
	}

	const { payment, paidAmount } = result;

	// Audit logs (best-effort, after transaction succeeds)
	await auditService.logCreate('sale_payment', payment, ctx, {
		excludeFields: ['createdAt', 'updatedAt']
	});

	return { success: true as const, payment, paidAmount };
}
