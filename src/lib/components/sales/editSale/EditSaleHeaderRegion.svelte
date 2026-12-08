<script lang="ts">
	import type { QuoteWithRelations } from '$lib/server/db/queries/quotes/types';
	import type { SaleWithRelations } from '$lib/server/db/queries/sales/types';
	import { formatQuoteNumber } from '$lib/components/quotes/list/quoteListDisplay';
	import EditSaleModalHeader from './EditSaleModalHeader.svelte';
	import EditSaleMetaBar from './EditSaleMetaBar.svelte';

	interface Props {
		mode: 'sale' | 'quote';
		quote?: QuoteWithRelations;
		sale?: SaleWithRelations;
		view: 'list' | 'editor';
		isCashea: boolean;
		casheaDisabled: boolean;
		saleDate: string;
		notes: string;
		validUntil: string;
		saving: boolean;
		onClose: () => void;
	}

	let {
		mode,
		quote,
		sale,
		view,
		isCashea = $bindable(),
		casheaDisabled,
		saleDate = $bindable(),
		notes = $bindable(),
		validUntil = $bindable(),
		saving,
		onClose
	}: Props = $props();
</script>

{#if mode === 'quote' && quote}
	<EditSaleModalHeader
		orderNumber={0}
		numberLabel={formatQuoteNumber(quote.quoteNumber)}
		title="Modificar presupuesto"
		entityNoun="presupuesto"
		customer={quote.customer}
		bind:isCashea
		{saving}
		{onClose}
	/>
	{#if view === 'list'}
		<EditSaleMetaBar bind:saleDate bind:notes bind:validUntil showValidUntil={true} />
	{/if}
{:else if sale}
	<EditSaleModalHeader
		orderNumber={sale.orderNumber}
		customer={sale.customer}
		bind:isCashea
		{casheaDisabled}
		casheaDisabledReason="No se puede quitar Cashea: ya tiene tramos conciliados."
		{saving}
		{onClose}
	/>
	{#if view === 'list'}
		<EditSaleMetaBar bind:saleDate bind:notes />
	{/if}
{/if}
