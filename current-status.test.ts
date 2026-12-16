import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CurrentStatusModule } from './current-status.js';
import type { StatusEvent, TrailStatus } from './shared-types.js';

let tmp: string;
let historyFile: string;
let overrideFile: string;
let notified: { status: TrailStatus; source: StatusEvent['source'] }[];
let clock: Date;

const makeModule = (extra: ConstructorParameters<typeof CurrentStatusModule>[0] = {}) =>
	new CurrentStatusModule({
		historyFile,
		overrideFile,
		now: () => clock,
		notify: async (status, source) => {
			notified.push({ status, source });
		},
		...extra
	});

const seedHistory = (events: StatusEvent[]) => fs.writeFileSync(historyFile, JSON.stringify({ events }));
const seedOverride = (override: string) => fs.writeFileSync(overrideFile, JSON.stringify({ override }));
const historyOnDisk = () => JSON.parse(fs.readFileSync(historyFile, 'utf-8'));

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'btc-current-status-'));
	historyFile = path.join(tmp, 'history.json');
	overrideFile = path.join(tmp, 'trailOverride.json');
	notified = [];
	clock = new Date('2026-12-16T12:00:00Z');
});

afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

describe('startup', () => {
	test('no history and no override is explicit Unknown', async () => {
		const status = makeModule();
		await status.init();
		expect(status.current()).toEqual({ status: 'Unknown', since: null, source: null, override: 'auto', lastCheck: null });
	});

	test('loads the last history event as current', async () => {
		seedHistory([
			{ status: 'Open', at: '2026-11-01T12:00:00Z', source: 'auto' },
			{ status: 'Closed', at: '2026-11-16T12:00:00Z', source: 'auto' }
		]);
		const status = makeModule();
		await status.init();
		expect(status.current().status).toBe('Closed');
		expect(status.current().since).toBe('2026-11-16T12:00:00Z');
		expect(notified).toEqual([]);
	});

	test('override wins over history and reconciles quietly', async () => {
		seedHistory([{ status: 'Open', at: '2026-11-01T12:00:00Z', source: 'auto' }]);
		seedOverride('closed');
		const status = makeModule();
		await status.init();
		expect(status.current().status).toBe('Closed');
		expect(status.current().override).toBe('closed');
		expect(status.current().source).toBe('manual');
		expect(notified).toEqual([]);
		const events = historyOnDisk().events;
		expect(events.length).toBe(2);
		expect(events[1]).toMatchObject({ status: 'Closed', source: 'manual' });
	});

	test('override matching history keeps the original since', async () => {
		seedHistory([{ status: 'Closed', at: '2026-11-16T12:00:00Z', source: 'auto' }]);
		seedOverride('closed');
		const status = makeModule();
		await status.init();
		expect(status.current().since).toBe('2026-11-16T12:00:00Z');
		expect(historyOnDisk().events.length).toBe(1);
	});

	test('corrupt override file is treated as auto', async () => {
		fs.writeFileSync(overrideFile, '{not json');
		const status = makeModule();
		await status.init();
		expect(status.current().override).toBe('auto');
	});

	test('corrupt history starts Unknown, reports the error, and is never overwritten', async () => {
		fs.writeFileSync(historyFile, '{not json');
		const errors: unknown[] = [];
		const status = makeModule({ onHistoryError: (e) => errors.push(e) });
		await status.init();
		expect(status.current().status).toBe('Unknown');
		expect(errors.length).toBe(1);
		await status.observe('Open');
		expect(status.current().status).toBe('Open');
		expect(fs.readFileSync(historyFile, 'utf-8')).toBe('{not json');
	});
});

describe('observe', () => {
	test('first known status records but notifies nobody', async () => {
		const status = makeModule();
		await status.init();
		await status.observe('Open');
		expect(status.current().status).toBe('Open');
		expect(status.current().lastCheck).toBe('2026-12-16T12:00:00.000Z');
		expect(notified).toEqual([]);
		expect(historyOnDisk().events).toEqual([{ status: 'Open', at: '2026-12-16T12:00:00.000Z', source: 'auto' }]);
	});

	test('a flip found after downtime notifies', async () => {
		seedHistory([{ status: 'Closed', at: '2026-11-16T12:00:00Z', source: 'auto' }]);
		const status = makeModule();
		await status.init();
		await status.observe('Open');
		expect(notified).toEqual([{ status: 'Open', source: 'auto' }]);
		expect(status.current().since).toBe('2026-12-16T12:00:00.000Z');
	});

	test('no change updates lastCheck and sends nothing', async () => {
		seedHistory([{ status: 'Closed', at: '2026-11-16T12:00:00Z', source: 'auto' }]);
		const status = makeModule();
		await status.init();
		await status.observe('Closed');
		expect(notified).toEqual([]);
		expect(status.current().since).toBe('2026-11-16T12:00:00Z');
		expect(status.current().lastCheck).toBe('2026-12-16T12:00:00.000Z');
		expect(historyOnDisk().events.length).toBe(1);
	});

	test('observed status is ignored while an override is set', async () => {
		seedHistory([{ status: 'Closed', at: '2026-11-16T12:00:00Z', source: 'manual' }]);
		seedOverride('closed');
		const status = makeModule();
		await status.init();
		await status.observe('Open');
		expect(status.current().status).toBe('Closed');
		expect(status.current().lastCheck).toBe(null);
		expect(notified).toEqual([]);
	});

	test('current already shows the new status while notification is sending', async () => {
		seedHistory([{ status: 'Open', at: '2026-11-01T12:00:00Z', source: 'auto' }]);
		let statusDuringSend: string | undefined;
		const status = makeModule({
			notify: async () => {
				statusDuringSend = status.current().status;
			}
		});
		await status.init();
		await status.observe('Closed');
		expect(statusDuringSend).toBe('Closed');
	});

	test('notification failure does not roll back or retry', async () => {
		seedHistory([{ status: 'Open', at: '2026-11-01T12:00:00Z', source: 'auto' }]);
		let attempts = 0;
		const status = makeModule({
			notify: async () => {
				attempts++;
				throw new Error('SMTP down');
			}
		});
		await status.init();
		await status.observe('Closed');
		expect(status.current().status).toBe('Closed');
		await status.observe('Closed');
		expect(attempts).toBe(1);
	});
});

describe('override', () => {
	test('asserting a new status records, publishes, notifies, and persists the override', async () => {
		seedHistory([{ status: 'Open', at: '2026-11-01T12:00:00Z', source: 'auto' }]);
		const status = makeModule();
		await status.init();
		await status.assertOverride('closed');
		expect(status.current()).toMatchObject({ status: 'Closed', override: 'closed', source: 'manual' });
		expect(notified).toEqual([{ status: 'Closed', source: 'manual' }]);
		expect(JSON.parse(fs.readFileSync(overrideFile, 'utf-8'))).toEqual({ override: 'closed' });
		// asserting does not count as checking the City page
		expect(status.current().lastCheck).toBe(null);
	});

	test('re-asserting the same status notifies again without resetting since', async () => {
		seedHistory([{ status: 'Closed', at: '2026-11-16T12:00:00Z', source: 'auto' }]);
		const status = makeModule();
		await status.init();
		await status.assertOverride('closed');
		expect(notified).toEqual([{ status: 'Closed', source: 'manual' }]);
		expect(status.current().since).toBe('2026-11-16T12:00:00Z');
		expect(historyOnDisk().events.length).toBe(1);
	});

	test('asserting from Unknown notifies', async () => {
		const status = makeModule();
		await status.init();
		await status.assertOverride('closed');
		expect(notified).toEqual([{ status: 'Closed', source: 'manual' }]);
	});

	test('clearing the override lets the next observation through', async () => {
		seedHistory([{ status: 'Closed', at: '2026-11-16T12:00:00Z', source: 'manual' }]);
		seedOverride('closed');
		const status = makeModule();
		await status.init();
		await status.clearOverride();
		expect(status.current().override).toBe('auto');
		expect(JSON.parse(fs.readFileSync(overrideFile, 'utf-8'))).toEqual({ override: 'auto' });
		await status.observe('Open');
		expect(status.current().status).toBe('Open');
		expect(notified).toEqual([{ status: 'Open', source: 'auto' }]);
	});

	test('transitions serialize: an override asserted during a send lands after it', async () => {
		seedHistory([{ status: 'Open', at: '2026-11-01T12:00:00Z', source: 'auto' }]);
		const order: string[] = [];
		const status = makeModule({
			notify: async (s) => {
				order.push(`notify ${s} start`);
				await new Promise((resolve) => setTimeout(resolve, 20));
				order.push(`notify ${s} end`);
			}
		});
		await status.init();
		const observing = status.observe('Closed');
		const asserting = status.assertOverride('open');
		await Promise.all([observing, asserting]);
		expect(order).toEqual(['notify Closed start', 'notify Closed end', 'notify Open start', 'notify Open end']);
		expect(status.current().status).toBe('Open');
	});
});

describe('history', () => {
	test('empty history has no current event and no stats', async () => {
		const status = makeModule();
		await status.init();
		const result = status.history();
		expect(result.current).toBe(null);
		expect(result.trackedSince).toBe(null);
		expect(result.events).toEqual([]);
		expect(result.stats.avgClosureMs).toBe(null);
		expect(result.stats.closuresLast90Days).toBe(0);
	});

	test('caps events to the most recent entries and counts completed closures', async () => {
		seedHistory([
			{ status: 'Closed', at: '2026-11-01T12:00:00Z', source: 'auto' },
			{ status: 'Open', at: '2026-11-08T12:00:00Z', source: 'auto' },
			{ status: 'Closed', at: '2026-11-16T12:00:00Z', source: 'auto' },
			{ status: 'Open', at: '2026-12-07T12:00:00Z', source: 'auto' }
		]);
		const status = makeModule();
		await status.init();
		const result = status.history(2);
		expect(result.events.map((e) => e.status)).toEqual(['Closed', 'Open']);
		expect(result.current?.status).toBe('Open');
		expect(result.trackedSince).toBe('2026-11-01T12:00:00Z');
		expect(result.stats.closuresLast90Days).toBe(2);
		expect(result.stats.avgClosureMs).toBe(14 * 24 * 60 * 60 * 1000);
	});
});
