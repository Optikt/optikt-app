<script lang="ts">
	import type { CasheaOrderCalcResult } from '$lib/shared/casheaCalculations';
	import type { CasheaInstallmentCount } from '$lib/shared/enums/casheaTypes';
	import { formatPrice } from '$lib/utils/format';

	interface Props {
		installmentsCount: CasheaInstallmentCount;
		preview: CasheaOrderCalcResult;
	}

	let { installmentsCount, preview }: Props = $props();
</script>

<div class="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
	<p class="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
		Simulación sobre orden ejemplo de $100.00 ({installmentsCount} cuotas · {preview.tranchesCount}
		{preview.tranchesCount === 1 ? 'tramo' : 'tramos'})
	</p>
	<div class="mt-2 grid grid-cols-2 gap-3 font-mono text-xs tabular-nums sm:grid-cols-4">
		<div>
			<span class="block font-sans text-[11px] text-slate-500">Inicial / Financiado</span>
			<span class="font-semibold text-slate-900">
				{formatPrice(preview.initialAmountUsd)} / {formatPrice(preview.financedAmountUsd)}
			</span>
		</div>
		<div>
			<span class="block font-sans text-[11px] text-slate-500">Serv. Tec. Neto</span>
			<span class="font-semibold text-rose-700">
				-{formatPrice(preview.techServiceTotalUsd)}
			</span>
		</div>
		<div>
			<span class="block font-sans text-[11px] text-slate-500">Factoring Est.</span>
			<span class="font-semibold text-rose-700">
				-{formatPrice(preview.totalFactoringFeeUsd)}
			</span>
		</div>
		<div>
			<span class="block font-sans text-[11px] text-slate-500">Neto Banco Est.</span>
			<span class="font-semibold text-emerald-700">
				{formatPrice(preview.totalExpectedNetUsd)}
			</span>
		</div>
	</div>
</div>
