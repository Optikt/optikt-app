/**
 * Centralized date utilities - the ONLY file allowed to import date-fns.
 *
 * All date parsing, serialization, and range logic across the app goes
 * through these helpers. Components and server code must never import
 * date-fns directly.
 *
 * Display formatting lives in $lib/utils/format.ts (uses Intl, no date-fns).
 */
import {
	formatDistanceToNow,
	startOfDay,
	endOfDay,
	startOfMonth,
	subDays,
	addDays
} from 'date-fns';
import { es } from 'date-fns/locale';

// ---------------------------------------------------------------------------
// Display helpers (Date → string)
// ---------------------------------------------------------------------------

/**
 * Relative time. Example: "hace 3 horas"
 */
export function toRelative(date: Date): string {
	return formatDistanceToNow(date, { addSuffix: true, locale: es });
}

/** Like toRelative but returns only the time part — strips the "hace " prefix.
 *  E.g. "hace menos de un minuto" → "menos de un minuto"
 *       "hace alrededor de 1 hora" → "alrededor de 1 hora"
 */
export function toRelativeShort(date: Date): string {
	return toRelative(date).replace(/^hace\s+/i, '');
}

// ---------------------------------------------------------------------------
// Serialization (Date → ISO string for DB / API)
// ---------------------------------------------------------------------------

/** Serialize a Date to an ISO UTC string (for API / DB writes). */
export function toUTCString(date: Date): string {
	return date.toISOString();
}

/** Current UTC timestamp as an ISO string. Shorthand for DB writes (createdAt, updatedAt…). */
export function nowISO(): string {
	return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

/** Current moment as a Date. Use instead of `new Date()` in app code. */
export function nowUTC(): Date {
	return new Date();
}

/** Parse an ISO string to a Date. Use for values coming from the DB (mode:'string'). */
export function fromISO(iso: string): Date {
	return new Date(iso);
}

/**
 * Parse an ISO date-only string ("YYYY-MM-DD") to a Date at local midnight.
 * Also accepts full ISO timestamps ("YYYY-MM-DDT...") - only the date part is used.
 * Use for date-only values from forms, API, or timestamp columns storing dates.
 */
export function fromISODate(iso: string | null | undefined): Date | undefined {
	if (!iso) return undefined;
	const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
	return new Date(y, m - 1, d);
}

/**
 * Convert a Date to an ISO date-only string ("YYYY-MM-DD") using local components.
 * Use when submitting date-only values to forms/APIs.
 */
export function toISODate(date: Date | null | undefined): string {
	if (!date) return '';
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Server-side range helpers (for DB queries)
// ---------------------------------------------------------------------------

/** Start of today (local midnight). */
export function todayStart(): Date {
	return startOfDay(new Date());
}

/** End of today (23:59:59.999). */
export function todayEnd(): Date {
	return endOfDay(new Date());
}

/** Start of current month (local midnight, first day). */
export function monthStart(): Date {
	return startOfMonth(new Date());
}

/** End of a given date (23:59:59.999). Useful for inclusive date-range queries. */
export function toEndOfDay(date: Date): Date {
	return endOfDay(date);
}

/** Date N days before today. */
export function daysAgo(n: number): Date {
	return subDays(new Date(), n);
}

/** Date N days from today. */
export function daysFromNow(n: number): Date {
	return addDays(new Date(), n);
}

/**
 * Compose a business timestamp: calendar day from the form (YYYY-MM-DD,
 * editable) + wall-clock time of the submit instant in America/Caracas
 * (UTC-4, explicit offset — never the server TZ). Returns ISO UTC for DB.
 * Submit 23:30 VET keeps the VET calendar day even when UTC already
 * rolled over. `dayISO` may be a full ISO string — only YYYY-MM-DD is used.
 */
export function composeBusinessTimestamp(dayISO: string, at: Date = nowUTC()): string {
	const day = dayISO.slice(0, 10);
	const time = new Intl.DateTimeFormat('en-GB', {
		timeZone: 'America/Caracas',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23'
	}).format(at);
	return new Date(`${day}T${time}-04:00`).toISOString();
}

/**
 * Extract the calendar day ("YYYY-MM-DD") in America/Caracas (UTC-4).
 * - Plain "YYYY-MM-DD" strings are returned verbatim without timezone shift.
 * - Full ISO/Postgres timestamps (e.g. "2026-11-30T02:30:00.000Z" or
 *   "2026-11-30 02:30:00+00") are converted to Caracas wall-clock date first,
 *   so Sunday 22:30 VET stays on Sunday instead of rolling into Monday UTC.
 */
export function toCaracasISODate(isoOrDate: string): string {
	const trimmed = isoOrDate.trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
	const normalized = trimmed.replace(' ', 'T').replace(/(T[\d:.]+)([+-]\d{2})$/, '$1$2:00');
	const parsed = new Date(normalized);
	if (Number.isNaN(parsed.getTime())) {
		throw new Error(`Invalid date value: ${isoOrDate}`);
	}
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: 'America/Caracas',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	}).formatToParts(parsed);
	const year = parts.find((p) => p.type === 'year')?.value;
	const month = parts.find((p) => p.type === 'month')?.value;
	const day = parts.find((p) => p.type === 'day')?.value;
	return `${year}-${month}-${day}`;
}

/**
 * Add signed calendar days to an ISO date ("YYYY-MM-DD") using pure UTC calendar
 * arithmetic (immune to server local TZ / DST).
 */
export function addISODays(isoDate: string, days: number): string {
	const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * ISO-8601 day of week for an ISO date ("YYYY-MM-DD"): 1 = Monday .. 7 = Sunday.
 */
export function isoWeekday(isoDate: string): number {
	const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
	const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
	return day === 0 ? 7 : day;
}

// ---------------------------------------------------------------------------
// Domain helpers
// ---------------------------------------------------------------------------

/** Calculate age in full years from a birth-date string. */
export function calculateAge(birthDate: string | null | undefined): number | null {
	if (!birthDate) return null;
	const birth = fromISODate(birthDate);
	if (!birth) return null;
	const today = nowUTC();
	let age = today.getFullYear() - birth.getFullYear();
	const monthDiff = today.getMonth() - birth.getMonth();
	if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
		age--;
	}
	return age;
}
