import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		// app logging stays out of the way unless a test fails
		silent: 'passed-only',
		environment: 'jsdom',
		// lets @testing-library/react auto-cleanup after each test
		globals: true,
		setupFiles: ['./src/test/setup.ts'],
		include: ['src/**/*.test.{ts,tsx}']
	}
});
