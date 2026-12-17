// the client owns this shape — it renders the app and parses the JSON on
// hydration — so the server imports it instead of keeping a second copy
import type { AppInitialData } from './client/src/App/app-data.js';

type ServerRenderer = {
	renderRoute: (pathname: string, siteUrl: string, initialData?: AppInitialData) => { markup: string; styles: string; metadata: string };
};

/** Server-render a page by its route-table render kind (see shared/routes.ts). */
export async function renderRoute(pathname: string, siteUrl: string, initialData?: AppInitialData) {
	const entryUrl = new URL('./client/build-ssr/entry-server.js', import.meta.url);
	const renderer = (await import(entryUrl.href)) as ServerRenderer;
	return renderer.renderRoute(pathname, siteUrl, initialData);
}
