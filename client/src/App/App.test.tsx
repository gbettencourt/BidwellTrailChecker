import { describe, expect, it } from 'vitest';
import { PAGE_ELEMENTS } from './App';
import { PAGE_ROUTES } from '../../../shared/routes.js';

describe('route table coverage', () => {
	it('every page in the route table has a component, and vice versa', () => {
		expect(Object.keys(PAGE_ELEMENTS).sort()).toEqual(PAGE_ROUTES.map((route) => route.path).sort());
	});
});
