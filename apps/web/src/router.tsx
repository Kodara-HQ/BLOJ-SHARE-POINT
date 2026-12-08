import type { RouteObject } from 'react-router';
import { RedirectIfAuthenticated, RequireAuth } from './auth/RequireAuth';
import { AppShell } from './components/layout/AppShell';
import { NAV_ITEMS } from './components/layout/navigation';
import { ProfilePage } from './pages/account/ProfilePage';
import { SecurityPage } from './pages/account/SecurityPage';
import { AdminIndex, AdminLayout, RequireAdminTab } from './pages/admin/AdminLayout';
import { DepartmentDetailPage, DepartmentsPage } from './pages/admin/DepartmentsPage';
import { GroupDetailPage, GroupsPage } from './pages/admin/GroupsPage';
import { RolesPage } from './pages/admin/RolesPage';
import { UserDetailPage } from './pages/admin/UserDetailPage';
import { UsersPage } from './pages/admin/UsersPage';
import { SetupMfaPage, SetupPasswordPage } from './pages/auth/AccountSetupPages';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage';
import { LoginPage } from './pages/auth/LoginPage';
import { ResetPasswordPage } from './pages/auth/ResetPasswordPage';
import { ApprovalDetailPage, ApprovalsPage } from './pages/approvals/ApprovalsPages';
import { WorkflowsPage } from './pages/admin/WorkflowsPage';
import { ActivityLogPage, LoginHistoryPage } from './pages/admin/AuditPages';
import { BackupsPage, OverviewPage } from './pages/admin/OperationsPages';
import { RetentionPage } from './pages/admin/RetentionPage';
import { SettingsPage } from './pages/admin/SettingsPage';
import { DashboardPage } from './pages/DashboardPage';
import { EditorPage } from './pages/editor/EditorPage';
import {
  DepartmentLibrariesPage,
  FavouritesPage,
  FolderPage,
  LibraryRootPage,
  RecentPage,
  RecycleBinPage,
  SearchPage,
} from './pages/library/LibraryPages';
import { SharedByMePage, SharedWithMePage } from './pages/library/SharingPages';
import { NotFoundPage } from './pages/NotFoundPage';
import { PublicLinkPage } from './pages/public/PublicLinkPage';
import { SectionPage } from './pages/SectionPage';
import { NotificationsPage } from './pages/notifications/NotificationsPage';
import { DocumentLinkPage } from './pages/library/DocumentLinkPage';

const tab = (path: string, page: React.ReactNode) => <RequireAdminTab tab={path}>{page}</RequireAdminTab>;

export const routes: RouteObject[] = [
  {
    element: <RedirectIfAuthenticated />,
    children: [
      { path: 'login', element: <LoginPage /> },
      { path: 'forgot-password', element: <ForgotPasswordPage /> },
    ],
  },
  // External share links: no account needed (the API refuses them unless external sharing is on).
  { path: 's/:token', element: <PublicLinkPage /> },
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
      // The editor takes the whole window (no sidebar or header).
      { path: 'documents/:uuid/edit', element: <EditorPage /> },
      {
        element: <AppShell />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: 'my-documents', element: <LibraryRootPage type="personal" title="My Documents" /> },
          { path: 'company', element: <LibraryRootPage type="company" title="Company Documents" /> },
          { path: 'departments', element: <DepartmentLibrariesPage /> },
          { path: 'folders/:uuid', element: <FolderPage /> },
          { path: 'recent', element: <RecentPage /> },
          { path: 'favourites', element: <FavouritesPage /> },
          { path: 'recycle-bin', element: <RecycleBinPage /> },
          { path: 'search', element: <SearchPage /> },
          { path: 'shared-with-me', element: <SharedWithMePage /> },
          { path: 'shared-by-me', element: <SharedByMePage /> },
          { path: 'approvals', element: <ApprovalsPage /> },
          { path: 'approvals/:uuid', element: <ApprovalDetailPage /> },
          { path: 'notifications', element: <NotificationsPage /> },
          { path: 'documents/:uuid', element: <DocumentLinkPage /> },
          { path: 'account/profile', element: <ProfilePage /> },
          { path: 'account/security', element: <SecurityPage /> },
          {
            path: 'admin',
            element: <AdminLayout />,
            children: [
              { index: true, element: <AdminIndex /> },
              { path: 'users', element: tab('/admin/users', <UsersPage />) },
              { path: 'users/:uuid', element: tab('/admin/users', <UserDetailPage />) },
              { path: 'departments', element: tab('/admin/departments', <DepartmentsPage />) },
              { path: 'departments/:id', element: tab('/admin/departments', <DepartmentDetailPage />) },
              { path: 'groups', element: tab('/admin/groups', <GroupsPage />) },
              { path: 'groups/:id', element: tab('/admin/groups', <GroupDetailPage />) },
              { path: 'roles', element: tab('/admin/roles', <RolesPage />) },
              { path: 'workflows', element: tab('/admin/workflows', <WorkflowsPage />) },
              { path: 'overview', element: tab('/admin/overview', <OverviewPage />) },
              { path: 'retention', element: tab('/admin/retention', <RetentionPage />) },
              { path: 'activity', element: tab('/admin/activity', <ActivityLogPage />) },
              { path: 'login-history', element: tab('/admin/login-history', <LoginHistoryPage />) },
              { path: 'backups', element: tab('/admin/backups', <BackupsPage />) },
              { path: 'settings', element: tab('/admin/settings', <SettingsPage />) },
            ],
          },
          // Sections whose phase hasn't been built yet show a placeholder.
          ...NAV_ITEMS.filter((item) => item.to !== '/' && item.phase > 9).map((item) => ({
            path: `${item.to.slice(1)}/*`,
            element: <SectionPage item={item} />,
          })),
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
