import type { CasheaOrderWithTranches } from '$lib/server/db/queries/cashea/orders';
import type { CasheaPlan } from '$lib/server/db/schema/cashea';
import type { SaleCasheaConfigInput } from '$lib/schemas/cashea';
import { CasheaTrancheStatus } from '$lib/shared/enums/casheaTypes';
import { fromISO } from '$lib/dates';
import {
	createInitialCasheaSaleDraft,
	getCasheaSaleDraftErrors,
	hasCasheaDraftChanges,
	syncCasheaDraftForTotal,
	toSaleCasheaConfigInput,
	type CasheaSaleDraft
} from './casheaSaleDraft';

interface EditSaleCasheaContext {
	mode: 'sale' | 'quote';
	plans: CasheaPlan[];
	order: CasheaOrderWithTranches | null;
	wasOriginallyCashea: boolean;
	isCashea: boolean;
	totalUsd: number;
	paidAmountBcvUsd: number;
	saleDate: string;
	originalSaleDate: string | null;
}

/** Reactive Cashea editing state for `EditSaleModal` (mirrors `EditPersons` rune class pattern). */
export class EditSaleCashea {
	private read: () => EditSaleCasheaContext;
	draft = $state<CasheaSaleDraft>(createInitialCasheaSaleDraft([], 0));
	legacyOptIn = $state(false);

	constructor(read: () => EditSaleCasheaContext) {
		this.read = read;
	}

	get hasSettledTranches(): boolean {
		const order = this.read().order;
		return Boolean(order?.tranches.some((t) => t.status === CasheaTrancheStatus.SETTLED));
	}

	/** Legacy sale (pre-PR2) flagged `isCashea = true` with no `cashea_orders` row yet. */
	get isLegacyUnconfigured(): boolean {
		const ctx = this.read();
		return (
			ctx.mode === 'sale' &&
			ctx.isCashea &&
			ctx.wasOriginallyCashea &&
			!ctx.order &&
			!this.legacyOptIn
		);
	}

	enableLegacyConfig(): void {
		const ctx = this.read();
		this.legacyOptIn = true;
		this.draft = createInitialCasheaSaleDraft(ctx.plans, ctx.totalUsd, null);
	}

	get errors(): string[] {
		const ctx = this.read();
		if (
			ctx.mode !== 'sale' ||
			!ctx.isCashea ||
			this.hasSettledTranches ||
			this.isLegacyUnconfigured
		)
			return [];
		if (ctx.plans.length === 0 && !ctx.order) return [];
		return getCasheaSaleDraftErrors(this.draft, ctx.plans, ctx.totalUsd, {
			existing: ctx.order,
			paidAmountBcvUsd: ctx.paidAmountBcvUsd
		});
	}

	/** Preserves original UTC timestamp when user hasn't changed the date input (avoids >20:00 VET shift). */
	get orderDateIso(): string {
		const { originalSaleDate, saleDate } = this.read();
		if (originalSaleDate && saleDate === fromISO(originalSaleDate).toISOString().slice(0, 10)) {
			return originalSaleDate;
		}
		return saleDate;
	}

	get changed(): boolean {
		const ctx = this.read();
		if (ctx.mode !== 'sale' || this.isLegacyUnconfigured) return false;
		if (!ctx.isCashea && !ctx.order) return false;
		return hasCasheaDraftChanges(
			ctx.order,
			ctx.isCashea,
			this.draft,
			ctx.totalUsd,
			this.orderDateIso
		);
	}

	seed(plans: CasheaPlan[], totalUsd: number, order: CasheaOrderWithTranches | null): void {
		this.legacyOptIn = false;
		this.draft = createInitialCasheaSaleDraft(plans, totalUsd, order);
	}

	syncForTotal(totalUsd: number): void {
		const ctx = this.read();
		if (
			ctx.mode !== 'sale' ||
			!ctx.isCashea ||
			this.hasSettledTranches ||
			this.isLegacyUnconfigured
		)
			return;
		this.draft = syncCasheaDraftForTotal(this.draft, ctx.plans, totalUsd);
	}

	payload(): SaleCasheaConfigInput | undefined {
		const ctx = this.read();
		if (ctx.mode !== 'sale' || !ctx.isCashea || this.isLegacyUnconfigured) return undefined;
		if (ctx.plans.length === 0 && !ctx.order) return undefined;
		return toSaleCasheaConfigInput(this.draft);
	}
}
