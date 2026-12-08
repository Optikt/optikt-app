import type { CasheaOrderWithTranches } from '$lib/server/db/queries/cashea/orders';
import type { CasheaPlan } from '$lib/server/db/schema/cashea';
import type { SaleCasheaConfigInput } from '$lib/schemas/cashea';
import { CasheaTrancheStatus } from '$lib/shared/enums/casheaTypes';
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
	isCashea: boolean;
	totalUsd: number;
	paidAmountBcvUsd: number;
	saleDateIso: string;
}

/** Reactive Cashea editing state for `EditSaleModal` (mirrors `EditPersons` rune class pattern). */
export class EditSaleCashea {
	private read: () => EditSaleCasheaContext;
	draft = $state<CasheaSaleDraft>(createInitialCasheaSaleDraft([], 0));

	constructor(read: () => EditSaleCasheaContext) {
		this.read = read;
	}

	get hasSettledTranches(): boolean {
		const order = this.read().order;
		return Boolean(order?.tranches.some((t) => t.status === CasheaTrancheStatus.SETTLED));
	}

	get errors(): string[] {
		const ctx = this.read();
		if (ctx.mode !== 'sale' || !ctx.isCashea || this.hasSettledTranches) return [];
		if (ctx.plans.length === 0 && !ctx.order) return [];
		return getCasheaSaleDraftErrors(this.draft, ctx.plans, ctx.totalUsd, {
			existing: ctx.order,
			paidAmountBcvUsd: ctx.paidAmountBcvUsd
		});
	}

	get changed(): boolean {
		const ctx = this.read();
		if (ctx.mode !== 'sale') return false;
		if (!ctx.isCashea && !ctx.order) return false;
		return hasCasheaDraftChanges(
			ctx.order,
			ctx.isCashea,
			this.draft,
			ctx.totalUsd,
			ctx.saleDateIso
		);
	}

	seed(plans: CasheaPlan[], totalUsd: number, order: CasheaOrderWithTranches | null): void {
		this.draft = createInitialCasheaSaleDraft(plans, totalUsd, order);
	}

	syncForTotal(totalUsd: number): void {
		const ctx = this.read();
		if (ctx.mode !== 'sale' || !ctx.isCashea || this.hasSettledTranches) return;
		this.draft = syncCasheaDraftForTotal(this.draft, ctx.plans, totalUsd);
	}

	payload(): SaleCasheaConfigInput | undefined {
		const ctx = this.read();
		if (ctx.mode !== 'sale' || !ctx.isCashea) return undefined;
		if (ctx.plans.length === 0 && !ctx.order) return undefined;
		return toSaleCasheaConfigInput(this.draft);
	}
}
