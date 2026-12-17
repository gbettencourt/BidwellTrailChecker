// keep the .js extension: the server imports this type under nodenext
import type { CurrentStatus } from '../../../shared-types.js';

export type AppInitialData = {
	// the whole Current status, as the current-status module asserts it —
	// the client reads it, it does not reconcile pieces of it
	currentStatus: CurrentStatus;
	// only the homepage seed carries these; other routes get status only
	captchaCode?: number;
	renderedAt?: number;
	siteUrl: string;
	// address trail alerts come from (SMTP_FROM_EMAIL), so the signup
	// success message can tell new users what to unblock in spam
	notificationFromEmail?: string;
};
