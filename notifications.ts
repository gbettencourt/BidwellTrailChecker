import nodemailer from 'nodemailer';
import twilio from 'twilio';
import type { CurrentStatusModule } from './current-status.js';
import { statusChangeEmail, welcomeEmail } from './email-templates.js';
import { logError, logInfo } from './logger.js';
import type { TrailStatus } from './shared-types.js';
import type { Subscriber, SubscribersModule } from './subscribers.js';
import { oneClickUnsubscribeUrl } from './unsubscribe.js';

/**
 * The one owner of delivery: every email and SMS the site sends goes
 * through here — status-change alerts, welcome emails, admin
 * notifications, trail reports. Checking (fetching the City page) stays
 * in Checker; who receives alerts stays in the subscribers module.
 *
 * Two error contracts, deliberately:
 * - Fire-and-forget sends (alerts, welcome, admin notifications) never
 *   reject; failures are logged. Callers don't await an outcome.
 * - Caller-answered sends (trail report, the admin test email/SMS)
 *   reject, so the route can tell the person it failed.
 */

// lets Gmail and Yahoo show their own unsubscribe button, which unsubscribes in one click (RFC 8058)
const unsubscribeHeaders = (user: Subscriber) => ({
	'List-Unsubscribe': `<${oneClickUnsubscribeUrl(user)}>`,
	'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
});

// subscribers alerted at once during a status change; matches the
// pooled transporter's maxConnections. Sized to the SES account send
// rate (14/sec): at ~300ms per send, 3 in flight is ~10/sec worst
// case, safely under the limit — a throttled send would otherwise log
// as a failed alert for that subscriber.
export const SEND_CONCURRENCY = 3;

export type TrailReport = {
	type: 'status' | 'issue';
	location: string;
	details?: string;
	observedStatus?: 'open' | 'closed';
	observedAt?: string;
	email?: string;
};

type Mail = {
	from?: string;
	replyTo?: string;
	to: string | undefined;
	subject: string;
	text: string;
	html?: string;
	headers?: Record<string, string>;
};

export type MailTransport = {
	sendMail: (mail: Mail) => Promise<{ messageId: string }>;
};

export type NotificationsOptions = {
	subscribers: SubscribersModule;
	status: CurrentStatusModule;
	/** test seam; defaults to nodemailer (SES via SMTP_HOST, else Gmail) */
	createTransport?: (pool: boolean) => MailTransport;
	/** test seam; defaults to Twilio */
	sendSmsMessage?: (phone: string, body: string) => Promise<{ sid: string }>;
};

export class NotificationsModule {
	private readonly subscribers: SubscribersModule;
	private readonly status: CurrentStatusModule;
	private readonly createTransport: (pool: boolean) => MailTransport;
	private readonly sendSmsMessage: (phone: string, body: string) => Promise<{ sid: string }>;

	// one client/transporter per mode, created on first use and reused —
	// a fresh Twilio client per SMS was one client per user per run, and a
	// fresh transporter per email was a new SMTP setup each time
	private smsClient?: ReturnType<typeof twilio>;
	private pooledTransporter?: MailTransport;
	private transporter?: MailTransport;

	constructor(options: NotificationsOptions) {
		this.subscribers = options.subscribers;
		this.status = options.status;
		this.createTransport = options.createTransport ?? ((pool) => this.createSmtpTransport(pool));
		this.sendSmsMessage =
			options.sendSmsMessage ??
			(async (phone, body) => {
				this.smsClient ??= twilio(process.env.SMS_SID, process.env.SMS_TOKEN);
				return this.smsClient.messages.create({ body, from: `+1${process.env.SMS_FROM}`, to: `+1${phone}` });
			});
	}

	/**
	 * Alert every subscriber that the trail status changed. Recipients are
	 * a snapshot at send start; unsubscribing mid-send may still receive
	 * this one alert. Never rejects: per-subscriber failures are logged,
	 * and a summary line reports the counts.
	 */
	async notifyStatusChange(trailStatus: TrailStatus) {
		const users = this.subscribers.list();
		logInfo(`sending notifications to ${users.length} subscribers`);

		const smsText = `Bidwell Trail Status Update. Trail status changed to: ${trailStatus}\n\nView trail status & map: ${process.env.APP_URL}`;
		const counts = { emailSent: 0, emailFailed: 0, smsSent: 0, smsFailed: 0 };

		try {
			const transporter = this.getTransporter(true);

			// bounded worker pool: SEND_CONCURRENCY subscribers in flight,
			// email-then-SMS sequential per subscriber (Twilio rate-limits
			// SMS anyway). One completion line per subscriber keeps the
			// log readable when sends interleave.
			let next = 0;
			const worker = async () => {
				while (next < users.length) {
					const user = users[next++];
					const outcome: string[] = [];

					if (user.skipMail) {
						outcome.push('email skipped (skipMail)');
					} else {
						try {
							const info = await this.sendStatusEmail(trailStatus, user, transporter);
							outcome.push(`email sent (${info.messageId})`);
							counts.emailSent++;
						} catch (e) {
							logError(e);
							outcome.push('email failed');
							counts.emailFailed++;
						}
					}

					if (user.phone) {
						try {
							const message = await this.sendSms(user.phone, smsText);
							outcome.push(`sms sent (${message.sid})`);
							counts.smsSent++;
						} catch (e) {
							logError(e);
							outcome.push('sms failed');
							counts.smsFailed++;
						}
					}

					logInfo(`notification to ${user.email}: ${outcome.join(', ')}`);
				}
			};
			await Promise.all(Array.from({ length: Math.min(SEND_CONCURRENCY, users.length) }, worker));
		} catch (e) {
			logError('error sending emails', e);
		}

		logInfo(
			`notifications done: ${counts.emailSent} emails sent, ${counts.emailFailed} failed; ${counts.smsSent} SMS sent, ${counts.smsFailed} failed`
		);
	}

	/** Welcome email after signup. Fire-and-forget. */
	sendWelcome(user: Subscriber) {
		return this.sendMail({
			to: user.email,
			...welcomeEmail(this.status.current().status, user),
			headers: unsubscribeHeaders(user)
		});
	}

	/** Tell the admin someone signed up or updated their phone. Fire-and-forget. */
	notifyAdminSignup(user: Subscriber, created: boolean) {
		return this.sendAdminEmail(
			created ? 'New user registered' : 'User updated',
			`user details: email=${user.email}, phone=${user.phone}`
		);
	}

	/** Tell the admin someone unsubscribed. Fire-and-forget. */
	notifyAdminUnsubscribe(email: string) {
		return this.sendAdminEmail('User unsubscribed', `user: ${email}`);
	}

	/** Email the admin about site health (check failures, unreadable data files). Fire-and-forget. */
	sendAdminEmail(subject: string, text: string) {
		return this.sendMail({ to: process.env.SMTP_ADMIN_EMAIL, subject, text });
	}

	/** Forward a visitor's trail report to the admin. Rejects so the route can report failure. */
	async sendTrailReport(report: TrailReport) {
		const typeLabel = report.type === 'status' ? 'Trail status discrepancy' : 'Trail issue';
		const observedStatus = report.observedStatus ? `\nReported trail status: ${report.observedStatus}` : '';
		const observedAt = report.observedAt ? `\nObserved at: ${report.observedAt}` : '';
		const details = report.details ? `\n\nDetails:\n${report.details}` : '';
		const contact = report.email ? `\nContact email: ${report.email}` : '\nContact email: not provided';
		return this.getTransporter().sendMail({
			from: process.env.SMTP_FROM_EMAIL,
			to: process.env.SMTP_ADMIN_EMAIL,
			replyTo: report.email,
			subject: `Trail Checker: ${typeLabel}`,
			text: `${typeLabel}\n\nLocation: ${report.location}${observedStatus}${observedAt}${details}${contact}\n\nCurrent status: ${this.status.current().status}`
		});
	}

	/** One status-change email. Rejects; the admin test button reports failure. */
	async sendStatusEmail(trailStatus: TrailStatus, user: Subscriber, transporter = this.getTransporter(true)) {
		return transporter.sendMail({
			from: process.env.SMTP_FROM_EMAIL,
			replyTo: process.env.SMTP_ADMIN_EMAIL,
			to: user.email,
			...statusChangeEmail(trailStatus, user),
			headers: unsubscribeHeaders(user)
		});
	}

	/** One SMS. Rejects; the admin test button reports failure. */
	async sendSms(phone: string, body: string) {
		return this.sendSmsMessage(phone, body);
	}

	// never rejects, so callers can fire and forget without an unhandled rejection crashing the process
	private async sendMail(mail: Mail) {
		if (!mail.to) {
			logError(`cannot send email "${mail.subject}": no recipient address configured`);
			return;
		}
		try {
			const info = await this.getTransporter().sendMail({ from: process.env.SMTP_FROM_EMAIL, ...mail });
			logInfo(`Message sent: ${info.messageId} to ${mail.to} ("${mail.subject}")`);
		} catch (e) {
			logError(`error sending email "${mail.subject}" to ${mail.to}`, e);
		}
	}

	// pooled for bulk sends, plain for singles; created on first use and reused
	private getTransporter(pool = false) {
		if (pool) {
			this.pooledTransporter ??= this.createTransport(true);
			return this.pooledTransporter;
		}
		this.transporter ??= this.createTransport(false);
		return this.transporter;
	}

	// SMTP server from SMTP_HOST/SMTP_PORT (e.g. Amazon SES), or Gmail when SMTP_HOST isn't set
	private createSmtpTransport(pool: boolean): MailTransport {
		const auth = {
			user: process.env.SMTP_USER,
			pass: process.env.SMTP_PWD
		};
		if (!process.env.SMTP_HOST) {
			return nodemailer.createTransport({ service: 'Gmail', pool, maxConnections: SEND_CONCURRENCY, auth });
		}

		const port = Number(process.env.SMTP_PORT) || 587;
		return nodemailer.createTransport({
			host: process.env.SMTP_HOST,
			port,
			// 465 is TLS from the start; 587 upgrades with STARTTLS
			secure: port === 465,
			pool,
			maxConnections: SEND_CONCURRENCY,
			auth
		});
	}
}
