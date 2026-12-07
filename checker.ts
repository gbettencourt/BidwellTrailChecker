import nodemailer from 'nodemailer';
import schedule from 'node-schedule';
import DbUtil, { User } from './db.js';
import './env.js';
import twilio from 'twilio';
import { readOverride } from './override-util.js';
import { recordStatus } from './history.js';
import type { TrailStatus } from './shared-types.js';
import { parseTrailStatus } from './status-parser.js';
import { statusChangeEmail, welcomeEmail } from './email-templates.js';
import { oneClickUnsubscribeUrl } from './unsubscribe.js';
import { logError, logInfo } from './logger.js';

// lets Gmail and Yahoo show their own unsubscribe button, which unsubscribes in one click (RFC 8058)
const unsubscribeHeaders = (user: User) => ({
	'List-Unsubscribe': `<${oneClickUnsubscribeUrl(user)}>`,
	'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
});

type Config = {
	lastCheck: Date;
	lastStatus: string;
	checking: boolean;
	checkFailing: boolean;
};

export type TrailReport = {
	type: 'status' | 'issue';
	location: string;
	details?: string;
	observedStatus?: 'open' | 'closed';
	observedAt?: string;
	email?: string;
};

export default class Checker {
	config: Config;
	// one client/transporter per Checker, created on first use and reused —
	// a fresh Twilio client per SMS was one client per user per run, and a
	// fresh transporter per email was a new SMTP setup each time
	private smsClient?: ReturnType<typeof twilio>;
	private pooledTransporter?: ReturnType<typeof nodemailer.createTransport>;
	private transporter?: ReturnType<typeof nodemailer.createTransport>;
	constructor(runScheduler = true) {
		this.config = {
			lastCheck: new Date(),
			lastStatus: 'NULL',
			checking: false,
			checkFailing: false
		};
		if (runScheduler) {
			//check every 15 minutes
			schedule.scheduleJob('*/15 * * * *', () => {
				this.fetchStatus();
			});
		}
	}

	public async fetchStatus() {
		logInfo('fetching status HTML page');

		if (this.config.checking || readOverride() !== 'auto') {
			logInfo('checking in process or override active, skipping');
			return;
		}

		this.config.checking = true;
		try {
			const statusUrl = process.env.TRAIL_STATUS_URL;
			if (!statusUrl) {
				this.reportCheckFailure('TRAIL_STATUS_URL is not configured');
				return;
			}
			const response = await fetch(statusUrl);
			if (!response.ok) {
				this.reportCheckFailure(`status page returned HTTP ${response.status}`);
				return;
			}
			const body = await response.text();

			logInfo('fetch complete, parsing...');

			const result = parseTrailStatus(body);
			if ('error' in result) {
				// keep the last known status rather than guessing
				this.reportCheckFailure(result.error);
				return;
			}

			const trailStatus = result.status;
			logInfo(`processing complete, trail status: ${trailStatus}`);
			this.checkRecovered();

			await recordStatus(trailStatus, 'auto').catch((e) => logError('error recording status history', e));

			// publish the new status before notifying, so anyone clicking
			// through from an alert sees the status the alert describes
			const previousStatus = this.config.lastStatus;
			this.config.lastStatus = trailStatus;
			this.config.lastCheck = new Date();

			if (trailStatus != previousStatus && previousStatus != 'NULL') {
				await this.sendNotifications(trailStatus);
			}
		} catch (e) {
			this.reportCheckFailure(`error checking status: ${e}`);
		} finally {
			this.config.checking = false;
		}
	}

	// email the admin once when checks start failing, not on every 15 minute retry
	reportCheckFailure(reason: string) {
		logError(`status check failed: ${reason}`);
		if (this.config.checkFailing) return;

		this.config.checkFailing = true;
		this.sendMail({
			to: process.env.SMTP_ADMIN_EMAIL,
			subject: 'Trail Checker: status check failing',
			text: `The trail status check failed and the last known status (${this.config.lastStatus}) is being kept.\n\nReason: ${reason}\n\nStatus page: ${process.env.TRAIL_STATUS_URL}\n\nYou'll get one more email when checks recover.`
		});
	}

	checkRecovered() {
		if (!this.config.checkFailing) return;

		this.config.checkFailing = false;
		logInfo('status check recovered');
		this.sendMail({
			to: process.env.SMTP_ADMIN_EMAIL,
			subject: 'Trail Checker: status check recovered',
			text: 'The trail status check is working again.'
		});
	}

	public manualOverride(value: 'open' | 'closed') {
		this.config.lastStatus = value === 'open' ? 'Open' : 'Closed';
		this.config.lastCheck = new Date();
		recordStatus(this.config.lastStatus as TrailStatus, 'manual').catch((e) => logError('error recording status history', e));
		this.sendNotifications(this.config.lastStatus);
	}

	async sendNotifications(trailStatus: string) {
		const dbUtil = new DbUtil();
		const users = await dbUtil.fetchUsers();

		logInfo('sending notifications');

		const smsText = `Bidwell Trail Status Update. Trail status changed to: ${trailStatus}\n\nView trail status & map: ${process.env.APP_URL}`;

		try {
			const transporter = this.getTransporter(true);

			for (const user of users) {
				logInfo(`sending notification to: ${user.email}`);

				if (user.skipMail) {
					logInfo('skipMail=true');
				} else {
					try {
						const info = await this.sendStatusEmail(trailStatus, user, transporter);
						logInfo(`Message sent: ${info.messageId}`);
					} catch (e) {
						logError(e);
					}
				}

				if (user.phone) {
					logInfo(`${user.email} has phone ${user.phone}, sending sms`);

					try {
						const message = await this.sendSms(user.phone, smsText);
						logInfo(message.sid);
					} catch (e) {
						logError(e);
					}
				}

				// rate limit
				// await this.pause();
			}
		} catch (e) {
			logError('error sending emails', e);
		}
	}

	async sendSms(phone: string, body: string) {
		this.smsClient ??= twilio(process.env.SMS_SID, process.env.SMS_TOKEN);
		return this.smsClient.messages.create({
			body,
			from: `+1${process.env.SMS_FROM}`,
			to: `+1${phone}`
		});
	}

	async sendStatusEmail(trailStatus: string, user: User, transporter = this.getTransporter(true)) {
		return transporter.sendMail({
			from: process.env.SMTP_FROM_EMAIL,
			replyTo: process.env.SMTP_ADMIN_EMAIL,
			to: user.email,
			...statusChangeEmail(trailStatus, user),
			headers: unsubscribeHeaders(user)
		});
	}

	currentStatus() {
		return {
			trailStatus: this.config.lastStatus,
			lastCheck: this.config.lastCheck
		};
	}

	// one transporter per mode, created on first use and reused
	getTransporter(pool = false) {
		if (pool) {
			this.pooledTransporter ??= this.createTransporter(true);
			return this.pooledTransporter;
		}
		this.transporter ??= this.createTransporter(false);
		return this.transporter;
	}

	// SMTP server from SMTP_HOST/SMTP_PORT (e.g. Amazon SES), or Gmail when SMTP_HOST isn't set
	private createTransporter(pool: boolean) {
		const auth = {
			user: process.env.SMTP_USER,
			pass: process.env.SMTP_PWD
		};
		if (!process.env.SMTP_HOST) {
			return nodemailer.createTransport({ service: 'Gmail', pool, auth });
		}

		const port = Number(process.env.SMTP_PORT) || 587;
		return nodemailer.createTransport({
			host: process.env.SMTP_HOST,
			port,
			// 465 is TLS from the start; 587 upgrades with STARTTLS
			secure: port === 465,
			pool,
			auth
		});
	}

	sendNewUserNotification(email: string, phone: string, existingUser: User | undefined) {
		return this.sendMail({
			to: process.env.SMTP_ADMIN_EMAIL,
			subject: existingUser ? 'User updated' : 'New user registered',
			text: `user details: email=${email}, phone=${phone}`
		});
	}

	sendUserUnsubNotification(email: string) {
		return this.sendMail({
			to: process.env.SMTP_ADMIN_EMAIL,
			subject: 'User unsubscribed',
			text: `user: ${email}`
		});
	}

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
			text: `${typeLabel}\n\nLocation: ${report.location}${observedStatus}${observedAt}${details}${contact}\n\nCurrent checker status: ${this.config.lastStatus}`
		});
	}

	sendRegEmail(user: User) {
		return this.sendMail({
			to: user.email,
			...welcomeEmail(this.config.lastStatus, user),
			headers: unsubscribeHeaders(user)
		});
	}

	// never rejects, so callers can fire and forget without an unhandled rejection crashing the process
	async sendMail(mail: { to: string | undefined; subject: string; text: string; html?: string; headers?: Record<string, string> }) {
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

	async pause() {
		await new Promise((resolve) => setTimeout(resolve, 2000));
	}
}
