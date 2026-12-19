// Stamp dist/build-info.json with the commit being built, so the running
// app can report exactly what is deployed (see app-info.ts). Runs as the
// last build step; the deploy build checks out master on the Pi, so the
// stamp is the merged commit that went live.
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

let commit = null;
try {
	commit = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim() || null;
} catch {
	// no git checkout (e.g. building from a tarball) — stamp without a commit
}

writeFileSync('dist/build-info.json', JSON.stringify({ commit, builtAt: new Date().toISOString() }, null, '\t') + '\n');
console.log(`build-info: ${commit ? commit.slice(0, 7) : 'no commit'}`);
