import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { loadAppInfo } from './app-info.js';

describe('loadAppInfo', () => {
	let dir: string | undefined;
	afterEach(() => {
		if (dir) rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	});

	test('reads the build stamp: version is the short SHA', () => {
		dir = mkdtempSync(join(tmpdir(), 'btc-app-info-'));
		writeFileSync(
			join(dir, 'build-info.json'),
			JSON.stringify({ commit: '73fe9476a1b2c3d4e5f60718293a4b5c6d7e8f90', builtAt: '2026-12-19T14:00:00.000Z' })
		);
		const info = loadAppInfo(dir);
		expect(info.name).toBe('Bidwell Trail Checker');
		expect(info.version).toBe('73fe947');
		expect(info.commit).toBe('73fe9476a1b2c3d4e5f60718293a4b5c6d7e8f90');
		expect(info.builtAt).toBe('2026-12-19T14:00:00.000Z');
		expect(info.startedAt).toBeTruthy();
	});

	test('without a stamp the version is dev', () => {
		dir = mkdtempSync(join(tmpdir(), 'btc-app-info-'));
		const info = loadAppInfo(dir);
		expect(info.version).toBe('dev');
		expect(info.commit).toBeNull();
		expect(info.builtAt).toBeNull();
	});

	test('a corrupt stamp falls back to dev instead of throwing', () => {
		dir = mkdtempSync(join(tmpdir(), 'btc-app-info-'));
		writeFileSync(join(dir, 'build-info.json'), 'not json');
		expect(loadAppInfo(dir).version).toBe('dev');
	});
});
