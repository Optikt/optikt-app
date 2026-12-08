<script lang="ts">
	import CasheaIsotipo from '$lib/components/branding/CasheaIsotipo.svelte';
	import type { CasheaOrder, CasheaPlan } from '$lib/server/db/schema/cashea';
	import {
		ALLOWED_CASHEA_INSTALLMENTS,
		type CasheaInstallmentCount
	} from '$lib/shared/enums/casheaTypes';
	import { formatDateOnly, formatPrice } from '$lib/utils/format';
	import {
		QUICK_INITIAL_PERCENTS,
		applyInitialPercentToDraft,
		applyPlanToCasheaDraft,
		getCasheaSaleDraftErrors,
		previewCasheaSaleDraft,
		type CasheaSaleDraft
	} from './casheaSaleDraft';

	interface Props {
		plans: CasheaPlan[];
		draft: CasheaSaleDraft;
		totalUsd: number;
		orderDateIso: string;
		existingOrder?: CasheaOrder | null;
		paidAmountBcvUsd?: number;
		locked?: boolean;
		compact?: boolean;
	}

	let {
		plans,
		draft = $bindable(),
		totalUsd,
		orderDateIso,
		existingOrder = null,
		paidAmountBcvUsd = 0,
		locked = false,
		compact = false
	}: Props = $props();

	const selectedPlan = $derived(plans.find((p) => p.id === draft.planId) ?? null);
	const allowedInstallments = $derived.by((): CasheaInstallmentCount[] => {
		if (selectedPlan) {
			return selectedPlan.allowedInstallments.filter((v): v is CasheaInstallmentCount =>
				(ALLOWED_CASHEA_INSTALLMENTS as readonly number[]).includes(v)
			);
		}
		return [draft.installmentsCount];
	});
	const errors = $derived(
		getCasheaSaleDraftErrors(draft, plans, totalUsd, { existing: existingOrder, paidAmountBcvUsd })
	);
	const preview = $derived(
		previewCasheaSaleDraft(draft, plans, totalUsd, orderDateIso, existingOrder)
	);
	const hasHistoricalPlanOption = $derived(
		Boolean(existingOrder) && !plans.some((p) => p.id === existingOrder?.planId)
	);

	function handlePlanChange(event: Event) {
		if (locked) return;
		const id = (event.currentTarget as HTMLSelectElement).value;
		const nextPlan = plans.find((p) => p.id === id);
		if (nextPlan) {
			draft = applyPlanToCasheaDraft(draft, nextPlan, totalUsd);
		}
	}

	function handleInstallmentPick(inst: CasheaInstallmentCount) {
		if (locked) return;
		draft = { ...draft, installmentsCount: inst };
	}

	function handleInitialInput() {
		if (!draft.initialTouched || draft.financedAnchorUsd !== null) {
			draft = { ...draft, initialTouched: true, financedAnchorUsd: null };
		}
	}
</script>

<div
	class="rounded-xl border border-brand-gold/50 bg-brand-gold/5 {compact ? 'p-3' : 'p-4'} space-y-3"
>
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div class="flex items-center gap-2">
			<span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-navy p-1">
				<CasheaIsotipo class="h-full w-full" />
			</span>
			<div>
				<p class="text-xs font-bold tracking-wide text-brand-navy uppercase">
					Configuración Cashea
				</p>
				{#if locked}
					<p class="text-[11px] font-medium text-amber-700">
						Tiene al menos un tramo conciliado · solo referencia editable
					</p>
				{/if}
			</div>
		</div>

		{#if preview}
			<span
				class="rounded-md bg-brand-navy px-2.5 py-1 font-mono text-xs font-semibold text-white tabular-nums"
			>
				Financiado: {formatPrice(preview.financedAmountUsd)}
			</span>
		{/if}
	</div>

	<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
		<div>
			<label
				for="cashea-sale-plan"
				class="mb-1 block text-[11px] font-semibold tracking-wide text-slate-600 uppercase"
			>
				Plan / Campaña
			</label>
			<select
				id="cashea-sale-plan"
				value={draft.planId}
				onchange={handlePlanChange}
				disabled={locked}
				class="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
			>
				{#if hasHistoricalPlanOption && existingOrder}
					<option value={existingOrder.planId}>
						{existingOrder.snapshotPlanName} (Histórico)
					</option>
				{/if}
				{#each plans as plan (plan.id)}
					<option value={plan.id}>
						{plan.name}{plan.isDefault ? ' ★' : ''}
					</option>
				{/each}
			</select>
		</div>

		<div>
			<span class="mb-1 block text-[11px] font-semibold tracking-wide text-slate-600 uppercase">
				Cuotas
			</span>
			<div class="flex gap-1.5">
				{#each allowedInstallments as inst (inst)}
					{@const active = draft.installmentsCount === inst}
					<button
						type="button"
						disabled={locked}
						aria-pressed={active}
						onclick={() => handleInstallmentPick(inst)}
						class="flex-1 rounded-lg border px-2.5 py-2 font-mono text-xs font-semibold transition-colors disabled:opacity-50 {active
							? 'border-brand-navy bg-brand-navy text-white'
							: 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}"
					>
						{inst} cuotas
					</button>
				{/each}
			</div>
		</div>
	</div>

	<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
		<div>
			<div class="mb-1 flex items-center justify-between gap-2">
				<label
					for="cashea-sale-initial"
					class="text-[11px] font-semibold tracking-wide text-slate-600 uppercase"
				>
					Inicial en tienda (USD)
				</label>
				{#if !locked}
					<div class="flex gap-1">
						{#each QUICK_INITIAL_PERCENTS as pct (pct)}
							<button
								type="button"
								onclick={() => (draft = applyInitialPercentToDraft(draft, pct, totalUsd))}
								class="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600 ring-1 ring-slate-200 transition-colors hover:bg-brand-navy hover:text-white"
							>
								{pct}%
							</button>
						{/each}
					</div>
				{/if}
			</div>
			<input
				id="cashea-sale-initial"
				type="number"
				step="0.01"
				min="0"
				disabled={locked}
				bind:value={draft.initialAmountUsd}
				oninput={handleInitialInput}
				class="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
			/>
		</div>

		<div>
			<label
				for="cashea-sale-ref"
				class="mb-1 block text-[11px] font-semibold tracking-wide text-slate-600 uppercase"
			>
				Referencia Cashea (opcional)
			</label>
			<input
				id="cashea-sale-ref"
				type="text"
				maxlength="100"
				bind:value={draft.casheaReference}
				placeholder="Ej: #Orden en app Cashea"
				class="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20 focus:outline-none"
			/>
		</div>
	</div>

	{#if errors.length > 0}
		<div class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
			{#each errors as err (err)}
				<p>{err}</p>
			{/each}
		</div>
	{:else if preview}
		<div class="rounded-lg border border-slate-200 bg-white p-2.5 text-xs">
			<div class="flex flex-wrap items-center justify-between gap-2 text-slate-600">
				<span>
					Inicial tienda: <strong class="font-mono text-slate-900">
						{formatPrice(preview.initialAmountUsd)}
					</strong>
				</span>
				<span>
					Cashea ({preview.tranchesCount}
					{preview.tranchesCount === 1 ? 'tramo' : 'tramos'}):
					<strong class="font-mono text-brand-navy">
						{formatPrice(preview.financedAmountUsd)}
					</strong>
				</span>
				<span>
					Neto est. banco:
					<strong class="font-mono text-emerald-700">
						{formatPrice(preview.totalExpectedNetUsd)}
					</strong>
				</span>
			</div>
			<div class="mt-2 space-y-1 border-t border-slate-100 pt-2">
				{#each preview.tranches as tranche (tranche.trancheNumber)}
					<div class="flex items-center justify-between gap-2 text-[11px] text-slate-600">
						<span>
							Tramo {tranche.trancheNumber}/{preview.tranchesCount} · Corte
							{formatDateOnly(tranche.cycleStartDate, {
								day: '2-digit',
								month: 'short'
							})}–{formatDateOnly(tranche.cycleEndDate, { day: '2-digit', month: 'short' })}
						</span>
						<span class="font-mono tabular-nums">
							{formatPrice(tranche.grossAmountUsd)} · pago est.
							{formatDateOnly(tranche.expectedPayoutDate, { day: '2-digit', month: 'short' })}
						</span>
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>
