import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What build is running. The build script stamps dist/build-info.json
 * with the git commit it built from (scripts/write-build-info.mjs), so
 * /api/app/info can answer "is what's deployed what's merged" — the
 * package version never changes and can't. Without a stamp (local dev
 * runs that skip the build) the version reads 'dev'.
 */

export type AppInfo = {
	name: string;
	/** short commit SHA of the deployed build, or 'dev' when unstamped */
	version: string;
	commit: string | null;
	builtAt: string | null;
	startedAt: string;
};

const startedAt = new Date().toISOString();

export function loadAppInfo(dir: string): AppInfo {
	let commit: string | null = null;
	let builtAt: string | null = null;
	try {
		const stamp = JSON.parse(readFileSync(join(dir, 'build-info.json'), 'utf8')) as { commit?: unknown; builtAt?: unknown };
		if (typeof stamp.commit === 'string' && stamp.commit) commit = stamp.commit;
		if (typeof stamp.builtAt === 'string' && stamp.builtAt) builtAt = stamp.builtAt;
	} catch {
		// no stamp — a dev run; version stays 'dev'
	}
	return {
		name: 'Bidwell Trail Checker',
		version: commit ? commit.slice(0, 7) : 'dev',
		commit,
		builtAt,
		startedAt
	};
}
