import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getSettings } from '$lib/server/db/queries/settings';
import { SaleStatus } from '$lib/shared/enums';
import { getSaleItemsWithDetails } from '$lib/server/db/queries/sales/items';
import { getSalePayments } from '$lib/server/db/queries/sales/payments';
import { findSaleByIdWithRelations } from '$lib/server/db/queries/sales/reads';
import { findSaleItemGroups } from '$lib/server/db/queries/sales/itemGroups';
import { findCasheaOrderBySaleId } from '$lib/server/db/queries/cashea/orders';
import { orderLinesByGroups } from '$lib/shared/saleItemGroups';
import { getExchangeRateValue } from '$lib/server/exchangeRates/service';

// TODO: Verify if we should load the BCV rate value of Sale date, or by
// payment or we do not need it at all
export const load: PageServerLoad = async ({ params, locals }) => {
	if (!locals.user) {
		error(401, 'No autorizado');
	}

	const sale = await findSaleByIdWithRelations(params.id);
	if (!sale) {
		error(404, 'Venta no encontrada');
	}

	if (sale.status === SaleStatus.CANCELLED) {
		error(409, 'No se puede imprimir una venta cancelada');
	}

	const [rawItems, payments, settings, bcvRate, groups, casheaOrder] = await Promise.all([
		getSaleItemsWithDetails(params.id),
		getSalePayments(params.id),
		getSettings(),
		getExchangeRateValue('USD'),
		findSaleItemGroups(params.id),
		findCasheaOrderBySaleId(params.id)
	]);
	// Lines of each person together (names are not printed).
	const items = orderLinesByGroups(rawItems, groups, (i) => i.parentSaleItemId);

	return {
		bcvRate: bcvRate ?? null,
		casheaOrder,
		items,
		payments,
		sale,
		settings
	};
};
