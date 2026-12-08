import { describe, expect, it } from 'vitest';
import {
	CreateCasheaPlanSchema,
	UpdateCasheaPlanSchema,
	ListCasheaPlansSchema,
	ToggleCasheaPlanActiveSchema,
	SaleCasheaConfigSchema
} from './cashea';

describe('CreateCasheaPlanSchema', () => {
	const validInput = {
		code: 'standard_5_4',
		name: 'Estándar (5% + 4%)',
		techServiceRatePct: 5,
		factoringRatePct: 4,
		allowedInstallments: [6, 3],
		defaultInstallments: 3,
		defaultInitialPct: 40
	};

	it('normalizes code to uppercase, deduplicates/sorts allowedInstallments, and applies defaults', () => {
		const parsed = CreateCasheaPlanSchema.parse(validInput);
		expect(parsed.code).toBe('STANDARD_5_4');
		expect(parsed.allowedInstallments).toEqual([3, 6]);
		expect(parsed.ivaRatePct).toBe(16);
		expect(parsed.islrRetentionRatePct).toBe(2);
		expect(parsed.isActive).toBe(true);
		expect(parsed.isDefault).toBe(false);
		expect(parsed.sortOrder).toBe(0);
	});

	it('accepts defaultInitialPct = 0 (Nivel 6) and null (variable initial)', () => {
		const zero = CreateCasheaPlanSchema.parse({ ...validInput, defaultInitialPct: 0 });
		expect(zero.defaultInitialPct).toBe(0);

		const variable = CreateCasheaPlanSchema.parse({ ...validInput, defaultInitialPct: null });
		expect(variable.defaultInitialPct).toBeNull();

		expect(
			CreateCasheaPlanSchema.safeParse({ ...validInput, defaultInitialPct: 100 }).success
		).toBe(false);
	});

	it('rejects defaultInstallments outside allowedInstallments', () => {
		const res = CreateCasheaPlanSchema.safeParse({
			...validInput,
			allowedInstallments: [3, 6],
			defaultInstallments: 9
		});
		expect(res.success).toBe(false);
	});

	it('rejects setting isDefault = true on an inactive plan', () => {
		const res = CreateCasheaPlanSchema.safeParse({
			...validInput,
			isDefault: true,
			isActive: false
		});
		expect(res.success).toBe(false);
	});

	it('rejects invalid code characters or out-of-range percentages', () => {
		expect(CreateCasheaPlanSchema.safeParse({ ...validInput, code: 'bad-code!' }).success).toBe(
			false
		);
		expect(
			CreateCasheaPlanSchema.safeParse({ ...validInput, techServiceRatePct: -1 }).success
		).toBe(false);
		expect(CreateCasheaPlanSchema.safeParse({ ...validInput, factoringRatePct: 101 }).success).toBe(
			false
		);
	});
});

describe('UpdateCasheaPlanSchema (DT26 partialUpdate)', () => {
	it('leaves omitted defaulted fields as undefined instead of resetting them', () => {
		const id = crypto.randomUUID();
		const parsed = UpdateCasheaPlanSchema.parse({ id, name: 'Nuevo Nombre' });
		expect(parsed).toEqual({
			id,
			name: 'Nuevo Nombre'
		});
		expect(parsed.ivaRatePct).toBeUndefined();
		expect(parsed.islrRetentionRatePct).toBeUndefined();
		expect(parsed.isActive).toBeUndefined();
		expect(parsed.isDefault).toBeUndefined();
		expect(parsed.defaultInitialPct).toBeUndefined();
	});

	it('rejects explicit isDefault = true together with isActive = false', () => {
		const res = UpdateCasheaPlanSchema.safeParse({
			id: crypto.randomUUID(),
			isDefault: true,
			isActive: false
		});
		expect(res.success).toBe(false);
	});
});

describe('ListCasheaPlansSchema & ToggleCasheaPlanActiveSchema', () => {
	it('defaults includeInactive to false in ListCasheaPlansSchema', () => {
		expect(ListCasheaPlansSchema.parse({})).toEqual({ includeInactive: false });
	});

	it('validates ToggleCasheaPlanActiveSchema', () => {
		const id = crypto.randomUUID();
		expect(ToggleCasheaPlanActiveSchema.parse({ id, isActive: false })).toEqual({
			id,
			isActive: false
		});
	});
});

describe('SaleCasheaConfigSchema', () => {
	const planId = crypto.randomUUID();

	it('accepts valid 3, 6, or 9 installments and trims casheaReference', () => {
		const parsed = SaleCasheaConfigSchema.parse({
			planId,
			installmentsCount: 6,
			initialAmountUsd: 40,
			casheaReference: '  CSH-9981  '
		});
		expect(parsed).toEqual({
			planId,
			installmentsCount: 6,
			initialAmountUsd: 40,
			casheaReference: 'CSH-9981'
		});
	});

	it('rejects unsupported installments, negative initial, or overly long reference', () => {
		expect(
			SaleCasheaConfigSchema.safeParse({ planId, installmentsCount: 4, initialAmountUsd: 20 })
				.success
		).toBe(false);
		expect(
			SaleCasheaConfigSchema.safeParse({ planId, installmentsCount: 3, initialAmountUsd: -1 })
				.success
		).toBe(false);
		expect(
			SaleCasheaConfigSchema.safeParse({
				planId,
				installmentsCount: 3,
				initialAmountUsd: 0,
				casheaReference: 'x'.repeat(101)
			}).success
		).toBe(false);
	});
});
