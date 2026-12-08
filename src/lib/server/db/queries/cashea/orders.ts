import { and, asc, eq } from 'drizzle-orm';
import { db } from '$lib/server/db';
import type { DbOrTx } from '$lib/server/db/types';
import {
	casheaOrders,
	casheaTranches,
	type CasheaOrder,
	type CasheaTranche,
	type NewCasheaOrder,
	type NewCasheaTranche
} from '$lib/server/db/schema/cashea';
import { CasheaOrderStatus, CasheaTrancheStatus } from '$lib/shared/enums/casheaTypes';

export type CasheaOrderWithTranches = CasheaOrder & { tranches: CasheaTranche[] };
export type PendingCasheaTrancheInsert = Omit<NewCasheaTranche, 'casheaOrderId'>;

export async function findCasheaOrderBySaleId(
	saleId: string,
	executor: DbOrTx = db
): Promise<CasheaOrderWithTranches | null> {
	const [order] = await executor
		.select()
		.from(casheaOrders)
		.where(eq(casheaOrders.saleId, saleId))
		.limit(1);
	if (!order) return null;

	const tranches = await executor
		.select()
		.from(casheaTranches)
		.where(eq(casheaTranches.casheaOrderId, order.id))
		.orderBy(asc(casheaTranches.trancheNumber));

	return { ...order, tranches };
}

export async function findCasheaOrderById(
	orderId: string,
	executor: DbOrTx = db
): Promise<CasheaOrderWithTranches | null> {
	const [order] = await executor
		.select()
		.from(casheaOrders)
		.where(eq(casheaOrders.id, orderId))
		.limit(1);
	if (!order) return null;

	const tranches = await executor
		.select()
		.from(casheaTranches)
		.where(eq(casheaTranches.casheaOrderId, order.id))
		.orderBy(asc(casheaTranches.trancheNumber));

	return { ...order, tranches };
}

export async function lockCasheaOrderBySaleId(
	saleId: string,
	executor: DbOrTx = db
): Promise<CasheaOrder | null> {
	const [order] = await executor
		.select()
		.from(casheaOrders)
		.where(eq(casheaOrders.saleId, saleId))
		.for('update')
		.limit(1);
	return order ?? null;
}

export async function insertCasheaOrderWithTranches(
	order: NewCasheaOrder,
	tranches: PendingCasheaTrancheInsert[],
	executor: DbOrTx = db
): Promise<CasheaOrderWithTranches> {
	const [created] = await executor.insert(casheaOrders).values(order).returning();
	const insertedTranches =
		tranches.length > 0
			? await executor
					.insert(casheaTranches)
					.values(tranches.map((t) => ({ ...t, casheaOrderId: created.id })))
					.returning()
			: [];
	insertedTranches.sort((a, b) => a.trancheNumber - b.trancheNumber);
	return { ...created, tranches: insertedTranches };
}

export async function replaceCasheaOrderAndTranches(
	orderId: string,
	orderUpdate: Partial<NewCasheaOrder>,
	tranches: PendingCasheaTrancheInsert[],
	executor: DbOrTx = db
): Promise<CasheaOrderWithTranches> {
	const [updated] = await executor
		.update(casheaOrders)
		.set(orderUpdate)
		.where(eq(casheaOrders.id, orderId))
		.returning();

	await executor.delete(casheaTranches).where(eq(casheaTranches.casheaOrderId, orderId));

	const insertedTranches =
		tranches.length > 0
			? await executor
					.insert(casheaTranches)
					.values(tranches.map((t) => ({ ...t, casheaOrderId: orderId })))
					.returning()
			: [];
	insertedTranches.sort((a, b) => a.trancheNumber - b.trancheNumber);
	return { ...updated, tranches: insertedTranches };
}

export async function updateCasheaOrderMetadata(
	orderId: string,
	patch: { casheaReference?: string | null; notes?: string | null; updatedAt: string },
	executor: DbOrTx = db
): Promise<CasheaOrder> {
	const [updated] = await executor
		.update(casheaOrders)
		.set(patch)
		.where(eq(casheaOrders.id, orderId))
		.returning();
	return updated;
}

/**
 * Deletes an unsettled Cashea order (CASCADE removes its PENDING tranches).
 * Used when turning `isCashea` off on an open sale so `UNIQUE(sale_id)`
 * never collides if the sale is later toggled back to Cashea.
 */
export async function deleteUnsettledCasheaOrder(
	orderId: string,
	executor: DbOrTx = db
): Promise<void> {
	await executor.delete(casheaOrders).where(eq(casheaOrders.id, orderId));
}

/**
 * Cancels ONLY PENDING tranches of an order; leaves any SETTLED tranches and
 * their historical settlements completely untouched (`cashea-architecture.md` §1.4).
 */
export async function cancelPendingCasheaTranchesForOrder(
	orderId: string,
	meta: { cancelledById: string; cancellationNotes: string; now: string },
	executor: DbOrTx = db
): Promise<CasheaOrderWithTranches> {
	await executor
		.update(casheaTranches)
		.set({
			status: CasheaTrancheStatus.CANCELLED,
			updatedAt: meta.now
		})
		.where(
			and(
				eq(casheaTranches.casheaOrderId, orderId),
				eq(casheaTranches.status, CasheaTrancheStatus.PENDING)
			)
		);

	const [updated] = await executor
		.update(casheaOrders)
		.set({
			status: CasheaOrderStatus.CANCELLED,
			cancelledAt: meta.now,
			cancelledById: meta.cancelledById,
			cancellationNotes: meta.cancellationNotes,
			updatedAt: meta.now
		})
		.where(eq(casheaOrders.id, orderId))
		.returning();

	const tranches = await executor
		.select()
		.from(casheaTranches)
		.where(eq(casheaTranches.casheaOrderId, orderId))
		.orderBy(asc(casheaTranches.trancheNumber));

	return { ...updated, tranches };
}

/**
 * Shared contract for PR 3 (`settlementsCore.ts`): recomputes `cashea_orders.status`
 * (`OPEN | PARTIALLY_SETTLED | SETTLED`) from its tranches, never resurrecting a
 * `CANCELLED` order (`cancelledAt !== null`).
 */
export async function recomputeCasheaOrderSettlementStatus(
	orderId: string,
	now: string,
	executor: DbOrTx = db
): Promise<CasheaOrderStatus> {
	const existing = await findCasheaOrderById(orderId, executor);
	if (!existing) {
		throw new Error(`Orden Cashea no encontrada: ${orderId}`);
	}
	if (existing.cancelledAt !== null || existing.status === CasheaOrderStatus.CANCELLED) {
		return CasheaOrderStatus.CANCELLED;
	}

	let settledCount = 0;
	let pendingCount = 0;
	for (const tranche of existing.tranches) {
		if (tranche.status === CasheaTrancheStatus.SETTLED) settledCount++;
		else if (tranche.status === CasheaTrancheStatus.PENDING) pendingCount++;
	}

	const nextStatus =
		settledCount === 0
			? CasheaOrderStatus.OPEN
			: pendingCount === 0
				? CasheaOrderStatus.SETTLED
				: CasheaOrderStatus.PARTIALLY_SETTLED;

	if (nextStatus !== existing.status) {
		await executor
			.update(casheaOrders)
			.set({ status: nextStatus, updatedAt: now })
			.where(eq(casheaOrders.id, orderId));
	}

	return nextStatus;
}
