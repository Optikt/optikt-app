import type { PageServerLoad } from './$types';
import { requirePageRole } from '$lib/server/guards';
import { UserRole } from '$lib/shared/enums/roles';
import { getCasheaPlans } from '$lib/server/db/queries/cashea/plans';

export const load: PageServerLoad = async ({ locals }) => {
	requirePageRole(locals, UserRole.ADMIN, UserRole.MANAGER);

	const initialPlans = await getCasheaPlans({ includeInactive: true });

	return {
		initialPlans
	};
};
