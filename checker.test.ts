import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Checker from './checker.js';
import { CurrentStatusModule } from './current-status.js';
import type { StatusEvent } from './shared-types.js';
import { SubscribersModule, type Subscriber } from './subscribers.js';

// trimmed-down copy of the status table on the city's Trail, Gate, & Facility Status page
const page = (north: string, south: string) => `
<div>
	<table>
		<tr><th>Location</th><th>Status</th></tr>
		<tr><td>Upper Park Trails &ndash; North Side*</td><td><strong>${north}</strong></td></tr>
		<tr><td>Upper Park Trails &ndash; South Side*</td><td><strong>${south}</strong></td></tr>
		<tr><td colspan="2">*Unless otherwise indicated, &ldquo;CLOSED&rdquo; trails pertains to vehicles, equestrians, and bicyclists.</td></tr>
	</table>
</div>`;

type SentMail = {
	to?: string;
	subject?: string;
	text?: string;
	html?: string;
	from?: string;
	replyTo?: string;
	headers?: Record<string, string>;
};

let tmp: string;
let originalCwd: string;
let originalFetch: typeof fetch;
let originalConsole: { log: typeof console.log; warn: typeof console.warn; error: typeof console.error };
let CheckerClass: typeof Checker;
let fetchCalls: string[];
let fetchBehavior: () => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

const sent: SentMail[] = [];
const fakeTransporter = {
	sendMail: async (mail: SentMail) => {
		sent.push(mail);
		return { messageId: `fake-${sent.length}` };
	}
};

let statusModule: CurrentStatusModule;
let subscribersModule: SubscribersModule;

// a checker wired to a real current-status module over the temp files,
// seeded with the given history / override, notifying through the checker
// exactly as index.ts wires it
async function stubbedChecker(seed: { history?: StatusEvent[]; override?: string } = {}) {
	if (seed.history) fs.writeFileSync(path.join(tmp, 'history.json'), JSON.stringify({ events: seed.history }));
	if (seed.override) fs.writeFileSync(path.join(tmp, 'trailOverride.json'), JSON.stringify({ override: seed.override }));
	statusModule = new CurrentStatusModule({
		historyFile: path.join(tmp, 'history.json'),
		overrideFile: path.join(tmp, 'trailOverride.json'),
		notify: (status) => checker.sendNotifications(status)
	});
	subscribersModule = new SubscribersModule({ file: path.join(tmp, 'db.json') });
	const checker = new CheckerClass(statusModule, subscribersModule, false);
	(checker as unknown as { getTransporter: () => unknown }).getTransporter = () => fakeTransporter;
	await statusModule.init();
	await subscribersModule.init();
	return checker;
}

const seedEvent = (status: 'Open' | 'Closed'): StatusEvent => ({ status, at: '2026-11-01T12:00:00Z', source: 'auto' });

function readHistory() {
	return JSON.parse(fs.readFileSync(path.join(tmp, 'history.json'), 'utf-8'));
}

describe('checker', () => {
	beforeAll(async () => {
		originalCwd = process.cwd();
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'btc-checker-'));
		process.chdir(tmp);
		process.env.TRAIL_STATUS_URL = 'https://city.example/status';
		process.env.SMTP_ADMIN_EMAIL = 'admin@example.com';
		process.env.SMTP_FROM_EMAIL = 'alerts@example.com';
		process.env.APP_URL = 'https://trails.example';
		process.env.ADMIN_SECRET = 'test-secret-123';
		delete process.env.SMTP_HOST;
		// silence the logger's console dual-write during tests
		originalConsole = { log: console.log, warn: console.warn, error: console.error };
		console.log = () => {};
		console.warn = () => {};
		console.error = () => {};
		// stub network: no real fetch, no real SMTP
		originalFetch = globalThis.fetch;
		fetchCalls = [];
		fetchBehavior = async () => ({ ok: true, status: 200, text: async () => page('OPEN', 'OPEN') });
		globalThis.fetch = (async (url: string) => {
			fetchCalls.push(url);
			return fetchBehavior();
		}) as unknown as typeof fetch;
		// seed two subscribers: one by email, one who skips mail
		fs.writeFileSync(
			path.join(tmp, 'db.json'),
			JSON.stringify({
				users: [
					{ id: 1, email: 'a@example.com', phone: '' },
					{ id: 2, email: 'b@example.com', phone: '', skipMail: true }
				]
			})
		);
		({ default: CheckerClass } = await import('./checker.js'));
	});
	afterAll(() => {
		globalThis.fetch = originalFetch;
		console.log = originalConsole.log;
		console.warn = originalConsole.warn;
		console.error = originalConsole.error;
		process.chdir(originalCwd);
		fs.rmSync(tmp, { recursive: true, force: true });
	});
	beforeEach(() => {
		sent.length = 0;
		fetchCalls.length = 0;
		fetchBehavior = async () => ({ ok: true, status: 200, text: async () => page('OPEN', 'OPEN') });
		fs.writeFileSync(path.join(tmp, 'history.json'), JSON.stringify({ events: [] }));
		fs.rmSync(path.join(tmp, 'trailOverride.json'), { force: true });
	});
	test('first check records the status but notifies nobody', async () => {
		const checker = await stubbedChecker();
		await checker.fetchStatus();
		expect(statusModule.current().status).toBe('Open');
		expect(sent).toEqual([]);
		expect(fetchCalls.length).toBe(1);
		expect(fetchCalls[0]).toBe('https://city.example/status');
		const history = readHistory();
		expect(history.events.length).toBe(1);
		expect(history.events[0].status).toBe('Open');
		expect(history.events[0].source).toBe('auto');
	});
	test('status flip emails subscribers, skipping skipMail users', async () => {
		const checker = await stubbedChecker({ history: [seedEvent('Open')] });
		fetchBehavior = async () => ({ ok: true, status: 200, text: async () => page('CLOSED', 'CLOSED') });
		await checker.fetchStatus();
		expect(statusModule.current().status).toBe('Closed');
		expect(sent.length).toBe(1);
		expect(sent[0].to).toBe('a@example.com');
		expect(sent[0].subject).toBe('Bidwell trails are now CLOSED');
		expect(sent[0].headers!['List-Unsubscribe']!).toMatch(/u=1&t=/);
		expect(sent[0].headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
		expect(readHistory().events.length).toBe(2);
		expect(readHistory().events[1].status).toBe('Closed');
	});
	test('site shows the new status while notifications are still sending', async () => {
		const checker = await stubbedChecker({ history: [seedEvent('Open')] });
		fetchBehavior = async () => ({ ok: true, status: 200, text: async () => page('CLOSED', 'CLOSED') });
		let statusDuringSend: string | undefined;
		checker.sendNotifications = async () => {
			statusDuringSend = statusModule.current().status;
		};
		await checker.fetchStatus();
		expect(statusDuringSend).toBe('Closed');
	});
	test('no change sends nothing', async () => {
		const checker = await stubbedChecker({ history: [seedEvent('Closed')] });
		fetchBehavior = async () => ({ ok: true, status: 200, text: async () => page('CLOSED', 'CLOSED') });
		await checker.fetchStatus();
		expect(sent).toEqual([]);
	});
	test('failed check emails the admin once, then once more on recovery', async () => {
		const checker = await stubbedChecker();
		fetchBehavior = async () => {
			throw new Error('network down');
		};
		await checker.fetchStatus();
		expect(sent.length).toBe(1);
		expect(sent[0].to).toBe('admin@example.com');
		expect(sent[0].subject).toBe('Trail Checker: status check failing');
		expect(sent[0].text!).toMatch(/network down/);
		// still failing: no second alert
		await checker.fetchStatus();
		expect(sent.length).toBe(1);
		// recovered: one recovery email, and no user notifications on the first known status
		fetchBehavior = async () => ({ ok: true, status: 200, text: async () => page('OPEN', 'OPEN') });
		await checker.fetchStatus();
		expect(sent.length).toBe(2);
		expect(sent[1].subject).toBe('Trail Checker: status check recovered');
	});
	test('HTTP error from the status page is a check failure', async () => {
		const checker = await stubbedChecker();
		fetchBehavior = async () => ({ ok: false, status: 503, text: async () => '' });
		await checker.fetchStatus();
		expect(sent.length).toBe(1);
		expect(sent[0].subject).toBe('Trail Checker: status check failing');
		expect(sent[0].text!).toMatch(/HTTP 503/);
	});
	test('unparseable page is a check failure, keeping the last known status', async () => {
		const checker = await stubbedChecker({ history: [seedEvent('Open')] });
		fetchBehavior = async () => ({ ok: true, status: 200, text: async () => page('OPEN TO PEDESTRIANS ONLY', 'OPEN') });
		await checker.fetchStatus();
		expect(sent.length).toBe(1);
		expect(sent[0].text!).toMatch(/PEDESTRIANS/);
		expect(statusModule.current().status).toBe('Open');
	});
	test('override active skips the check entirely, and the forced status is current', async () => {
		const checker = await stubbedChecker({ override: 'closed' });
		await checker.fetchStatus();
		expect(fetchCalls.length).toBe(0);
		expect(sent).toEqual([]);
		expect(statusModule.current().status).toBe('Closed');
	});
	test('sendStatusEmail uses the given transporter and adds one-click unsubscribe headers', async () => {
		const checker = await stubbedChecker();
		const user: Subscriber = { id: 1, email: 'a@example.com', phone: '' };
		const info = await checker.sendStatusEmail('Closed', user, fakeTransporter as unknown as Parameters<Checker['sendStatusEmail']>[2]);
		expect(info.messageId).toBe('fake-1');
		expect(sent.length).toBe(1);
		expect(sent[0].to).toBe('a@example.com');
		expect(sent[0].subject).toBe('Bidwell trails are now CLOSED');
		expect(sent[0].headers!['List-Unsubscribe']!).toMatch(/u=1&t=/);
	});
	test('getTransporter uses Gmail without SMTP_HOST and SMTP with a host', async () => {
		await stubbedChecker();
		// getTransporter reuses one transporter per Checker, so each case
		// needs a fresh instance to see the new env
		delete process.env.SMTP_HOST;
		const gmail = new CheckerClass(statusModule, subscribersModule, false).getTransporter() as unknown as {
			options: { service?: string; host?: string; port?: number; secure?: boolean };
		};
		expect(gmail.options.service).toBe('Gmail');
		process.env.SMTP_HOST = 'smtp.example';
		process.env.SMTP_PORT = '465';
		const smtps = new CheckerClass(statusModule, subscribersModule, false).getTransporter() as unknown as {
			options: { service?: string; host?: string; port?: number; secure?: boolean };
		};
		expect(smtps.options.host).toBe('smtp.example');
		expect(smtps.options.port).toBe(465);
		expect(smtps.options.secure).toBe(true);
		process.env.SMTP_PORT = '587';
		const smtp = new CheckerClass(statusModule, subscribersModule, false).getTransporter() as unknown as {
			options: { service?: string; host?: string; port?: number; secure?: boolean };
		};
		expect(smtp.options.secure).toBe(false);
		delete process.env.SMTP_HOST;
		delete process.env.SMTP_PORT;
	});
	test('sendTrailReport emails the admin with the report details', async () => {
		const checker = await stubbedChecker({ history: [seedEvent('Open')] });
		await checker.sendTrailReport({
			type: 'status',
			location: 'North Rim',
			observedStatus: 'closed',
			observedAt: '2026-11-15T10:00:00Z',
			details: 'Gate shut',
			email: 'rider@example.com'
		});
		expect(sent.length).toBe(1);
		expect(sent[0].to).toBe('admin@example.com');
		expect(sent[0].subject!).toMatch(/Trail status discrepancy/);
		expect(sent[0].text!).toMatch(/North Rim/);
		expect(sent[0].text!).toMatch(/Gate shut/);
		expect(sent[0].text!).toMatch(/rider@example.com/);
		expect(sent[0].text!).toMatch(/Current status: Open/);
	});
	test('sendRegEmail sends the welcome email to the new user', async () => {
		const checker = await stubbedChecker();
		const user: Subscriber = { id: 3, email: 'new@example.com', phone: '' };
		await checker.sendRegEmail(user);
		expect(sent.length).toBe(1);
		expect(sent[0].to).toBe('new@example.com');
		expect(sent[0].subject).toBe('Welcome to Bidwell Trail Checker');
		expect(sent[0].headers!['List-Unsubscribe']).toBeTruthy();
	});
	test('sendMail never rejects when sending fails', async () => {
		const checker = await stubbedChecker();
		(checker as unknown as { getTransporter: () => unknown }).getTransporter = () => ({
			sendMail: async () => {
				throw new Error('SMTP down');
			}
		});
		await checker.sendMail({ to: 'a@example.com', subject: 'hi', text: 'hello' });
		// no throw = pass
	});
	test('asserting an override sets the status, records it, and notifies', async () => {
		await stubbedChecker({ history: [seedEvent('Open')] });
		await statusModule.assertOverride('closed');
		expect(statusModule.current().status).toBe('Closed');
		expect(sent.length).toBe(1);
		expect(sent[0].to).toBe('a@example.com');
		const history = readHistory();
		expect(history.events[history.events.length - 1].status).toBe('Closed');
		expect(history.events[history.events.length - 1].source).toBe('manual');
	});
});
