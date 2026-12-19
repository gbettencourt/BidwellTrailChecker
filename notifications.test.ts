import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { NotificationsModule, SEND_CONCURRENCY, type MailTransport } from './notifications.js';
import type { CurrentStatusModule } from './current-status.js';
import type { Subscriber, SubscribersModule } from './subscribers.js';

type SentMail = Parameters<MailTransport['sendMail']>[0];

let sentMail: SentMail[];
let sentSms: { phone: string; body: string }[];
let failMailTo: Set<string>;
let failSmsTo: Set<string>;
let subscribers: Subscriber[];

const fakeTransport: MailTransport = {
	sendMail: async (mail) => {
		if (mail.to && failMailTo.has(mail.to)) throw new Error(`SMTP rejected ${mail.to}`);
		sentMail.push(mail);
		return { messageId: `fake-${sentMail.length}` };
	}
};

function makeNotifications() {
	return new NotificationsModule({
		subscribers: { list: () => subscribers } as unknown as SubscribersModule,
		status: { current: () => ({ status: 'Closed' }) } as unknown as CurrentStatusModule,
		createTransport: () => fakeTransport,
		sendSmsMessage: async (phone, body) => {
			if (failSmsTo.has(phone)) throw new Error(`Twilio rejected ${phone}`);
			sentSms.push({ phone, body });
			return { sid: `SM${sentSms.length}` };
		}
	});
}

beforeAll(() => {
	process.env.SMTP_ADMIN_EMAIL = 'admin@example.com';
	process.env.SMTP_FROM_EMAIL = 'alerts@example.com';
	process.env.APP_URL = 'https://trails.example';
	process.env.ADMIN_SECRET = 'test-secret';
});

beforeEach(() => {
	sentMail = [];
	sentSms = [];
	failMailTo = new Set();
	failSmsTo = new Set();
	subscribers = [
		{ id: 1, email: 'a@example.com', phone: '5551234567' },
		{ id: 2, email: 'b@example.com', phone: '' },
		{ id: 3, email: 'c@example.com', phone: '5559876543', skipMail: true }
	];
});

describe('notifyStatusChange', () => {
	test('emails every subscriber except skipMail, texts those with phones', async () => {
		await makeNotifications().notifyStatusChange('Open');
		expect(sentMail.map((m) => m.to).sort()).toEqual(['a@example.com', 'b@example.com']);
		expect(sentMail[0].subject).toBe('Bidwell trails are now OPEN');
		expect(sentMail[0].headers?.['List-Unsubscribe']).toContain('/api/unsubscribe/oneclick?u=1');
		expect(sentSms.map((s) => s.phone).sort()).toEqual(['5551234567', '5559876543']);
		expect(sentSms[0].body).toContain('Trail status changed to: Open');
	});

	test('sends run in parallel up to the concurrency cap, never beyond', async () => {
		subscribers = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, email: `u${i}@example.com`, phone: '' }));
		let inFlight = 0;
		let maxInFlight = 0;
		const slowTransport: MailTransport = {
			sendMail: async (mail) => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await new Promise((resolve) => setTimeout(resolve, 10));
				inFlight--;
				sentMail.push(mail);
				return { messageId: `fake-${sentMail.length}` };
			}
		};
		const notifications = new NotificationsModule({
			subscribers: { list: () => subscribers } as unknown as SubscribersModule,
			status: { current: () => ({ status: 'Closed' }) } as unknown as CurrentStatusModule,
			createTransport: () => slowTransport,
			sendSmsMessage: async () => ({ sid: 'SMx' })
		});
		await notifications.notifyStatusChange('Open');
		expect(sentMail.length).toBe(12);
		expect(maxInFlight).toBe(SEND_CONCURRENCY);
	});

	test('one failure does not stop the rest, and it never rejects', async () => {
		failMailTo.add('a@example.com');
		failSmsTo.add('5559876543');
		await expect(makeNotifications().notifyStatusChange('Closed')).resolves.toBe(undefined);
		expect(sentMail.map((m) => m.to)).toEqual(['b@example.com']);
		expect(sentSms.map((s) => s.phone)).toEqual(['5551234567']);
	});
});

describe('fire-and-forget sends', () => {
	test('sendWelcome carries the current status and unsubscribe headers', async () => {
		await makeNotifications().sendWelcome(subscribers[0]);
		expect(sentMail.length).toBe(1);
		expect(sentMail[0].to).toBe('a@example.com');
		expect(sentMail[0].text).toContain('currently closed');
		expect(sentMail[0].headers?.['List-Unsubscribe']).toBeDefined();
	});

	test('admin signup/unsubscribe notifications', async () => {
		const notifications = makeNotifications();
		await notifications.notifyAdminSignup(subscribers[0], true);
		await notifications.notifyAdminSignup(subscribers[0], false);
		await notifications.notifyAdminUnsubscribe('a@example.com');
		expect(sentMail.map((m) => [m.to, m.subject])).toEqual([
			['admin@example.com', 'New user registered'],
			['admin@example.com', 'User updated'],
			['admin@example.com', 'User unsubscribed']
		]);
	});

	test('a failed admin email is logged, not thrown', async () => {
		failMailTo.add('admin@example.com');
		await expect(makeNotifications().sendAdminEmail('hi', 'hello')).resolves.toBe(undefined);
	});
});

describe('caller-answered sends', () => {
	test('sendTrailReport emails the admin with the report details', async () => {
		await makeNotifications().sendTrailReport({
			type: 'issue',
			location: 'Upper Park',
			details: 'Tree down across the trail',
			email: 'rider@example.com'
		});
		expect(sentMail.length).toBe(1);
		expect(sentMail[0].to).toBe('admin@example.com');
		expect(sentMail[0].replyTo).toBe('rider@example.com');
		expect(sentMail[0].text).toContain('Tree down across the trail');
		expect(sentMail[0].text).toContain('Current status: Closed');
	});

	test('sendTrailReport rejects when delivery fails', async () => {
		failMailTo.add('admin@example.com');
		await expect(makeNotifications().sendTrailReport({ type: 'status', location: 'Yahi', observedStatus: 'open' })).rejects.toThrow(
			'SMTP rejected'
		);
	});

	test('sendStatusEmail and sendSms reject on failure', async () => {
		const notifications = makeNotifications();
		failMailTo.add('a@example.com');
		failSmsTo.add('5551234567');
		await expect(notifications.sendStatusEmail('Open', subscribers[0])).rejects.toThrow('SMTP rejected');
		await expect(notifications.sendSms('5551234567', 'hi')).rejects.toThrow('Twilio rejected');
	});
	test('default transport is Gmail without SMTP_HOST, SMTP with a host', () => {
		const transportOf = (n: NotificationsModule) =>
			(
				n as unknown as { getTransporter: () => { options: { service?: string; host?: string; port?: number; secure?: boolean } } }
			).getTransporter();
		const real = () =>
			new NotificationsModule({
				subscribers: { list: () => [] } as unknown as SubscribersModule,
				status: { current: () => ({ status: 'Closed' }) } as unknown as CurrentStatusModule
			});
		delete process.env.SMTP_HOST;
		expect(transportOf(real()).options.service).toBe('Gmail');
		process.env.SMTP_HOST = 'smtp.example';
		process.env.SMTP_PORT = '465';
		expect(transportOf(real()).options.host).toBe('smtp.example');
		expect(transportOf(real()).options.port).toBe(465);
		expect(transportOf(real()).options.secure).toBe(true);
		process.env.SMTP_PORT = '587';
		expect(transportOf(real()).options.secure).toBe(false);
		delete process.env.SMTP_HOST;
		delete process.env.SMTP_PORT;
	});
});
