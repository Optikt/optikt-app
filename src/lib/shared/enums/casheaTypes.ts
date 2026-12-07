import type { BadgeVariant } from '$lib/shared/badge-variants';

// ============================================================================
// CASHEA ORDER STATUS
// ============================================================================

export enum CasheaOrderStatus {
	OPEN = 'OPEN',
	PARTIALLY_SETTLED = 'PARTIALLY_SETTLED',
	SETTLED = 'SETTLED',
	CANCELLED = 'CANCELLED'
}

export const ALL_CASHEA_ORDER_STATUSES = Object.values(CasheaOrderStatus) as CasheaOrderStatus[];

export const CASHEA_ORDER_STATUS_LABELS: Record<CasheaOrderStatus, string> = {
	[CasheaOrderStatus.OPEN]: 'Abierta',
	[CasheaOrderStatus.PARTIALLY_SETTLED]: 'Parcialmente conciliada',
	[CasheaOrderStatus.SETTLED]: 'Conciliada',
	[CasheaOrderStatus.CANCELLED]: 'Cancelada'
};

export const CASHEA_ORDER_STATUS_COLORS: Record<CasheaOrderStatus, BadgeVariant> = {
	[CasheaOrderStatus.OPEN]: 'warning',
	[CasheaOrderStatus.PARTIALLY_SETTLED]: 'info',
	[CasheaOrderStatus.SETTLED]: 'success',
	[CasheaOrderStatus.CANCELLED]: 'error'
};

// ============================================================================
// CASHEA TRANCHE STATUS
// ============================================================================

export enum CasheaTrancheStatus {
	PENDING = 'PENDING',
	SETTLED = 'SETTLED',
	CANCELLED = 'CANCELLED'
}

export const ALL_CASHEA_TRANCHE_STATUSES = Object.values(
	CasheaTrancheStatus
) as CasheaTrancheStatus[];

export const CASHEA_TRANCHE_STATUS_LABELS: Record<CasheaTrancheStatus, string> = {
	[CasheaTrancheStatus.PENDING]: 'Pendiente',
	[CasheaTrancheStatus.SETTLED]: 'Conciliado',
	[CasheaTrancheStatus.CANCELLED]: 'Cancelado'
};

export const CASHEA_TRANCHE_STATUS_COLORS: Record<CasheaTrancheStatus, BadgeVariant> = {
	[CasheaTrancheStatus.PENDING]: 'warning',
	[CasheaTrancheStatus.SETTLED]: 'success',
	[CasheaTrancheStatus.CANCELLED]: 'error'
};

// ============================================================================
// INSTALLMENTS & TRUNCATION RULES
// ============================================================================

export const ALLOWED_CASHEA_INSTALLMENTS = [3, 6, 9] as const;

export type CasheaInstallmentCount = (typeof ALLOWED_CASHEA_INSTALLMENTS)[number];

export const CASHEA_TRUNCATION_RULES = ['LEGACY_HALF', 'POST_2026_10_19'] as const;

export type CasheaTruncationRule = (typeof CASHEA_TRUNCATION_RULES)[number];

/** Exact calendar date (America/Caracas) when Cashea switched 6-installment tranche 1 to ROUNDDOWN(financed/6, 2)*3. */
export const CASHEA_TRUNCATION_CUTOFF_DATE = '2026-10-19';

export const DEFAULT_CASHEA_IVA_RATE_PCT = 16;
export const DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT = 2;
