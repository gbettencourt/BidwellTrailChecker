import { describe, expect, test } from 'vitest';
import { PAGE_ROUTES, routeFor, sitemapXml } from './shared/routes.js';

describe('route table', () => {
	test('every page is listed once, with what its render kind needs', () => {
		const paths = PAGE_ROUTES.map((route) => route.path);
		expect(new Set(paths).size).toBe(paths.length);
		for (const route of PAGE_ROUTES) {
			if (route.render === 'app') expect(route.seed, route.path).toBeDefined();
			if (route.render === 'shell') expect(route.heading, route.path).toBeTruthy();
			if (route.path !== '/') {
				expect(route.title, route.path).toBeTruthy();
				expect(route.description, route.path).toBeTruthy();
			}
		}
	});

	test('routeFor finds pages and misses unknown paths', () => {
		expect(routeFor('/map')?.render).toBe('app');
		expect(routeFor('/history')?.render).toBe('shell');
		expect(routeFor('/admin')?.render).toBe('client');
		expect(routeFor('/nope')).toBe(undefined);
	});

	test('sitemap lists the indexable pages in table order', () => {
		const xml = sitemapXml('https://www.chicomtb.com');
		const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
		expect(locs).toEqual([
			'https://www.chicomtb.com/',
			'https://www.chicomtb.com/map',
			'https://www.chicomtb.com/nearby',
			'https://www.chicomtb.com/history',
			'https://www.chicomtb.com/report',
			'https://www.chicomtb.com/about'
		]);
	});
});
