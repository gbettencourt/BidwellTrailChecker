import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InvalidPhoneError, SubscribersModule, SubscribersUnavailableError } from './subscribers.js';

let tmp: string;
let file: string;

const makeModule = (extra: ConstructorParameters<typeof SubscribersModule>[0] = {}) => new SubscribersModule({ file, ...extra });
const seed = (data: unknown) => fs.writeFileSync(file, JSON.stringify(data));
const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf-8'));

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'btc-subscribers-'));
	file = path.join(tmp, 'db.json');
});

afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

describe('startup', () => {
	test('starts empty when no db.json exists', async () => {
		const subscribers = makeModule();
		await subscribers.init();
		expect(subscribers.list()).toEqual([]);
		expect(subscribers.emails()).toEqual([]);
	});

	test('normalizes emails and phones, merging case-duplicates', async () => {
		seed({
			users: [
				{ id: 1, email: 'Gary@Example.com', phone: '' },
				{ id: 2, email: 'gary@example.com', phone: '(555) 123-4567', skipMail: true },
				{ id: 3, email: ' rider@example.com ', phone: '1-555-987-6543' }
			]
		});
		const subscribers = makeModule();
		await subscribers.init();
		expect(subscribers.list()).toEqual([
			{ id: 1, email: 'gary@example.com', phone: '5551234567', skipMail: true },
			{ id: 3, email: 'rider@example.com', phone: '5559876543' }
		]);
		// no rewrite at startup; normalization persists on the next mutation
		expect(onDisk().users.length).toBe(3);
		await subscribers.register('new@example.com');
		expect(onDisk().users.length).toBe(3);
		expect(onDisk().users[0].email).toBe('gary@example.com');
	});

	test('corrupt db.json starts empty, reports the error, and refuses writes', async () => {
		fs.writeFileSync(file, '{not json');
		const errors: unknown[] = [];
		const subscribers = makeModule({ onError: (e) => errors.push(e) });
		await subscribers.init();
		expect(subscribers.list()).toEqual([]);
		expect(errors.length).toBe(1);
		await expect(subscribers.register('a@example.com')).rejects.toBeInstanceOf(SubscribersUnavailableError);
		await expect(subscribers.removeByEmail('a@example.com')).rejects.toBeInstanceOf(SubscribersUnavailableError);
		expect(fs.readFileSync(file, 'utf-8')).toBe('{not json');
	});
});

describe('register', () => {
	test('assigns incrementing ids and persists across instances', async () => {
		const subscribers = makeModule();
		await subscribers.init();
		const first = await subscribers.register('a@example.com');
		const second = await subscribers.register('b@example.com', '5551234567');
		expect(first).toEqual({ subscriber: { id: 1, email: 'a@example.com', phone: '' }, created: true });
		expect(second.subscriber.id).toBe(2);

		const reopened = makeModule();
		await reopened.init();
		expect(reopened.emails()).toEqual(['a@example.com', 'b@example.com']);
	});

	test('identity is case-insensitive and re-registering updates the phone', async () => {
		const subscribers = makeModule();
		await subscribers.init();
		await subscribers.register('Gary@Example.com', '5551234567');
		const again = await subscribers.register('gary@example.com', '');
		expect(again.created).toBe(false);
		expect(again.subscriber).toEqual({ id: 1, email: 'gary@example.com', phone: '' });
		expect(subscribers.list().length).toBe(1);
	});

	test('normalizes formatted phone numbers', async () => {
		const subscribers = makeModule();
		await subscribers.init();
		const { subscriber } = await subscribers.register('a@example.com', '+1 (555) 123-4567');
		expect(subscriber.phone).toBe('5551234567');
	});

	test('rejects a phone that cannot be 10 digits', async () => {
		const subscribers = makeModule();
		await subscribers.init();
		await expect(subscribers.register('a@example.com', '12345')).rejects.toBeInstanceOf(InvalidPhoneError);
		expect(subscribers.list()).toEqual([]);
	});

	test('ids are never reused, even after removing the newest subscriber', async () => {
		const subscribers = makeModule();
		await subscribers.init();
		await subscribers.register('a@example.com');
		await subscribers.register('b@example.com');
		await subscribers.removeByEmail('b@example.com');
		const third = await subscribers.register('c@example.com');
		expect(third.subscriber.id).toBe(3);

		// and the counter survives a restart
		const reopened = makeModule();
		await reopened.init();
		await reopened.removeByEmail('c@example.com');
		const fourth = await reopened.register('d@example.com');
		expect(fourth.subscriber.id).toBe(4);
	});

	test('simultaneous registrations do not lose each other', async () => {
		const subscribers = makeModule();
		await subscribers.init();
		await Promise.all([
			subscribers.register('a@example.com'),
			subscribers.register('b@example.com'),
			subscribers.register('c@example.com')
		]);
		expect(subscribers.emails()).toEqual(['a@example.com', 'b@example.com', 'c@example.com']);
		expect(onDisk().users.length).toBe(3);
	});
});

describe('remove and find', () => {
	test('removeByEmail reports whether anyone was removed', async () => {
		const subscribers = makeModule();
		await subscribers.init();
		await subscribers.register('a@example.com');
		expect(await subscribers.removeByEmail('A@Example.com')).toBe(true);
		expect(await subscribers.removeByEmail('a@example.com')).toBe(false);
		expect(subscribers.list()).toEqual([]);
	});

	test('removeById removes for unsubscribe links', async () => {
		const subscribers = makeModule();
		await subscribers.init();
		const { subscriber } = await subscribers.register('a@example.com');
		expect(await subscribers.removeById(subscriber.id)).toBe(true);
		expect(await subscribers.removeById(subscriber.id)).toBe(false);
	});

	test('finders return copies, not the live records', async () => {
		const subscribers = makeModule();
		await subscribers.init();
		await subscribers.register('a@example.com', '5551234567');
		const found = subscribers.findByEmail('A@example.com');
		expect(found?.phone).toBe('5551234567');
		found!.phone = '0000000000';
		expect(subscribers.findById(1)?.phone).toBe('5551234567');
		expect(subscribers.findByEmail('nobody@example.com')).toBe(undefined);
	});
});
