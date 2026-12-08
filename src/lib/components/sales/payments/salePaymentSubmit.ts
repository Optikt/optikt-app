import { toast } from 'svelte-sonner';
import { addPayment } from '$lib/remote/sales/payments.remote';
import { roundCurrency } from '../paymentFormCalculations';
import { formatPrice } from '$lib/utils/format';
import { getErrorMessage } from '$lib/utils/errors';
import type { PaymentMethod } from '$lib/shared/enums/paymentMethods';
import type { AddPaymentInput } from '$lib/schemas/sales';

export interface SalePaymentInput {
	saleId?: string;
	rail: PaymentMethod | null;
	paymentDate: string;
	resolvedNativeAmount: number;
	resolvedAmountUsd: number;
	needsSpecificRate: boolean;
	specificRateValue: number;
	activeBcvRate: number;
	rateType?: string;
	isCasheaSale: boolean;
	referenceToSubmit?: string;
	notes: string;
	remainingBcvUsd: number;
	pendingAfterPayment: number;
}

export interface SalePaymentCallbacks {
	setSubmitting: (value: boolean) => void;
	reset: () => void;
	partialReset: () => void;
	onPaymentAdded?: (paidAmount: number) => void;
}

/**
 * Construye el payload de pago en tienda.
 * Los abonos registrados en tienda (incluyendo la inicial de una venta Cashea)
 * siempre persisten `isCasheaPayment: false` (`docs/specs/cashea-architecture.md` §1.1).
 */
export function buildSalePaymentPayload(
	input: SalePaymentInput & { saleId: string; rail: PaymentMethod }
): AddPaymentInput {
	return {
		saleId: input.saleId,
		paymentMethod: input.rail,
		paymentDate: input.paymentDate,
		amount: roundCurrency(input.resolvedNativeAmount),
		usdBcvAmount: input.resolvedAmountUsd,
		exchangeRate: input.needsSpecificRate ? input.specificRateValue : undefined,
		bcvRate: input.activeBcvRate,
		rateType: input.rateType ?? undefined,
		isCasheaPayment: false,
		reference: input.referenceToSubmit,
		notes: input.notes.trim() || undefined
	};
}

export async function submitSalePayment(input: SalePaymentInput, callbacks: SalePaymentCallbacks) {
	if (!input.saleId || !input.rail) return;
	callbacks.setSubmitting(true);
	try {
		const result = await addPayment(
			buildSalePaymentPayload({ ...input, saleId: input.saleId, rail: input.rail })
		);

		if (!result.success) {
			toast.error(result.error ?? 'Error registrando pago');
			return;
		}

		const remainingAfterSave = Math.max(0, input.remainingBcvUsd - input.resolvedAmountUsd);
		toast.success(
			remainingAfterSave <= 0.01
				? 'Pago registrado. La venta quedó cubierta.'
				: `Pago registrado. Quedan ${formatPrice(remainingAfterSave)} pendientes.`
		);

		if (input.pendingAfterPayment <= 0.01) callbacks.reset();
		else callbacks.partialReset();
		callbacks.onPaymentAdded?.(result.paidAmount);
	} catch (error) {
		toast.error(getErrorMessage(error, 'Error registrando pago'));
	} finally {
		callbacks.setSubmitting(false);
	}
}
