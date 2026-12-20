// Load-test status-change notifications through the real SES/Twilio APIs,
// without emailing or texting a single real subscriber.
//
// How: boot the built server (dist/index.js) in a temp directory seeded
// with fake subscribers at SES mailbox-simulator addresses
// (success+<label>@simulator.amazonses.com), then flip the admin
// override and time the send. Simulator mail is limited by the account
// send rate (14/sec) but doesn't count toward daily quota or
// bounce/complaint metrics; it is billed like a normal send (~$0.10
// per 1,000). The temp cwd is the isolation — the real db.json is
// never read or written.
//
// Usage:
//   npm run build
//   node scripts/load-test-notifications.mjs [--count 100] [--sms-fraction 0.5] [--keep]
//
// Env: SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PWD/SMTP_FROM_EMAIL come from
// the repo .env (real SES credentials — that's the point). For SMS,
// SMS_SID/SMS_TOKEN must be Twilio *test* credentials; the script sends
// from/to the magic number 5005550006 and refuses to run SMS without
// --twilio-test confirming that's what you set. Without --sms-fraction
// no SMS is sent and Twilio env is ignored.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: join(repoRoot, '.env'), quiet: true });

const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args[i + 1] : fallback;
};
const count = Number(flag('count', '100'));
const smsFraction = Number(flag('sms-fraction', '0'));
const keep = args.includes('--keep');

if (!Number.isInteger(count) || count < 1) throw new Error('--count must be a positive integer');
if (!(smsFraction >= 0 && smsFraction <= 1)) throw new Error('--sms-fraction must be between 0 and 1');
if (!process.env.SMTP_HOST) {
	throw new Error('SMTP_HOST is not set — this script sends through real SES; check the repo .env');
}
if (smsFraction > 0 && !args.includes('--twilio-test')) {
	throw new Error(
		'--sms-fraction needs --twilio-test, confirming SMS_SID/SMS_TOKEN in the environment are Twilio test credentials (not live ones)'
	);
}

// seed a temp cwd: simulator subscribers, override already Closed so the
// startup City-page check skips and flipping to Open triggers the send
const dir = mkdtempSync(join(tmpdir(), 'btc-load-test-'));
const users = Array.from({ length: count }, (_, i) => ({
	id: i + 1,
	email: `success+loadtest${i}@simulator.amazonses.com`,
	// Twilio test credentials only accept magic To numbers; 5005550006 is the valid one
	phone: i < Math.round(count * smsFraction) ? '5005550006' : ''
}));
writeFileSync(join(dir, 'db.json'), JSON.stringify({ users, nextId: count + 1 }, null, '\t'));
writeFileSync(join(dir, 'trailOverride.json'), JSON.stringify({ override: 'closed' }));
writeFileSync(join(dir, 'history.json'), JSON.stringify({ events: [] }));

const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://127.0.0.1:${port}`;
const child = spawn('node', [join(repoRoot, 'dist/index.js')], {
	cwd: dir,
	env: {
		...process.env,
		PORT: String(port),
		ADMIN_PASSWORD: 'load-test',
		ADMIN_SECRET: 'load-test-secret',
		SMTP_ADMIN_EMAIL: 'success+loadtest-admin@simulator.amazonses.com',
		APP_URL: base,
		// magic From number for Twilio test credentials; code prepends +1
		...(smsFraction > 0 ? { SMS_FROM: '5005550006' } : { SMS_SID: '', SMS_TOKEN: '', SMS_FROM: '' })
	},
	stdio: ['ignore', 'pipe', 'pipe']
});

let output = '';
child.stdout.on('data', (d) => (output += d));
child.stderr.on('data', (d) => (output += d));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
	// wait for the server to answer
	let info;
	for (let i = 0; i < 100 && !info; i++) {
		try {
			const res = await fetch(`${base}/api/app/info`);
			if (res.ok) info = await res.json();
		} catch {
			await sleep(200);
		}
	}
	if (!info) throw new Error(`server did not start\n${output}`);
	console.log(`server up: version ${info.version}, ${count} simulator subscribers, sms-fraction ${smsFraction}`);

	const login = await fetch(`${base}/api/admin/login`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ password: 'load-test' })
	});
	if (!login.ok) throw new Error(`admin login failed: HTTP ${login.status}`);
	const { token } = await login.json();

	// assertOverride records, publishes, then notifies — the response
	// returns when the last notification finishes
	const started = performance.now();
	const res = await fetch(`${base}/api/admin/override`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
		body: JSON.stringify({ value: 'open' })
	});
	const elapsedMs = performance.now() - started;
	if (!res.ok) throw new Error(`override failed: HTTP ${res.status}\n${output}`);

	await sleep(250); // let the summary line flush
	const summary = output.match(/notifications done: (\d+) emails sent, (\d+) failed; (\d+) SMS sent, (\d+) failed/);
	console.log(`wall time: ${(elapsedMs / 1000).toFixed(2)}s for ${count} subscribers`);
	if (summary) {
		const [, emailSent, emailFailed, smsSent, smsFailed] = summary;
		console.log(`emails: ${emailSent} sent, ${emailFailed} failed (${(emailSent / (elapsedMs / 1000)).toFixed(1)}/sec)`);
		console.log(`sms: ${smsSent} sent, ${smsFailed} failed`);
		if (Number(emailFailed) > 0 || Number(smsFailed) > 0) {
			console.log(
				'\nfailures in server output:\n' +
					output
						.split('\n')
						.filter((l) => /error|failed/i.test(l))
						.join('\n')
			);
		}
	} else {
		console.log('no summary line found; server output:\n' + output);
	}
} finally {
	child.kill();
	if (keep) console.log(`kept temp dir: ${dir}`);
	else rmSync(dir, { recursive: true, force: true });
}
