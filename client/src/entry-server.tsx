import React from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { App } from './App/App';
import type { AppInitialData } from './App/app-data';
import { PageContent, PageMetadata, getPageContent, renderPageMetadata } from './App/components/PageMetadata';
import { routeFor } from '../../shared/routes.js';

/**
 * Server-render one page by its route-table render kind: 'app' routes
 * render the whole React app with seeded data; 'shell' routes render
 * only the heading + description for crawlers, and the client hydrates
 * the interactive content.
 */
export function renderRoute(pathname: string, siteUrl: string, initialData?: AppInitialData) {
	const route = routeFor(pathname);

	if (route?.render === 'app' && initialData) {
		const rendered = renderToString(
			<React.StrictMode>
				<App initialUrl={pathname} initialData={initialData} />
			</React.StrictMode>
		);
		const styles: string[] = [];
		const markup = rendered.replace(/<style data-emotion="[^"]+">[\s\S]*?<\/style>/g, (style) => {
			styles.push(style);
			return '';
		});
		const metadata = renderToStaticMarkup(
			<PageMetadata
				{...renderPageMetadata(
					pathname,
					initialData.currentStatus.status,
					initialData.currentStatus.lastCheck ?? undefined,
					initialData.siteUrl
				)}
			/>
		);
		return { markup, styles: styles.join(''), metadata };
	}

	const content = getPageContent(pathname);
	return {
		markup: content ? renderToStaticMarkup(<PageContent heading={content.heading} description={content.description} />) : '',
		styles: '',
		metadata: renderToStaticMarkup(<PageMetadata {...renderPageMetadata(pathname, 'Unknown', undefined, siteUrl)} />)
	};
}
