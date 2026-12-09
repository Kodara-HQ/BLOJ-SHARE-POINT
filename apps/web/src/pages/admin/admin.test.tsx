import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../auth/types';
import { mockApi, refreshAs, renderApp, signedIn, type Handler, type MockReply } from '../../test/renderApp';

const route =
  (method: string, path: string, reply: MockReply): Handler =>
  (req) =>
    req.method === method && req.path === `/api/v1${path}` ? reply : undefined;

const COMPANY_ADMIN: Partial<Me> = {
  roles: [{ code: 'company_admin', name: 'Company Administrator', departmentId: null }],
  permissions: {
    'admin.users.manage': 'company',
    'admin.departments.manage': 'company',
    'admin.department_members.manage': 'company',
  },
};

const FIN = { id: 2, code: 'FIN', name: 'Finance' };
const DEPARTMENTS = {
  data: [
    { ...FIN, description: null, isActive: true, storageQuotaBytes: null, head: null, memberCount: 3 },
    {
      id: 1,
      code: 'HR',
      name: 'Human Resources',
      description: null,
      isActive: true,
      storageQuotaBytes: null,
      head: null,
      memberCount: 2,
    },
  ],
};

const USER = {
  uuid: '11111111-1111-4111-8111-111111111111',
  employeeId: 'FIN-0007',
  email: 'kofi@example.com',
  firstName: 'Kofi',
  lastName: 'Boateng',
  displayName: 'Kofi Boateng',
  jobTitle: null,
  phone: null,
  department: FIN,
  status: 'active',
  roles: [{ code: 'employee', name: 'Employee', departmentId: null }],
  mfaEnabled: false,
  lockedUntil: null,
  lastLoginAt: null,
  createdAt: '2026-12-01T08:00:00Z',
};

afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = 'dmcs_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
});

describe('administration', () => {
  it('tells people without admin tasks that they have no access', async () => {
    mockApi(refreshAs());
    renderApp('/admin');
    expect(await screen.findByText('No administration access')).toBeInTheDocument();
  });

  it('lists users and adds a new employee with a password, department and role', async () => {
    const calls = mockApi(
      refreshAs(signedIn(COMPANY_ADMIN)),
      route('GET', '/departments', { status: 200, body: DEPARTMENTS }),
      route('GET', '/users', { status: 200, body: { data: [USER], total: 1 } }),
      route('POST', '/users', {
        status: 201,
        body: { ...USER, uuid: '22222222-2222-4222-8222-222222222222' },
      }),
      route('GET', '/users/22222222-2222-4222-8222-222222222222', {
        status: 200,
        body: { ...USER, uuid: '22222222-2222-4222-8222-222222222222' },
      }),
    );
    const router = renderApp('/admin');
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/users'));
    expect(await screen.findByRole('link', { name: 'Kofi Boateng' })).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Active')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Add employee/ }));
    const dialog = screen.getByRole('dialog', { name: 'Add an employee' });
    await userEvent.type(within(dialog).getByLabelText(/Employee ID/), 'fin-0108');
    await userEvent.type(within(dialog).getByLabelText('Work email'), 'esi@example.com');
    await userEvent.type(within(dialog).getByLabelText('First name'), 'Esi');
    await userEvent.type(within(dialog).getByLabelText('Last name'), 'Owusu');
    await userEvent.selectOptions(within(dialog).getByLabelText('Department'), 'Finance');
    await userEvent.selectOptions(within(dialog).getByLabelText('Role'), 'Department Head');
    await userEvent.type(within(dialog).getByLabelText('Password'), 'quiet-harbour-lantern-58');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add employee' }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/admin/users/22222222-2222-4222-8222-222222222222'),
    );
    expect(calls.find((c) => c.method === 'POST' && c.path === '/api/v1/users')?.body).toEqual({
      employeeId: 'FIN-0108',
      email: 'esi@example.com',
      firstName: 'Esi',
      lastName: 'Owusu',
      jobTitle: '',
      departmentId: 2,
      roles: [{ roleCode: 'dept_head', departmentId: 2 }],
      password: 'quiet-harbour-lantern-58',
      mustChangePassword: true,
    });
  });

  it('only offers roles below the administrator’s own rank', async () => {
    mockApi(
      refreshAs(signedIn(COMPANY_ADMIN)),
      route('GET', '/departments', { status: 200, body: DEPARTMENTS }),
      route('GET', '/users', { status: 200, body: { data: [], total: 0 } }),
    );
    renderApp('/admin/users');
    await userEvent.click(await screen.findByRole('button', { name: /Add employee/ }));
    const options = within(screen.getByLabelText('Role'))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual(['Department Head', 'Department Administrator', 'Employee', 'Viewer']);
  });

  it('confirms before deactivating an account', async () => {
    const calls = mockApi(
      refreshAs(signedIn(COMPANY_ADMIN)),
      route('GET', '/departments', { status: 200, body: DEPARTMENTS }),
      route('GET', `/users/${USER.uuid}`, { status: 200, body: USER }),
      route('POST', `/users/${USER.uuid}/deactivate`, {
        status: 200,
        body: { ...USER, status: 'deactivated' },
      }),
    );
    renderApp(`/admin/users/${USER.uuid}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Deactivate account' }));
    const dialog = screen.getByRole('dialog', { name: 'Deactivate account?' });
    expect(calls.some((c) => c.path.endsWith('/deactivate'))).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deactivate account' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/deactivate'))).toBe(true),
    );
    expect(await screen.findByText('Account deactivated.')).toBeInTheDocument();
  });

  it('sets a password directly, with a generated one and no email', async () => {
    const calls = mockApi(
      refreshAs(signedIn(COMPANY_ADMIN)),
      route('GET', '/departments', { status: 200, body: DEPARTMENTS }),
      route('GET', `/users/${USER.uuid}`, { status: 200, body: USER }),
      route('POST', `/users/${USER.uuid}/password`, { status: 200, body: USER }),
    );
    renderApp(`/admin/users/${USER.uuid}`);
    expect(screen.queryByRole('button', { name: /reset link/i })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Set password' }));
    const dialog = screen.getByRole('dialog', { name: 'Set password' });
    await userEvent.click(within(dialog).getByRole('button', { name: /Generate/ }));
    const generated = (within(dialog).getByLabelText('Password') as HTMLInputElement).value;
    expect(generated).toMatch(/^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);
    await userEvent.click(within(dialog).getByRole('checkbox'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Set password' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/password'))?.body).toEqual({
        password: generated,
        mustChangePassword: false,
      }),
    );
    expect(await screen.findByText(/Password set/)).toBeInTheDocument();
  });

  it('lets only a Super Admin delete a deactivated user, after choosing who gets their documents', async () => {
    const gone = { ...USER, status: 'deactivated' as const };
    const heir = {
      ...USER,
      uuid: '33333333-3333-4333-8333-333333333333',
      displayName: 'Ama Mensah',
      employeeId: 'HR-0002',
    };
    const calls = mockApi(
      refreshAs(
        signedIn({
          ...COMPANY_ADMIN,
          roles: [{ code: 'super_admin', name: 'Super Administrator', departmentId: null }],
        }),
      ),
      route('GET', '/departments', { status: 200, body: DEPARTMENTS }),
      route('GET', `/users/${USER.uuid}`, { status: 200, body: gone }),
      route('GET', '/users', { status: 200, body: { data: [gone, heir], total: 2 } }),
      route('DELETE', `/users/${USER.uuid}`, { status: 204 }),
    );
    const router = renderApp(`/admin/users/${USER.uuid}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete user' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete user permanently?' });
    const confirm = within(dialog).getByRole('button', { name: 'Delete user' });
    expect(confirm).toBeDisabled();
    await userEvent.selectOptions(
      within(dialog).getByLabelText('Give their documents to'),
      'Ama Mensah (HR-0002)',
    );
    expect(
      within(dialog).queryByRole('option', { name: new RegExp(USER.employeeId) }),
    ).not.toBeInTheDocument();
    await userEvent.type(
      within(dialog).getByLabelText(`Type ${USER.employeeId} to confirm`),
      USER.employeeId.toLowerCase(),
    );
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/users'));
    expect(calls.find((c) => c.method === 'DELETE')?.body).toEqual({ transferToUuid: heir.uuid });
  });

  it('does not offer Delete user to a Company Admin', async () => {
    mockApi(
      refreshAs(signedIn(COMPANY_ADMIN)),
      route('GET', '/departments', { status: 200, body: DEPARTMENTS }),
      route('GET', `/users/${USER.uuid}`, { status: 200, body: { ...USER, status: 'deactivated' } }),
    );
    renderApp(`/admin/users/${USER.uuid}`);
    expect(await screen.findByRole('button', { name: 'Reactivate account' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete user' })).not.toBeInTheDocument();
  });

  it('shows a department head only their own department', async () => {
    mockApi(
      refreshAs(
        signedIn({
          department: FIN,
          roles: [{ code: 'dept_head', name: 'Department Head', departmentId: 2 }],
          permissions: { 'admin.department_members.manage': 'department', 'admin.audit.view': 'department' },
        }),
      ),
      route('GET', '/departments', { status: 200, body: DEPARTMENTS }),
    );
    const router = renderApp('/admin');
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/departments'));
    const tabs = within(screen.getByRole('navigation', { name: 'Administration' }))
      .getAllByRole('link')
      .map((a) => a.textContent);
    expect(tabs).toEqual(['Departments', 'Groups', 'Activity log', 'Login history']);
    expect(await screen.findByText('Finance')).toBeInTheDocument();
    expect(screen.queryByText('Human Resources')).not.toBeInTheDocument();
    // Direct links to tabs they can't use bounce back.
    await router.navigate('/admin/users');
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/departments'));
  });

  it('renders the role matrix and lets a Super Admin edit a role', async () => {
    const roles = {
      data: [
        {
          code: 'super_admin',
          name: 'Super Administrator',
          description: null,
          rankLevel: 100,
          isSystem: true,
          permissions: { 'document.view': 'company' },
          userCount: 1,
        },
        {
          code: 'viewer',
          name: 'Viewer',
          description: null,
          rankLevel: 10,
          isSystem: true,
          permissions: { 'document.view': 'department' },
          userCount: 4,
        },
      ],
    };
    const calls = mockApi(
      refreshAs(
        signedIn({
          roles: [{ code: 'super_admin', name: 'Super Administrator', departmentId: null }],
          permissions: { 'admin.roles.manage': 'company', 'admin.users.manage': 'company' },
        }),
      ),
      route('GET', '/roles', { status: 200, body: roles }),
      route('PUT', '/roles/viewer/permissions', {
        status: 200,
        body: {
          ...roles.data[1],
          permissions: { 'document.view': 'department', 'document.download': 'department' },
        },
      }),
    );
    renderApp('/admin/roles');
    expect(await screen.findByRole('columnheader', { name: /Viewer/ })).toBeInTheDocument();
    // Super Admin column is never editable.
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await userEvent.selectOptions(screen.getByLabelText('Viewer: Download'), 'department');
    await userEvent.click(screen.getByRole('button', { name: 'Save Viewer' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
        permissions: { 'document.view': 'department', 'document.download': 'department' },
      }),
    );
    expect(await screen.findByText(/Viewer permissions saved/)).toBeInTheDocument();
  });
});
