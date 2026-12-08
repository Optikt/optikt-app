import { z } from 'zod';
import { partialUpdate } from './common/partialUpdate';
import {
	ALLOWED_CASHEA_INSTALLMENTS,
	DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT,
	DEFAULT_CASHEA_IVA_RATE_PCT,
	type CasheaInstallmentCount
} from '$lib/shared/enums/casheaTypes';

const InstallmentSchema = z
	.number()
	.int()
	.refine(
		(v): v is CasheaInstallmentCount =>
			(ALLOWED_CASHEA_INSTALLMENTS as readonly number[]).includes(v),
		'Las cuotas permitidas son 3, 6 o 9'
	);

export const CasheaPlanBaseSchema = z.object({
	code: z
		.string()
		.trim()
		.toUpperCase()
		.regex(
			/^[A-Z0-9_]{2,50}$/,
			'El código debe tener entre 2 y 50 caracteres (A-Z, 0-9 y guion bajo)'
		),
	name: z
		.string()
		.trim()
		.min(2, 'El nombre debe tener al menos 2 caracteres')
		.max(120, 'Máximo 120 caracteres'),
	description: z.string().trim().max(500, 'Máximo 500 caracteres').optional(),
	techServiceRatePct: z.number().min(0, 'Mínimo 0%').max(100, 'Máximo 100%'),
	factoringRatePct: z.number().min(0, 'Mínimo 0%').max(100, 'Máximo 100%'),
	ivaRatePct: z
		.number()
		.min(0, 'Mínimo 0%')
		.max(100, 'Máximo 100%')
		.default(DEFAULT_CASHEA_IVA_RATE_PCT),
	islrRetentionRatePct: z
		.number()
		.min(0, 'Mínimo 0%')
		.max(100, 'Máximo 100%')
		.default(DEFAULT_CASHEA_ISLR_RETENTION_RATE_PCT),
	allowedInstallments: z
		.array(InstallmentSchema)
		.min(1, 'Seleccione al menos una modalidad de cuotas')
		.transform((arr) => [...new Set(arr)].sort((a, b) => a - b)),
	defaultInstallments: InstallmentSchema,
	defaultInitialPct: z
		.number()
		.min(0, 'Mínimo 0%')
		.max(99.99, 'Debe ser menor a 100%')
		.nullable()
		.optional(),
	isDefault: z.boolean().default(false),
	isActive: z.boolean().default(true),
	sortOrder: z.number().int().min(0).max(9999).default(0)
});

export const CreateCasheaPlanSchema = CasheaPlanBaseSchema.superRefine((data, ctx) => {
	if (!data.allowedInstallments.includes(data.defaultInstallments)) {
		ctx.addIssue({
			code: 'custom',
			path: ['defaultInstallments'],
			message: 'Las cuotas por defecto deben estar incluidas en las cuotas permitidas'
		});
	}
	if (data.isDefault && !data.isActive) {
		ctx.addIssue({
			code: 'custom',
			path: ['isDefault'],
			message: 'Un plan inactivo no puede marcarse como predeterminado'
		});
	}
});

export const UpdateCasheaPlanSchema = partialUpdate(CasheaPlanBaseSchema)
	.extend({
		id: z.uuid('ID de plan inválido')
	})
	.superRefine((data, ctx) => {
		if (
			data.allowedInstallments !== undefined &&
			data.defaultInstallments !== undefined &&
			!data.allowedInstallments.includes(data.defaultInstallments)
		) {
			ctx.addIssue({
				code: 'custom',
				path: ['defaultInstallments'],
				message: 'Las cuotas por defecto deben estar incluidas en las cuotas permitidas'
			});
		}
		if (data.isDefault === true && data.isActive === false) {
			ctx.addIssue({
				code: 'custom',
				path: ['isDefault'],
				message: 'Un plan inactivo no puede marcarse como predeterminado'
			});
		}
	});

export const ListCasheaPlansSchema = z.object({
	includeInactive: z.boolean().default(false),
	search: z.string().trim().optional()
});

export const CasheaPlanIdSchema = z.object({
	id: z.uuid('ID de plan inválido')
});

export const ToggleCasheaPlanActiveSchema = z.object({
	id: z.uuid('ID de plan inválido'),
	isActive: z.boolean()
});

export const SaleCasheaConfigSchema = z.object({
	planId: z.uuid('Seleccione un plan de Cashea'),
	installmentsCount: InstallmentSchema,
	initialAmountUsd: z.number().min(0, 'La inicial no puede ser negativa'),
	casheaReference: z.string().trim().max(100, 'Máximo 100 caracteres').optional()
});

export const UpdateSaleCasheaConfigSchema = SaleCasheaConfigSchema.partial();

export type CreateCasheaPlanInput = z.infer<typeof CreateCasheaPlanSchema>;
export type UpdateCasheaPlanInput = z.infer<typeof UpdateCasheaPlanSchema>;
export type ListCasheaPlansInput = z.infer<typeof ListCasheaPlansSchema>;
export type CasheaPlanIdInput = z.infer<typeof CasheaPlanIdSchema>;
export type ToggleCasheaPlanActiveInput = z.infer<typeof ToggleCasheaPlanActiveSchema>;
export type SaleCasheaConfigInput = z.infer<typeof SaleCasheaConfigSchema>;
export type UpdateSaleCasheaConfigInput = z.infer<typeof UpdateSaleCasheaConfigSchema>;
