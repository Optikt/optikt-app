import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { requirePageRole } from '$lib/server/guards';
import { UserRole } from '$lib/shared/enums/roles';

/**
 * PR 1 entry route: redirects /cashea to /cashea/plans.
 * In PR 3 this route becomes the Weekly Settlement Batches view with tabs.
 */
export const load: PageServerLoad = async ({ locals }) => {
	requirePageRole(locals, UserRole.ADMIN, UserRole.MANAGER);
	redirect(302, '/cashea/plans');
};
