import { getDailyWeather, localToday, shiftDate, type DayWeather } from './weather.js';
import { formatDateLocal } from './shared/format-date-local.js';
import { logWarn } from './logger.js';
import type { CurrentStatus, ReopeningEstimate, ReopeningUnavailable } from './shared-types.js';

/**
 * Drying model, v1. A running "wetness" score in inches of rain:
 * each day's rain adds to it, each day's sun and warmth dry some of it
 * off. The trails are estimated to reopen the first City business day
 * the score reaches zero — rangers don't open them on a weekend or a
 * City holiday, so a dry Saturday still waits for Monday, and rain in
 * between still counts. The score must also have been zero the day
 * before, so the trails were dry a full extra day first: we err on
 * staying closed rather than giving false hope. The day after the
 * reopening must not be a rain day either: the City won't open the
 * trails when rain is coming the next day.
 *
 * The constants are rough first guesses, not calibrated — the real
 * calibration is the site's own closure history, which is a follow-up
 * once a few closures have ETAs to compare against. They live here in
 * one place so tuning them is a one-line change each.
 */
// rain that fell before the closure counts too: the flip usually comes a
// day or two after the rain that caused it
const LOOKBACK_DAYS = 7;
// inches of wetness a perfect drying day (full sun, 65°F+) removes
const DRYING_PER_DAY_IN = 0.7;
// a day counts as sunny at 6+ hours of sunshine
const SUNNY_HOURS = 6;
// wetness saturates: beyond this, extra rain runs off instead of adding drying time
const MAX_WETNESS_IN = 3;
// a day with this much rain or more counts as a rain day
const RAIN_DAY_IN = 0.1;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

// inches of wetness one day dries off: full sun and warm is a full drying
// day, cold or overcast days dry much less, unknown temps assume middling
export function dryingInches(day: DayWeather): number {
	const sunFactor = clamp(day.sunshineHours / SUNNY_HOURS, 0, 1);
	const tempFactor = day.maxTempF === null ? 0.5 : clamp((day.maxTempF - 32) / 33, 0.4, 1);
	return DRYING_PER_DAY_IN * sunFactor * tempFactor;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

// City of Chico holidays (Municipal Code 10.10.030): New Year's Day,
// MLK Day, Presidents Day, Memorial Day, Juneteenth, Independence Day,
// Labor Day, Veterans Day, Thanksgiving and the day after, Christmas Eve
// and Christmas Day. Fixed-date holidays falling on a weekend are
// observed on the nearest weekday.
const pad2 = (n: number) => String(n).padStart(2, '0');
const dateStr = (year: number, month: number, day: number) => `${year}-${pad2(month)}-${pad2(day)}`;
const weekdayOf = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();
const nthWeekdayOfMonth = (year: number, month: number, weekday: number, n: number) => {
	const first = weekdayOf(year, month, 1);
	return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
};
const lastWeekdayOfMonth = (year: number, month: number, weekday: number) => {
	const lastDay = new Date(Date.UTC(year, month, 0, 12)).getUTCDate();
	const last = weekdayOf(year, month, lastDay);
	return lastDay - ((last - weekday + 7) % 7);
};

export function isCityBusinessDay(date: string): boolean {
	const [year, month, day] = date.split('-').map(Number);
	if (!year || !month || !day) return false;
	const weekday = weekdayOf(year, month, day);
	if (weekday === 0 || weekday === 6) return false;

	// holidays are computed for the surrounding years too, so a fixed
	// holiday observed on Dec 31 (New Year's Day on a Saturday) is caught
	const holidays = new Set<string>();
	for (const y of [year - 1, year, year + 1]) {
		const fixed = (m: number, d: number) => {
			const base = new Date(Date.UTC(y, m - 1, d, 12));
			const w = base.getUTCDay();
			if (w === 6) base.setUTCDate(base.getUTCDate() - 1);
			else if (w === 0) base.setUTCDate(base.getUTCDate() + 1);
			holidays.add(dateStr(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate()));
		};
		fixed(1, 1);
		fixed(6, 19);
		fixed(7, 4);
		fixed(11, 11);
		fixed(12, 24);
		fixed(12, 25);
		holidays.add(dateStr(y, 1, nthWeekdayOfMonth(y, 1, 1, 3)));
		holidays.add(dateStr(y, 2, nthWeekdayOfMonth(y, 2, 1, 3)));
		holidays.add(dateStr(y, 5, lastWeekdayOfMonth(y, 5, 1)));
		holidays.add(dateStr(y, 9, nthWeekdayOfMonth(y, 9, 1, 1)));
		const thanksgiving = nthWeekdayOfMonth(y, 11, 4, 4);
		holidays.add(dateStr(y, 11, thanksgiving));
		holidays.add(dateStr(y, 11, thanksgiving + 1));
	}
	return !holidays.has(date);
}

export type ReopeningModelResult = {
	estimatedDate: string | null;
	rainInches: number;
	sunnyDays: number;
	highTempF: number | null;
};

/**
 * Pure estimate from a daily weather series. All dates are Chico
 * calendar dates (YYYY-MM-DD): `closedSinceDate` is the Chico day the
 * closure began, and `days` is the weather window the caller chose
 * (starting LOOKBACK_DAYS before the closure, so rain that caused the
 * flip counts). `today` defaults to the current Chico date.
 */
export function estimateReopening(days: DayWeather[], closedSinceDate: string, today = localToday()): ReopeningModelResult {
	const sorted = [...days].sort((a, b) => (a.date < b.date ? -1 : 1));

	let wetness = 0;
	let dryDays = 0;
	let estimatedDate: string | null = null;
	for (let i = 0; i < sorted.length; i++) {
		const day = sorted[i];
		wetness = Math.max(0, wetness + day.precipitationIn - dryingInches(day));
		wetness = Math.min(wetness, MAX_WETNESS_IN);
		dryDays = wetness === 0 ? dryDays + 1 : 0;
		// the estimate is a reopening, not just a dry day: it has to land
		// on a day the City can actually open the trails, and the loop
		// keeps going past a dry weekend/holiday so rain in between counts.
		// It also has to be the second dry day in a row, so the trails
		// were dry a full extra day before we call the reopening, and the
		// day after must not be a rain day, so the City isn't opening
		// into rain the next day. A missing next day (the end of the
		// forecast) doesn't block it.
		const nextDay = sorted[i + 1];
		const rainNextDay = nextDay !== undefined && nextDay.precipitationIn >= RAIN_DAY_IN;
		if (estimatedDate === null && day.date >= today && wetness === 0 && dryDays > 1 && isCityBusinessDay(day.date) && !rainNextDay) {
			estimatedDate = day.date;
		}
	}

	const actuals = sorted.filter((d) => d.date >= closedSinceDate && d.date <= today);
	const rainInches = actuals.reduce((sum, d) => sum + d.precipitationIn, 0);
	const sunnyDays = actuals.filter((d) => d.sunshineHours >= SUNNY_HOURS).length;
	const highs = actuals.map((d) => d.maxTempF).filter((t): t is number => t !== null);
	const highTempF = highs.length ? Math.max(...highs) : null;

	return {
		estimatedDate,
		rainInches: round1(rainInches),
		sunnyDays,
		highTempF
	};
}

// the drying model is a rough guess, so the estimate is presented as a
// vague window instead of an exact date — a specific day would imply
// more precision than the model has. "This week" is the Monday–Sunday
// week containing today: a date 4+ days out can already be next week,
// and calling that "this week" is wrong. Dates are Chico calendar
// dates; parsing at local noon keeps day arithmetic off DST edges.
const DAY_MS = 24 * 60 * 60 * 1000;
const localNoon = (date: string) => new Date(`${date}T12:00:00`);

export function vagueEtaText(etaDate: string | null, today = localToday()): string {
	if (etaDate === null) return 'More than a week away';
	const days = Math.round((localNoon(etaDate).getTime() - localNoon(today).getTime()) / DAY_MS);
	if (days <= 0) return 'Today';
	if (days === 1) return 'Tomorrow';
	if (days <= 3) return 'In 2–3 days';
	const mondayOf = (date: string) => {
		const d = localNoon(date);
		d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
		return formatDateLocal(d);
	};
	if (mondayOf(etaDate) === mondayOf(today)) return 'Sometime this week';
	if (days <= 7) return 'Next week';
	return 'More than a week away';
}

/**
 * Full estimate for the current closure, or unavailable when the trails
 * are open / data is missing. The closure instant becomes its Chico
 * calendar date here, once: weather days are Chico days, and a closure
 * recorded in the evening Pacific is already the next day in UTC.
 */
export async function getReopeningEstimate(
	current: CurrentStatus,
	options: { fetchImpl?: typeof fetch; today?: string } = {}
): Promise<ReopeningEstimate | ReopeningUnavailable> {
	if (current.status !== 'Closed' || !current.since) return { available: false };

	const closedSince = current.since;
	if (isNaN(Date.parse(closedSince))) return { available: false };

	const today = options.today ?? localToday();
	const closedSinceDate = formatDateLocal(new Date(closedSince));
	try {
		const days = await getDailyWeather(shiftDate(closedSinceDate, -LOOKBACK_DAYS), options.fetchImpl ?? fetch);
		if (!days.length) return { available: false };
		const result = estimateReopening(days, closedSinceDate, today);
		return { available: true, ...result, closedSince, etaText: vagueEtaText(result.estimatedDate, today) };
	} catch (error) {
		logWarn('Failed to estimate trail reopening', error);
		return { available: false };
	}
}
