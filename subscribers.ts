import { Low } from 'lowdb';
import { JSONFile } from 'lowdb/node';
import { logError, logInfo } from './logger.js';

/**
 * The one owner of the subscriber list: who gets trail alerts, keyed by
 * email. It loads db.json once at startup, keeps subscribers in memory,
 * and is the file's only writer, so hand-editing db.json (e.g. setting
 * skipMail) needs a restart to take effect — the same rule as the status
 * history.
 *
 * Email identity is trimmed and lowercased; phone numbers are stored as
 * 10 digits. Mutations are serialized, reads return copies, and IDs are
 * never reused (a nextId counter persists in db.json), so an unsubscribe
 * link can never revive for a later subscriber.
 *
 * Delivery stays outside: callers take a recipients snapshot from list()
 * and send through the checker.
 */

export type Subscriber = {
	id: number;
	email: string;
	phone: string;
	skipMail?: boolean;
};

/** the phone number cannot be normalized to 10 digits */
export class InvalidPhoneError extends Error {}

/** db.json could not be read, so writes are refused to preserve it */
export class SubscribersUnavailableError extends Error {}

export type SubscribersOptions = {
	/** called once at startup when db.json cannot be read; writes are then refused */
	onError?: (error: unknown) => void;
	file?: string;
};

type SubscriberDb = {
	users: Subscriber[];
	nextId?: number;
};

const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** 10 digits, or null when the input cannot be a US number. Empty stays empty (no SMS). */
function normalizePhone(phone: string | undefined | null): string | null {
	if (!phone) return '';
	const digits = phone.replace(/\D/g, '');
	const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
	return ten.length === 10 ? ten : null;
}

export class SubscribersModule {
	private readonly onError?: (error: unknown) => void;
	private readonly db: Low<SubscriberDb>;

	private subscribers: Subscriber[] = [];
	private nextId = 1;
	private writable = true;
	// mutations run one at a time, in the order they were asked for, so
	// simultaneous registrations cannot lose each other
	private queue: Promise<void> = Promise.resolve();

	constructor(options: SubscribersOptions = {}) {
		this.onError = options.onError;
		this.db = new Low<SubscriberDb>(new JSONFile(options.file ?? 'db.json'), { users: [] });
	}

	/** Load subscribers from disk. Call once, before serving. */
	async init(): Promise<void> {
		try {
			await this.db.read();
		} catch (error) {
			// a corrupt db.json is preserved, not overwritten: run with no
			// subscribers and refuse writes until it is fixed
			this.writable = false;
			this.subscribers = [];
			logError('could not read subscribers; refusing subscriber writes', error);
			this.onError?.(error);
			return;
		}

		// normalize what is on disk: lowercase emails, merge case-duplicates
		// (earliest record wins, a later phone/skipMail fills gaps), and
		// normalize phone numbers best-effort. Written back on the next
		// mutation, not at startup.
		const byEmail = new Map<string, Subscriber>();
		for (const record of this.db.data.users ?? []) {
			const email = normalizeEmail(record.email ?? '');
			if (!email) continue;
			const phone = normalizePhone(record.phone) ?? record.phone ?? '';
			const existing = byEmail.get(email);
			if (existing) {
				if (!existing.phone && phone) existing.phone = phone;
				if (record.skipMail) existing.skipMail = true;
			} else {
				byEmail.set(email, { ...record, email, phone });
			}
		}
		this.subscribers = [...byEmail.values()];
		const maxId = this.subscribers.reduce((max, s) => Math.max(max, s.id), 0);
		this.nextId = Math.max(this.db.data.nextId ?? 0, maxId + 1);
		logInfo(`loaded ${this.subscribers.length} subscribers`);
	}

	/**
	 * Sign up, or update an existing subscriber's phone (empty clears SMS).
	 * Returns the subscriber and whether they are new.
	 */
	register(email: string, phone?: string): Promise<{ subscriber: Subscriber; created: boolean }> {
		return this.enqueue(async () => {
			const normalizedPhone = normalizePhone(phone);
			if (normalizedPhone === null) throw new InvalidPhoneError(`invalid phone number: ${phone}`);
			this.assertWritable();

			const identity = normalizeEmail(email);
			const existing = this.subscribers.find((s) => s.email === identity);
			if (existing) {
				const previousPhone = existing.phone;
				existing.phone = normalizedPhone;
				try {
					await this.persist();
				} catch (error) {
					existing.phone = previousPhone;
					throw error;
				}
				return { subscriber: { ...existing }, created: false };
			}

			const subscriber: Subscriber = { id: this.nextId, email: identity, phone: normalizedPhone };
			this.subscribers.push(subscriber);
			this.nextId++;
			try {
				await this.persist();
			} catch (error) {
				this.subscribers.pop();
				this.nextId--;
				throw error;
			}
			return { subscriber: { ...subscriber }, created: true };
		});
	}

	/** Remove by email; true when someone was actually removed. */
	removeByEmail(email: string): Promise<boolean> {
		return this.enqueue(async () => {
			this.assertWritable();
			const identity = normalizeEmail(email);
			const index = this.subscribers.findIndex((s) => s.email === identity);
			if (index === -1) return false;
			const [removed] = this.subscribers.splice(index, 1);
			try {
				await this.persist();
			} catch (error) {
				this.subscribers.splice(index, 0, removed);
				throw error;
			}
			return true;
		});
	}

	/** Remove by id (unsubscribe links); true when someone was actually removed. */
	removeById(id: number): Promise<boolean> {
		return this.enqueue(async () => {
			this.assertWritable();
			const index = this.subscribers.findIndex((s) => s.id === id);
			if (index === -1) return false;
			const [removed] = this.subscribers.splice(index, 1);
			try {
				await this.persist();
			} catch (error) {
				this.subscribers.splice(index, 0, removed);
				throw error;
			}
			return true;
		});
	}

	findByEmail(email: string): Subscriber | undefined {
		const identity = normalizeEmail(email);
		const found = this.subscribers.find((s) => s.email === identity);
		return found ? { ...found } : undefined;
	}

	findById(id: number): Subscriber | undefined {
		const found = this.subscribers.find((s) => s.id === id);
		return found ? { ...found } : undefined;
	}

	/** Snapshot of every subscriber, for notification delivery. */
	list(): Subscriber[] {
		return this.subscribers.map((s) => ({ ...s }));
	}

	emails(): string[] {
		return this.subscribers.map((s) => s.email);
	}

	private assertWritable() {
		if (!this.writable) throw new SubscribersUnavailableError('subscriber list is unavailable');
	}

	private async persist() {
		this.db.data.users = this.subscribers;
		this.db.data.nextId = this.nextId;
		await this.db.write();
	}

	private enqueue<T>(work: () => Promise<T>): Promise<T> {
		const run = this.queue.then(work, work);
		// keep the queue alive even if one mutation fails
		this.queue = run.then(
			() => {},
			() => {}
		);
		return run;
	}
}
