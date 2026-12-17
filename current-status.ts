import fs from 'node:fs';
import path from 'node:path';
import { Low } from 'lowdb';
import { JSONFile } from 'lowdb/node';
import { logError, logInfo } from './logger.js';
import type { CurrentStatus, OverrideValue, StatusEvent, StatusHistory, TrailStatus } from './shared-types.js';

/**
 * The one owner of Current status: what the site asserts right now, since
 * when, from what source, whether an override is forcing it, and when the
 * City page was last checked successfully. It also owns the status history
 * the current status is derived from.
 *
 * Startup truth, in order: the override file if one is set, else the last
 * history event, else explicit Unknown. A change found on the first check
 * after downtime notifies subscribers; learning the status for the first
 * time (Unknown to known) does not.
 *
 * Every transition is serialized through one queue and follows the same
 * order: record in history, publish as current, then notify. Publishing
 * before notifying means anyone clicking through from an alert sees the
 * status the alert describes. Notification delivery itself lives outside
 * this module and is injected.
 *
 * history.json and trailOverride.json keep their existing formats. The
 * module loads them once at startup and is their only writer, so
 * hand-editing either file needs a restart to take effect.
 */

export type NotifyStatusChange = (status: TrailStatus, source: StatusEvent['source']) => Promise<void>;

export type CurrentStatusOptions = {
	notify?: NotifyStatusChange;
	/** called once at startup when history.json cannot be read; writes are then refused */
	onHistoryError?: (error: unknown) => void;
	historyFile?: string;
	overrideFile?: string;
	now?: () => Date;
};

type HistoryDb = {
	events: StatusEvent[];
};

const DAY_MS = 24 * 60 * 60 * 1000;

export class CurrentStatusModule {
	private readonly notify: NotifyStatusChange;
	private readonly onHistoryError?: (error: unknown) => void;
	private readonly overrideFile: string;
	private readonly now: () => Date;
	private readonly db: Low<HistoryDb>;

	private events: StatusEvent[] = [];
	private status: TrailStatus | 'Unknown' = 'Unknown';
	private since: string | null = null;
	private source: StatusEvent['source'] | null = null;
	private override: OverrideValue = 'auto';
	private lastCheck: string | null = null;
	private historyWritable = true;
	// transitions run one at a time, in the order they were asked for, so
	// notifications can never interleave or arrive out of order
	private queue: Promise<void> = Promise.resolve();

	constructor(options: CurrentStatusOptions = {}) {
		this.notify = options.notify ?? (async () => {});
		this.onHistoryError = options.onHistoryError;
		this.overrideFile = options.overrideFile ?? path.join(process.cwd(), 'trailOverride.json');
		this.now = options.now ?? (() => new Date());
		this.db = new Low<HistoryDb>(new JSONFile(options.historyFile ?? 'history.json'), { events: [] });
	}

	/** Load history and override from disk and settle the startup status. Call once, before serving. */
	async init(): Promise<void> {
		this.override = this.readOverrideFile();
		try {
			await this.db.read();
			this.events = this.db.data.events ?? [];
		} catch (error) {
			// a corrupt history file is preserved, not overwritten: run as
			// Unknown (or the override) and refuse history writes
			this.historyWritable = false;
			this.events = [];
			logError('could not read status history; refusing history writes', error);
			this.onHistoryError?.(error);
		}

		const last = this.events[this.events.length - 1];
		if (this.override !== 'auto') {
			const forced: TrailStatus = this.override === 'open' ? 'Open' : 'Closed';
			if (last?.status === forced) {
				this.adopt(last);
			} else {
				// override and history disagree (or history is unreadable):
				// the override wins, and a quiet manual event reconciles
				// history so "since" and the reopening estimate stay
				// coherent. No notification: this is bookkeeping, not news.
				const event: StatusEvent = { status: forced, at: this.now().toISOString(), source: 'manual' };
				await this.record(event);
				this.adopt(event);
			}
		} else if (last) {
			this.adopt(last);
		}
		logInfo(`current status at startup: ${this.status} (override: ${this.override})`);
	}

	current(): CurrentStatus {
		return {
			status: this.status,
			since: this.since,
			source: this.source,
			override: this.override,
			lastCheck: this.lastCheck
		};
	}

	history(limit = 100): StatusHistory {
		const events = this.events;
		const nowMs = this.now().getTime();

		// completed closures: a Closed event followed by the next Open event
		const closures: { start: number; end: number }[] = [];
		events.forEach((event, i) => {
			const next = events[i + 1];
			if (event.status === 'Closed' && next?.status === 'Open') {
				closures.push({ start: Date.parse(event.at), end: Date.parse(next.at) });
			}
		});

		const lastYear = closures.filter((c) => c.start >= nowMs - 365 * DAY_MS);
		const avgClosureMs = lastYear.length ? lastYear.reduce((sum, c) => sum + (c.end - c.start), 0) / lastYear.length : null;
		const closuresLast90Days = events.filter((e) => e.status === 'Closed' && Date.parse(e.at) >= nowMs - 90 * DAY_MS).length;

		return {
			current: events.length ? events[events.length - 1] : null,
			trackedSince: events.length ? events[0].at : null,
			stats: { avgClosureMs, closuresLast90Days },
			// oldest first, capped to the most recent entries
			events: events.slice(-limit)
		};
	}

	/**
	 * A successful check of the City page. Ignored while an override is set,
	 * including a fetch that was already in flight when the override landed.
	 */
	observe(status: TrailStatus): Promise<void> {
		return this.enqueue(async () => {
			if (this.override !== 'auto') {
				logInfo('override active, ignoring checked status');
				return;
			}
			this.lastCheck = this.now().toISOString();
			await this.transition(status, 'auto', { notifyOnSame: false });
		});
	}

	/**
	 * Force open/closed. An assertion, not a pin: subscribers are notified
	 * even when the asserted status is already current, but "since" does
	 * not reset and no duplicate history event is recorded.
	 */
	assertOverride(value: 'open' | 'closed'): Promise<void> {
		return this.enqueue(async () => {
			this.override = value;
			this.writeOverrideFile(value);
			await this.transition(value === 'open' ? 'Open' : 'Closed', 'manual', { notifyOnSame: true });
		});
	}

	/** Return to Auto. The caller triggers an immediate check so the forced status does not linger. */
	clearOverride(): Promise<void> {
		return this.enqueue(async () => {
			this.override = 'auto';
			this.writeOverrideFile('auto');
		});
	}

	private adopt(event: StatusEvent) {
		this.status = event.status;
		this.since = event.at;
		this.source = event.source;
	}

	private async transition(status: TrailStatus, source: StatusEvent['source'], { notifyOnSame }: { notifyOnSame: boolean }) {
		const previous = this.status;
		if (status === previous) {
			if (notifyOnSame) await this.deliver(status, source);
			return;
		}
		const event: StatusEvent = { status, at: this.now().toISOString(), source };
		await this.record(event);
		this.adopt(event);
		// learning the status for the first time is not a change, unless a
		// manual assertion is deliberately announcing it
		if (previous !== 'Unknown' || notifyOnSame) await this.deliver(status, source);
	}

	private async record(event: StatusEvent) {
		const last = this.events[this.events.length - 1];
		if (last?.status === event.status) return;
		this.events.push(event);
		if (!this.historyWritable) {
			logError('status history is not writable; change kept in memory only');
			return;
		}
		try {
			this.db.data.events = this.events;
			await this.db.write();
			logInfo(`recorded status change to ${event.status} (${event.source})`);
		} catch (error) {
			// the in-memory status still stands; a failed write must not
			// block publishing or notifying
			logError('error recording status history', error);
		}
	}

	private async deliver(status: TrailStatus, source: StatusEvent['source']) {
		try {
			await this.notify(status, source);
		} catch (error) {
			// no rollback, no retry: retrying would double-notify everyone
			// who already got the alert
			logError('error sending status notifications', error);
		}
	}

	private enqueue(work: () => Promise<void>): Promise<void> {
		const run = this.queue.then(work, work);
		// keep the queue alive even if one transition fails
		this.queue = run.catch(() => {});
		return run;
	}

	private readOverrideFile(): OverrideValue {
		try {
			if (!fs.existsSync(this.overrideFile)) return 'auto';
			const data = JSON.parse(fs.readFileSync(this.overrideFile, 'utf-8'));
			return data.override === 'open' || data.override === 'closed' ? data.override : 'auto';
		} catch {
			return 'auto';
		}
	}

	private writeOverrideFile(value: OverrideValue) {
		fs.writeFileSync(this.overrideFile, JSON.stringify({ override: value }, null, 2));
	}
}
