import { describe, it, expect } from 'vitest';
import {
	composeBusinessTimestamp,
	calculateAge,
	toCaracasISODate,
	addISODays,
	isoWeekday
} from './dates';

describe('composeBusinessTimestamp', () => {
	it('combines form day with submit time in Caracas (UTC-4)', () => {
		// 18:30 UTC = 14:30 VET
		const at = new Date('2026-08-18T18:30:00.000Z');
		expect(composeBusinessTimestamp('2026-08-18', at)).toBe('2026-08-18T18:30:00.000Z');
	});

	it('keeps the VET calendar day on late-night submit (03:30 UTC = 23:30 VET)', () => {
		const at = new Date('2026-08-19T03:30:00.000Z');
		expect(composeBusinessTimestamp('2026-08-18', at)).toBe('2026-08-19T03:30:00.000Z');
	});

	it('accepts a full ISO string as day input (only YYYY-MM-DD is used)', () => {
		const at = new Date('2026-08-18T18:30:00.000Z');
		expect(composeBusinessTimestamp('2026-08-20T04:00:00.000Z', at)).toBe(
			'2026-08-20T18:30:00.000Z'
		);
	});

	it('backdated form day keeps submit wall-clock time', () => {
		const at = new Date('2026-09-11T15:00:00.000Z');
		expect(composeBusinessTimestamp('2026-01-15', at)).toBe('2026-01-15T15:00:00.000Z');
	});
});

describe('calculateAge', () => {
	const pad = (n: number) => String(n).padStart(2, '0');

	it('returns null for missing input', () => {
		expect(calculateAge(null)).toBeNull();
		expect(calculateAge(undefined)).toBeNull();
		expect(calculateAge('')).toBeNull();
	});

	it('counts full years when the birthday already passed', () => {
		const today = new Date();
		const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
		const iso = `${yesterday.getFullYear() - 30}-${pad(yesterday.getMonth() + 1)}-${pad(yesterday.getDate())}`;
		expect(calculateAge(iso)).toBe(30);
	});

	it('does not count the year when the birthday is still ahead', () => {
		const today = new Date();
		const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
		const iso = `${tomorrow.getFullYear() - 30}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;
		expect(calculateAge(iso)).toBe(29);
	});

	it('counts the birthday on the exact day', () => {
		const today = new Date();
		const iso = `${today.getFullYear() - 26}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
		expect(calculateAge(iso)).toBe(26);
	});
});

describe('Caracas ISO date & calendar helpers', () => {
	it('preserves plain YYYY-MM-DD strings without timezone shift', () => {
		expect(toCaracasISODate('2026-08-26')).toBe('2026-08-26');
	});

	it('extracts Caracas calendar day on Sunday late-night sales (02:30Z Monday = 22:30 VET Sunday)', () => {
		expect(toCaracasISODate('2026-11-30T02:30:00.000Z')).toBe('2026-11-29');
		expect(toCaracasISODate('2026-11-30T03:59:59.000Z')).toBe('2026-11-29');
		expect(toCaracasISODate('2026-11-30T04:00:00.000Z')).toBe('2026-11-30');
		expect(toCaracasISODate('2026-11-30 02:30:00+00')).toBe('2026-11-29');
		expect(toCaracasISODate('2026-11-29 22:30:00-04')).toBe('2026-11-29');
		expect(toCaracasISODate('2026-11-29 22:30:00.123456-04')).toBe('2026-11-29');
	});

	it('adds calendar days and computes ISO weekday (1 = Monday .. 7 = Sunday) deterministically', () => {
		expect(isoWeekday('2026-08-24')).toBe(1); // Monday
		expect(isoWeekday('2026-08-26')).toBe(3); // Wednesday
		expect(isoWeekday('2026-08-30')).toBe(7); // Sunday
		expect(addISODays('2026-08-24', 6)).toBe('2026-08-30');
		expect(addISODays('2026-08-24', 8)).toBe('2026-09-01');
		expect(addISODays('2026-08-24', 42)).toBe('2026-10-05');
	});
});
