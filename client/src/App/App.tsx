import React, { ReactNode, Suspense, lazy, useState } from 'react';
import { GitHub } from '@mui/icons-material';
import HistoryIcon from '@mui/icons-material/History';
import MenuIcon from '@mui/icons-material/Menu';
import BikeIcon from '@mui/icons-material/DirectionsBike';
import MapOutlined from '@mui/icons-material/MapOutlined';
import {
	AppBar,
	Toolbar,
	IconButton,
	Typography,
	Box,
	Button,
	Container,
	CssBaseline,
	Link,
	Menu,
	MenuItem,
	Skeleton,
	Stack
} from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { Route, Routes, BrowserRouter, MemoryRouter, Link as RouterLink, useLocation } from 'react-router-dom';
import { SignUp } from './pages/SignUp';
import { MapPage } from './pages/MapPage';
// secondary routes are split out of the main chunk and loaded on demand;
// the homepage stays in the main chunk (it's the landing page and the full SSR route),
// and the map is already split inside MapPage
const Unsubscribe = lazy(() => import('./pages/Unsubscribe').then((m) => ({ default: m.Unsubscribe })));
const AdminPage = lazy(() => import('./pages/Admin').then((m) => ({ default: m.AdminPage })));
const StatusHistory = lazy(() => import('./pages/StatusHistory').then((m) => ({ default: m.StatusHistory })));
const TrailReportPage = lazy(() => import('./pages/TrailReport').then((m) => ({ default: m.TrailReportPage })));
const About = lazy(() => import('./pages/About').then((m) => ({ default: m.About })));
const Nearby = lazy(() => import('./pages/Nearby').then((m) => ({ default: m.Nearby })));
import { theme } from './theme';
import { TRAIL_PAGE_URL } from './util/Util';
import { normalizeTrailStatus } from './util/api';
import type { AppInitialData } from './app-data';
import { ClientPageMetadata } from './components/PageMetadata';
import { PAGE_ROUTES } from '../../../shared/routes.js';

type AppProps = {
	initialUrl?: string;
	initialData?: AppInitialData;
};

// the client's half of the route table (shared/routes.ts): which
// component renders each page. A test keeps this in sync with the
// table, so adding a page means a table row plus an entry here.
export const PAGE_ELEMENTS: Record<string, (initialData?: AppInitialData) => ReactNode> = {
	'/': (initialData) => <SignUp initialData={initialData} />,
	'/map': (initialData) => <MapPage initialData={initialData} />,
	'/nearby': () => <Nearby />,
	'/history': () => <StatusHistory />,
	'/report': () => <TrailReportPage />,
	'/about': () => <About />,
	'/unsubscribe': () => <Unsubscribe />,
	'/admin': () => <AdminPage />
};

export const App: React.FC<AppProps> = ({ initialUrl, initialData }) => {
	const routes = (
		<Layout>
			<Suspense fallback={<Skeleton variant="rounded" height="60vh" />}>
				<Routes>
					{PAGE_ROUTES.map((route) => (
						<Route key={route.path} path={route.path} element={PAGE_ELEMENTS[route.path]?.(initialData)} />
					))}
				</Routes>
			</Suspense>
		</Layout>
	);
	const metadataSiteUrl = initialData?.siteUrl ?? (initialUrl ? 'https://chicomtb.com' : window.location.origin);
	const metadata = (
		<ClientPageMetadata
			status={normalizeTrailStatus(initialData?.currentStatus.status, 'Unknown')}
			lastCheck={initialData?.currentStatus.lastCheck ?? undefined}
			siteUrl={metadataSiteUrl}
		/>
	);

	return (
		<ThemeProvider theme={theme}>
			<CssBaseline />
			{initialUrl ? (
				<MemoryRouter initialEntries={[initialUrl]}>
					{metadata}
					{routes}
				</MemoryRouter>
			) : (
				<BrowserRouter>
					{metadata}
					{routes}
				</BrowserRouter>
			)}
		</ThemeProvider>
	);
};

type LayoutProps = {
	children: ReactNode;
};

// header nav: Map, Nearby, History, Report, About. On small screens the inline links
// collapse into a hamburger menu so the title and GitHub link keep room.
const NAV_ITEMS: { label: string; to: string; icon?: ReactNode }[] = [
	{ label: 'Map', to: '/map', icon: <MapOutlined /> },
	{ label: 'Nearby', to: '/nearby' },
	{ label: 'History', to: '/history', icon: <HistoryIcon /> },
	{ label: 'Report', to: '/report' },
	{ label: 'About', to: '/about' }
];

const Layout: React.FC<LayoutProps> = ({ children }) => {
	const pathname = useLocation().pathname;
	const isMap = pathname.toLowerCase() === '/map';
	const isHome = pathname === '/';
	const [navAnchor, setNavAnchor] = useState<HTMLElement | null>(null);
	const navOpen = Boolean(navAnchor);

	return (
		<Box className={isHome ? 'topo-background' : undefined} sx={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
			<AppBar
				position="sticky"
				color="transparent"
				sx={{
					backdropFilter: 'blur(12px)',
					backgroundColor: 'rgba(var(--mui-palette-background-defaultChannel) / 0.8)',
					borderBottom: 1,
					borderColor: 'divider'
				}}>
				<Container maxWidth="md">
					<Toolbar disableGutters>
						<Box
							component={RouterLink}
							to="/"
							sx={{
								display: 'flex',
								alignItems: 'center',
								gap: 1.25,
								flexGrow: 1,
								color: 'text.primary',
								textDecoration: 'none'
							}}>
							<Box
								sx={{
									width: 36,
									height: 36,
									borderRadius: '10px',
									display: 'grid',
									placeItems: 'center',
									bgcolor: 'primary.main',
									color: 'primary.contrastText'
								}}>
								<BikeIcon fontSize="small" />
							</Box>
							<Typography variant="h6" component="span" sx={{ fontSize: { xs: '1.05rem', sm: '1.25rem' } }}>
								Bidwell Trail Checker
							</Typography>
						</Box>
						<Box sx={{ display: { xs: 'none', sm: 'flex' }, alignItems: 'center' }}>
							{NAV_ITEMS.map(({ label, to, icon }) => (
								<Button key={to} component={RouterLink} to={to} color="inherit" startIcon={icon} sx={{ minWidth: 0 }}>
									{label}
								</Button>
							))}
						</Box>
						<IconButton
							aria-label="Menu"
							aria-haspopup="true"
							aria-expanded={navOpen ? 'true' : undefined}
							color="inherit"
							onClick={(e) => setNavAnchor(e.currentTarget)}
							sx={{ display: { xs: 'flex', sm: 'none' } }}>
							<MenuIcon />
						</IconButton>
						<Menu anchorEl={navAnchor} open={navOpen} onClose={() => setNavAnchor(null)}>
							{NAV_ITEMS.map(({ label, to }) => (
								<MenuItem key={to} component={RouterLink} to={to} onClick={() => setNavAnchor(null)}>
									{label}
								</MenuItem>
							))}
						</Menu>
						<IconButton
							aria-label="GitHub repository"
							color="inherit"
							href="https://github.com/gbettencourt/BidwellTrailChecker">
							<GitHub />
						</IconButton>
					</Toolbar>
				</Container>
			</AppBar>

			<Container component="main" maxWidth={isMap ? 'lg' : 'sm'} sx={{ flexGrow: 1, py: { xs: 4, sm: 6 } }}>
				{children}
			</Container>

			<Box component="footer" sx={{ borderTop: 1, borderColor: 'divider', py: 3 }}>
				<Container maxWidth="md">
					<Stack
						direction={{ xs: 'column', sm: 'row' }}
						spacing={{ xs: 1, sm: 3 }}
						sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' } }}>
						<Typography variant="body2" color="text.secondary">
							Trail status for Upper Bidwell Park, Chico CA
						</Typography>
						<Stack direction="row" spacing={3}>
							<Link component={RouterLink} to="/unsubscribe" variant="body2" color="text.secondary" underline="hover">
								Unsubscribe
							</Link>
							<Link component={RouterLink} to="/report" variant="body2" color="text.secondary" underline="hover">
								Report a trail issue
							</Link>
							<Link
								href={TRAIL_PAGE_URL}
								target="_blank"
								rel="noopener"
								variant="body2"
								color="text.secondary"
								underline="hover">
								City trail page
							</Link>
						</Stack>
					</Stack>
				</Container>
			</Box>
		</Box>
	);
};
