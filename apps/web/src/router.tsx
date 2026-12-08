import type { RouteObject } from 'react-router';
import { RedirectIfAuthenticated, RequireAuth } from './auth/RequireAuth';
import { AppShell } from './components/layout/AppShell';
import { NAV_ITEMS } from './components/layout/navigation';
import { ProfilePage } from './pages/account/ProfilePage';
import { SecurityPage } from './pages/account/SecurityPage';
import { SetupMfaPage, SetupPasswordPage } from './pages/auth/AccountSetupPages';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage';
import { LoginPage } from './pages/auth/LoginPage';
import { ResetPasswordPage } from './pages/auth/ResetPasswordPage';
import { DashboardPage } from './pages/DashboardPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { SectionPage } from './pages/SectionPage';

export const routes: RouteObject[] = [
  {
    element: <RedirectIfAuthenticated />,
    children: [
      { path: 'login', element: <LoginPage /> },
      { path: 'forgot-password', element: <ForgotPasswordPage /> },
    ],
  },
  // Reachable signed in or out: a reset link may be opened in a browser that has another session.
  { path: 'reset-password', element: <ResetPasswordPage /> },
  {
    path: 'account-setup',
    element: <RequireAuth mode="setup" />,
    children: [
      { path: 'password', element: <SetupPasswordPage /> },
      { path: 'mfa', element: <SetupMfaPage /> },
    ],
  },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <AppShell />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: 'account/profile', element: <ProfilePage /> },
          { path: 'account/security', element: <SecurityPage /> },
          ...NAV_ITEMS.filter((item) => item.to !== '/').map((item) => ({
            path: `${item.to.slice(1)}/*`,
            element: <SectionPage item={item} />,
          })),
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
