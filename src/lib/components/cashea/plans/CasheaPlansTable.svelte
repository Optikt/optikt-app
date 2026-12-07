<script lang="ts">
	import { History, Pencil, Power, Star } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import AppBadge from '$lib/components/ui/badges/AppBadge.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import TriggerTooltip from '$lib/components/ui/TriggerTooltip.svelte';
	import ChangeHistoryModal from '$lib/components/history/ChangeHistoryModal.svelte';
	import {
		setDefaultCasheaPlanCommand,
		toggleCasheaPlanActiveCommand
	} from '$lib/remote/cashea/plans.remote';
	import type { CasheaPlan } from '$lib/server/db/schema/cashea';
	import { getErrorMessage } from '$lib/utils/errors';

	interface Props {
		plans: CasheaPlan[];
		loading?: boolean;
		onEdit: (plan: CasheaPlan) => void;
		onChanged: () => void;
	}

	let { plans, loading = false, onEdit, onChanged }: Props = $props();

	let busyId = $state<string | null>(null);
	let historyPlan = $state<CasheaPlan | null>(null);
	let showHistory = $state(false);

	function formatPctValue(value: number): string {
		return `${Number(value.toFixed(2))}%`;
	}

	function formatInitialLabel(pct: number | null): string {
		if (pct === null) return 'Variable (por nivel)';
		if (pct === 0) return '0% (Sin inicial)';
		return `${Number(pct.toFixed(2))}%`;
	}

	function openHistory(plan: CasheaPlan) {
		historyPlan = plan;
		showHistory = true;
	}

	async function handleSetDefault(plan: CasheaPlan) {
		if (busyId || plan.isDefault || !plan.isActive) return;
		busyId = plan.id;
		try {
			const res = await setDefaultCasheaPlanCommand({ id: plan.id });
			if (!res.success) {
				toast.error(res.error);
				return;
			}
			toast.success(`"${plan.name}" es ahora el plan predeterminado`);
			onChanged();
		} catch (error) {
			toast.error(getErrorMessage(error, 'Error cambiando plan predeterminado'));
		} finally {
			busyId = null;
		}
	}

	async function handleToggleActive(plan: CasheaPlan) {
		if (busyId || plan.isDefault) return;
		busyId = plan.id;
		const nextActive = !plan.isActive;
		try {
			const res = await toggleCasheaPlanActiveCommand({ id: plan.id, isActive: nextActive });
			if (!res.success) {
				toast.error(res.error);
				return;
			}
			toast.success(nextActive ? `Plan "${plan.name}" activado` : `Plan "${plan.name}" desactivado`);
			onChanged();
		} catch (error) {
			toast.error(getErrorMessage(error, 'Error cambiando estado del plan'));
		} finally {
			busyId = null;
		}
	}
</script>

{#if plans.length === 0}
	<div class="rounded-xl border border-slate-200 bg-white p-8">
		<EmptyState message="No se encontraron planes Cashea que coincidan con los filtros actuales." />
	</div>
{:else}
	<div class="overflow-hidden rounded-xl border border-slate-200 bg-white {loading ? 'opacity-65' : ''}">
		<div class="overflow-x-auto">
			<table class="w-full border-collapse text-left text-sm">
				<thead>
					<tr class="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
						<th class="px-4 py-3">Plan / Código</th>
						<th class="px-4 py-3 text-right">Comisiones</th>
						<th class="px-4 py-3 text-right">IVA / ISLR</th>
						<th class="px-4 py-3">Cuotas</th>
						<th class="px-4 py-3">Inicial sugerida</th>
						<th class="px-4 py-3">Estado</th>
						<th class="px-4 py-3 text-right">Acciones</th>
					</tr>
				</thead>
				<tbody class="divide-y divide-slate-100">
					{#each plans as plan (plan.id)}
						{@const isBusy = busyId === plan.id}
						<tr class="transition-colors hover:bg-slate-50/70 {!plan.isActive ? 'bg-slate-50/40 text-slate-500' : ''}">
							<td class="px-4 py-3.5">
								<div class="flex flex-wrap items-center gap-2">
									<span class="font-semibold text-slate-900">{plan.name}</span>
									{#if plan.isDefault}
										<span class="inline-flex items-center gap-1 rounded-md bg-brand-gold/25 px-2 py-0.5 text-[11px] font-semibold text-brand-navy">
											<Star class="h-3 w-3 fill-current" />
											Predeterminado
										</span>
									{/if}
								</div>
								<p class="mt-0.5 font-mono text-xs text-slate-500">{plan.code}</p>
								{#if plan.description}
									<p class="mt-1 text-xs text-slate-500">{plan.description}</p>
								{/if}
							</td>

							<td class="px-4 py-3.5 text-right font-mono text-xs tabular-nums">
								<div class="font-semibold text-slate-900">
									{formatPctValue(plan.techServiceRatePct)} + {formatPctValue(plan.factoringRatePct)}
								</div>
								<div class="text-[11px] text-slate-500">Serv. Tec. · Factoring</div>
							</td>

							<td class="px-4 py-3.5 text-right font-mono text-xs text-slate-600 tabular-nums">
								+{formatPctValue(plan.ivaRatePct)} / -{formatPctValue(plan.islrRetentionRatePct)}
							</td>

							<td class="px-4 py-3.5">
								<div class="flex flex-wrap gap-1">
									{#each plan.allowedInstallments as inst (inst)}
										<span
											class="rounded-md px-2 py-0.5 font-mono text-xs font-semibold tabular-nums {inst ===
											plan.defaultInstallments
												? 'bg-brand-navy text-white'
												: 'bg-slate-100 text-slate-700'}"
										>
											{inst}c
										</span>
									{/each}
								</div>
							</td>

							<td class="px-4 py-3.5 font-mono text-xs text-slate-700 tabular-nums">
								{formatInitialLabel(plan.defaultInitialPct)}
							</td>

							<td class="px-4 py-3.5">
								{#if plan.isActive}
									<AppBadge variant="success">Activo</AppBadge>
								{:else}
									<AppBadge variant="neutral">Histórico / Inactivo</AppBadge>
								{/if}
							</td>

							<td class="px-4 py-3.5">
								<div class="flex items-center justify-end gap-1">
									<button
										type="button"
										onclick={() => onEdit(plan)}
										class="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-brand-navy"
										aria-label="Editar plan {plan.name}"
									>
										<Pencil class="h-4 w-4" />
									</button>

									{#if plan.isActive && !plan.isDefault}
										<button
											type="button"
											onclick={() => handleSetDefault(plan)}
											disabled={isBusy}
											class="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-amber-50 hover:text-amber-700 disabled:opacity-40"
											aria-label="Marcar {plan.name} como predeterminado"
										>
											<Star class="h-4 w-4" />
										</button>
									{/if}

									{#snippet toggleTrigger({ props }: { props: Record<string, unknown> })}
										<button
											{...props}
											type="button"
											aria-disabled={plan.isDefault || isBusy}
											onclick={() => handleToggleActive(plan)}
											aria-label={plan.isActive ? `Desactivar ${plan.name}` : `Activar ${plan.name}`}
											class="inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors {plan.isDefault
												? 'cursor-not-allowed text-slate-300'
												: plan.isActive
													? 'text-slate-600 hover:bg-rose-50 hover:text-rose-700'
													: 'text-emerald-700 hover:bg-emerald-50'}"
										>
											<Power class="h-4 w-4" />
										</button>
									{/snippet}

									<TriggerTooltip
										text={plan.isDefault
											? 'Asigna otro plan como predeterminado antes de desactivar este plan'
											: plan.isActive
												? 'Desactivar plan (se conserva intacto para órdenes históricas)'
												: 'Reactivar plan para nuevas ventas'}
										trigger={toggleTrigger}
									/>

									<button
										type="button"
										onclick={() => openHistory(plan)}
										class="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-brand-navy"
										aria-label="Ver historial de {plan.name}"
									>
										<History class="h-4 w-4" />
									</button>
								</div>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</div>
{/if}

{#if historyPlan}
	<ChangeHistoryModal
		bind:open={showHistory}
		title={historyPlan.name}
		entityType="cashea_plan"
		entityId={historyPlan.id}
		onClose={() => (historyPlan = null)}
	/>
{/if}
