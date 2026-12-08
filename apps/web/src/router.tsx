import type { RouteObject } from 'react-router';
import { AppShell } from './components/layout/AppShell';
import { NAV_ITEMS } from './components/layout/navigation';
import { DashboardPage } from './pages/DashboardPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { SectionPage } from './pages/SectionPage';

export const routes: RouteObject[] = [
  {
    element: <AppShell />,
    children: [
      { index: true, element: <DashboardPage /> },
      ...NAV_ITEMS.filter((item) => item.to !== '/').map((item) => ({
        path: `${item.to.slice(1)}/*`,
        element: <SectionPage item={item} />,
      })),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
