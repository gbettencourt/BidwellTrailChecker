import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { logInfo } from './logger.js';
import type Checker from './checker.js';
import type { CurrentStatusModule } from './current-status.js';
import type { CurrentStatus, OverrideValue } from './shared-types.js';
import type { Subscriber, SubscribersModule } from './subscribers.js';
import type { NotificationsModule } from './notifications.js';

let tmp: string;
let originalCwd: string;
let originalConsole: { log: typeof console.log; warn: typeof console.warn; error: typeof console.error };
let server: Server;
let baseUrl: string;
let token: string;

const assertOverrideCalls: string[] = [];
const clearOverrideCalls: number[] = [];
const fetchStatusCalls: number[] = [];
const sendStatusEmailCalls: { status: string; user: Subscriber }[] = [];
const sendSmsCalls: { phone: string; body: string }[] = [];

// the router only needs the checker methods its routes call
const stubChecker = {
	fetchStatus: async () => {
		fetchStatusCalls.push(1);
	}
};

// and the notifications methods its test buttons call
const stubNotifications = {
	sendStatusEmail: async (status: string, user: Subscriber) => {
		sendStatusEmailCalls.push({ status, user });
		return { messageId: 'stub-message-id' };
	},
	sendSms: async (phone: string, body: string) => {
		sendSmsCalls.push({ phone, body });
		return { sid: 'SMstub' };
	}
};

// a stand-in current-status module recording what the routes ask of it
const stubStatus = {
	state: { status: 'Unknown', since: null, source: null, override: 'auto', lastCheck: null } as CurrentStatus,
	current() {
		return this.state;
	},
	async assertOverride(value: 'open' | 'closed') {
		assertOverrideCalls.push(value);
		this.state = { ...this.state, status: value === 'open' ? 'Open' : 'Closed', override: value, source: 'manual' };
	},
	async clearOverride() {
		clearOverrideCalls.push(1);
		this.state = { ...this.state, override: 'auto' as OverrideValue };
	}
};

// a stand-in subscribers module over an in-memory list
const stubSubscribers = {
	list: [
		{ id: 1, email: 'admin@example.com', phone: '5551234567' },
		{ id: 2, email: 'rider@example.com', phone: '' }
	] as Subscriber[],
	findByEmail(email: string) {
		return this.list.find((s) => s.email === email.trim().toLowerCase());
	},
	emails() {
		return this.list.map((s) => s.email);
	}
};

const seedSubscribers = () => {
	stubSubscribers.list = [
		{ id: 1, email: 'admin@example.com', phone: '5551234567' },
		{ id: 2, email: 'rider@example.com', phone: '' }
	];
};

describe('admin-router', () => {
	beforeAll(async () => {
		originalCwd = process.cwd();
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'btc-admin-'));
		process.chdir(tmp);
		process.env.ADMIN_PASSWORD = 'testpass123';
		process.env.ADMIN_SECRET = 'test-secret-123';
		process.env.SMTP_ADMIN_EMAIL = 'admin@example.com';
		process.env.APP_URL = 'https://trails.example';
		// silence the logger's console dual-write during tests
		originalConsole = { log: console.log, warn: console.warn, error: console.error };
		console.log = () => {};
		console.warn = () => {};
		console.error = () => {};
		seedSubscribers();
		// import after env: the router reads ADMIN_PASSWORD/ADMIN_SECRET at import time
		const { default: adminRouter } = await import('./admin-router.js');
		const app = express();
		app.use(express.json());
		app.use(
			'/api/admin',
			adminRouter(
				stubChecker as unknown as Checker,
				stubStatus as unknown as CurrentStatusModule,
				stubSubscribers as unknown as SubscribersModule,
				stubNotifications as unknown as NotificationsModule
			)
		);
		server = app.listen(0);
		await new Promise<void>((resolve) => server.once('listening', resolve));
		baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin`;
		// log one entry so /logs has something to return
		logInfo('test log entry');
		// a valid token for the protected routes
		const res = await fetch(`${baseUrl}/login`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ password: 'testpass123' })
		});
		const body = (await res.json()) as { token: string };
		token = body.token;
	});
	afterAll(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()));
		console.log = originalConsole.log;
		console.warn = originalConsole.warn;
		console.error = originalConsole.error;
		process.chdir(originalCwd);
		fs.rmSync(tmp, { recursive: true, force: true });
	});
	beforeEach(() => {
		assertOverrideCalls.length = 0;
		clearOverrideCalls.length = 0;
		stubStatus.state = { status: 'Unknown', since: null, source: null, override: 'auto', lastCheck: null };
		fetchStatusCalls.length = 0;
		sendStatusEmailCalls.length = 0;
		sendSmsCalls.length = 0;
	});
	const authHeaders = () => ({ Authorization: `Bearer ${token}` });
	const postJson = (url: string, body: unknown, headers: Record<string, string> = {}) =>
		fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...headers },
			body: JSON.stringify(body)
		});
	// the lockout is global, so every lockout test leaves it clear for the
	// next test by moving time past the lock and logging in
	const clearLockout = async () => {
		const realNow = Date.now();
		const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(realNow + 16 * 60 * 1000);
		try {
			const res = await postJson(`${baseUrl}/login`, { password: 'testpass123' });
			expect(res.status).toBe(200);
		} finally {
			nowSpy.mockRestore();
		}
	};
	test('login rejects a wrong password', async () => {
		const res = await postJson(`${baseUrl}/login`, { password: 'nope' });
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ error: 'Invalid password' });
	});
	test('login returns a JWT with the admin role', async () => {
		const res = await postJson(`${baseUrl}/login`, { password: 'testpass123' });
		expect(res.status).toBe(200);
		const body = (await res.json()) as { token: string };
		const decoded = jwt.verify(body.token, 'test-secret-123') as { role: string };
		expect(decoded.role).toBe('admin');
	});
	test('protected routes reject missing, malformed, and bad tokens', async () => {
		const noToken = await fetch(`${baseUrl}/logs`);
		expect(noToken.status).toBe(401);
		const garbage = await fetch(`${baseUrl}/logs`, { headers: { Authorization: 'Bearer garbage' } });
		expect(garbage.status).toBe(401);
		const wrongSecret = await fetch(`${baseUrl}/logs`, {
			headers: { Authorization: `Bearer ${jwt.sign({ role: 'admin' }, 'someone-elses-secret')}` }
		});
		expect(wrongSecret.status).toBe(401);
		const good = await fetch(`${baseUrl}/logs`, { headers: authHeaders() });
		expect(good.status).toBe(200);
	});
	test('logs returns entries with latestId, and since filters them', async () => {
		const all = (await (await fetch(`${baseUrl}/logs`, { headers: authHeaders() })).json()) as {
			entries: { id: number; message: string }[];
			latestId: number;
		};
		expect(all.entries.some((e) => e.message === 'test log entry')).toBeTruthy();
		expect(all.latestId >= all.entries[all.entries.length - 1].id).toBeTruthy();
		const filtered = (await (await fetch(`${baseUrl}/logs?since=${all.latestId}`, { headers: authHeaders() })).json()) as {
			entries: unknown[];
		};
		expect(filtered.entries).toEqual([]);
	});
	test('override rejects invalid values and applies valid ones', async () => {
		const bad = await postJson(`${baseUrl}/override`, { value: 'bogus' }, authHeaders());
		expect(bad.status).toBe(400);
		expect(assertOverrideCalls.length).toBe(0);
		const closed = await postJson(`${baseUrl}/override`, { value: 'closed' }, authHeaders());
		expect(closed.status).toBe(200);
		expect(((await closed.json()) as { current: unknown }).current).toMatchObject({ status: 'Closed', override: 'closed' });
		expect(assertOverrideCalls).toEqual(['closed']);
		const auto = await postJson(`${baseUrl}/override`, { value: 'auto' }, authHeaders());
		expect(auto.status).toBe(200);
		// returning to auto clears the override and checks the City page right away
		expect(clearOverrideCalls.length).toBe(1);
		expect(fetchStatusCalls.length).toBe(1);
		expect(stubStatus.state.override).toBe('auto');
	});
	test('status returns the override and the current status', async () => {
		stubStatus.state = { status: 'Closed', since: '2026-11-16T12:00:00Z', source: 'manual', override: 'closed', lastCheck: null };
		const res = await fetch(`${baseUrl}/status`, { headers: authHeaders() });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ override: 'closed', current: stubStatus.state });
	});
	test('users lists subscriber emails', async () => {
		const res = await fetch(`${baseUrl}/users`, { headers: authHeaders() });
		expect(await res.json()).toEqual(['admin@example.com', 'rider@example.com']);
	});
	test('test-email validates the status and sends to the admin', async () => {
		const bad = await postJson(`${baseUrl}/test-email`, { status: 'bogus' }, authHeaders());
		expect(bad.status).toBe(400);
		const good = await postJson(`${baseUrl}/test-email`, { status: 'open' }, authHeaders());
		expect(good.status).toBe(200);
		expect(await good.json()).toEqual({ ok: true });
		expect(sendStatusEmailCalls.length).toBe(1);
		expect(sendStatusEmailCalls[0].status).toBe('Open');
		expect(sendStatusEmailCalls[0].user.email).toBe('admin@example.com');
	});
	test('test-email fails when the admin user is not a subscriber', async () => {
		stubSubscribers.list = [{ id: 2, email: 'rider@example.com', phone: '' }];
		const res = await postJson(`${baseUrl}/test-email`, { status: 'open' }, authHeaders());
		expect(res.status).toBe(500);
		seedSubscribers();
	});
	test('test-sms reports incomplete Twilio config, then sends when configured', async () => {
		delete process.env.SMS_SID;
		delete process.env.SMS_TOKEN;
		delete process.env.SMS_FROM;
		const incomplete = await fetch(`${baseUrl}/test-sms`, { method: 'POST', headers: authHeaders() });
		expect(incomplete.status).toBe(500);
		process.env.SMS_SID = 'ACtest';
		process.env.SMS_TOKEN = 'test-token';
		process.env.SMS_FROM = '5550001111';
		const good = await fetch(`${baseUrl}/test-sms`, { method: 'POST', headers: authHeaders() });
		expect(good.status).toBe(200);
		expect(await good.json()).toEqual({ ok: true });
		expect(sendSmsCalls.length).toBe(1);
		expect(sendSmsCalls[0].phone).toBe('5551234567');
		expect(sendSmsCalls[0].body).toMatch(/test SMS/);
	});
	test('refresh triggers a status check', async () => {
		const res = await fetch(`${baseUrl}/refresh`, { method: 'POST', headers: authHeaders() });
		expect(res.status).toBe(200);
		expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
		expect(fetchStatusCalls.length).toBe(1);
	});
	test('refresh under an override says so instead of silently doing nothing', async () => {
		stubStatus.state = { ...stubStatus.state, status: 'Closed', override: 'closed' };
		const res = await fetch(`${baseUrl}/refresh`, { method: 'POST', headers: authHeaders() });
		expect(res.status).toBe(409);
		expect(((await res.json()) as { error: string }).error).toMatch(/Override is set to closed/);
		expect(fetchStatusCalls.length).toBe(0);
	});
	test('login locks out after five failures', async () => {
		for (let i = 0; i < 5; i++) {
			const res = await postJson(`${baseUrl}/login`, { password: 'nope' });
			expect(res.status).toBe(401);
		}
		// even the right password is refused while locked
		const locked = await postJson(`${baseUrl}/login`, { password: 'testpass123' });
		expect(locked.status).toBe(429);
		expect(locked.headers.get('retry-after')).toBeTruthy();
		expect(await locked.json()).toEqual({ error: 'Too many login attempts, try again later' });
		await clearLockout();
	});
	test('a successful login resets the failure count', async () => {
		for (let i = 0; i < 4; i++) {
			const res = await postJson(`${baseUrl}/login`, { password: 'nope' });
			expect(res.status).toBe(401);
		}
		const good = await postJson(`${baseUrl}/login`, { password: 'testpass123' });
		expect(good.status).toBe(200);
		// four more failures after the reset are still just 401s
		for (let i = 0; i < 5; i++) {
			const res = await postJson(`${baseUrl}/login`, { password: 'nope' });
			expect(res.status).toBe(401);
		}
		const locked = await postJson(`${baseUrl}/login`, { password: 'testpass123' });
		expect(locked.status).toBe(429);
		await clearLockout();
	});
	test('the login lockout expires after fifteen minutes', async () => {
		for (let i = 0; i < 5; i++) {
			const res = await postJson(`${baseUrl}/login`, { password: 'nope' });
			expect(res.status).toBe(401);
		}
		const locked = await postJson(`${baseUrl}/login`, { password: 'testpass123' });
		expect(locked.status).toBe(429);
		// sixteen minutes later the lock is gone and the right password works
		const realNow = Date.now();
		const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(realNow + 16 * 60 * 1000);
		try {
			const res = await postJson(`${baseUrl}/login`, { password: 'testpass123' });
			expect(res.status).toBe(200);
		} finally {
			nowSpy.mockRestore();
		}
	});
});
