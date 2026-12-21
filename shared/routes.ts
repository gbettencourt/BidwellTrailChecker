/**
 * The one route table: every page, listed once, read by the server
 * (which routes to register and how to render them), the client
 * (metadata), and the sitemap. Adding a page is a row here plus its
 * component in the client's path→element map, which a test keeps in
 * sync with this table.
 *
 * Render kinds:
 * - 'app': the whole React app is server-rendered, with seeded data.
 * - 'shell': only a heading + description render on the server (for
 *   crawlers); the client hydrates the interactive content.
 * - 'client': no server rendering; the catchall serves the shell.
 *
 * The homepage's title/description are dynamic (they carry the current
 * trail status), so its row has none — see getPageMetadata.
 */

export type PageRoute = {
	path: string;
	render: 'app' | 'shell' | 'client';
	/** seeded data for 'app' routes: 'full' adds captcha + alert-from email */
	seed?: 'full' | 'status';
	title?: string;
	description?: string;
	noIndex?: boolean;
	/** heading for the server-rendered shell */
	heading?: string;
};

const PAGE_TITLE = 'Bidwell Trail Checker';

export const PAGE_ROUTES: PageRoute[] = [
	{ path: '/', render: 'app', seed: 'full' },
	{
		path: '/map',
		render: 'app',
		seed: 'status',
		title: 'Upper Bidwell Park Trail Map | Bidwell Trail Checker',
		description:
			'Explore bike-legal trails in Upper Bidwell Park, Chico, California, including trails that remain open during park closures.'
	},
	{
		path: '/nearby',
		render: 'shell',
		title: 'Nearby Trail Networks: Lake Oroville & Colby Mountain | Bidwell Trail Checker',
		description:
			'Other places to ride near Chico when Upper Bidwell Park is closed or for a change: the Lake Oroville trails and Colby Mountain, with links to official trail status and maps.',
		heading: 'Nearby trail networks'
	},
	{
		path: '/history',
		render: 'shell',
		title: 'Bidwell Park Trail Status History | Bidwell Trail Checker',
		description: 'Review recorded trail openings and closures for Upper Bidwell Park in Chico, California.',
		heading: 'Upper Bidwell Park trail status history'
	},
	{
		path: '/report',
		render: 'shell',
		title: 'Report Trail Status or Issue | Bidwell Trail Checker',
		description: 'Report a trail status discrepancy or an issue on the Upper Bidwell Park trails in Chico, California.',
		heading: 'Report a trail status or issue'
	},
	{
		path: '/about',
		render: 'shell',
		title: 'About | Bidwell Trail Checker',
		description:
			'How Bidwell Trail Checker works: where the Upper Bidwell Park trail status comes from, what it means, and how to get alerts.',
		heading: 'About Bidwell Trail Checker'
	},
	{
		path: '/unsubscribe',
		render: 'client',
		title: `Unsubscribe | ${PAGE_TITLE}`,
		description: 'Unsubscribe from Bidwell Park trail status alerts.',
		noIndex: true
	},
	{
		path: '/admin',
		render: 'client',
		title: `Admin | ${PAGE_TITLE}`,
		description: 'Manage Bidwell Park trail status.',
		noIndex: true
	}
];

export const routeFor = (pathname: string): PageRoute | undefined => PAGE_ROUTES.find((route) => route.path === pathname);

/** sitemap.xml body: the indexable pages, in table order */
export function sitemapXml(siteUrl: string): string {
	const urls = PAGE_ROUTES.filter((route) => !route.noIndex)
		.map((route) => `\t<url>\n\t\t<loc>${new URL(route.path, siteUrl).href}</loc>\n\t</url>`)
		.join('\n');
	return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
