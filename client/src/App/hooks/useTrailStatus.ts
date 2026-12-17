import { useCallback, useEffect, useState } from 'react';
import { apiGet, normalizeTrailStatus } from '../util/api';
import type { TrailStatusState } from '../components/TrailStatusBanner';
import type { CurrentStatus } from '../../../../shared-types.js';

// /api/trailstatus: trailStatus/lastCheck keep their long-standing names,
// the rest is the Current status the server asserts
type TrailStatusResponse = {
	trailStatus: string;
	lastCheck: string | null;
	since: string | null;
	source: CurrentStatus['source'];
	override: CurrentStatus['override'];
};

// fetches the live status on mount and returns it with a retry; the
// server-seeded Current status keeps the first paint honest
export function useTrailStatus(initial?: CurrentStatus) {
	const [status, setStatus] = useState<TrailStatusState>(() => normalizeTrailStatus(initial?.status, 'loading'));
	const [lastCheck, setLastCheck] = useState(initial?.lastCheck ?? '');
	const [since, setSince] = useState<string | undefined>(initial?.since ?? undefined);
	const [loading, setLoading] = useState(!initial);

	const fetchStatus = useCallback(async () => {
		try {
			const data = await apiGet<TrailStatusResponse>('/api/trailstatus');
			setStatus(normalizeTrailStatus(data.trailStatus, 'unknown'));
			setLastCheck(data.lastCheck ?? '');
			setSince(data.since ?? undefined);
		} catch (e) {
			console.error('Failed to fetch trail status:', e);
			setStatus('unknown');
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		fetchStatus();
	}, [fetchStatus]);

	return { status, lastCheck, since, loading, retry: fetchStatus };
}
