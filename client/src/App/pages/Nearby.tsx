import React from 'react';
import { Link, Paper, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { NEARBY_NETWORKS } from '../data/nearbyNetworks';

export const Nearby: React.FC = () => (
	<Stack spacing={3}>
		<Stack spacing={0.5}>
			<Typography variant="h5" component="h1">
				Nearby trail networks
			</Typography>
			<Typography color="text.secondary">
				Other places to ride near Chico — for when Upper Bidwell Park is closed, or just for a change. This site only tracks the
				status for Upper Bidwell, so each network below links to its official status and maps.
			</Typography>
		</Stack>

		{NEARBY_NETWORKS.map((network) => (
			<Paper key={network.name} sx={{ p: { xs: 3, sm: 4 } }}>
				<Stack spacing={1.5}>
					<Stack spacing={0.25}>
						<Typography variant="h6" component="h2">
							{network.name}
						</Typography>
						<Typography variant="body2" color="text.secondary">
							{network.area} · {network.driveFromChico}
						</Typography>
						<Typography variant="body2" sx={{ fontWeight: 600 }}>
							{network.bestFor}
						</Typography>
					</Stack>

					<Typography>{network.description}</Typography>

					<Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 2.5 }}>
						{network.signatureTrails.map((trail) => (
							<Typography component="li" key={trail}>
								{trail}
							</Typography>
						))}
					</Stack>

					{network.notes.map((note) => (
						<Typography key={note} variant="body2" color="text.secondary">
							{note}
						</Typography>
					))}

					<Stack spacing={0.5}>
						{network.links.map((link) => (
							<Link key={link.href} href={link.href} target="_blank" rel="noopener">
								{link.label} →
							</Link>
						))}
					</Stack>
				</Stack>
			</Paper>
		))}

		<Typography color="text.secondary">
			Back to{' '}
			<Link component={RouterLink} to="/">
				Upper Bidwell Park status
			</Link>{' '}
			and alerts.
		</Typography>
	</Stack>
);
