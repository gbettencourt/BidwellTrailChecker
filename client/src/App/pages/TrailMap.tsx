import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
	Alert,
	Box,
	FormControlLabel,
	List,
	ListItemButton,
	ListItemText,
	Paper,
	Stack,
	Switch,
	TextField,
	Typography
} from '@mui/material';
import {
	ALWAYS_OPEN_AREA,
	TRAIL_TYPES,
	prepareCatalogue,
	type CatalogueGroup,
	type TrailElevation,
	type Trails
} from '../data/trailCatalogue';
import ElevationProfile from '../components/ElevationProfile';
import { TrailLeafletMap, ALWAYS_OPEN_COLOR, type TrailLeafletMapHandle } from '../components/TrailLeafletMap';
import { apiGet } from '../util/api';
import type { TrailStatusState } from '../components/TrailStatusBanner';

// the map page: fetch the trail data, prepare the catalogue, and own
// search + selection state. Rendering the map itself is the Leaflet
// adapter's job (TrailLeafletMap); trail facts come from the catalogue.
const TrailMap: React.FC<{ status?: TrailStatusState }> = ({ status }) => {
	const [trails, setTrails] = useState<Trails>();
	const [elevations, setElevations] = useState<Record<string, TrailElevation>>({});
	const [error, setError] = useState(false);
	const [showAlwaysOpen, setShowAlwaysOpen] = useState(false);
	const [query, setQuery] = useState('');
	const [selectedName, setSelectedName] = useState<string | null>(null);
	const mapRef = useRef<TrailLeafletMapHandle>(null);

	useEffect(() => {
		apiGet<Trails>('/trails.geojson')
			.then(setTrails)
			.catch((e) => {
				console.error('Failed to load trails:', e);
				setError(true);
			});
		// precomputed elevations (scripts/compute-trail-elevations.mjs);
		// the map still works without them, just without profiles
		apiGet<{ trails: Record<string, TrailElevation> }>('/trail-elevations.json')
			.then((data) => setElevations(data.trails))
			.catch((e) => console.error('Failed to load trail elevations:', e));
	}, []);

	// when the park trails are closed, start with the always-open trails highlighted
	useEffect(() => {
		if (status === 'Closed') setShowAlwaysOpen(true);
	}, [status]);

	// prepared once per data arrival: first without elevations so the
	// map shows immediately, again when they land
	const catalogue = useMemo(() => (trails ? prepareCatalogue(trails, elevations) : undefined), [trails, elevations]);
	const groups = catalogue?.groups ?? [];
	const selectedGroup = selectedName ? (catalogue?.groupByName.get(selectedName) ?? null) : null;
	const filteredGroups = useMemo(() => {
		const all = catalogue?.groups ?? [];
		const q = query.trim().toLowerCase();
		return q ? all.filter((g) => g.name.toLowerCase().includes(q)) : all;
	}, [catalogue, query]);

	// select a trail and show its elevation profile; list clicks also
	// zoom to it, map taps don't (the popup already opens on tap)
	const selectTrail = (group: CatalogueGroup, zoom = true) => {
		setSelectedName(group.name);
		if (zoom) mapRef.current?.focusGroup(group);
	};

	return (
		<Stack spacing={2.5}>
			<Box>
				<Typography variant="h4" component="h1">
					Trail map
				</Typography>
				<Typography color="text.secondary" sx={{ mt: 0.5 }}>
					Bike-legal trails in Upper Bidwell Park. Tap a trail for its name and elevation profile.
				</Typography>
			</Box>

			{error && <Alert severity="error">The trail map couldn't be loaded. Please try again later.</Alert>}

			<FormControlLabel
				control={<Switch checked={showAlwaysOpen} onChange={(e) => setShowAlwaysOpen(e.target.checked)} color="success" />}
				label={`Highlight ${ALWAYS_OPEN_AREA}, which stays open when the park is closed`}
			/>

			{catalogue && (
				<Paper variant="outlined" sx={{ p: 2 }}>
					<TextField
						fullWidth
						label="Find a trail"
						placeholder="Search trails…"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						size="small"
					/>
					<List dense sx={{ maxHeight: 220, overflow: 'auto', mt: 1 }}>
						{filteredGroups.map((group) => (
							<ListItemButton key={group.name} selected={selectedName === group.name} onClick={() => selectTrail(group)}>
								<ListItemText primary={group.name} secondary={group.listDetail} />
							</ListItemButton>
						))}
						{filteredGroups.length === 0 && (
							<Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 1 }}>
								No trails match &ldquo;{query.trim()}&rdquo;.
							</Typography>
						)}
					</List>
					<Typography variant="body2" color="text.secondary">
						{filteredGroups.length} of {groups.length} trails
					</Typography>
				</Paper>
			)}

			<Paper
				sx={{
					overflow: 'hidden',
					height: { xs: '65vh', sm: '70vh' },
					minHeight: 360,
					position: 'relative',
					'& .leaflet-container': { height: '100%', fontFamily: 'inherit' },
					// permanent trail-name labels drawn on the map
					'& .trail-label': {
						background: 'rgba(255, 255, 255, 0.88)',
						border: '1px solid rgba(0, 0, 0, 0.15)',
						borderRadius: 4,
						boxShadow: '0 1px 3px rgba(0, 0, 0, 0.2)',
						color: '#222',
						fontSize: 11,
						fontWeight: 600,
						padding: '1px 5px'
					},
					'& .trail-label::before': { display: 'none' },
					// reset-view button (a plain Leaflet control in the bottom-right corner)
					'& .reset-view-control': {
						background: '#fff',
						border: '1px solid rgba(0, 0, 0, 0.2)',
						borderRadius: 4,
						boxShadow: '0 1px 5px rgba(0, 0, 0, 0.4)',
						color: '#222',
						cursor: 'pointer',
						fontFamily: 'inherit',
						fontSize: 12,
						fontWeight: 600,
						padding: '6px 10px'
					},
					'& .reset-view-control:hover': { background: '#f4f4f4' },
					// darken the street map in dark mode so it doesn't glare (satellite imagery is left as is)
					'@media (prefers-color-scheme: dark)': {
						'& .street-tiles': { filter: 'invert(1) hue-rotate(180deg) brightness(0.85) contrast(0.9)' }
					}
				}}>
				<TrailLeafletMap
					ref={mapRef}
					catalogue={catalogue}
					highlightOpen={showAlwaysOpen}
					loading={!trails && !error}
					onSelectTrail={(group) => selectTrail(group, false)}
				/>
			</Paper>

			{selectedGroup && (
				<ElevationProfile
					name={selectedGroup.name}
					distanceMi={selectedGroup.distanceMi}
					difficulty={selectedGroup.difficulty}
					elevation={selectedGroup.elevation}
					onClose={() => setSelectedName(null)}
				/>
			)}

			<Stack direction="row" spacing={2.5} sx={{ flexWrap: 'wrap', rowGap: 1, px: 0.5 }}>
				{[
					...Object.values(TRAIL_TYPES),
					{ label: `${ALWAYS_OPEN_AREA} (open during closures)`, color: ALWAYS_OPEN_COLOR, dashArray: undefined }
				].map(({ label, color, dashArray }: { label: string; color: string; dashArray?: string }) => (
					<Stack key={label} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
						<Box
							sx={{
								width: 22,
								height: dashArray ? 0 : 4,
								borderRadius: 2,
								bgcolor: dashArray ? 'transparent' : color,
								borderTop: dashArray ? `3px dashed ${color}` : 'none'
							}}
						/>
						<Typography variant="body2" color="text.secondary">
							{label}
						</Typography>
					</Stack>
				))}
			</Stack>

			<Typography variant="body2" color="text.secondary" sx={{ px: 0.5 }}>
				Trail data from OpenStreetMap and may be incomplete. Difficulty ratings from the City of Chico's Upper Bidwell Park trails
				map. Follow posted signs and closures at the park.
			</Typography>
		</Stack>
	);
};

export default TrailMap;
