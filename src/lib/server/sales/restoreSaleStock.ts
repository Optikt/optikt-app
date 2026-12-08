import { eq } from 'drizzle-orm';
import type { DbOrTx } from '$lib/server/db/types';
import { lensCatalogItems, products } from '$lib/server/db/schema';

interface StockRestorableItem {
	productId: string | null;
	lensCatalogItemId: string | null;
	quantity: number;
}

/** Restores cached `products.stock` and `lens_catalog_items.stock` (STOCK mode) inside a tx. */
export async function restoreSaleItemsCachedStock(
	tx: DbOrTx,
	items: readonly StockRestorableItem[],
	now: string
): Promise<void> {
	for (const item of items) {
		if (item.productId) {
			const [product] = await tx
				.select({ id: products.id, stock: products.stock })
				.from(products)
				.where(eq(products.id, item.productId));

			if (product && product.stock !== null) {
				await tx
					.update(products)
					.set({ stock: product.stock + item.quantity, updatedAt: now })
					.where(eq(products.id, item.productId));
			}
		}

		if (item.lensCatalogItemId) {
			const [lens] = await tx
				.select({
					id: lensCatalogItems.id,
					stock: lensCatalogItems.stock,
					inventoryMode: lensCatalogItems.inventoryMode
				})
				.from(lensCatalogItems)
				.where(eq(lensCatalogItems.id, item.lensCatalogItemId));

			if (lens && lens.inventoryMode === 'STOCK' && lens.stock !== null) {
				await tx
					.update(lensCatalogItems)
					.set({ stock: lens.stock + item.quantity, updatedAt: now })
					.where(eq(lensCatalogItems.id, item.lensCatalogItemId));
			}
		}
	}
}
