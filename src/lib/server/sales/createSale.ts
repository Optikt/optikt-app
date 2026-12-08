import {
	bumpSaleOrderSequence,
	createSale as insertSale,
	lockSaleOrderSequence
} from '$lib/server/db/queries/sales/writes';
import { db } from '$lib/server/db';
import type { Customer, Prescription } from '$lib/server/db/schema';
import { SaleStatus, UserRole } from '$lib/shared/enums';
import { SaleItemType } from '$lib/shared/enums/lensTypes';
import { auditService } from '$lib/server/audit';
import { validateTreatmentItems } from '$lib/server/treatmentValidation';
import { getExchangeRateValue } from '$lib/server/exchangeRates/service';
import { nowISO, composeBusinessTimestamp } from '$lib/dates';
import { replaceSaleItemGroups, setSalePrimaryLens } from '$lib/server/db/queries/sales/itemGroups';
import { applyPrimaryPrescription } from '$lib/server/sales/primaryPrescription';
import {
	defaultPrimaryLens,
	normalizeGroupsForSubmit,
	validateItemGroups
} from '$lib/shared/saleItemGroups';
import { DEFAULT_TAX_RATE } from '$lib/shared/tax';
import { insertSaleItem } from '$lib/server/sales/saleItemInsert';
import { computeDocumentTotals } from '$lib/server/documentTotals';
import { createInlineCustomer, resolveCustomerReference } from '$lib/server/customerReference';
import {
	CasheaOrderValidationError,
	logCasheaOrderAudit,
	persistCasheaOrderOnCreate,
	prepareCasheaOrderForCreate,
	type CasheaOrderAuditAction
} from '$lib/server/cashea/ordersCore';
import type { CreateSaleInput } from '$lib/schemas/sales';
import type { ActionContext } from '$lib/server/actionContext';

/**
 * Create a new sale with items in a single transaction.
 * Persists items with prescriptions and decrements product stock.
 */
export async function createSaleCore(data: CreateSaleInput, ctx: ActionContext) {
	// Only ADMIN can assign a custom order number (backfill historical sales).
	if (data.orderNumber && ctx.role !== UserRole.ADMIN) {
		return {
			success: false as const,
			error: 'Solo administradores pueden asignar un número de orden'
		};
	}

	// Validate customer reference (reads only - safe outside transaction)
	const customerResolution = await resolveCustomerReference(data);
	if ('error' in customerResolution) {
		return { success: false as const, error: customerResolution.error };
	}
	if (!customerResolution.customerId && !data.newCustomer) {
		return { success: false as const, error: 'Debe seleccionar o crear un cliente' };
	}
	const existingCustomerId = customerResolution.customerId;

	const treatmentError = await validateTreatmentItems(data.items);
	if (treatmentError) {
		return { success: false as const, error: treatmentError.error };
	}

	// Calculate totals from items (pure computation - safe outside transaction)
	const totals = computeDocumentTotals(
		data.items,
		data.discount,
		data.discountType,
		data.snapshotTaxRate ?? DEFAULT_TAX_RATE
	);
	const subtotal = totals.subtotal;
	const total = totals.total;

	// Client ids are kept as real ids on create (`item.id ?? random`), so group
	// members and the primary lens need no translation here.
	const itemIds = data.items.map((item) => item.id ?? crypto.randomUUID());
	const groups = normalizeGroupsForSubmit(data.groups ?? []);
	const groupableItems = data.items.map((item, index) => ({
		id: itemIds[index],
		itemType: item.itemType,
		quantity: item.quantity
	}));

	// Primary lens ("fórmula principal"): explicit value wins; absent (legacy
	// callers) falls back to the default rule (exactly one lens, no names).
	const primaryLensItemId =
		data.primaryLensItemId !== undefined
			? data.primaryLensItemId
			: defaultPrimaryLens(
					groupableItems.filter((item) => item.itemType === SaleItemType.LENS_PAIR),
					groups
				);

	if (groups.length > 0 || primaryLensItemId) {
		const groupErrors = validateItemGroups(groups, groupableItems, primaryLensItemId);
		if (groupErrors.length > 0) return { success: false as const, error: groupErrors[0] };
	}

	// Freeze the live USD BCV rate for future tickera reprints (null when API down — print falls back to live)
	const liveBcvRate = await getExchangeRateValue('USD');
	const snapshotBcvRate = liveBcvRate !== null && liveBcvRate > 0 ? liveBcvRate : null;
	const createdAt = composeBusinessTimestamp(data.saleDate);
	const effectiveIsCashea = Boolean(data.cashea) || Boolean(data.isCashea);

	// All writes in a single transaction
	let txResult: {
		sale: Awaited<ReturnType<typeof insertSale>>;
		newCustomer: Customer | null;
		prescription: Prescription | null;
		casheaAudit: CasheaOrderAuditAction;
	};
	try {
		txResult = await db.transaction(async (tx) => {
			if (data.orderNumber !== undefined) await lockSaleOrderSequence(tx);
			const now = nowISO();
			let customerId: string;
			let createdCustomer: Customer | null = null;
			let createdPrescription: Prescription | null = null;

			if (existingCustomerId) {
				customerId = existingCustomerId;
			} else {
				createdCustomer = await createInlineCustomer(data.newCustomer!, tx);
				customerId = createdCustomer.id;
			}

			const preparedCashea = effectiveIsCashea
				? await prepareCasheaOrderForCreate(
						{
							orderDateOrTimestamp: createdAt,
							orderTotalUsd: total,
							config: data.cashea
						},
						tx
					)
				: null;

			const newSale = await insertSale(
				{
					...(data.orderNumber !== undefined && { orderNumber: data.orderNumber }),
					customerId,
					sellerId: ctx.userId!,
					createdAt,
					status: SaleStatus.PENDING,
					subtotal,
					discount: data.discount,
					discountType: data.discountType,
					snapshotTaxRate: data.snapshotTaxRate,
					snapshotBcvRate,
					total,
					paidAmountBcvUsd: 0,
					isCashea: effectiveIsCashea,
					casheaFinancedAmountUsd: preparedCashea?.financedAmountUsd ?? 0,
					notes: data.notes ?? null
				},
				tx,
				{ deferSequenceBump: true }
			);

			let casheaAudit: CasheaOrderAuditAction = { kind: 'none' };
			if (preparedCashea) {
				const createdOrder = await persistCasheaOrderOnCreate(newSale.id, preparedCashea, tx);
				const { tranches: _t, ...orderRow } = createdOrder;
				casheaAudit = { kind: 'created', after: orderRow };
			}

			const indexedItems = data.items.map((item, index) => ({ item, saleItemId: itemIds[index] }));
			const orderedItems = [
				...indexedItems.filter((entry) => !entry.item.parentSaleItemId),
				...indexedItems.filter((entry) => !!entry.item.parentSaleItemId)
			];
			for (const { item, saleItemId } of orderedItems) {
				const prescriptionId =
					item.itemType === SaleItemType.LENS_PAIR ? (item.prescriptionId ?? null) : null;
				await insertSaleItem(tx, {
					id: saleItemId,
					saleId: newSale.id,
					item,
					parentSaleItemId: item.parentSaleItemId ?? null,
					prescriptionId,
					userId: ctx.userId!,
					now
				});
			}

			if (groups.length > 0) {
				await replaceSaleItemGroups(newSale.id, groups, tx);
			}

			let saleRow = newSale;
			if (primaryLensItemId) {
				await setSalePrimaryLens(newSale.id, primaryLensItemId, tx);
				saleRow = { ...newSale, primaryLensItemId };
				if (data.prescription) {
					createdPrescription = await applyPrimaryPrescription(tx, {
						customerId,
						saleItemId: primaryLensItemId,
						fields: data.prescription
					});
				}
			}

			if (data.orderNumber !== undefined) await bumpSaleOrderSequence(data.orderNumber, tx);

			return {
				sale: saleRow,
				newCustomer: createdCustomer,
				prescription: createdPrescription,
				casheaAudit
			};
		});
	} catch (error) {
		if (error instanceof CasheaOrderValidationError) {
			return { success: false as const, error: error.message };
		}
		throw error;
	}

	const { sale, newCustomer, prescription, casheaAudit } = txResult;

	// Audit logs (best-effort, after transaction succeeds)
	if (newCustomer) {
		await auditService.logCreate('customer', newCustomer, ctx, {
			excludeFields: ['createdAt', 'updatedAt', 'deletedAt']
		});
	}

	if (prescription) {
		await auditService.logCreate('prescription', prescription, ctx, {
			excludeFields: ['createdAt', 'updatedAt', 'deletedAt']
		});
	}

	await auditService.logCreate('sale', sale, ctx, {
		excludeFields: ['createdAt', 'updatedAt', 'deletedAt']
	});
	await logCasheaOrderAudit(casheaAudit, ctx);

	return { success: true as const, sale };
}
