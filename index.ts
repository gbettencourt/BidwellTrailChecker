// loads .env first — admin-router reads ADMIN_PASSWORD/ADMIN_SECRET at
// module level, so the config has to run during import evaluation
import './env.js';
import express from 'express';
import type { Request, Response } from 'express';
import winston from 'winston';
import expressWinston from 'express-winston';
import { body, check, validationResult } from 'express-validator';
import { join, dirname } from 'path';
import { readFile } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import Checker from './checker.js';
import { InvalidPhoneError, SubscribersModule } from './subscribers.js';
import { fileURLToPath } from 'url';
import adminRouter from './admin-router.js';
import { logError, logInfo, logWarn } from './logger.js';
import { CurrentStatusModule } from './current-status.js';
import { NotificationsModule } from './notifications.js';
import { getReopeningEstimate } from './reopening.js';
import { renderPage } from './seo.js';
import { renderApp, renderPageContent, renderPageMetadata } from './ssr-renderer.js';
import { verifyUnsubscribeToken } from './unsubscribe.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const seoSiteUrl = process.env.APP_URL || 'https://www.chicomtb.com';

// Each concern has one owner: current status (current-status.ts),
// subscribers (subscribers.ts), delivery (notifications.ts); Checker
// only checks. The closures break the construction circle: the status
// module notifies through the notifications module, which is built
// after it.
const status = new CurrentStatusModule({
	notify: (trailStatus) => notifications.notifyStatusChange(trailStatus),
	onHistoryError: (error) => {
		void notifications.sendAdminEmail(
			'Trail Checker: status history unreadable',
			`history.json could not be read at startup, so the site is running without recorded history and history writes are refused until it is fixed. The file was left untouched.\n\nError: ${error}`
		);
	}
});
const subscribers = new SubscribersModule({
	onError: (error) => {
		void notifications.sendAdminEmail(
			'Trail Checker: subscriber list unreadable',
			`db.json could not be read at startup, so the site is running with no subscribers and subscriber writes are refused until it is fixed. The file was left untouched.\n\nError: ${error}`
		);
	}
});
const notifications = new NotificationsModule({ subscribers, status });
const checker = new Checker(status, notifications, false);
// load history + override and subscribers before serving or checking, so
// the first page view and the first check start from the real state
await status.init();
await subscribers.init();
checker.startScheduler();
checker.fetchStatus();

const app = express();

app.set('trust proxy', 'loopback');
app.use(express.json());

app.use(
	expressWinston.logger({
		transports: [new winston.transports.Console()],
		format: winston.format.combine(winston.format.timestamp({ format: 'MM-DD-YYYY HH:mm:ss' }), winston.format.json()),
		// Log only the fields you need, not all headers
		requestWhitelist: ['url', 'method', 'headers.user-agent', 'headers.referer'],
		responseWhitelist: ['statusCode'],
		headerBlacklist: ['cookie', 'authorization'],
		msg: 'HTTP {{req.method}} {{req.url}} {{res.statusCode}} {{res.responseTime}}ms',
		dynamicMeta: (req) => ({
			ip: req.headers['x-forwarded-for'] || req.ip, // behind Caddy, also set app.set('trust proxy', true)
			userAgent: req.headers['user-agent']
		})
	})
);

// the client shell never changes while the server runs; read it once and
// reuse it instead of reading the same file on every page request
let shellHtml: string | null = null;
async function getShellHtml(): Promise<string> {
	if (shellHtml === null) {
		shellHtml = await readFile(join(__dirname, 'client/build/index.html'), 'utf-8');
	}
	return shellHtml;
}

// the server-seeded data for the two full-SSR routes; only the homepage
// also names the address alerts come from
async function buildInitialData(includeEmail: boolean) {
	return {
		currentStatus: status.current(),
		captchaCode: randomInt(1000, 9999),
		renderedAt: Date.now(),
		siteUrl: seoSiteUrl,
		...(includeEmail ? { notificationFromEmail: process.env.SMTP_FROM_EMAIL || undefined } : {})
	};
}

// the two full-SSR routes render the whole React app on the server;
// everything else serves the shell and lets the client hydrate
function serveApp(path: string, includeEmail: boolean) {
	return async (_req: Request, res: Response) => {
		const initialData = await buildInitialData(includeEmail);
		const renderedApp = await renderApp(path, initialData);
		res.type('html').send(renderPage(await getShellHtml(), { ...renderedApp, initialData }));
	};
}

app.get('/', serveApp('/', true));
// same server-seeded status as the homepage, so the map banner is in
// the first HTML instead of appearing only after a client fetch
app.get('/map', serveApp('/map', false));

// these pages render only a heading + description on the server — both
// come from the PageMetadata routes record — and the React app hydrates
// the interactive content
const shellRoutes = ['/history', '/report', '/about'];

for (const path of shellRoutes) {
	app.get(path, async (_req, res) => {
		res.type('html').send(
			renderPage(await getShellHtml(), {
				metadata: await renderPageMetadata(path, 'Unknown', undefined, seoSiteUrl),
				markup: await renderPageContent(path)
			})
		);
	});
}

// Serve the static files from the React app
app.use(express.static(join(__dirname, '/client/build')));

app.get('/api/trailstatus', (req, res) => {
	const current = status.current();
	res.json({
		trailStatus: current.status,
		lastCheck: current.lastCheck,
		since: current.since,
		source: current.source,
		override: current.override
	});
});

app.get('/api/statushistory', async (req, res) => {
	res.json(status.history());
});

app.get('/api/reopening', async (_req, res) => {
	res.json(await getReopeningEstimate(status.current()));
});

app.post(
	'/api/trail-report',
	[
		check('type').isIn(['status', 'issue']),
		check('location').trim().isLength({ min: 2, max: 120 }),
		check('details').if(body('type').equals('issue')).trim().isLength({ min: 5, max: 2000 }),
		check('observedStatus').if(body('type').equals('status')).isIn(['open', 'closed']),
		check('observedAt').optional({ checkFalsy: true }).isISO8601(),
		check('email').optional({ checkFalsy: true }).isEmail().normalizeEmail()
	],
	async (req: Request, res: Response) => {
		const errors = validationResult(req);
		if (!errors.isEmpty()) {
			return res.status(400).json({ success: false, error: 'Please check the report details and try again.' });
		}

		if (!process.env.SMTP_ADMIN_EMAIL) {
			logError('Cannot send trail report: SMTP_ADMIN_EMAIL is not configured');
			return res.status(500).json({ success: false, error: 'Trail reports are temporarily unavailable.' });
		}

		try {
			await notifications.sendTrailReport({
				type: req.body.type,
				location: req.body.location.trim(),
				details: req.body.type === 'issue' ? req.body.details.trim() : undefined,
				observedStatus: req.body.type === 'status' ? req.body.observedStatus : undefined,
				observedAt: req.body.observedAt || undefined,
				email: req.body.email || undefined
			});
			logInfo(`Trail report received: ${req.body.type} at ${req.body.location.trim()}`);
			return res.json({ success: true });
		} catch (error) {
			logError('Failed to send trail report', error);
			return res.status(500).json({ success: false, error: 'Unable to send your report right now. Please try again later.' });
		}
	}
);

app.post(
	'/api/registeremail',
	[
		check('email').isEmail(),
		check('phone')
			.if(body('phone').exists({ checkFalsy: true }))
			.isMobilePhone('en-US')
	],
	async (req: Request, res: Response) => {
		const errors = validationResult(req);
		if (!errors.isEmpty()) {
			return res.status(400).json({
				success: false,
				error: 'invalid email/phone'
			});
		}
		const email = req.body.email;
		const phone = req.body.phone;
		logInfo('register new email=' + email);
		logInfo('register new phone=' + phone);

		try {
			const { subscriber, created } = await subscribers.register(email, phone);
			logInfo(
				created ? `registered new subscriber, email=${subscriber.email}` : `updating existing subscriber, email=${subscriber.email}`
			);

			//send confirmation emails (errors are logged inside the checker)
			notifications.notifyAdminSignup(subscriber, created);
			notifications.sendWelcome(subscriber);

			res.send({
				success: true
			});
		} catch (error) {
			if (error instanceof InvalidPhoneError) {
				return res.status(400).json({ success: false, error: 'invalid email/phone' });
			}
			logError('Failed to register subscriber', error);
			return res.status(500).json({ success: false, error: 'Signups are temporarily unavailable.' });
		}
	}
);

app.post('/api/rmemail', [check('email').isEmail()], async (req: Request, res: Response) => {
	logInfo(req.body);

	const errors = validationResult(req);
	if (!errors.isEmpty()) {
		return res.status(400).json({
			success: false,
			error: 'invalid email'
		});
	}
	const email = req.body.email;
	logInfo('removing email=' + email);
	try {
		await subscribers.removeByEmail(email);
	} catch (error) {
		logError('Failed to remove subscriber', error);
		return res.status(500).json({ success: false, error: 'Unsubscribe is temporarily unavailable.' });
	}
	notifications.notifyAdminUnsubscribe(email);
	res.send({
		success: true
	});
});

// unsubscribe from a signed link in an email (u = user id, t = token); unknown or already-removed users succeed quietly
async function unsubscribeFromLink(id: unknown, token: unknown) {
	const user = subscribers.findById(Number(id));
	if (!user) return true;
	if (!verifyUnsubscribeToken(user, String(token))) {
		logWarn(`Invalid unsubscribe link for user id=${id}`);
		return false;
	}

	logInfo(`unsubscribing via email link, email=${user.email}`);
	await subscribers.removeById(user.id);
	notifications.notifyAdminUnsubscribe(user.email);
	return true;
}

app.post('/api/unsubscribe', async (req, res) => {
	const ok = await unsubscribeFromLink(req.body.u, req.body.t);
	res.status(ok ? 200 : 400).send({ success: ok, error: ok ? undefined : 'This unsubscribe link is invalid or has expired' });
});

// one-click unsubscribe from the mail client's own button (List-Unsubscribe-Post, RFC 8058)
app.post('/api/unsubscribe/oneclick', express.urlencoded({ extended: false }), async (req, res) => {
	const ok = await unsubscribeFromLink(req.query.u, req.query.t);
	res.sendStatus(ok ? 200 : 400);
});

app.use('/api/admin', adminRouter(checker, status, subscribers, notifications));

// Handles any requests that don't match the ones above
app.get(/.*/, (req, res) => {
	res.sendFile(join(__dirname + '/client/build/index.html'));
});

// Unexpected errors in any route land in the admin tail, not just stderr.
// API routes get a JSON 500; page routes fall through to Express's default
// error page after logging.
app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
	logError('Unhandled error', err);
	if (req.path.startsWith('/api/')) {
		res.status(500).json({ error: 'Internal server error' });
		return;
	}
	next(err);
});

if (!process.env.APP_URL) {
	logWarn('APP_URL is not set, so links in emails (including unsubscribe links) will be broken');
}

//start server
const port = process.env.PORT || 5000;
app.listen(port);

logInfo('App is listening on port ' + port);
