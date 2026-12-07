<script lang="ts">
	import { untrack } from 'svelte';
	import { Plus } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import SearchInput from '$lib/components/ui/SearchInput.svelte';
	import CasheaIsotipo from '$lib/components/branding/CasheaIsotipo.svelte';
	import CasheaPlansTable from '$lib/components/cashea/plans/CasheaPlansTable.svelte';
	import CasheaPlanFormModal from '$lib/components/cashea/plans/CasheaPlanFormModal.svelte';
	import { listCasheaPlans } from '$lib/remote/cashea/plans.remote';
	import type { CasheaPlan } from '$lib/server/db/schema/cashea';
	import { getErrorMessage } from '$lib/utils/errors';

	let { data } = $props();
	const initialPlans = untrack(() => data.initialPlans);

	let allLoadedPlans = $state<CasheaPlan[]>(initialPlans);
	let loading = $state(false);
	let search = $state('');
	let includeInactive = $state(true);

	let showFormModal = $state(false);
	let selectedPlan = $state<CasheaPlan | null>(null);
	let reloadSeq = 0;

	const visiblePlans = $derived.by(() => {
		const needle = search.trim().toLowerCase();
		return allLoadedPlans.filter((plan) => {
			if (!includeInactive && !plan.isActive) return false;
			if (!needle) return true;
			return (
				plan.name.toLowerCase().includes(needle) ||
				plan.code.toLowerCase().includes(needle) ||
				(plan.description?.toLowerCase().includes(needle) ?? false)
			);
		});
	});
	const activeCount = $derived(allLoadedPlans.filter((p) => p.isActive).length);
	const inactiveCount = $derived(allLoadedPlans.filter((p) => !p.isActive).length);
	const defaultPlan = $derived(allLoadedPlans.find((p) => p.isDefault && p.isActive) ?? null);

	async function reloadPlans() {
		const seq = ++reloadSeq;
		loading = true;
		try {
			const fresh = await listCasheaPlans({ includeInactive: true });
			if (seq === reloadSeq) {
				allLoadedPlans = fresh;
			}
		} catch (error) {
			if (seq === reloadSeq) {
				toast.error(getErrorMessage(error, 'Error cargando planes de Cashea'));
			}
		} finally {
			if (seq === reloadSeq) {
				loading = false;
			}
		}
	}

	function openCreateModal() {
		selectedPlan = null;
		showFormModal = true;
	}

	function openEditModal(plan: CasheaPlan) {
		selectedPlan = plan;
		showFormModal = true;
	}

	function handleModalSaved() {
		showFormModal = false;
		selectedPlan = null;
		void reloadPlans();
	}
</script>

<svelte:head>
	<title>Planes Cashea - Optikt</title>
</svelte:head>

<div class="mx-auto w-full max-w-[1440px] space-y-6 p-6">
	<div class="flex flex-wrap items-start justify-between gap-4">
		<div class="flex items-center gap-3.5">
			<div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-navy p-2">
				<CasheaIsotipo class="h-full w-full" />
			</div>
			<div>
				<p class="text-[11px] font-semibold tracking-widest text-slate-500 uppercase">
					Módulo Cashea · Configuración
				</p>
				<h1 class="text-2xl font-semibold tracking-[-0.02em] text-slate-900">
					Planes y Campañas Cashea
				</h1>
				<p class="mt-0.5 text-sm text-slate-500">
					Tasas de servicio tecnológico, factoring y modalidades que se congelan como snapshot en
					cada orden.
				</p>
			</div>
		</div>

		<button
			type="button"
			onclick={openCreateModal}
			class="inline-flex items-center gap-2 rounded-lg bg-brand-navy px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-navy/90"
		>
			<Plus class="h-4 w-4" />
			Nuevo Plan
		</button>
	</div>

	<div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
		<div class="rounded-xl border border-slate-200 bg-white p-4">
			<p class="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
				Planes activos
			</p>
			<p class="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
				{activeCount}
			</p>
			<p class="mt-0.5 text-xs text-slate-500">Disponibles en el wizard de ventas</p>
		</div>

		<div class="rounded-xl border border-slate-200 bg-white p-4">
			<p class="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
				Plan predeterminado
			</p>
			<p class="mt-1 truncate text-base font-semibold text-brand-navy">
				{defaultPlan ? defaultPlan.name : 'Sin asignar'}
			</p>
			<p class="mt-1 font-mono text-xs text-slate-500 tabular-nums">
				{#if defaultPlan}
					{defaultPlan.techServiceRatePct}% Serv. Tec. + {defaultPlan.factoringRatePct}% Factoring
				{:else}
					Seleccione un plan activo
				{/if}
			</p>
		</div>

		<div class="rounded-xl border border-slate-200 bg-white p-4">
			<p class="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
				Históricos / Inactivos
			</p>
			<p class="mt-1 font-mono text-2xl font-semibold text-slate-700 tabular-nums">
				{inactiveCount}
			</p>
			<p class="mt-0.5 text-xs text-slate-500">Conservados para auditoría y migración</p>
		</div>
	</div>

	<div
		class="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4"
	>
		<SearchInput
			bind:value={search}
			placeholder="Buscar plan por nombre o código..."
			class="min-w-64 flex-1"
		/>

		<label class="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
			<input
				type="checkbox"
				bind:checked={includeInactive}
				class="h-4 w-4 rounded border-slate-300 accent-brand-navy"
			/>
			<span>Mostrar planes históricos / inactivos ({inactiveCount})</span>
		</label>
	</div>

	<CasheaPlansTable
		plans={visiblePlans}
		{loading}
		onEdit={openEditModal}
		onChanged={() => void reloadPlans()}
	/>
</div>

<CasheaPlanFormModal
	bind:open={showFormModal}
	plan={selectedPlan}
	onClose={() => {
		showFormModal = false;
		selectedPlan = null;
	}}
	onSaved={handleModalSaved}
/>
