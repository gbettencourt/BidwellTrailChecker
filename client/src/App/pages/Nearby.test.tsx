import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Nearby } from './Nearby';
import { NEARBY_NETWORKS } from '../data/nearbyNetworks';

describe('Nearby', () => {
	it('lists both nearby networks with their official status links', () => {
		render(
			<MemoryRouter>
				<Nearby />
			</MemoryRouter>
		);
		expect(screen.getByRole('heading', { name: 'Nearby trail networks' })).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Lake Oroville' })).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Colby Mountain' })).toBeInTheDocument();
		expect(screen.getByText(/only tracks the status for Upper Bidwell/)).toBeInTheDocument();
		expect(screen.getByText(/No e-bikes/)).toBeInTheDocument();
		for (const network of NEARBY_NETWORKS) {
			for (const link of network.links) {
				expect(screen.getByRole('link', { name: `${link.label} →` })).toHaveAttribute('href', link.href);
			}
		}
		expect(screen.getByRole('link', { name: 'Upper Bidwell Park status' })).toHaveAttribute('href', '/');
	});
});
