import { describe, expect, it } from 'vitest';
import { buildReceiptViewModel, type ReceiptCasheaOrderInfo } from './receiptData';
import type { SaleItemWithDetails, SaleWithRelations } from '$lib/server/db/queries/sales/types';
import type { SalePayment } from '$lib/server/db/schema';
import { DiscountType, PaymentMethod, SaleStatus } from '$lib/shared/enums';
import { SaleItemType } from '$lib/shared/enums/lensTypes';

function makeSale(overrides: Partial<SaleWithRelations> = {}): SaleWithRelations {
	return {
		id: 'sale-1',
		orderNumber: 42,
		customerId: 'cust-1',
		sellerId: 'seller-1',
		saleDate: '2026-12-07T16:00:00.000Z',
		status: SaleStatus.PENDING,
		subtotal: 100,
		discount: 0,
		discountType: DiscountType.FIXED,
		total: 100,
		paidAmountBcvUsd: 0,
		casheaFinancedAmountUsd: 0,
		isCashea: false,
		snapshotTaxRate: 0,
		snapshotBcvRate: 50,
		notes: null,
		completedAt: null,
		cancelledAt: null,
		cancelledById: null,
		cancellationReason: null,
		refundStatus: null,
		primaryLensItemId: null,
		createdAt: '2026-12-07T16:00:00.000Z',
		updatedAt: '2026-12-07T16:00:00.000Z',
		deletedAt: null,
		customer: {
			id: 'cust-1',
			firstName: 'Ana',
			lastName: 'Pérez',
			idNumber: 'V-12345678',
			primaryPhone: '0414-1234567',
			email: null,
			address: null,
			secondaryPhone: null,
			birthDate: null,
			gender: null,
			notes: null,
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-01T00:00:00.000Z',
			deletedAt: null
		},
		seller: {
			id: 'seller-1',
			fullName: 'Carlos Vendedor',
			username: 'carlos'
		},
		...overrides
	} as unknown as SaleWithRelations;
}

function makeItem(): SaleItemWithDetails {
	return {
		id: 'item-1',
		saleId: 'sale-1',
		itemType: SaleItemType.PRODUCT,
		quantity: 1,
		unitPrice: 100,
		discount: 0,
		discountType: DiscountType.FIXED,
		snapshotName: 'Montura Ray-Ban',
		snapshotSku: 'RB-01',
		snapshotBrand: 'Ray-Ban',
		snapshotIsTaxable: false,
		parentSaleItemId: null
	} as unknown as SaleItemWithDetails;
}

function makePayment(amountBcvUsd: number): SalePayment {
	return {
		id: 'pay-1',
		saleId: 'sale-1',
		paymentMethod: PaymentMethod.EFECTIVO_USD,
		amount: amountBcvUsd,
		exchangeRate: 1,
		bcvRate: 50,
		amountBcvUsd,
		paymentDate: '2026-12-07T16:00:00.000Z',
		reference: '123456',
		notes: null,
		isCasheaPayment: false,
		createdById: 'seller-1',
		voidedAt: null,
		voidedById: null,
		voidReason: null,
		createdAt: '2026-12-07T16:00:00.000Z',
		updatedAt: '2026-12-07T16:00:00.000Z'
	} as unknown as SalePayment;
}

function makeCasheaOrder(overrides: Partial<ReceiptCasheaOrderInfo> = {}): ReceiptCasheaOrderInfo {
	return {
		installmentsCount: 6,
		casheaReference: 'CSH-9981',
		...overrides
	};
}

describe('buildReceiptViewModel — Cashea', () => {
	it('muestra saldo $0 y oculta pendiente cuando la inicial está completamente cobrada', () => {
		const vm = buildReceiptViewModel(
			makeSale({ isCashea: true, casheaFinancedAmountUsd: 60, paidAmountBcvUsd: 40 }),
			[makeItem()],
			[makePayment(40)],
			{ businessName: 'Optikt' },
			makeCasheaOrder({ installmentsCount: 6, casheaReference: 'CSH-9981' })
		);

		expect(vm.remainingAmount).toBe(0);
		expect(vm.showRemainingAmount).toBe(false);
		expect(vm.casheaFinancedAmountUsd).toBe(60);
		expect(vm.casheaInstallmentsCount).toBe(6);
		expect(vm.casheaReference).toBe('CSH-9981');
	});

	it('muestra saldo pendiente de la inicial ($30) cuando el cliente abonó $10 de $40', () => {
		const vm = buildReceiptViewModel(
			makeSale({ isCashea: true, casheaFinancedAmountUsd: 60, paidAmountBcvUsd: 10 }),
			[makeItem()],
			[makePayment(10)],
			{ businessName: 'Optikt' },
			makeCasheaOrder({ installmentsCount: 6 })
		);

		expect(vm.remainingAmount).toBe(30);
		expect(vm.showRemainingAmount).toBe(true);
		expect(vm.casheaFinancedAmountUsd).toBe(60);
	});

	it('soporta Nivel 6 (0% inicial, 0 pagos en tienda) sin mostrar monto pendiente', () => {
		const vm = buildReceiptViewModel(
			makeSale({ isCashea: true, casheaFinancedAmountUsd: 100, paidAmountBcvUsd: 0 }),
			[makeItem()],
			[],
			{ businessName: 'Optikt' },
			makeCasheaOrder({
				installmentsCount: 3,
				casheaReference: null
			})
		);

		expect(vm.remainingAmount).toBe(0);
		expect(vm.showRemainingAmount).toBe(false);
		expect(vm.casheaFinancedAmountUsd).toBe(100);
		expect(vm.casheaInstallmentsCount).toBe(3);
		expect(vm.casheaReference).toBeNull();
	});

	it('muestra pendiente incluso sin pagos en tienda si la inicial > 0 aún no se cobra', () => {
		const vm = buildReceiptViewModel(
			makeSale({ isCashea: true, casheaFinancedAmountUsd: 60, paidAmountBcvUsd: 0 }),
			[makeItem()],
			[],
			{ businessName: 'Optikt' },
			makeCasheaOrder({ installmentsCount: 6 })
		);

		expect(vm.remainingAmount).toBe(40);
		expect(vm.showRemainingAmount).toBe(true);
	});

	it('contabiliza la línea de Cashea en halfLetterOverflowRisk (+1 pago)', () => {
		const fivePayments = Array.from({ length: 5 }, (_, idx) => ({
			...makePayment(8),
			id: `pay-${idx}`
		}));
		const nonCashea = buildReceiptViewModel(
			makeSale({ isCashea: false, casheaFinancedAmountUsd: 0, paidAmountBcvUsd: 40 }),
			[makeItem()],
			fivePayments,
			{ businessName: 'Optikt' }
		);
		const withCashea = buildReceiptViewModel(
			makeSale({ isCashea: true, casheaFinancedAmountUsd: 60, paidAmountBcvUsd: 40 }),
			[makeItem()],
			fivePayments,
			{ businessName: 'Optikt' },
			makeCasheaOrder()
		);

		expect(nonCashea.halfLetterOverflowRisk).toBe(false);
		expect(withCashea.halfLetterOverflowRisk).toBe(true);
	});
});
