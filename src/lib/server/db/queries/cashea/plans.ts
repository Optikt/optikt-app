import { and, asc, desc, eq, ilike, ne, or, sql, type SQL } from 'drizzle-orm';
import { db } from '$lib/server/db';
import type { DbOrTx } from '$lib/server/db/types';
import { casheaPlans, type CasheaPlan, type NewCasheaPlan } from '$lib/server/db/schema/cashea';
import { nowISO } from '$lib/dates';

export type SeedCasheaPlanDefinition = Omit<NewCasheaPlan, 'id' | 'createdAt' | 'updatedAt'>;

/**
 * Canonical catalog of Cashea plans (4 active operational plans + 2 inactive historical plans
 * kept for PR 5 Excel backfill fidelity). Mirrors the seed in `0056_cashea-foundations.sql`.
 */
export const DEFAULT_CASHEA_PLANS: readonly SeedCasheaPlanDefinition[] = [
	{
		code: 'STANDARD_5_4',
		name: 'Estándar (5% + 4%)',
		description: 'Plan estándar presencial en tienda (5% Serv. Tec. + 4% Factoring)',
		techServiceRatePct: 5,
		factoringRatePct: 4,
		ivaRatePct: 16,
		islrRetentionRatePct: 2,
		allowedInstallments: [3, 6],
		defaultInstallments: 3,
		defaultInitialPct: 40,
		isDefault: true,
		isActive: true,
		sortOrder: 10
	},
	{
		code: 'NIVEL_6',
		name: 'Nivel 6 / Sin Inicial (5% + 4%)',
		description: 'Clientes Nivel 6 o promoción 0% inicial (5% Serv. Tec. + 4% Factoring)',
		techServiceRatePct: 5,
		factoringRatePct: 4,
		ivaRatePct: 16,
		islrRetentionRatePct: 2,
		allowedInstallments: [3, 6],
		defaultInstallments: 3,
		defaultInitialPct: 0,
		isDefault: false,
		isActive: true,
		sortOrder: 20
	},
	{
		code: 'PRIMEROS_6',
		name: 'Los Primeros 6 (5% + 4%)',
		description:
			'Beneficio hasta 6 cuotas con inicial variable según nivel (5% Serv. Tec. + 4% Factoring)',
		techServiceRatePct: 5,
		factoringRatePct: 4,
		ivaRatePct: 16,
		islrRetentionRatePct: 2,
		allowedInstallments: [3, 6],
		defaultInstallments: 6,
		defaultInitialPct: null,
		isDefault: false,
		isActive: true,
		sortOrder: 30
	},
	{
		code: 'REMOTE_4_4',
		name: 'Remote / Link de Pago (4% + 4%)',
		description: 'Venta remota o link de pago QR (4% Serv. Tec. + 4% Factoring)',
		techServiceRatePct: 4,
		factoringRatePct: 4,
		ivaRatePct: 16,
		islrRetentionRatePct: 2,
		allowedInstallments: [3, 6],
		defaultInstallments: 3,
		defaultInitialPct: 40,
		isDefault: false,
		isActive: true,
		sortOrder: 40
	},
	{
		code: 'CLUB_6_SEP_4_4',
		name: 'Club de los 6 / Promo Sep (4% + 4%)',
		description: 'Campaña presencial histórica septiembre 2026 (4% Serv. Tec. + 4% Factoring)',
		techServiceRatePct: 4,
		factoringRatePct: 4,
		ivaRatePct: 16,
		islrRetentionRatePct: 2,
		allowedInstallments: [3, 6],
		defaultInstallments: 6,
		defaultInitialPct: null,
		isDefault: false,
		isActive: false,
		sortOrder: 85
	},
	{
		code: 'VENEZUELA_CREO_EN_TI_4_24',
		name: 'Venezuela Creo en Ti (4% + 2.4%)',
		description: 'Campaña histórica agosto-septiembre 2026 (4% Serv. Tec. + 2.4% Factoring)',
		techServiceRatePct: 4,
		factoringRatePct: 2.4,
		ivaRatePct: 16,
		islrRetentionRatePct: 2,
		allowedInstallments: [3, 6],
		defaultInstallments: 6,
		defaultInitialPct: null,
		isDefault: false,
		isActive: false,
		sortOrder: 90
	}
];

export async function seedDefaultCasheaPlans(executor: DbOrTx = db): Promise<void> {
	const now = nowISO();
	await executor
		.insert(casheaPlans)
		.values(
			DEFAULT_CASHEA_PLANS.map((plan) => ({
				...plan,
				createdAt: now,
				updatedAt: now
			}))
		)
		.onConflictDoNothing({ target: casheaPlans.code });
}

export interface GetCasheaPlansOptions {
	includeInactive?: boolean;
	search?: string;
}

export async function getCasheaPlans(
	opts: GetCasheaPlansOptions = {},
	executor: DbOrTx = db
): Promise<CasheaPlan[]> {
	const conditions: SQL[] = [];

	if (!opts.includeInactive) {
		conditions.push(eq(casheaPlans.isActive, true));
	}

	const trimmed = opts.search?.trim();
	if (trimmed) {
		const escaped = trimmed.replace(/[\\%_]/g, '\\$&');
		const pattern = `%${escaped}%`;
		conditions.push(or(ilike(casheaPlans.name, pattern), ilike(casheaPlans.code, pattern))!);
	}

	const query = executor.select().from(casheaPlans).$dynamic();
	if (conditions.length > 0) {
		query.where(and(...conditions));
	}

	return query.orderBy(
		desc(casheaPlans.isActive),
		desc(casheaPlans.isDefault),
		asc(casheaPlans.sortOrder),
		asc(casheaPlans.name)
	);
}

export async function findCasheaPlanById(
	id: string,
	executor: DbOrTx = db
): Promise<CasheaPlan | null> {
	const [row] = await executor.select().from(casheaPlans).where(eq(casheaPlans.id, id)).limit(1);
	return row ?? null;
}

export async function findCasheaPlanByCode(
	code: string,
	executor: DbOrTx = db
): Promise<CasheaPlan | null> {
	const [row] = await executor
		.select()
		.from(casheaPlans)
		.where(eq(casheaPlans.code, code.trim().toUpperCase()))
		.limit(1);
	return row ?? null;
}

export async function findCasheaPlanByName(
	name: string,
	executor: DbOrTx = db
): Promise<CasheaPlan | null> {
	const normalized = name.trim().toLowerCase();
	const [row] = await executor
		.select()
		.from(casheaPlans)
		.where(sql`lower(${casheaPlans.name}) = ${normalized}`)
		.limit(1);
	return row ?? null;
}

export async function findCurrentDefaultCasheaPlan(
	executor: DbOrTx = db
): Promise<CasheaPlan | null> {
	const [row] = await executor
		.select()
		.from(casheaPlans)
		.where(and(eq(casheaPlans.isDefault, true), eq(casheaPlans.isActive, true)))
		.limit(1);
	return row ?? null;
}

export async function clearDefaultCasheaPlans(
	excludeId?: string,
	executor: DbOrTx = db
): Promise<CasheaPlan[]> {
	const conditions: SQL[] = [eq(casheaPlans.isDefault, true)];
	if (excludeId) {
		conditions.push(ne(casheaPlans.id, excludeId));
	}
	return executor
		.update(casheaPlans)
		.set({ isDefault: false, updatedAt: nowISO() })
		.where(and(...conditions))
		.returning();
}

export async function insertCasheaPlan(
	data: Omit<NewCasheaPlan, 'id' | 'createdAt' | 'updatedAt'>,
	executor: DbOrTx = db
): Promise<CasheaPlan> {
	const now = nowISO();
	const [plan] = await executor
		.insert(casheaPlans)
		.values({
			...data,
			createdAt: now,
			updatedAt: now
		})
		.returning();
	return plan;
}

export async function updateCasheaPlan(
	id: string,
	data: Partial<Omit<CasheaPlan, 'id' | 'createdAt'>>,
	executor: DbOrTx = db
): Promise<CasheaPlan | null> {
	const [plan] = await executor
		.update(casheaPlans)
		.set({
			...data,
			updatedAt: nowISO()
		})
		.where(eq(casheaPlans.id, id))
		.returning();
	return plan ?? null;
}
