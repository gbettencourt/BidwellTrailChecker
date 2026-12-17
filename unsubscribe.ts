import crypto from 'crypto';
import type { Subscriber } from './subscribers.js';

/**
 * Signed unsubscribe links. The token is an HMAC of the user's id and email, so links can't be guessed or forged,
 * and a link stops working for a different subscriber.
 * Uses ADMIN_SECRET, so changing that secret invalidates links in emails already sent.
 */
export function unsubscribeToken(user: Pick<Subscriber, 'id' | 'email'>) {
	const secret = process.env.ADMIN_SECRET;
	if (!secret) {
		throw new Error('ADMIN_SECRET is not configured');
	}
	return crypto.createHmac('sha256', secret).update(`unsubscribe:${user.id}:${user.email.toLowerCase()}`).digest('base64url');
}

export function verifyUnsubscribeToken(user: Pick<Subscriber, 'id' | 'email'>, token: string | undefined) {
	const expected = Buffer.from(unsubscribeToken(user));
	const actual = Buffer.from(String(token ?? ''));
	return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

const query = (user: Pick<Subscriber, 'id' | 'email'>) => `u=${user.id}&t=${unsubscribeToken(user)}`;

// page where the user confirms, linked from the email body
export const unsubscribePageUrl = (user: Pick<Subscriber, 'id' | 'email'>) => `${process.env.APP_URL}/unsubscribe?${query(user)}`;

// RFC 8058 one-click endpoint for the List-Unsubscribe header (Gmail's and Yahoo's built-in unsubscribe button)
export const oneClickUnsubscribeUrl = (user: Pick<Subscriber, 'id' | 'email'>) =>
	`${process.env.APP_URL}/api/unsubscribe/oneclick?${query(user)}`;
