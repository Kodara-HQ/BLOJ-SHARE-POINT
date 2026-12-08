import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeDays } from '../../api/adminOps';
import { quotaPercent } from '../../api/dashboard';
import { describeActivity } from '../../api/notifications';
import { mockApi, refreshAs, renderApp, signedIn, type Handler, type MockReply } from '../../test/renderApp';

const route =
  (method: string, path: string, reply: MockReply): Handler =>
  (req) =>
    req.method === method && req.path === `/api/v1${path}` ? reply : undefined;

const DOC = {
  kind: 'document',
  uuid: '22222222-2222-4222-8222-222222222222',
  name: 'Budget 2027.xlsx',
  extension: 'xlsx',
  owner: { uuid: 'u1', displayName: 'Esi Owusu' },
  createdAt: new Date().toISOString(),
  lastModifiedAt: new Date().toISOString(),
  effectivePermissions: ['document.view'],
};

const DASHBOARD = {
  totals: { documents: 42, folders: 7, storageBytes: 5 * 1024 * 1024, pendingApprovals: 3 },
  quota: { department: 'Finance', usedBytes: 80, quotaBytes: 100 },
  recentUploads: [DOC],
  recentlyModified: [],
  sharedWithMe: { folders: [], documents: [] },
  myDepartment: {
    id: 2,
    code: 'FIN',
    name: 'Finance',
    memberCount: 3,
    members: [{ uuid: 'u1', displayName: 'Esi Owusu', jobTitle: 'Accountant' }],
    latestDocuments: [DOC],
  },
  recentActivity: [
    {
      id: 1,
      action: 'document.version_uploaded',
      actor: { uuid: 'u1', displayName: 'Esi Owusu' },
      document: { uuid: DOC.uuid, name: DOC.name },
      createdAt: new Date().toISOString(),
    },
  ],
  activeCollaborators: [
    { document: { uuid: DOC.uuid, name: DOC.name }, users: [{ uuid: 'u1', displayName: 'Esi Owusu' }] },
  ],
};

const SUPER_ADMIN = {
  roles: [{ code: 'super_admin' as const, name: 'Super Administrator', departmentId: null }],
  permissions: {
    'admin.users.manage': 'company' as const,
    'admin.storage.view': 'company' as const,
    'admin.audit.view': 'company' as const,
    'admin.settings.manage': 'company' as const,
    'admin.retention.manage': 'company' as const,
    'admin.backups.view': 'company' as const,
  },
};

const SETTINGS = {
  settings: [
    {
      key: 'external_sharing_enabled',
      value: false,
      defaultValue: false,
      description: '',
      updatedAt: null,
      updatedBy: null,
    },
    {
      key: 'max_upload_bytes',
      value: 104857600,
      defaultValue: 104857600,
      description: '',
      updatedAt: null,
      updatedBy: null,
    },
    {
      key: 'recycle_bin_days',
      value: 30,
      defaultValue: 30,
      description: '',
      updatedAt: null,
      updatedBy: null,
    },
    {
      key: 'lockout_threshold',
      value: 5,
      defaultValue: 5,
      description: '',
      updatedAt: null,
      updatedBy: null,
    },
    {
      key: 'lockout_minutes',
      value: 15,
      defaultValue: 15,
      description: '',
      updatedAt: null,
      updatedBy: null,
    },
    {
      key: 'mfa_required_roles',
      value: ['super_admin', 'company_admin'],
      defaultValue: ['super_admin'],
      description: '',
      updatedAt: null,
      updatedBy: null,
    },
    {
      key: 'session_idle_minutes',
      value: 720,
      defaultValue: 720,
      description: '',
      updatedAt: null,
      updatedBy: null,
    },
    { key: 'session_max_days', value: 7, defaultValue: 7, description: '', updatedAt: null, updatedBy: null },
    {
      key: 'onlyoffice_autosave_forcesave',
      value: true,
      defaultValue: true,
      description: '',
      updatedAt: null,
      updatedBy: null,
    },
  ],
  environment: {
    smtpConfigured: true,
    onlyofficeEnabled: false,
    malwareScanningEnabled: true,
    publicBaseUrl: 'https://dmcs.example',
  },
};

afterEach(() => vi.unstubAllGlobals());

describe('Phase 9 helpers', () => {
  it('describes retention periods and quota use', () => {
    expect(describeDays(1)).toBe('1 day');
    expect(describeDays(365)).toBe('1 year');
    expect(describeDays(2555)).toBe('7 years');
    expect(describeDays(400)).toBe('1 year, 35 days');
    expect(quotaPercent(80, 100)).toBe(80);
    expect(quotaPercent(150, 100)).toBe(100);
    expect(quotaPercent(1, 0)).toBe(0);
  });

  it('describes retention and purge activity', () => {
    expect(describeActivity({ action: 'document.retention_move_to_recycle_bin' })).toBe(
      'was moved to the Recycle Bin by a retention policy',
    );
    expect(describeActivity({ action: 'document.version_uploaded', details: { versionNumber: 3 } })).toBe(
      'uploaded a new version (v3)',
    );
  });
});

describe('Dashboard', () => {
  it('shows the KPIs, quota, lists and who is editing', async () => {
    mockApi(refreshAs(signedIn()), route('GET', '/dashboard', { status: 200, body: DASHBOARD }));
    renderApp('/');
    expect(await screen.findByText('42')).toBeInTheDocument();
    expect(screen.getByText('5.0 MB')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Finance quota used' })).toHaveAttribute(
      'aria-valuenow',
      '80',
    );
    expect(screen.getByRole('link', { name: /Waiting for your review/ })).toHaveAttribute(
      'href',
      '/approvals',
    );
    const editing = screen.getByRole('region', { name: 'Editing now' });
    expect(within(editing).getByText('Esi Owusu')).toBeInTheDocument();
    expect(screen.getByText('uploaded a new version')).toBeInTheDocument();
  });
});

describe('Administration (Phase 9)', () => {
  it('shows the operations tabs to a super administrator', async () => {
    mockApi(
      refreshAs(signedIn(SUPER_ADMIN)),
      route('GET', '/admin/settings', { status: 200, body: SETTINGS }),
    );
    renderApp('/admin/settings');
    const nav = await screen.findByRole('navigation', { name: 'Administration' });
    const tabs = within(nav)
      .getAllByRole('link')
      .map((a) => a.textContent);
    expect(tabs).toEqual([
      'Overview',
      'Users',
      'Groups',
      'Roles & permissions',
      'Retention',
      'Activity log',
      'Login history',
      'Backups',
      'Settings',
    ]);
  });

  it('saves only the settings that changed and never shows secrets', async () => {
    const calls = mockApi(
      refreshAs(signedIn(SUPER_ADMIN)),
      route('GET', '/admin/settings', { status: 200, body: SETTINGS }),
      route('PUT', '/admin/settings', { status: 200, body: SETTINGS }),
    );
    renderApp('/admin/settings');
    const days = await screen.findByLabelText(/Keep deleted items in the Recycle Bin for/);
    expect(screen.getByLabelText('Super Administrator')).toBeDisabled();
    await userEvent.clear(days);
    await userEvent.type(days, '14');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ recycle_bin_days: 14 });
    expect(screen.getByText('https://dmcs.example')).toBeInTheDocument();
  });

  it('keeps a department head out of the operations pages', async () => {
    mockApi(
      refreshAs(
        signedIn({
          roles: [{ code: 'dept_head', name: 'Department Head', departmentId: 2 }],
          permissions: { 'admin.department_members.manage': 'department', 'admin.audit.view': 'department' },
        }),
      ),
    );
    const router = renderApp('/admin/settings');
    await waitFor(() => expect(router.state.location.pathname).not.toBe('/admin/settings'));
  });
});
