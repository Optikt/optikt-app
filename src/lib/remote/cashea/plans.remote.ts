/**
 * Cashea Plans Remote Functions
 * Shell: auth + delegate to transactional core (DT9).
 */
import { command, query } from '$app/server';
import { requireAdmin, requireAuth } from '$lib/server/guards';
import { getActionContext } from '$lib/server/actionContext';
import { isAdminRole } from '$lib/shared/enums/roles';
import {
	CasheaPlanIdSchema,
	CreateCasheaPlanSchema,
	ListCasheaPlansSchema,
	ToggleCasheaPlanActiveSchema,
	UpdateCasheaPlanSchema
} from '$lib/schemas/cashea';
import { getCasheaPlans } from '$lib/server/db/queries/cashea/plans';
import {
	createCasheaPlanCore,
	setDefaultCasheaPlanCore,
	toggleCasheaPlanActiveCore,
	updateCasheaPlanCore
} from '$lib/server/cashea/plansCore';
import type { CasheaPlan } from '$lib/server/db/schema/cashea';

export const listCasheaPlans = query(ListCasheaPlansSchema, async (data): Promise<CasheaPlan[]> => {
	const user = requireAuth();
	return getCasheaPlans({
		includeInactive: data.includeInactive && isAdminRole(user.role),
		search: data.search
	});
});

export const createCasheaPlanCommand = command(CreateCasheaPlanSchema, async (data) => {
	const user = requireAdmin();
	return createCasheaPlanCore(data, getActionContext(user));
});

export const updateCasheaPlanCommand = command(UpdateCasheaPlanSchema, async (data) => {
	const user = requireAdmin();
	return updateCasheaPlanCore(data, getActionContext(user));
});

export const setDefaultCasheaPlanCommand = command(CasheaPlanIdSchema, async (data) => {
	const user = requireAdmin();
	return setDefaultCasheaPlanCore(data, getActionContext(user));
});

export const toggleCasheaPlanActiveCommand = command(ToggleCasheaPlanActiveSchema, async (data) => {
	const user = requireAdmin();
	return toggleCasheaPlanActiveCore(data, getActionContext(user));
});
