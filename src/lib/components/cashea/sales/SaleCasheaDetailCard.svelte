<script lang="ts">
	import { resolve } from '$app/paths';
	import { ArrowUpRight } from '@lucide/svelte';
	import CasheaIsotipo from '$lib/components/branding/CasheaIsotipo.svelte';
	import AppBadge from '$lib/components/ui/badges/AppBadge.svelte';
	import type { CasheaOrderWithTranches } from '$lib/server/db/queries/cashea/orders';
	import {
		CASHEA_ORDER_STATUS_COLORS,
		CASHEA_ORDER_STATUS_LABELS,
		CASHEA_TRANCHE_STATUS_COLORS,
		CASHEA_TRANCHE_STATUS_LABELS,
		type CasheaOrderStatus,
		type CasheaTrancheStatus
	} from '$lib/shared/enums/casheaTypes';
	import { formatDateOnly, formatPrice } from '$lib/utils/format';

	interface Props {
		order: CasheaOrderWithTranches;
		canOpenCasheaModule?: boolean;
	}

	let { order, canOpenCasheaModule = false }: Props = $props();

	const orderBadgeVariant = $derived(
		CASHEA_ORDER_STATUS_COLORS[order.status as CasheaOrderStatus] ?? 'neutral'
	);
	const orderStatusLabel = $derived(
		CASHEA_ORDER_STATUS_LABELS[order.status as CasheaOrderStatus] ?? order.status
	);
</script>

<section class="overflow-hidden rounded-xl border border-outline-variant/40 bg-white shadow-sm">
	<div
		class="flex items-center justify-between gap-2 border-b border-outline-variant/25 bg-brand-navy px-4 py-3 text-white"
	>
		<div class="flex min-w-0 items-center gap-2.5">
			<span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/10 p-1">
				<CasheaIsotipo class="h-full w-full" />
			</span>
			<div class="min-w-0">
				<p class="truncate text-sm font-bold">Financiamiento Cashea</p>
				<p class="truncate text-[11px] text-white/75">
					{order.snapshotPlanName} · {order.installmentsCount} cuotas
				</p>
			</div>
		</div>
		<AppBadge variant={orderBadgeVariant}>{orderStatusLabel}</AppBadge>
	</div>

	<div class="space-y-3 p-4">
		<div class="grid grid-cols-3 gap-2 rounded-lg bg-surface-container-low p-2.5 text-center">
			<div>
				<p class="text-[10px] font-semibold tracking-wider text-outline uppercase">Inicial</p>
				<p class="mt-0.5 font-mono text-xs font-bold text-on-surface tabular-nums">
					{formatPrice(order.initialAmountUsd)}
				</p>
			</div>
			<div>
				<p class="text-[10px] font-semibold tracking-wider text-outline uppercase">Financiado</p>
				<p class="mt-0.5 font-mono text-xs font-bold text-brand-navy tabular-nums">
					{formatPrice(order.financedAmountUsd)}
				</p>
			</div>
			<div>
				<p class="text-[10px] font-semibold tracking-wider text-outline uppercase">Neto est.</p>
				<p class="mt-0.5 font-mono text-xs font-bold text-emerald-700 tabular-nums">
					{formatPrice(order.totalExpectedNetUsd)}
				</p>
			</div>
		</div>

		{#if order.casheaReference}
			<p class="text-xs text-on-surface-variant">
				Referencia: <span class="font-mono font-semibold text-on-surface">
					{order.casheaReference}
				</span>
			</p>
		{/if}

		<div class="space-y-2">
			<p class="text-[11px] font-semibold tracking-wider text-outline uppercase">
				Tramos ({order.tranches.length})
			</p>
			{#each order.tranches as tranche (tranche.id)}
				{@const variant =
					CASHEA_TRANCHE_STATUS_COLORS[tranche.status as CasheaTrancheStatus] ?? 'neutral'}
				{@const label =
					CASHEA_TRANCHE_STATUS_LABELS[tranche.status as CasheaTrancheStatus] ?? tranche.status}
				<div
					class="flex items-center justify-between gap-2 rounded-lg border border-outline-variant/40 px-3 py-2 text-xs"
				>
					<div class="min-w-0">
						<p class="font-semibold text-on-surface">
							Tramo {tranche.trancheNumber}/{order.tranchesCount}
							<span class="font-mono font-normal text-on-surface-variant tabular-nums">
								· {formatPrice(tranche.grossAmountUsd)}
							</span>
						</p>
						<p class="text-[11px] text-on-surface-variant">
							Corte {formatDateOnly(tranche.cycleStartDate, {
								day: '2-digit',
								month: 'short'
							})}–{formatDateOnly(tranche.cycleEndDate, { day: '2-digit', month: 'short' })} · Pago est.
							{formatDateOnly(tranche.expectedPayoutDate, {
								day: '2-digit',
								month: 'short'
							})}
						</p>
					</div>
					<AppBadge {variant}>{label}</AppBadge>
				</div>
			{/each}
		</div>

		{#if canOpenCasheaModule}
			<a
				href={resolve('/cashea')}
				class="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-outline-variant/60 px-3 py-2 text-xs font-semibold text-brand-navy transition-colors hover:bg-surface-container-low"
			>
				Ver lotes en módulo Cashea
				<ArrowUpRight class="h-3.5 w-3.5" />
			</a>
		{/if}
	</div>
</section>
