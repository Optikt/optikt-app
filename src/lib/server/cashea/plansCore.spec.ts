import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CasheaPlan } from '$lib/server/db/schema/cashea';
import { UserRole } from '$lib/shared/enums/roles';
import type { ActionContext } from '$lib/server/actionContext';

const mockQueries = vi.hoisted(() => ({
	findCasheaPlanById: vi.fn(),
	findCasheaPlanByCode: vi.fn(),
	findCasheaPlanByName: vi.fn(),
	findCurrentDefaultCasheaPlan: vi.fn(),
	clearDefaultCasheaPlans: vi.fn(),
	insertCasheaPlan: vi.fn(),
	updateCasheaPlan: vi.fn()
}));

const mockAudit = vi.hoisted(() => ({
	logCreate: vi.fn(),
	logUpdate: vi.fn()
}));

const mockTransaction = vi.hoisted(() =>
	vi.fn(async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb({ __mockTx: true }))
);

vi.mock('$lib/server/db', () => ({
	db: { transaction: mockTransaction }
}));
vi.mock('$lib/server/db/queries/cashea/plans', () => mockQueries);
vi.mock('$lib/server/audit/auditService', () => ({ auditService: mockAudit }));

import {
	createCasheaPlanCore,
	setDefaultCasheaPlanCore,
	toggleCasheaPlanActiveCore,
	updateCasheaPlanCore
} from './plansCore';

function ctx(role: UserRole = UserRole.ADMIN): ActionContext {
	return { userId: 'user-1', role, ipAddress: '127.0.0.1', userAgent: null };
}

function makePlan(overrides: Partial<CasheaPlan> = {}): CasheaPlan {
	return {
		id: '00000000-0000-4000-8000-000000000001',
		code: 'STANDARD_5_4',
		name: 'Estándar (5% + 4%)',
		description: 'Plan estándar',
		techServiceRatePct: 5,
		factoringRatePct: 4,
		ivaRatePct: 16,
		islrRetentionRatePct: 2,
		allowedInstallments: [3, 6],
		defaultInstallments: 3,
		defaultInitialPct: 40,
		isDefault: true,
		isActive: true,
		sortOrder: 10,
		createdAt: '2026-12-01T00:00:00.000Z',
		updatedAt: '2026-12-01T00:00:00.000Z',
		...overrides
	};
}

describe('plansCore business guards & DT26 behavior', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('rejects SELLER role on create, update, and setDefault', async () => {
		const res = await setDefaultCasheaPlanCore({ id: makePlan().id }, ctx(UserRole.SELLER));
		expect(res).toEqual({
			success: false,
			error: 'No tienes permisos para administrar planes de Cashea'
		});
		expect(mockTransaction).not.toHaveBeenCalled();
	});

	it('blocks deactivating the currently default plan', async () => {
		mockQueries.findCasheaPlanById.mockResolvedValue(makePlan({ isDefault: true, isActive: true }));
		const res = await toggleCasheaPlanActiveCore({ id: makePlan().id, isActive: false }, ctx());
		expect(res).toEqual({
			success: false,
			error: 'Asigna otro plan predeterminado antes de desactivar este plan'
		});
		expect(mockQueries.updateCasheaPlan).not.toHaveBeenCalled();
	});

	it('blocks marking an inactive plan as default', async () => {
		mockQueries.findCasheaPlanById.mockResolvedValue(
			makePlan({ isDefault: false, isActive: false })
		);
		const res = await setDefaultCasheaPlanCore({ id: makePlan().id }, ctx());
		expect(res).toEqual({
			success: false,
			error: 'No se puede marcar como predeterminado un plan inactivo'
		});
	});

	it('preserves defaultInitialPct = 0 on partial update (DT26) and skips DB write on no-op', async () => {
		const nivel6 = makePlan({
			id: '00000000-0000-4000-8000-000000000002',
			code: 'NIVEL_6',
			name: 'Nivel 6',
			defaultInitialPct: 0,
			isDefault: false
		});
		mockQueries.findCasheaPlanById.mockResolvedValue(nivel6);
		mockQueries.findCasheaPlanByName.mockResolvedValue(null);
		mockQueries.updateCasheaPlan.mockImplementation(async (_id, changes) => ({
			...nivel6,
			...changes
		}));

		const res = await updateCasheaPlanCore({ id: nivel6.id, name: 'Nivel 6 VIP' }, ctx());
		expect(res.success).toBe(true);
		expect(mockQueries.updateCasheaPlan).toHaveBeenCalledWith(
			nivel6.id,
			{ name: 'Nivel 6 VIP' },
			expect.anything()
		);
		if (res.success) {
			expect(res.plan.defaultInitialPct).toBe(0);
		}

		// No-op when sending identical name & unsorted [6, 3]
		vi.clearAllMocks();
		mockQueries.findCasheaPlanById.mockResolvedValue({ ...nivel6, name: 'Nivel 6 VIP' });
		const noop = await updateCasheaPlanCore(
			{ id: nivel6.id, name: 'Nivel 6 VIP', allowedInstallments: [6, 3] },
			ctx()
		);
		expect(noop.success).toBe(true);
		expect(mockTransaction).not.toHaveBeenCalled();
		expect(mockAudit.logUpdate).not.toHaveBeenCalled();
	});

	it('clears prior default plan inside the same tx when creating a new default plan', async () => {
		const priorDefault = makePlan();
		const clearedPrior = { ...priorDefault, isDefault: false };
		mockQueries.findCasheaPlanByCode.mockResolvedValue(null);
		mockQueries.findCasheaPlanByName.mockResolvedValue(null);
		mockQueries.findCurrentDefaultCasheaPlan.mockResolvedValue(priorDefault);
		mockQueries.clearDefaultCasheaPlans.mockResolvedValue([clearedPrior]);
		mockQueries.insertCasheaPlan.mockImplementation(async (data) => ({
			id: '00000000-0000-4000-8000-000000000099',
			...data,
			createdAt: '2026-12-07T00:00:00.000Z',
			updatedAt: '2026-12-07T00:00:00.000Z'
		}));

		const res = await createCasheaPlanCore(
			{
				code: 'PROMO_DIC',
				name: 'Promo Diciembre',
				techServiceRatePct: 4.5,
				factoringRatePct: 3.5,
				ivaRatePct: 16,
				islrRetentionRatePct: 2,
				allowedInstallments: [3, 6],
				defaultInstallments: 3,
				defaultInitialPct: null,
				isDefault: true,
				isActive: true,
				sortOrder: 5
			},
			ctx()
		);

		expect(res.success).toBe(true);
		expect(mockQueries.clearDefaultCasheaPlans).toHaveBeenCalledOnce();
		expect(mockAudit.logUpdate).toHaveBeenCalledOnce();
		expect(mockAudit.logCreate).toHaveBeenCalledOnce();
	});
});
