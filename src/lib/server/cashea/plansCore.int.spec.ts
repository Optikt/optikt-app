import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { changeHistory } from '$lib/server/db/schema/changeHistory';
import { resetDb } from '$lib/testing/integration/db';
import { createUser } from '$lib/testing/integration/factories';
import { UserRole } from '$lib/shared/enums/roles';
import type { ActionContext } from '$lib/server/actionContext';
import {
	findCasheaPlanByCode,
	getCasheaPlans,
	seedDefaultCasheaPlans
} from '$lib/server/db/queries/cashea/plans';
import {
	createCasheaPlanCore,
	setDefaultCasheaPlanCore,
	toggleCasheaPlanActiveCore,
	updateCasheaPlanCore
} from './plansCore';

function ctx(userId: string, role: UserRole = UserRole.ADMIN): ActionContext {
	return { userId, role, ipAddress: '127.0.0.1', userAgent: null };
}

describe('Cashea plans transactional core & migration 0056', () => {
	beforeEach(async () => {
		await resetDb();
	});

	it('seeds the 6 canonical plans idempotently (4 active + 2 historical inactive, PRIMEROS_6 open to [3, 6] & null initial)', async () => {
		await seedDefaultCasheaPlans();
		await seedDefaultCasheaPlans(); // idempotent second call

		const allPlans = await getCasheaPlans({ includeInactive: true });
		expect(allPlans).toHaveLength(6);

		const activePlans = await getCasheaPlans({ includeInactive: false });
		expect(activePlans).toHaveLength(4);

		const defaults = allPlans.filter((p) => p.isDefault);
		expect(defaults).toHaveLength(1);
		expect(defaults[0]?.code).toBe('STANDARD_5_4');

		const primeros6 = await findCasheaPlanByCode('PRIMEROS_6');
		expect(primeros6?.allowedInstallments).toEqual([3, 6]);
		expect(primeros6?.defaultInstallments).toBe(6);
		expect(primeros6?.defaultInitialPct).toBeNull();
		expect(primeros6?.isActive).toBe(true);

		const clubSep = await findCasheaPlanByCode('CLUB_6_SEP_4_4');
		expect(clubSep?.techServiceRatePct).toBe(4);
		expect(clubSep?.factoringRatePct).toBe(4);
		expect(clubSep?.isActive).toBe(false);
		expect(clubSep?.sortOrder).toBe(85);

		const venezuela = await findCasheaPlanByCode('VENEZUELA_CREO_EN_TI_4_24');
		expect(venezuela?.isActive).toBe(false);
	});

	it('atomically switches the default plan in a single tx and writes audit history', async () => {
		const admin = await createUser({ role: UserRole.ADMIN });
		await seedDefaultCasheaPlans();

		const nivel6 = (await findCasheaPlanByCode('NIVEL_6'))!;
		const res = await setDefaultCasheaPlanCore({ id: nivel6.id }, ctx(admin.id));
		expect(res.success).toBe(true);

		const standardAfter = (await findCasheaPlanByCode('STANDARD_5_4'))!;
		const nivel6After = (await findCasheaPlanByCode('NIVEL_6'))!;
		expect(standardAfter.isDefault).toBe(false);
		expect(nivel6After.isDefault).toBe(true);

		// Creating a brand-new plan marked as isDefault also clears the prior default
		const created = await createCasheaPlanCore(
			{
				code: 'PROMO_NAVIDAD',
				name: 'Promo Navidad (4.5% + 3.5%)',
				techServiceRatePct: 4.5,
				factoringRatePct: 3.5,
				ivaRatePct: 16,
				islrRetentionRatePct: 2,
				allowedInstallments: [3, 6, 9],
				defaultInstallments: 6,
				defaultInitialPct: 30,
				isDefault: true,
				isActive: true,
				sortOrder: 5
			},
			ctx(admin.id)
		);
		expect(created.success).toBe(true);

		const allAfter = await getCasheaPlans({ includeInactive: true });
		expect(allAfter.filter((p) => p.isDefault).map((p) => p.code)).toEqual(['PROMO_NAVIDAD']);

		const audits = await db
			.select()
			.from(changeHistory)
			.where(and(eq(changeHistory.entityType, 'cashea_plan')));
		expect(audits.length).toBeGreaterThanOrEqual(3);
	});

	it('blocks deactivating the current default plan and blocks promoting an inactive plan', async () => {
		const admin = await createUser({ role: UserRole.ADMIN });
		await seedDefaultCasheaPlans();

		const standard = (await findCasheaPlanByCode('STANDARD_5_4'))!;
		const deactivateRes = await toggleCasheaPlanActiveCore(
			{ id: standard.id, isActive: false },
			ctx(admin.id)
		);
		expect(deactivateRes).toEqual({
			success: false,
			error: 'Asigna otro plan predeterminado antes de desactivar este plan'
		});

		const updateDeactivateRes = await updateCasheaPlanCore(
			{ id: standard.id, isActive: false },
			ctx(admin.id)
		);
		expect(updateDeactivateRes).toEqual({
			success: false,
			error: 'Asigna otro plan predeterminado antes de desactivar este plan'
		});

		const historical = (await findCasheaPlanByCode('CLUB_6_SEP_4_4'))!;
		const promoteInactive = await setDefaultCasheaPlanCore({ id: historical.id }, ctx(admin.id));
		expect(promoteInactive).toEqual({
			success: false,
			error: 'No se puede marcar como predeterminado un plan inactivo'
		});
	});

	it('preserves defaultInitialPct = 0 on partial update (DT26) and skips write/audit on no-op update', async () => {
		const manager = await createUser({ role: UserRole.MANAGER });
		await seedDefaultCasheaPlans();

		const nivel6 = (await findCasheaPlanByCode('NIVEL_6'))!;
		expect(nivel6.defaultInitialPct).toBe(0);

		const updated = await updateCasheaPlanCore(
			{ id: nivel6.id, name: 'Nivel 6 Sin Inicial (VIP)' },
			ctx(manager.id, UserRole.MANAGER)
		);
		expect(updated.success).toBe(true);
		if (updated.success) {
			expect(updated.plan.name).toBe('Nivel 6 Sin Inicial (VIP)');
			expect(updated.plan.defaultInitialPct).toBe(0);
			expect(updated.plan.techServiceRatePct).toBe(5);
			expect(updated.plan.allowedInstallments).toEqual([3, 6]);
		}

		const auditsBeforeNoOp = await db
			.select()
			.from(changeHistory)
			.where(
				and(eq(changeHistory.entityType, 'cashea_plan'), eq(changeHistory.entityId, nivel6.id))
			);
		expect(auditsBeforeNoOp).toHaveLength(1);

		// No-op save with same name & unsorted [6, 3] installments must not write or audit
		const noOp = await updateCasheaPlanCore(
			{ id: nivel6.id, name: 'Nivel 6 Sin Inicial (VIP)', allowedInstallments: [6, 3] },
			ctx(manager.id, UserRole.MANAGER)
		);
		expect(noOp.success).toBe(true);

		const auditsAfterNoOp = await db
			.select()
			.from(changeHistory)
			.where(
				and(eq(changeHistory.entityType, 'cashea_plan'), eq(changeHistory.entityId, nivel6.id))
			);
		expect(auditsAfterNoOp).toHaveLength(1);
	});

	it('rejects mutations from SELLER role', async () => {
		const seller = await createUser({ role: UserRole.SELLER });
		await seedDefaultCasheaPlans();

		const res = await createCasheaPlanCore(
			{
				code: 'UNAUTHORIZED',
				name: 'No permitido',
				techServiceRatePct: 5,
				factoringRatePct: 4,
				ivaRatePct: 16,
				islrRetentionRatePct: 2,
				allowedInstallments: [3],
				defaultInstallments: 3,
				isDefault: false,
				isActive: true,
				sortOrder: 50
			},
			ctx(seller.id, UserRole.SELLER)
		);
		expect(res.success).toBe(false);
	});
});
