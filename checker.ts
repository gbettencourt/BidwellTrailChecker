import schedule from 'node-schedule';
import './env.js';
import type { CurrentStatusModule } from './current-status.js';
import type { NotificationsModule } from './notifications.js';
import { parseTrailStatus } from './status-parser.js';
import { logError, logInfo } from './logger.js';

/**
 * Checking: read the City trail page on a schedule, parse it, and hand
 * successful observations to the current-status module, which owns
 * recording, publishing, and notifying. Delivery lives in the
 * notifications module; this class only sends its own check-health
 * emails through it.
 */

type Config = {
	checking: boolean;
	checkFailing: boolean;
};

export default class Checker {
	config: Config;
	constructor(
		private status: CurrentStatusModule,
		private notifications: NotificationsModule,
		runScheduler = true
	) {
		this.config = {
			checking: false,
			checkFailing: false
		};
		if (runScheduler) this.startScheduler();
	}

	startScheduler() {
		//check every 15 minutes
		schedule.scheduleJob('*/15 * * * *', () => {
			this.fetchStatus();
		});
	}

	public async fetchStatus() {
		logInfo('fetching status HTML page');

		if (this.config.checking || this.status.current().override !== 'auto') {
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
			// recording, publishing, and notifying (in that order) belong
			// to the current-status module; observe() also discards this
			// result if an override was set while the fetch was in flight
			await this.status.observe(trailStatus);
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
		void this.notifications.sendAdminEmail(
			'Trail Checker: status check failing',
			`The trail status check failed and the last known status (${this.status.current().status}) is being kept.\n\nReason: ${reason}\n\nStatus page: ${process.env.TRAIL_STATUS_URL}\n\nYou'll get one more email when checks recover.`
		);
	}

	checkRecovered() {
		if (!this.config.checkFailing) return;

		this.config.checkFailing = false;
		logInfo('status check recovered');
		void this.notifications.sendAdminEmail('Trail Checker: status check recovered', 'The trail status check is working again.');
	}
}
