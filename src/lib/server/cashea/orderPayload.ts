import type { CasheaOrder, NewCasheaOrder } from '$lib/server/db/schema/cashea';
import {
	CasheaOrderStatus,
	CasheaTrancheStatus,
	type CasheaInstallmentCount
} from '$lib/shared/enums/casheaTypes';
import { computeCasheaOrderBreakdown, r2 } from '$lib/shared/casheaCalculations';
import { SALE_PAID_EPSILON } from '$lib/shared/saleBalance';
import { formatPrice } from '$lib/utils/format';
import type {
	CasheaOrderWithTranches,
	PendingCasheaTrancheInsert
} from '$lib/server/db/queries/cashea/orders';

export const MIN_CASHEA_FINANCED_USD = 1;

export class CasheaOrderValidationError extends Error {}

export interface PreparedCasheaOrder {
	orderValues: Omit<NewCasheaOrder, 'saleId'>;
	tranchesValues: Omit<PendingCasheaTrancheInsert, 'saleId'>[];
	financedAmountUsd: number;
}

export function stripCasheaTranches(order: CasheaOrderWithTranches): CasheaOrder {
	const { tranches: _tranches, ...rest } = order;
	return rest;
}

export function assertStoreOverpaymentGuard(
	paidAmountBcvUsd: number,
	financedAmountUsd: number,
	totalUsd: number
): void {
	if (paidAmountBcvUsd + financedAmountUsd > totalUsd + SALE_PAID_EPSILON) {
		if (financedAmountUsd <= 0) {
			throw new CasheaOrderValidationError(
				'La modificación reduce el total por debajo de lo ya cobrado. Por favor cancele esta venta y cree una nueva.'
			);
		}
		throw new CasheaOrderValidationError(
			`Lo cobrado en tienda (${formatPrice(paidAmountBcvUsd)}) más lo financiado por Cashea (${formatPrice(financedAmountUsd)}) supera el total de la venta (${formatPrice(totalUsd)}). Ajusta la inicial o anula un pago.`
		);
	}
}

export function buildPreparedCasheaOrder(params: {
	planId: string;
	snapshotPlanName: string;
	techServiceRatePct: number;
	factoringRatePct: number;
	ivaRatePct: number;
	islrRetentionRatePct: number;
	installmentsCount: CasheaInstallmentCount;
	orderDateOrTimestamp: string;
	orderTotalUsd: number;
	initialAmountUsd: number;
	casheaReference: string | null;
}): PreparedCasheaOrder {
	const initial = r2(params.initialAmountUsd);
	const total = r2(params.orderTotalUsd);
	if (initial < 0) {
		throw new CasheaOrderValidationError('La inicial no puede ser negativa');
	}
	const financed = r2(total - initial);
	if (financed < MIN_CASHEA_FINANCED_USD) {
		throw new CasheaOrderValidationError(
			`El monto financiado por Cashea debe ser al menos ${formatPrice(MIN_CASHEA_FINANCED_USD)}`
		);
	}

	const calc = computeCasheaOrderBreakdown({
		orderDate: params.orderDateOrTimestamp,
		orderTotalUsd: total,
		initialAmountUsd: initial,
		installmentsCount: params.installmentsCount,
		techServiceRatePct: params.techServiceRatePct,
		factoringRatePct: params.factoringRatePct,
		ivaRatePct: params.ivaRatePct,
		islrRetentionRatePct: params.islrRetentionRatePct
	});

	const orderValues: Omit<NewCasheaOrder, 'saleId'> = {
		planId: params.planId,
		casheaReference: params.casheaReference,
		snapshotPlanName: params.snapshotPlanName,
		snapshotTechServiceRatePct: params.techServiceRatePct,
		snapshotFactoringRatePct: params.factoringRatePct,
		snapshotIvaRatePct: params.ivaRatePct,
		snapshotIslrRetentionRatePct: params.islrRetentionRatePct,
		installmentsCount: params.installmentsCount,
		tranchesCount: calc.tranchesCount,
		orderDate: calc.orderDate,
		orderTotalUsd: calc.orderTotalUsd,
		initialAmountUsd: calc.initialAmountUsd,
		financedAmountUsd: calc.financedAmountUsd,
		techServiceBaseUsd: calc.techServiceBaseUsd,
		techServiceIvaUsd: calc.techServiceIvaUsd,
		techServiceIslrRetainedUsd: calc.techServiceIslrRetainedUsd,
		techServiceTotalUsd: calc.techServiceTotalUsd,
		totalFactoringFeeUsd: calc.totalFactoringFeeUsd,
		totalExpectedNetUsd: calc.totalExpectedNetUsd,
		truncationRule: calc.truncationRule,
		status: CasheaOrderStatus.OPEN
	};

	const tranchesValues: Omit<PendingCasheaTrancheInsert, 'saleId'>[] = calc.tranches.map((t) => ({
		trancheNumber: t.trancheNumber,
		installmentsCovered: t.installmentsCovered,
		cycleOffsetWeeks: t.cycleOffsetWeeks,
		cycleStartDate: t.cycleStartDate,
		cycleEndDate: t.cycleEndDate,
		expectedPayoutDate: t.expectedPayoutDate,
		snapshotFactoringRatePct: params.factoringRatePct,
		snapshotIvaRatePct: params.ivaRatePct,
		snapshotIslrRetentionRatePct: params.islrRetentionRatePct,
		grossAmountUsd: t.grossAmountUsd,
		techServiceBaseUsd: t.techServiceBaseUsd,
		techServiceIvaUsd: t.techServiceIvaUsd,
		techServiceIslrRetainedUsd: t.techServiceIslrRetainedUsd,
		techServiceTotalUsd: t.techServiceTotalUsd,
		factoringFeeUsd: t.factoringFeeUsd,
		expectedNetUsd: t.expectedNetUsd,
		status: CasheaTrancheStatus.PENDING
	}));

	return { orderValues, tranchesValues, financedAmountUsd: calc.financedAmountUsd };
}
