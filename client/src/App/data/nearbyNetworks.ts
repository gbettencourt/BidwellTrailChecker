export type NearbyNetwork = {
	name: string;
	area: string;
	driveFromChico: string;
	bestFor: string;
	description: string;
	signatureTrails: string[];
	notes: string[];
	links: { label: string; href: string }[];
};

// Curated nearby networks, closest first. Status for these is not
// tracked here — neither has a single open/closed feed like the City
// of Chico provides for Upper Bidwell — so each card links out to the
// official source instead.
export const NEARBY_NETWORKS: NearbyNetwork[] = [
	{
		name: 'Lake Oroville',
		area: 'Lake Oroville State Recreation Area',
		driveFromChico: 'About 35–45 minutes from Chico',
		bestFor: 'When Upper Bidwell is closed, or for a longer, smoother ride',
		description:
			'Smoother, less technical dirt than Upper Bidwell, with lake views and room for high-mileage days. The Department of Water Resources, State Parks, and the Department of Fish and Wildlife maintain over 92 miles of trails in the Oroville area. Closures happen in pieces — construction, fire recovery — and there is no single open/closed status, so check the official pages before you go.',
		signatureTrails: [
			"Potter's Ravine and North Fork trails — the local favorites for mileage",
			'Brad Freeman Trail — a 41-mile loop around the forebay, afterbay, and diversion pool, crossing the Oroville Dam crest',
			'Dan Beebe Trail — parallels the Brad Freeman along the diversion pool',
			'Bidwell Canyon Trail — 4.9 miles from the Saddle Dam trailhead'
		],
		notes: [
			'Permitted uses vary by trail and by section — check the trail map and the signs at the trailhead, especially on the Dan Beebe.'
		],
		links: [
			{ label: 'DWR: Lake Oroville recreation and trails', href: 'https://water.ca.gov/OrovilleRecreation' },
			{ label: 'California State Parks: Lake Oroville', href: 'https://www.parks.ca.gov/LakeOroville' },
			{ label: 'Trailforks: Oroville', href: 'https://www.trailforks.com/region/oroville/' }
		]
	},
	{
		name: 'Colby Mountain',
		area: 'Jonesville, Lassen National Forest',
		driveFromChico: 'About an hour from Chico',
		bestFor: 'Hot summer days in Chico; expect snow in winter',
		description:
			'Newer purpose-built singletrack in the high country above Butte Meadows. About 15 miles are open so far, part of a planned network of about 36 miles. Chico Velo posts the current trail status and maps for the project.',
		signatureTrails: [
			'Escape Trail and Lookout Trail — together a roughly 10-mile loop, multi-use and built to include adaptive mountain bikes',
			'Humboldt Drop — a one-way downhill trail for advanced or experienced riders, with jumps, berms, and drops'
		],
		notes: [
			'No e-bikes: the Colby Mountain trails are non-motorized only.',
			'Snow can linger at the top of Humboldt Drop early in the season.'
		],
		links: [
			{ label: 'Chico Velo: Colby Mountain trail status and maps', href: 'https://www.chicovelo.org/colby-mountain-trails.html' },
			{
				label: 'Trailforks: Colby Mountain Recreation Area',
				href: 'https://www.trailforks.com/region/colby-mountain-recreation-area-72383/'
			}
		]
	}
];
