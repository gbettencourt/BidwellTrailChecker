import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		// app logging stays out of the way unless a test fails
		silent: 'passed-only',
		environment: 'node',
		// one worker process per test file: the server tests chdir and set
		// env vars in their setup hooks, which must not leak across files
		pool: 'forks',
		include: ['*.test.ts'],
		exclude: ['node_modules', 'dist', 'client']
	}
});
