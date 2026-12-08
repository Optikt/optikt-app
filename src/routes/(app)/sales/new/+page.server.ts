import type { PageServerLoad } from './$types';
import { requirePageRole } from '$lib/server/guards';
import { UserRole } from '$lib/shared/enums';
import { getNextOrderNumberCommand } from '$lib/remote/sales/status.remote';
import { getAllSuppliers } from '$lib/server/db/queries/suppliers';
import { getCasheaPlans } from '$lib/server/db/queries/cashea/plans';

export const load: PageServerLoad = async ({ locals }) => {
	requirePageRole(locals, UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER);

	const [nextOrderNumber, suppliers, casheaPlans] = await Promise.all([
		getNextOrderNumberCommand({}),
		getAllSuppliers({ orderBy: 'name' }),
		getCasheaPlans({ includeInactive: false })
	]);

	return {
		suppliers,
		nextOrderNumber,
		casheaPlans,
		isAdmin: locals.user?.role === UserRole.ADMIN
	};
};
