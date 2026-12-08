<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { createSale } from '$lib/remote/sales/commands.remote';
	import { getNextOrderNumberCommand } from '$lib/remote/sales/status.remote';
	import { getLatestCustomerPrescription } from '$lib/remote/prescriptions.remote';
	import { getErrorMessage, dateToISODateString, logger } from '$lib/utils';
	import { isDiscountValueValid } from '$lib/utils';
	import { nowUTC, fromISODate, toUTCString } from '$lib/dates';
	import { DiscountType, type DiscountType as DiscountTypeEnum } from '$lib/shared/enums';
	import type { Customer, Prescription, Supplier } from '$lib/server/db/schema';
	import type { CasheaPlan } from '$lib/server/db/schema/cashea';
	import {
		createInitialCasheaSaleDraft,
		getCasheaSaleDraftErrors,
		syncCasheaDraftForTotal,
		toSaleCasheaConfigInput,
		type CasheaSaleDraft
	} from '$lib/components/cashea/sales/casheaSaleDraft';
	import type { SaleItemRow, NewCustomerData } from './newSaleTypes';
	import type { IncludedAccessoryMap } from './includedAccessories';
	import type { Snippet } from 'svelte';
	import { setContext, untrack } from 'svelte';
	import { WizardHeader } from '$lib/components/ui';
	import { CATALOG_KEY } from './wizardContext';
	import { getCachedProducts, getCachedLensItems } from './catalogCache.svelte';
	import {
		buildStep2PrescriptionConfirmation,
		calculateSaleSummarySubtotal,
		getAvailableProductStock,
		hasLensPrescriptionErrors,
		isItemDiscountValid
	} from './saleItemHelpers';
	import { buildSaleItemsFromWizard, buildPrescriptionPayload } from './wizardSubmission';
	import { DEFAULT_TAX_RATE } from '$lib/shared/tax';
	import SaleStep1Info from './step1/SaleStep1Info.svelte';
	import SaleStep2Items from './step2/SaleStep2Items.svelte';
	import SaleStep3Summary from './step3/SaleStep3Summary.svelte';
	import PrescriptionValidationModal from './PrescriptionValidationModal.svelte';
	import { toSubmitGroups, type UiGroup } from './groups/groupsState';
	import { wizardGroupItems } from './groups/wizardGroups';
	import { clampAllocations, defaultPrimaryLens } from '$lib/shared/saleItemGroups';

	interface Props {
		suppliers: Supplier[];
		nextOrderNumber?: number;
		casheaPlans?: CasheaPlan[];
		defaultTaxRate?: number;
		/** ADMIN can override the suggested order number (backfill historical sales). */
		canEditOrderNumber?: boolean;
		breadcrumbs?: Snippet;
	}

	let {
		suppliers: _suppliers,
		nextOrderNumber,
		casheaPlans = [],
		defaultTaxRate,
		canEditOrderNumber = false,
		breadcrumbs
	}: Props = $props();

	// Catalog is loaded on demand (searchCatalog) and cached as items are selected.
	setContext(CATALOG_KEY, {
		getProducts: getCachedProducts,
		getLensItems: getCachedLensItems
	});

	// ============================================================================
	// WIZARD STATE
	// ============================================================================

	type WizardStep = 1 | 2 | 3;
	let currentStep = $state<WizardStep>(1);
	let showPrescriptionValidationModal = $state(false);

	const STEPS = [
		{ num: 1 as const, label: 'Información' },
		{ num: 2 as const, label: 'Productos y Lentes' },
		{ num: 3 as const, label: 'Resumen' }
	];

	function goToStep(step: WizardStep) {
		if (step === 3 && currentStep !== 3) {
			if (!step1Valid || !step2Valid) return;
			showPrescriptionValidationModal = true;
			return;
		}

		currentStep = step;
	}

	function nextStep() {
		if (currentStep === 1 && !step1Valid) return;
		if (currentStep === 2) {
			if (!step2Valid) return;
			showPrescriptionValidationModal = true;
			return;
		}
		if (currentStep < 3) {
			currentStep = (currentStep + 1) as WizardStep;
		}
	}

	function prevStep() {
		if (currentStep > 1) currentStep = (currentStep - 1) as WizardStep;
	}

	// ============================================================================
	// FORM STATE
	// ============================================================================

	let customerId = $state('');
	let selectedCustomer = $state<Customer | null>(null);
	let newCustomer = $state<NewCustomerData | null>(null);
	const initialDate = nowUTC();
	let saleDate = $state(initialDate);
	let discount = $state(0);
	let discountType = $state<DiscountTypeEnum>(DiscountType.FIXED);
	let notes = $state('');
	let isCashea = $state(false);
	let casheaDraft = $state<CasheaSaleDraft>(
		createInitialCasheaSaleDraft(
			untrack(() => casheaPlans),
			0
		)
	);
	let submitting = $state(false);

	// Suggested order number: non-reserving preview of the DB sequence. ADMIN may
	// override it to skip ahead or backfill paper sales. A value the admin typed is
	// sent as a manual number (even if it equals the suggestion: a paper sale #201
	// must stay #201); untouched, the DB sequence assigns it on save.
	// untrack: snapshot the server-provided suggestion once at mount.
	let suggestedOrderNumber = $state(
		untrack(() => (nextOrderNumber ? String(nextOrderNumber) : ''))
	);
	let orderNumberInput = $state(untrack(() => suggestedOrderNumber));
	let orderNumberEdited = $state(false);
	const manualOrderNumber = $derived.by(() => {
		const typed = orderNumberInput.trim();
		if (!canEditOrderNumber || !orderNumberEdited || !typed) return undefined;
		return Number(typed);
	});
	let orderDateIso = $state(dateToISODateString(initialDate));

	// Sync: user edits date in WizardHeader → update saleDate
	// Guard: only accept full "YYYY-MM-DD" to prevent partial typing corruption
	$effect(() => {
		if (/^\d{4}-\d{2}-\d{2}$/.test(orderDateIso)) {
			const parsed = fromISODate(orderDateIso);
			if (parsed && parsed.getTime() !== saleDate.getTime()) {
				saleDate = parsed;
			}
		}
	});
	// Sync: saleDate changes externally → update WizardHeader input
	$effect(() => {
		if (saleDate instanceof Date && !isNaN(saleDate.getTime())) {
			const iso = dateToISODateString(saleDate);
			if (iso !== orderDateIso) {
				orderDateIso = iso;
			}
		}
	});

	// ============================================================================
	// CUSTOMER PRESCRIPTION STATE
	// ============================================================================

	let customerPrescription = $state<Prescription | null>(null);

	async function fetchCustomerPrescription(custId: string) {
		if (!custId) {
			customerPrescription = null;
			return;
		}
		try {
			customerPrescription = await getLatestCustomerPrescription({ customerId: custId });
		} catch (e) {
			logger.error('Error obteniendo fórmula del cliente', e);
			customerPrescription = null;
		}
	}

	$effect(() => {
		const id = customerId || selectedCustomer?.id;
		if (id) {
			fetchCustomerPrescription(id);
		} else {
			customerPrescription = null;
		}
	});

	// ============================================================================
	// ITEMS STATE
	// ============================================================================

	let items = $state<SaleItemRow[]>([]);
	let includedAccessoryMap = $state<IncludedAccessoryMap>({});

	// Per-person grouping + "fórmula principal" (sales only).
	let groups = $state<UiGroup[]>([]);
	/** undefined = automatic (one lens and no names → that lens); null = "Ninguna". */
	let primaryChoice = $state<string | null | undefined>(undefined);
	const groupItems = $derived(wizardGroupItems(items, getCachedProducts(), getCachedLensItems()));
	const activeSubmitGroups = $derived(toSubmitGroups(clampAllocations(groups, groupItems)));
	const primaryLensId = $derived.by(() => {
		if (primaryChoice === undefined) return defaultPrimaryLens(groupItems, activeSubmitGroups);
		if (primaryChoice === null) return null;
		return items.some((i) => i.kind === 'lens' && i.id === primaryChoice) ? primaryChoice : null;
	});
	// Deleting a manually selected primary lens returns to automatic default rules.
	$effect(() => {
		if (
			typeof primaryChoice === 'string' &&
			!items.some((i) => i.kind === 'lens' && i.id === primaryChoice)
		) {
			primaryChoice = undefined;
		}
	});
	const docLabel = $derived.by(() => {
		const trimmed = orderNumberInput.trim();
		return trimmed ? `#${trimmed.padStart(4, '0')}` : undefined;
	});

	const step2PrescriptionConfirmation = $derived(
		buildStep2PrescriptionConfirmation(items, getCachedLensItems())
	);

	// ============================================================================
	// VALIDATION
	// ============================================================================

	const hasCustomer = $derived(
		customerId !== '' ||
			(newCustomer !== null && newCustomer.firstName !== '' && newCustomer.lastName !== '')
	);

	const step1Valid = $derived(hasCustomer);

	const itemsValid = $derived(
		items.length > 0 &&
			items.every((i) => {
				if (i.kind === 'product') {
					return i.productId !== '' && i.quantity > 0 && i.unitPrice >= 0;
				}
				if (i.kind === 'free') {
					return (
						i.freeItem !== null &&
						(i.freeItem.category?.length ?? 0) > 0 &&
						(i.freeItem.description?.length ?? 0) >= 3 &&
						i.unitPrice > 0
					);
				}
				if (i.kind === 'treatment') {
					return i.supplierTreatmentId !== '' && i.unitPrice >= 0;
				}
				// lens
				return (
					(i.lensPair?.catalogItemId ?? '') !== '' &&
					(i.lensPair!.od.enabled || i.lensPair!.oi.enabled) &&
					i.unitPrice >= 0 &&
					!hasLensPrescriptionErrors(i)
				);
			})
	);

	const hasOutOfStockItem = $derived(
		items.some((i) => {
			if (i.kind === 'product' && i.productId) {
				const availableForItem = getAvailableProductStock(
					items,
					getCachedProducts(),
					i.productId,
					i.id
				);
				if (availableForItem === null) return false;

				return availableForItem <= 0 || i.quantity > availableForItem;
			}
			return false;
		})
	);

	const step2Valid = $derived(itemsValid && !hasOutOfStockItem);

	const subtotal = $derived(calculateSaleSummarySubtotal(items));
	const estimatedTotal = $derived(
		Math.max(
			0,
			subtotal -
				Math.min(
					Math.max(
						discountType === DiscountType.PERCENTAGE ? (discount / 100) * subtotal : discount,
						0
					),
					subtotal
				)
		)
	);

	$effect(() => {
		const totalNow = estimatedTotal;
		const plansNow = casheaPlans;
		untrack(() => {
			if (!casheaDraft.initialTouched) {
				casheaDraft = syncCasheaDraftForTotal(casheaDraft, plansNow, totalNow);
			}
		});
	});

	const hasInvalidItemDiscount = $derived(items.some((item) => !isItemDiscountValid(item)));

	const hasInvalidGlobalDiscount = $derived(
		!isDiscountValueValid(discount, discountType, subtotal)
	);

	const casheaErrors = $derived(
		isCashea && casheaPlans.length > 0
			? getCasheaSaleDraftErrors(casheaDraft, casheaPlans, estimatedTotal)
			: []
	);

	const canSubmit = $derived(
		step1Valid &&
			step2Valid &&
			!hasInvalidItemDiscount &&
			!hasInvalidGlobalDiscount &&
			casheaErrors.length === 0 &&
			!submitting
	);

	// ============================================================================
	// STEP NAVIGATION HELPERS
	// ============================================================================

	function canNavigateToStep(stepNum: number): boolean {
		return (
			stepNum === 1 || (stepNum === 2 && step1Valid) || (stepNum === 3 && step1Valid && step2Valid)
		);
	}

	function handlePrescriptionValidationCancel() {
		showPrescriptionValidationModal = false;
	}

	function handlePrescriptionValidationConfirm() {
		showPrescriptionValidationModal = false;
		currentStep = 3;
	}

	// ============================================================================
	// SUBMIT
	// ============================================================================

	async function handleResetOrderNumber() {
		try {
			const next = await getNextOrderNumberCommand({});
			suggestedOrderNumber = String(next);
			orderNumberInput = suggestedOrderNumber;
			orderNumberEdited = false;
			toast.success(`Número actualizado: #${String(next).padStart(4, '0')}`);
		} catch (e) {
			toast.error(getErrorMessage(e, 'No se pudo obtener el último número'));
		}
	}

	async function handleSubmit() {
		if (hasInvalidItemDiscount || hasInvalidGlobalDiscount) {
			toast.error('Revise los descuentos antes de registrar la venta');
			return;
		}

		if (!canSubmit) return;
		submitting = true;

		try {
			const saleItems = buildSaleItemsFromWizard(items, getCachedProducts(), getCachedLensItems());
			const snapshotTaxRate = defaultTaxRate ?? DEFAULT_TAX_RATE;
			const prescription = buildPrescriptionPayload(
				items,
				dateToISODateString(saleDate),
				primaryLensId
			) as Parameters<typeof createSale>[0]['prescription'] | undefined;
			const submitGroups = toSubmitGroups(clampAllocations(groups, groupItems));

			const result = await createSale({
				customerId: customerId || undefined,
				newCustomer:
					newCustomer && newCustomer.firstName && newCustomer.lastName ? newCustomer : undefined,
				saleDate: toUTCString(saleDate),
				orderNumber: manualOrderNumber,
				discount,
				discountType,
				snapshotTaxRate,
				notes: notes || undefined,
				isCashea,
				cashea:
					isCashea && casheaPlans.length > 0 ? toSaleCasheaConfigInput(casheaDraft) : undefined,
				prescription,
				items: saleItems,
				groups: submitGroups.length > 0 ? submitGroups : undefined,
				primaryLensItemId: primaryLensId
			});

			if (!result.success) {
				toast.error(result.error ?? 'Error registrando venta');
				return;
			}

			toast.success('Venta registrada exitosamente');
			goto(resolve(`/sales/${result.sale.id}`));
		} catch (e) {
			toast.error(getErrorMessage(e, 'Error registrando venta'));
		} finally {
			submitting = false;
		}
	}
</script>

<div class="w-full space-y-2">
	<WizardHeader
		steps={STEPS}
		{currentStep}
		{canNavigateToStep}
		onStepSelect={(step) => goToStep(step as WizardStep)}
		bind:orderNumber={orderNumberInput}
		orderNumberEditable={canEditOrderNumber}
		onResetOrderNumber={handleResetOrderNumber}
		onOrderNumberInput={() => (orderNumberEdited = true)}
		bind:orderDate={orderDateIso}
		{breadcrumbs}
	/>

	<!-- Step 1: Información -->
	<div class:hidden={currentStep !== 1}>
		<SaleStep1Info
			bind:customerId
			bind:selectedCustomer
			bind:newCustomer
			bind:saleDate
			bind:notes
			bind:isCashea
			{nextOrderNumber}
			valid={step1Valid}
			onnext={nextStep}
		/>
	</div>

	<!-- Step 2: Productos y Lentes -->
	<div class:hidden={currentStep !== 2}>
		<SaleStep2Items
			bind:items
			bind:includedAccessoryMap
			bind:groups
			persons={{
				showPrimary: true,
				primaryLensId,
				primaryAuto: primaryChoice === undefined,
				onprimarychange: (id) => (primaryChoice = id),
				docLabel
			}}
			{customerPrescription}
			{selectedCustomer}
			{newCustomer}
			valid={step2Valid}
			onnext={nextStep}
			onprev={prevStep}
		/>
	</div>

	<!-- Step 3: Resumen -->
	<div class:hidden={currentStep !== 3}>
		<SaleStep3Summary
			{items}
			{groups}
			{primaryLensId}
			{docLabel}
			{customerId}
			{selectedCustomer}
			{newCustomer}
			bind:discount
			bind:discountType
			bind:notes
			bind:isCashea
			{casheaPlans}
			bind:casheaDraft
			{orderDateIso}
			{defaultTaxRate}
			{submitting}
			{canSubmit}
			onprev={prevStep}
			onsubmit={handleSubmit}
		/>
	</div>

	<PrescriptionValidationModal
		bind:open={showPrescriptionValidationModal}
		confirmation={step2PrescriptionConfirmation}
		onCancel={handlePrescriptionValidationCancel}
		onConfirm={handlePrescriptionValidationConfirm}
	/>
</div>
