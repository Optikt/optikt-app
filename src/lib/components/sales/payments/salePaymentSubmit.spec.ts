import { describe, expect, it } from 'vitest';
import { PaymentMethod } from '$lib/shared/enums/paymentMethods';
import { buildSalePaymentPayload, type SalePaymentInput } from './salePaymentSubmit';

function baseInput(
	overrides: Partial<SalePaymentInput & { saleId: string; rail: PaymentMethod }> = {}
): SalePaymentInput & { saleId: string; rail: PaymentMethod } {
	return {
		saleId: '11111111-1111-4111-8111-111111111111',
		rail: PaymentMethod.PAGO_MOVIL_BS,
		paymentDate: '2026-12-07',
		resolvedNativeAmount: 1600,
		resolvedAmountUsd: 40,
		needsSpecificRate: false,
		specificRateValue: 0,
		activeBcvRate: 40,
		isCasheaSale: true,
		referenceToSubmit: '123456',
		notes: '  Inicial Cashea  ',
		remainingBcvUsd: 40,
		pendingAfterPayment: 0,
		...overrides
	};
}

describe('buildSalePaymentPayload', () => {
	it('always sets isCasheaPayment to false for store down payments on Cashea sales', () => {
		const payload = buildSalePaymentPayload(baseInput({ isCasheaSale: true }));
		expect(payload).toMatchObject({
			saleId: '11111111-1111-4111-8111-111111111111',
			paymentMethod: PaymentMethod.PAGO_MOVIL_BS,
			amount: 1600,
			usdBcvAmount: 40,
			isCasheaPayment: false,
			notes: 'Inicial Cashea'
		});
	});

	it('keeps isCasheaPayment false on non-Cashea sales too', () => {
		const payload = buildSalePaymentPayload(baseInput({ isCasheaSale: false, notes: '   ' }));
		expect(payload.isCasheaPayment).toBe(false);
		expect(payload.notes).toBeUndefined();
	});
});
