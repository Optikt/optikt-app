<script lang="ts">
	import type { CasheaOrderWithTranches } from '$lib/server/db/queries/cashea/orders';
	import type { CasheaPlan } from '$lib/server/db/schema/cashea';
	import type { EditSaleCashea } from './editSaleCashea.svelte';
	import CasheaFinancingForm from './CasheaFinancingForm.svelte';

	interface Props {
		cashea: EditSaleCashea;
		plans: CasheaPlan[];
		existingOrder: CasheaOrderWithTranches | null;
		totalUsd: number;
		orderDateIso: string;
		paidAmountBcvUsd: number;
	}

	let { cashea, plans, existingOrder, totalUsd, orderDateIso, paidAmountBcvUsd }: Props = $props();
</script>

{#if plans.length > 0 || existingOrder}
	<div class="px-4 pb-4">
		{#if cashea.isLegacyUnconfigured}
			<div
				class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900"
			>
				<span>
					Esta venta Cashea fue registrada antes del módulo de tramos. Puedes guardar otros cambios
					sin alterarla o configurar su financiamiento ahora.
				</span>
				<button
					type="button"
					onclick={() => cashea.enableLegacyConfig()}
					class="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-semibold text-amber-950 transition-colors hover:bg-amber-100"
				>
					Configurar financiamiento
				</button>
			</div>
		{:else}
			<CasheaFinancingForm
				{plans}
				bind:draft={cashea.draft}
				{totalUsd}
				{orderDateIso}
				{existingOrder}
				{paidAmountBcvUsd}
				locked={cashea.hasSettledTranches}
				compact
			/>
		{/if}
	</div>
{/if}
