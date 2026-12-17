import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { MapContainer, TileLayer, GeoJSON, LayersControl, ScaleControl, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Skeleton } from '@mui/material';
import {
	ALWAYS_OPEN_AREA,
	UNNAMED_TRAIL,
	typeFor,
	type CatalogueGroup,
	type TrailCatalogue,
	type TrailFeature,
	type Trails
} from '../data/trailCatalogue';
import { escapeHtml } from '../../../../shared/escape-html.js';

/**
 * The Leaflet adapter: all map rendering for the trail catalogue —
 * tiles, controls, trail layer, labels, popups, hover. The page owns
 * fetching, search, and selection; this component renders what it's
 * given and reports map taps back.
 */

export const ALWAYS_OPEN_COLOR = '#1f9d55';

export type TrailLeafletMapHandle = {
	/** zoom to a trail and open its popup (list clicks; map taps don't zoom) */
	focusGroup: (group: CatalogueGroup) => void;
};

const styleFor =
	(highlightOpen: boolean) =>
	(feature?: TrailFeature): L.PathOptions => {
		const alwaysOpen = feature?.properties?.alwaysOpen;
		const base: L.PathOptions = {
			color: alwaysOpen ? ALWAYS_OPEN_COLOR : typeFor(feature).color,
			weight: 4,
			opacity: 0.9,
			lineCap: 'round',
			lineJoin: 'round',
			dashArray: typeFor(feature).dashArray
		};
		if (!highlightOpen) return base;
		// fade everything else so the always-open trails stand out
		return alwaysOpen ? { ...base, weight: 6, opacity: 1 } : { ...base, opacity: 0.25 };
	};

// zoom the map to a set of trails, when they have any geometry
const fitMapToTrails = (map: L.Map, trails: Trails, padding: [number, number]) => {
	const bounds = L.geoJSON(trails).getBounds();
	if (bounds.isValid()) map.fitBounds(bounds, { padding });
};

const FitToTrails: React.FC<{ trails: Trails }> = ({ trails }) => {
	const map = useMap();
	useEffect(() => {
		fitMapToTrails(map, trails, [24, 24]);
	}, [map, trails]);
	return null;
};

// captures the Leaflet map instance so the page can zoom to a trail
const CaptureMap: React.FC<{ onMap: (map: L.Map) => void }> = ({ onMap }) => {
	const map = useMap();
	useEffect(() => {
		onMap(map);
	}, [map, onMap]);
	return null;
};

// button that snaps the map back to the full-park view (same bounds FitToTrails uses on load)
const ResetViewControl: React.FC<{ trails: Trails }> = ({ trails }) => {
	const map = useMap();
	useEffect(() => {
		const control = new L.Control({ position: 'bottomright' });
		control.onAdd = () => {
			const el = L.DomUtil.create('button', 'leaflet-control reset-view-control');
			el.type = 'button';
			el.title = 'Reset view';
			el.setAttribute('aria-label', 'Reset view');
			el.textContent = 'Reset view';
			L.DomEvent.disableClickPropagation(el);
			L.DomEvent.on(el, 'click', () => {
				fitMapToTrails(map, trails, [24, 24]);
			});
			return el;
		};
		control.addTo(map);
		return () => {
			control.remove();
		};
	}, [map, trails]);
	return null;
};

type TrailLeafletMapProps = {
	catalogue?: TrailCatalogue;
	highlightOpen: boolean;
	loading: boolean;
	onSelectTrail: (group: CatalogueGroup) => void;
};

export const TrailLeafletMap = forwardRef<TrailLeafletMapHandle, TrailLeafletMapProps>(
	({ catalogue, highlightOpen, loading, onSelectTrail }, ref) => {
		const mapRef = useRef<L.Map | null>(null);
		const layersRef = useRef(new Map<string, L.Layer>());
		const style = styleFor(highlightOpen);

		useImperativeHandle(ref, () => ({
			focusGroup: (group) => {
				const map = mapRef.current;
				if (!map) return;
				fitMapToTrails(map, { type: 'FeatureCollection', features: group.features } as Trails, [40, 40]);
				layersRef.current.get(group.representativeId)?.openPopup();
			}
		}));

		const onEachTrail = (feature: TrailFeature, layer: L.Layer) => {
			if (!catalogue) return;
			const prepared = catalogue.featureById.get(String(feature.id));
			if (!prepared) return;
			const { title, isRepresentative, alwaysOpen, popupDetails } = prepared;
			layersRef.current.set(String(feature.id), layer);
			// print the trail name on the map once per trail, on its longest segment
			if (title !== UNNAMED_TRAIL && isRepresentative) {
				layer.bindTooltip(title, { permanent: true, direction: 'center', className: 'trail-label', interactive: false });
			}
			const openNote = alwaysOpen
				? `<br/><span style="color:${ALWAYS_OPEN_COLOR};font-weight:600">${ALWAYS_OPEN_AREA} · open during park closures</span>`
				: '';
			layer.bindPopup(`<strong>${escapeHtml(title)}</strong><br/>${escapeHtml(popupDetails)}${openNote}`);

			const path = layer as L.Path;
			if (highlightOpen && alwaysOpen) layer.on('add', () => path.bringToFront());
			layer.on({
				mouseover: () => path.setStyle({ weight: 7, opacity: 1 }),
				mouseout: () => path.setStyle(style(feature)),
				click: () => {
					const group = catalogue.groupByName.get(title);
					if (group) onSelectTrail(group);
				}
			});
		};

		return (
			<>
				{loading && <Skeleton variant="rectangular" sx={{ position: 'absolute', inset: 0, height: '100%', zIndex: 1000 }} />}
				<MapContainer center={[39.79, -121.75]} zoom={13} scrollWheelZoom>
					<CaptureMap
						onMap={(map) => {
							mapRef.current = map;
						}}
					/>
					<ScaleControl position="bottomleft" />
					<LayersControl position="topright">
						<LayersControl.BaseLayer checked name="Map">
							<TileLayer
								className="street-tiles"
								attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
								url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
								maxZoom={19}
							/>
						</LayersControl.BaseLayer>
						<LayersControl.BaseLayer name="Satellite">
							<TileLayer
								attribution="Imagery &copy; Esri, Maxar, Earthstar Geographics &amp; the GIS User Community; trails &copy; OpenStreetMap contributors"
								url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
								maxZoom={19}
								maxNativeZoom={18}
							/>
						</LayersControl.BaseLayer>
					</LayersControl>
					{catalogue && (
						<>
							{/* popups, hover handlers, and draw order bind at layer creation,
							    so the layer remounts when the catalogue is re-prepared
							    (elevations arriving) or the highlight toggles */}
							<GeoJSON
								key={`${highlightOpen}-${catalogue.groups.some((g) => g.elevation)}`}
								data={catalogue.trails}
								style={style}
								onEachFeature={onEachTrail}
							/>
							<FitToTrails trails={catalogue.trails} />
							<ResetViewControl trails={catalogue.trails} />
						</>
					)}
				</MapContainer>
			</>
		);
	}
);
