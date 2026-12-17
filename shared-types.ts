// Types shared between the server and the client. Pure type declarations
// only — no runtime code, so either side can import them type-only and
// there is exactly one definition of each.

export type TrailStatus = 'Open' | 'Closed';

export type StatusEvent = {
	status: TrailStatus;
	at: string;
	source: 'auto' | 'manual' | 'email';
};

export type StatusHistory = {
	current: StatusEvent | null;
	trackedSince: string | null;
	stats: { avgClosureMs: number | null; closuresLast90Days: number };
	events: StatusEvent[];
};

export type OverrideValue = 'open' | 'closed' | 'auto';

/** What the site asserts right now, since when, and where it came from. */
export type CurrentStatus = {
	status: TrailStatus | 'Unknown';
	/** when the current status began (ISO timestamp), null while Unknown */
	since: string | null;
	source: StatusEvent['source'] | null;
	override: OverrideValue;
	/** last successful check of the City page (ISO timestamp), null if none yet this run */
	lastCheck: string | null;
};

export type LogLevel = 'info' | 'warn' | 'error';

export type LogEntry = {
	id: number;
	ts: string;
	level: LogLevel;
	message: string;
};

export type ReopeningEstimate = {
	available: true;
	/** first day the trails are expected to be dry enough, YYYY-MM-DD; null when not within the forecast */
	estimatedDate: string | null;
	/** the estimate as a vague window ("Tomorrow", "Next week", …), computed against the Chico date */
	etaText: string;
	/** when the current closure began (ISO timestamp from the status history) */
	closedSince: string;
	/** inches of rain since the closure, through today */
	rainInches: number;
	/** days since the closure with at least 6 hours of sunshine */
	sunnyDays: number;
	/** warmest daily high (°F) since the closure, null when unknown */
	highTempF: number | null;
};

export type ReopeningUnavailable = { available: false };
