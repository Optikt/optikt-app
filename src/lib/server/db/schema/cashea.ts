import { sql } from 'drizzle-orm';
import {
	pgTable,
	pgEnum,
	pgSequence,
	varchar,
	index,
	uniqueIndex,
	uuid,
	timestamp,
	date,
	boolean,
	integer,
	doublePrecision,
	foreignKey,
	check
} from 'drizzle-orm/pg-core';
import { sales } from './sales';
import { users } from './users';
import { purchasePaymentMethodEnum } from './purchaseOrders';
import { enumValues } from './utils';
import { CasheaOrderStatus, CasheaTrancheStatus } from '../../../shared/enums/casheaTypes';

// ============================================================================
// ENUMS & SEQUENCES
// ============================================================================

export const casheaOrderStatusEnum = pgEnum('cashea_order_status', enumValues(CasheaOrderStatus));
export const casheaTrancheStatusEnum = pgEnum(
	'cashea_tranche_status',
	enumValues(CasheaTrancheStatus)
);
export const casheaSettlementsNumberSeq = pgSequence('cashea_settlements_number_seq');

// ============================================================================
// CASHEA PLANS (Configurable Catalog — snapshotted on each Cashea order)
// ============================================================================

export const casheaPlans = pgTable(
	'cashea_plans',
	{
		id: uuid().primaryKey().notNull().defaultRandom(),
		code: varchar('code', { length: 50 }).notNull(),
		name: varchar('name', { length: 120 }).notNull(),
		description: varchar('description', { length: 500 }),
		techServiceRatePct: doublePrecision('tech_service_rate_pct').notNull(),
		factoringRatePct: doublePrecision('factoring_rate_pct').notNull(),
		ivaRatePct: doublePrecision('iva_rate_pct').notNull().default(16),
		islrRetentionRatePct: doublePrecision('islr_retention_rate_pct').notNull().default(2),
		allowedInstallments: integer('allowed_installments').array().notNull(),
		defaultInstallments: integer('default_installments').notNull().default(3),
		/** Suggested down-payment % (0 = Nivel 6, 40 = Standard, null = variable by buyer level). */
		defaultInitialPct: doublePrecision('default_initial_pct'),
		isDefault: boolean('is_default').notNull().default(false),
		isActive: boolean('is_active').notNull().default(true),
		sortOrder: integer('sort_order').notNull().default(0),
		createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
			.notNull()
			.defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
			.notNull()
			.defaultNow()
	},
	(table) => [
		uniqueIndex('uq_cashea_plans_code').on(table.code),
		uniqueIndex('uq_cashea_plans_single_active_default')
			.on(table.isDefault)
			.where(sql`${table.isDefault} = true AND ${table.isActive} = true`),
		check(
			'cashea_plans_rates_non_negative',
			sql`${table.techServiceRatePct} >= 0 AND ${table.factoringRatePct} >= 0 AND ${table.ivaRatePct} >= 0 AND ${table.islrRetentionRatePct} >= 0`
		),
		check('cashea_plans_default_installments_valid', sql`${table.defaultInstallments} IN (3, 6, 9)`)
	]
);

// ============================================================================
// CASHEA ORDERS (1:1 extension of sales when financed via Cashea)
// ============================================================================

export const casheaOrders = pgTable(
	'cashea_orders',
	{
		id: uuid().primaryKey().notNull().defaultRandom(),
		saleId: uuid('sale_id').notNull(),
		planId: uuid('plan_id').notNull(),
		casheaReference: varchar('cashea_reference', { length: 100 }),
		snapshotPlanName: varchar('snapshot_plan_name', { length: 120 }).notNull(),
		snapshotTechServiceRatePct: doublePrecision('snapshot_tech_service_rate_pct').notNull(),
		snapshotFactoringRatePct: doublePrecision('snapshot_factoring_rate_pct').notNull(),
		snapshotIvaRatePct: doublePrecision('snapshot_iva_rate_pct').notNull(),
		snapshotIslrRetentionRatePct: doublePrecision('snapshot_islr_retention_rate_pct').notNull(),
		installmentsCount: integer('installments_count').notNull(),
		tranchesCount: integer('tranches_count').notNull(),
		/** Business calendar day in America/Caracas determining the Monday–Sunday cycle. */
		orderDate: date('order_date').notNull(),
		orderTotalUsd: doublePrecision('order_total_usd').notNull(),
		initialAmountUsd: doublePrecision('initial_amount_usd').notNull(),
		financedAmountUsd: doublePrecision('financed_amount_usd').notNull(),
		techServiceBaseUsd: doublePrecision('tech_service_base_usd').notNull(),
		techServiceIvaUsd: doublePrecision('tech_service_iva_usd').notNull(),
		techServiceIslrRetainedUsd: doublePrecision('tech_service_islr_retained_usd').notNull(),
		techServiceTotalUsd: doublePrecision('tech_service_total_usd').notNull(),
		totalFactoringFeeUsd: doublePrecision('total_factoring_fee_usd').notNull(),
		totalExpectedNetUsd: doublePrecision('total_expected_net_usd').notNull(),
		truncationRule: varchar('truncation_rule', { length: 20 }).notNull(),
		status: casheaOrderStatusEnum('status').notNull().default('OPEN'),
		isHistoricalBackfill: boolean('is_historical_backfill').notNull().default(false),
		notes: varchar('notes', { length: 1000 }),
		cancelledAt: timestamp('cancelled_at', { withTimezone: true, mode: 'string' }),
		cancelledById: uuid('cancelled_by_id'),
		cancellationNotes: varchar('cancellation_notes', { length: 500 }),
		createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
			.notNull()
			.defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
			.notNull()
			.defaultNow()
	},
	(table) => [
		uniqueIndex('uq_cashea_orders_sale_id').on(table.saleId),
		index('ix_cashea_orders_plan_id').on(table.planId),
		index('ix_cashea_orders_order_date').on(table.orderDate),
		index('ix_cashea_orders_status').on(table.status),
		foreignKey({
			columns: [table.saleId],
			foreignColumns: [sales.id],
			name: 'cashea_orders_sale_id_fkey'
		}).onDelete('restrict'),
		foreignKey({
			columns: [table.planId],
			foreignColumns: [casheaPlans.id],
			name: 'cashea_orders_plan_id_fkey'
		}).onDelete('restrict'),
		foreignKey({
			columns: [table.cancelledById],
			foreignColumns: [users.id],
			name: 'cashea_orders_cancelled_by_id_fkey'
		}).onDelete('set null'),
		check(
			'cashea_orders_installments_valid',
			sql`${table.installmentsCount} IN (3, 6, 9) AND ${table.tranchesCount} = ${table.installmentsCount} / 3`
		),
		check(
			'cashea_orders_amounts_valid',
			sql`${table.initialAmountUsd} >= 0 AND ${table.financedAmountUsd} > 0 AND ABS((${table.initialAmountUsd} + ${table.financedAmountUsd}) - ${table.orderTotalUsd}) <= 0.01`
		)
	]
);

// ============================================================================
// CASHEA SETTLEMENTS (Weekly Batch Bank Reconciliations — BNC)
// ============================================================================

export const casheaSettlements = pgTable(
	'cashea_settlements',
	{
		id: uuid().primaryKey().notNull().defaultRandom(),
		settlementNumber: integer('settlement_number')
			.notNull()
			.default(sql`nextval('cashea_settlements_number_seq')`),
		cycleStartDate: date('cycle_start_date').notNull(),
		cycleEndDate: date('cycle_end_date').notNull(),
		expectedPayoutDate: date('expected_payout_date').notNull(),
		paidAt: timestamp('paid_at', { withTimezone: true, mode: 'string' }).notNull(),
		paymentMethod: purchasePaymentMethodEnum('payment_method')
			.notNull()
			.default('TRANSFERENCIA_BS'),
		bankName: varchar('bank_name', { length: 80 }).notNull().default('BNC'),
		bankReference: varchar('bank_reference', { length: 100 }).notNull(),
		tranchesCount: integer('tranches_count').notNull(),
		grossFinancedUsd: doublePrecision('gross_financed_usd').notNull(),
		techServiceBaseUsd: doublePrecision('tech_service_base_usd').notNull(),
		techServiceIvaUsd: doublePrecision('tech_service_iva_usd').notNull(),
		techServiceIslrRetainedUsd: doublePrecision('tech_service_islr_retained_usd').notNull(),
		techServiceTotalUsd: doublePrecision('tech_service_total_usd').notNull(),
		factoringTotalUsd: doublePrecision('factoring_total_usd').notNull(),
		totalCommissionsUsd: doublePrecision('total_commissions_usd').notNull(),
		expectedNetUsd: doublePrecision('expected_net_usd').notNull(),
		manualAdjustmentUsd: doublePrecision('manual_adjustment_usd').notNull().default(0),
		adjustmentNotes: varchar('adjustment_notes', { length: 1000 }),
		/** Optional VES deposited amount (nullable when settled from USD weekly report prior to bank slip). */
		receivedAmountVes: doublePrecision('received_amount_ves'),
		/** Optional settlement exchange rate Bs/USD applied by Cashea on the transfer. */
		settlementExchangeRate: doublePrecision('settlement_exchange_rate'),
		actualReceivedUsd: doublePrecision('actual_received_usd').notNull(),
		roundingAdjustmentUsd: doublePrecision('rounding_adjustment_usd').notNull(),
		isHistoricalBackfill: boolean('is_historical_backfill').notNull().default(false),
		notes: varchar('notes', { length: 1000 }),
		settledById: uuid('settled_by_id').notNull(),
		voidedAt: timestamp('voided_at', { withTimezone: true, mode: 'string' }),
		voidedById: uuid('voided_by_id'),
		voidReason: varchar('void_reason', { length: 500 }),
		createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
			.notNull()
			.defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
			.notNull()
			.defaultNow()
	},
	(table) => [
		uniqueIndex('uq_cashea_settlements_number').on(table.settlementNumber),
		index('ix_cashea_settlements_cycle_start').on(table.cycleStartDate),
		index('ix_cashea_settlements_paid_at').on(table.paidAt),
		index('ix_cashea_settlements_active_paid_at')
			.on(table.paidAt)
			.where(sql`${table.voidedAt} IS NULL`),
		foreignKey({
			columns: [table.settledById],
			foreignColumns: [users.id],
			name: 'cashea_settlements_settled_by_id_fkey'
		}).onDelete('restrict'),
		foreignKey({
			columns: [table.voidedById],
			foreignColumns: [users.id],
			name: 'cashea_settlements_voided_by_id_fkey'
		}).onDelete('set null')
	]
);

// ============================================================================
// CASHEA TRANCHES (Receivable Tranches at +0, +6, +12 Weekly Cycles)
// ============================================================================

export const casheaTranches = pgTable(
	'cashea_tranches',
	{
		id: uuid().primaryKey().notNull().defaultRandom(),
		casheaOrderId: uuid('cashea_order_id').notNull(),
		saleId: uuid('sale_id').notNull(),
		trancheNumber: integer('tranche_number').notNull(),
		installmentsCovered: integer('installments_covered').notNull().default(3),
		cycleOffsetWeeks: integer('cycle_offset_weeks').notNull(),
		cycleStartDate: date('cycle_start_date').notNull(),
		cycleEndDate: date('cycle_end_date').notNull(),
		expectedPayoutDate: date('expected_payout_date').notNull(),
		snapshotFactoringRatePct: doublePrecision('snapshot_factoring_rate_pct').notNull(),
		snapshotIvaRatePct: doublePrecision('snapshot_iva_rate_pct').notNull(),
		snapshotIslrRetentionRatePct: doublePrecision('snapshot_islr_retention_rate_pct').notNull(),
		grossAmountUsd: doublePrecision('gross_amount_usd').notNull(),
		techServiceBaseUsd: doublePrecision('tech_service_base_usd').notNull(),
		techServiceIvaUsd: doublePrecision('tech_service_iva_usd').notNull(),
		techServiceIslrRetainedUsd: doublePrecision('tech_service_islr_retained_usd').notNull(),
		techServiceTotalUsd: doublePrecision('tech_service_total_usd').notNull(),
		factoringFeeUsd: doublePrecision('factoring_fee_usd').notNull(),
		expectedNetUsd: doublePrecision('expected_net_usd').notNull(),
		status: casheaTrancheStatusEnum('status').notNull().default('PENDING'),
		settlementId: uuid('settlement_id'),
		settledAt: timestamp('settled_at', { withTimezone: true, mode: 'string' }),
		createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
			.notNull()
			.defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
			.notNull()
			.defaultNow()
	},
	(table) => [
		uniqueIndex('uq_cashea_tranches_order_number').on(table.casheaOrderId, table.trancheNumber),
		index('ix_cashea_tranches_cycle_status').on(table.cycleStartDate, table.status),
		index('ix_cashea_tranches_sale_id').on(table.saleId),
		index('ix_cashea_tranches_settlement_id').on(table.settlementId),
		foreignKey({
			columns: [table.casheaOrderId],
			foreignColumns: [casheaOrders.id],
			name: 'cashea_tranches_cashea_order_id_fkey'
		}).onDelete('cascade'),
		foreignKey({
			columns: [table.saleId],
			foreignColumns: [sales.id],
			name: 'cashea_tranches_sale_id_fkey'
		}).onDelete('restrict'),
		foreignKey({
			columns: [table.settlementId],
			foreignColumns: [casheaSettlements.id],
			name: 'cashea_tranches_settlement_id_fkey'
		}).onDelete('set null'),
		check(
			'cashea_tranches_number_positive',
			sql`${table.trancheNumber} >= 1 AND ${table.grossAmountUsd} > 0`
		)
	]
);

export type CasheaPlan = typeof casheaPlans.$inferSelect;
export type NewCasheaPlan = typeof casheaPlans.$inferInsert;
export type CasheaOrder = typeof casheaOrders.$inferSelect;
export type NewCasheaOrder = typeof casheaOrders.$inferInsert;
export type CasheaSettlement = typeof casheaSettlements.$inferSelect;
export type NewCasheaSettlement = typeof casheaSettlements.$inferInsert;
export type CasheaTranche = typeof casheaTranches.$inferSelect;
export type NewCasheaTranche = typeof casheaTranches.$inferInsert;
