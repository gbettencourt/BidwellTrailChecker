import express from 'express';
import jwt from 'jsonwebtoken';
import type { CurrentStatusModule } from './current-status.js';
import type { OverrideValue } from './shared-types.js';
import Checker from './checker.js';
import type { Subscriber, SubscribersModule } from './subscribers.js';
import type { NotificationsModule } from './notifications.js';
import { getLatestLogId, getLogEntries, logError, logInfo } from './logger.js';

export type AdminRouterConfig = {
	adminPassword: string;
	adminSecret: string;
	adminEmail?: string;
	appUrl?: string;
	/** whether the Twilio credentials the test-SMS button needs are set */
	smsConfigured: boolean;
};

/**
 * The admin routes as a factory: each call builds a fresh router whose
 * deps, config, and login-lockout state are closure-scoped. Config is
 * read from the environment once, in index.ts, and passed in — nothing
 * here reads process.env, at import time or otherwise.
 */
export function createAdminRouter(deps: {
	checker: Checker;
	status: CurrentStatusModule;
	subscribers: SubscribersModule;
	notifications: NotificationsModule;
	config: AdminRouterConfig;
}): express.Router {
	const { checker, status, subscribers, notifications, config } = deps;
	const router = express.Router();

	async function findAdminUser(): Promise<{ admin: Subscriber } | { status: number; error: string }> {
		const adminEmail = config.adminEmail;
		if (!adminEmail) {
			return { status: 500, error: 'SMTP_ADMIN_EMAIL is not configured' };
		}

		const admin = subscribers.findByEmail(adminEmail);
		if (!admin) {
			return { status: 500, error: 'SMTP_ADMIN_EMAIL was not found in the user database' };
		}

		return { admin };
	}

	/**
	 * ===== AUTH =====
	 */
	function createToken() {
		return jwt.sign({ role: 'admin' }, config.adminSecret, {
			expiresIn: '7d'
		});
	}

	function verifyToken(token: string) {
		try {
			return jwt.verify(token, config.adminSecret);
		} catch {
			return null;
		}
	}

	function adminAuthMiddleware(req: express.Request, res: express.Response, next: express.NextFunction) {
		const token = req.headers.authorization?.replace('Bearer ', '');

		if (!token || !verifyToken(token)) {
			return res.status(401).json({ error: 'Unauthorized' });
		}

		next();
	}

	const MAX_LOGIN_ATTEMPTS = 5;
	const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;

	let failedLoginAttempts = 0;
	let loginLockedUntil: number | null = null;

	function recordFailedLogin(ip: string) {
		failedLoginAttempts += 1;
		if (failedLoginAttempts >= MAX_LOGIN_ATTEMPTS) {
			loginLockedUntil = Date.now() + LOGIN_LOCKOUT_MS;
			logError(`Admin login locked out from ${ip} after ${MAX_LOGIN_ATTEMPTS} failures`);
		}
	}

	/**
	 * ===== LOGIN =====
	 */
	router.post('/login', (req, res) => {
		const { password } = req.body;
		const ip = req.ip ?? 'unknown';

		if (loginLockedUntil !== null) {
			if (Date.now() >= loginLockedUntil) {
				// the lock expired — the next failure starts a fresh count
				loginLockedUntil = null;
				failedLoginAttempts = 0;
			} else {
				res.set('Retry-After', String(Math.ceil((loginLockedUntil - Date.now()) / 1000)));
				return res.status(429).json({ error: 'Too many login attempts, try again later' });
			}
		}

		if (password !== config.adminPassword) {
			logError(`Admin login failed from ${ip}`);
			recordFailedLogin(ip);
			return res.status(401).json({ error: 'Invalid password' });
		}

		failedLoginAttempts = 0;
		loginLockedUntil = null;
		logInfo(`Admin login succeeded from ${ip}`);
		const token = createToken();
		res.json({ token });
	});

	/**
	 * ===== PROTECTED ROUTES =====
	 */
	router.use(adminAuthMiddleware);

	/**
	 * ===== STATUS =====
	 */
	router.get('/status', async (_req, res) => {
		logInfo('Admin status requested');
		const current = status.current();

		res.json({
			override: current.override,
			current
		});
	});

	/**
	 * ===== LOGS =====
	 * Live tail of app events (status checks, notifications, signups,
	 * admin actions). The admin page polls this every 2 seconds with the
	 * id of the last entry it has; entries are the in-memory ring buffer
	 * from logger.ts, so this only covers the current process lifetime.
	 */
	router.get('/logs', (req, res) => {
		const since = Number(req.query.since) || 0;
		res.json({ entries: getLogEntries(since), latestId: getLatestLogId() });
	});

	router.get('/users', async (_req, res) => {
		res.json(subscribers.emails());
	});

	router.post('/test-email', async (req, res) => {
		const status = req.body?.status;
		if (status !== 'open' && status !== 'closed') {
			return res.status(400).json({ error: 'Status must be open or closed' });
		}

		try {
			const result = await findAdminUser();
			if (!('admin' in result)) {
				logError(`Cannot send admin test email: ${result.error}`);
				return res.status(result.status).json({ error: result.error });
			}

			const info = await notifications.sendStatusEmail(status === 'open' ? 'Open' : 'Closed', result.admin);
			logInfo(`Admin test email sent: ${info.messageId}`);
			res.json({ ok: true });
		} catch (error) {
			logError('Failed to send admin test email', error);
			res.status(500).json({ error: 'Failed to send test email' });
		}
	});

	router.post('/test-sms', async (_req, res) => {
		if (!config.smsConfigured) {
			logError('Cannot send admin test SMS: Twilio configuration is incomplete');
			return res.status(500).json({ error: 'Twilio SMS configuration is incomplete' });
		}

		try {
			const result = await findAdminUser();
			if (!('admin' in result)) {
				logError(`Cannot send admin test SMS: ${result.error}`);
				return res.status(result.status).json({ error: result.error });
			}

			if (!result.admin.phone) {
				logError('Cannot send admin test SMS: the admin account has no phone number');
				return res.status(400).json({ error: 'The admin account has no phone number for SMS testing' });
			}
			if (!/^\d{10}$/.test(result.admin.phone)) {
				logError('Cannot send admin test SMS: the admin account has an invalid phone number');
				return res.status(500).json({ error: 'The admin account has an invalid phone number' });
			}

			const message = await notifications.sendSms(
				result.admin.phone,
				`Bidwell Trail Checker test SMS. SMS sending is working.\n\nView trail status & map: ${config.appUrl}`
			);
			logInfo(`Admin test SMS sent: ${message.sid}`);
			res.json({ ok: true });
		} catch (error) {
			logError('Failed to send admin test SMS', error);
			res.status(500).json({ error: 'Failed to send test SMS' });
		}
	});

	/**
	 * ===== SET OVERRIDE =====
	 */
	router.post('/override', async (req, res) => {
		const { value } = req.body as { value: OverrideValue };
		logInfo(`Admin override set to ${JSON.stringify(req.body)}`);

		if (!['open', 'closed', 'auto'].includes(value)) {
			return res.status(400).json({ error: 'Invalid value' });
		}

		if (value === 'auto') {
			await status.clearOverride();
			// check the City page right away instead of leaving the forced
			// status up until the next scheduled check
			await checker.fetchStatus();
		} else {
			// asserting open/closed records, publishes, and notifies subscribers
			await status.assertOverride(value);
		}

		res.json({ ok: true, current: status.current() });
	});

	/**
	 * ===== OPTIONAL: REFRESH =====
	 */
	router.post('/refresh', async (_req, res) => {
		const { override } = status.current();
		if (override !== 'auto') {
			return res
				.status(409)
				.json({ ok: false, error: `Override is set to ${override}; refresh does nothing until it is back on Auto` });
		}
		await checker.fetchStatus();
		res.json({ ok: true, current: status.current() });
	});

	return router;
}
