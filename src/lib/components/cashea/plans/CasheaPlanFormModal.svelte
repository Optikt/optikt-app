<script lang="ts">
	import { untrack } from 'svelte';
	import { X } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import TriggerTooltip from '$lib/components/ui/TriggerTooltip.svelte';
	import CasheaIsotipo from '$lib/components/branding/CasheaIsotipo.svelte';
	import {
		createCasheaPlanCommand,
		updateCasheaPlanCommand
	} from '$lib/remote/cashea/plans.remote';
	import type { CasheaPlan } from '$lib/server/db/schema/cashea';
	import {
		ALLOWED_CASHEA_INSTALLMENTS,
		type CasheaInstallmentCount
	} from '$lib/shared/enums/casheaTypes';
	import { getErrorMessage } from '$lib/utils/errors';
	import CasheaPlanPreviewCard from './CasheaPlanPreviewCard.svelte';
	import {
		createEmptyCasheaPlanDraft,
		draftFromCasheaPlan,
		getCasheaPlanMissingItems,
		isBlankNumeric,
		parsePct,
		parseSortOrder,
		simulateSampleOrder,
		suggestPlanCodeFromName,
		type CasheaPlanDraft
	} from './casheaPlanForm';

	interface Props {
		open: boolean;
		plan: CasheaPlan | null;
		onClose: () => void;
		onSaved: () => void;
	}

	let { open = $bindable(), plan, onClose, onSaved }: Props = $props();

	let draft = $state<CasheaPlanDraft>(createEmptyCasheaPlanDraft());
	let codeTouched = $state(false);
	let submitting = $state(false);
	let errorMessage = $state('');

	$effect(() => {
		if (open) {
			untrack(() => {
				draft = plan ? draftFromCasheaPlan(plan) : createEmptyCasheaPlanDraft();
				codeTouched = Boolean(plan);
				submitting = false;
				errorMessage = '';
			});
		}
	});

	const isEditing = $derived(plan !== null);
	const isLockedDefault = $derived(Boolean(plan?.isDefault));
	const missingItems = $derived(getCasheaPlanMissingItems(draft));
	const canSubmit = $derived(missingItems.length === 0 && !submitting);
	const preview = $derived(simulateSampleOrder(draft));

	function handleKeydown(event: KeyboardEvent) {
		if (open && event.key === 'Escape' && !submitting) onClose();
	}

	function handleNameInput(event: Event) {
		draft.name = (event.currentTarget as HTMLInputElement).value;
		if (!codeTouched && !isEditing) draft.code = suggestPlanCodeFromName(draft.name);
	}

	function handleCodeInput(event: Event) {
		codeTouched = true;
		draft.code = (event.currentTarget as HTMLInputElement).value.toUpperCase();
	}

	function handleActiveChange() {
		if (!draft.isActive) draft.isDefault = false;
	}

	function toggleInstallment(count: CasheaInstallmentCount) {
		if (draft.allowedInstallments.includes(count)) {
			if (draft.allowedInstallments.length === 1) return;
			const next = draft.allowedInstallments.filter((c) => c !== count);
			draft.allowedInstallments = next;
			if (draft.defaultInstallments === count) draft.defaultInstallments = next[0] ?? 3;
		} else {
			draft.allowedInstallments = [...draft.allowedInstallments, count].sort((a, b) => a - b);
		}
	}

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		if (!canSubmit || submitting) return;
		submitting = true;
		errorMessage = '';

		const payload = {
			code: draft.code.trim().toUpperCase(),
			name: draft.name.trim(),
			description: draft.description.trim(),
			techServiceRatePct: parsePct(draft.techServiceRatePct) ?? 0,
			factoringRatePct: parsePct(draft.factoringRatePct) ?? 0,
			ivaRatePct: parsePct(draft.ivaRatePct) ?? 16,
			islrRetentionRatePct: parsePct(draft.islrRetentionRatePct) ?? 2,
			allowedInstallments: draft.allowedInstallments,
			defaultInstallments: draft.defaultInstallments,
			defaultInitialPct: isBlankNumeric(draft.defaultInitialPct)
				? null
				: parsePct(draft.defaultInitialPct, 99.99),
			sortOrder: parseSortOrder(draft.sortOrder),
			isDefault: draft.isActive ? draft.isDefault : false,
			isActive: draft.isActive
		};

		try {
			const res = plan
				? await updateCasheaPlanCommand({ id: plan.id, ...payload })
				: await createCasheaPlanCommand(payload);

			if (!res.success) {
				errorMessage = res.error;
				toast.error(res.error);
				return;
			}
			toast.success(plan ? 'Plan Cashea actualizado' : 'Plan Cashea creado');
			onSaved();
		} catch (error) {
			const msg = getErrorMessage(error, 'No se pudo guardar el plan Cashea');
			errorMessage = msg;
			toast.error(msg);
		} finally {
			submitting = false;
		}
	}

	const inputClass =
		'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20 focus:outline-none';
	const labelClass = 'mb-1 block text-xs font-semibold tracking-wide text-slate-600 uppercase';
</script>

<svelte:window onkeydown={handleKeydown} />

{#if open}
	<div
		class="fixed inset-0 z-50 flex items-end justify-center bg-brand-navy/45 p-2 backdrop-blur-[2px] sm:items-center sm:p-4"
		role="dialog"
		aria-modal="true"
		aria-labelledby="cashea-plan-modal-title"
	>
		<form
			onsubmit={handleSubmit}
			class="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
		>
			<div class="flex items-center justify-between gap-3 bg-brand-navy px-5 py-4 text-white">
				<div class="flex min-w-0 items-center gap-3">
					<CasheaIsotipo class="h-8 w-8 shrink-0" />
					<div class="min-w-0">
						<p class="text-[11px] font-semibold tracking-widest text-white/70 uppercase">
							Catálogo Cashea
						</p>
						<h2 id="cashea-plan-modal-title" class="truncate text-lg font-semibold">
							{isEditing ? 'Editar plan Cashea' : 'Nuevo plan Cashea'}
						</h2>
					</div>
				</div>
				<button
					type="button"
					onclick={onClose}
					class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-white ring-1 ring-white/30 transition-colors hover:bg-white/25"
					aria-label="Cerrar modal"
				>
					<X class="h-4 w-4" />
				</button>
			</div>

			<div class="space-y-4 overflow-y-auto p-5">
				{#if errorMessage}
					<div
						class="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700"
					>
						{errorMessage}
					</div>
				{/if}

				<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
					<div>
						<label for="cashea-plan-name" class={labelClass}>Nombre del plan</label>
						<input id="cashea-plan-name" type="text" required value={draft.name} oninput={handleNameInput} placeholder="Ej: Estándar (5% + 4%)" class={inputClass} />
					</div>
					<div>
						<label for="cashea-plan-code" class={labelClass}>Código único</label>
						<input id="cashea-plan-code" type="text" required value={draft.code} oninput={handleCodeInput} placeholder="STANDARD_5_4" class="{inputClass} font-mono uppercase" />
					</div>
				</div>

				<div>
					<label for="cashea-plan-desc" class={labelClass}>Descripción (opcional)</label>
					<input id="cashea-plan-desc" type="text" bind:value={draft.description} placeholder="Canal o condiciones de la campaña..." class={inputClass} />
				</div>

				<div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
					<div>
						<label for="cashea-tech-pct" class={labelClass}>% Serv. Tec.</label>
						<input id="cashea-tech-pct" type="number" step="0.01" min="0" max="100" bind:value={draft.techServiceRatePct} class="{inputClass} font-mono tabular-nums" />
					</div>
					<div>
						<label for="cashea-fac-pct" class={labelClass}>% Factoring</label>
						<input id="cashea-fac-pct" type="number" step="0.01" min="0" max="100" bind:value={draft.factoringRatePct} class="{inputClass} font-mono tabular-nums" />
					</div>
					<div>
						<label for="cashea-iva-pct" class={labelClass}>% IVA</label>
						<input id="cashea-iva-pct" type="number" step="0.01" min="0" max="100" bind:value={draft.ivaRatePct} class="{inputClass} font-mono tabular-nums" />
					</div>
					<div>
						<label for="cashea-islr-pct" class={labelClass}>% Ret. ISLR</label>
						<input id="cashea-islr-pct" type="number" step="0.01" min="0" max="100" bind:value={draft.islrRetentionRatePct} class="{inputClass} font-mono tabular-nums" />
					</div>
				</div>

				<div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
					<div>
						<span class={labelClass}>Cuotas permitidas</span>
						<div class="flex gap-2">
							{#each ALLOWED_CASHEA_INSTALLMENTS as inst (inst)}
								{@const selected = draft.allowedInstallments.includes(inst)}
								<button
									type="button"
									onclick={() => toggleInstallment(inst)}
									aria-pressed={selected}
									class="flex-1 rounded-lg border px-3 py-2 font-mono text-xs font-semibold transition-colors {selected
										? 'border-brand-navy bg-brand-navy text-white'
										: 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'}"
								>
									{inst}c
								</button>
							{/each}
						</div>
					</div>
					<div>
						<label for="cashea-default-inst" class={labelClass}>Cuotas por defecto</label>
						<select id="cashea-default-inst" bind:value={draft.defaultInstallments} class="{inputClass} font-mono">
							{#each draft.allowedInstallments as inst (inst)}
								<option value={inst}>{inst} cuotas</option>
							{/each}
						</select>
					</div>
					<div>
						<label for="cashea-init-pct" class={labelClass}>% Inicial sugerida</label>
						<input id="cashea-init-pct" type="number" step="0.01" min="0" max="99.99" bind:value={draft.defaultInitialPct} placeholder="Vacío = variable" class="{inputClass} font-mono tabular-nums" />
					</div>
				</div>

				<div class="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
					<label class="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
						<input type="checkbox" bind:checked={draft.isActive} onchange={handleActiveChange} disabled={isLockedDefault} class="h-4 w-4 rounded border-slate-300 accent-brand-navy" />
						<span>Plan activo para ventas nuevas</span>
					</label>
					<label class="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
						<input type="checkbox" bind:checked={draft.isDefault} disabled={!draft.isActive || isLockedDefault} class="h-4 w-4 rounded border-slate-300 accent-brand-navy" />
						<span>Plan predeterminado</span>
					</label>
				</div>

				<CasheaPlanPreviewCard installmentsCount={draft.defaultInstallments} {preview} />
			</div>

			<div class="flex items-center justify-end gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
				<button
					type="button"
					onclick={onClose}
					class="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
				>
					Cancelar
				</button>

				{#snippet saveTrigger({ props }: { props: Record<string, unknown> })}
					<button
						{...props}
						type="submit"
						aria-disabled={!canSubmit}
						class="rounded-lg bg-brand-navy px-4 py-2 text-sm font-semibold text-white transition-colors {canSubmit
							? 'hover:bg-brand-navy/90'
							: 'cursor-not-allowed opacity-50'}"
					>
						{submitting ? 'Guardando...' : isEditing ? 'Guardar cambios' : 'Crear plan'}
					</button>
				{/snippet}

				<TriggerTooltip
					title={missingItems.length > 0 ? 'Falta completar:' : undefined}
					items={missingItems}
					text={missingItems.length === 0 ? 'Todo listo para guardar el plan' : undefined}
					trigger={saveTrigger}
				/>
			</div>
		</form>
	</div>
{/if}
