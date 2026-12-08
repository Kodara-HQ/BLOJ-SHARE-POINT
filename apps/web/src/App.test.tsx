import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileIcon } from './components/library/FileIcon';
import { mockApi, refreshAs, renderApp, signedIn } from './test/renderApp';

function renderAt(path: string) {
  return renderApp(path);
}

describe('app shell', () => {
  beforeEach(() => {
    mockApi(refreshAs());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.cookie = 'dmcs_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  });

  it('renders every sidebar section from the brief, in order', async () => {
    renderAt('/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const labels = within(nav)
      .getAllByRole('link')
      .map((a) => a.textContent);
    expect(labels).toEqual([
      'Dashboard',
      'My Documents',
      'Company Documents',
      'Department Workspaces',
      'Shared With Me',
      'Shared By Me',
      'Recent Documents',
      'Favourites',
      'Approvals',
      'Notifications',
      'Recycle Bin',
    ]);
  });

  it('shows Administration only to people with administration tasks', async () => {
    mockApi(refreshAs(signedIn({ permissions: { 'admin.users.manage': 'company' } })));
    renderAt('/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Administration' })).toBeInTheDocument();
  });

  it('shows live system status from the API on the dashboard', async () => {
    renderAt('/');
    expect(await screen.findByText('Database')).toBeInTheDocument();
    expect(screen.getAllByText('Operational')).toHaveLength(2);
    expect(await screen.findByText('API v0.1.0')).toBeInTheDocument();
  });

  it('shows a degraded dependency when readiness returns 503', async () => {
    mockApi(refreshAs(), ({ path }) =>
      path === '/api/v1/health/ready'
        ? { status: 503, body: { status: 'degraded', checks: { database: 'fail', storage: 'ok' } } }
        : undefined,
    );
    renderAt('/');
    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
  });

  it('shows an error state with the request reference when the API fails', async () => {
    mockApi(refreshAs(), () => ({
      status: 500,
      body: {
        error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred', requestId: 'req-12345678' },
      },
    }));
    renderAt('/');
    expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent('An unexpected error occurred');
    expect(screen.getAllByText('req-12345678').length).toBeGreaterThan(0);
  });

  it('navigates between sections and marks the active link', async () => {
    renderAt('/');
    await userEvent.click(await screen.findByRole('link', { name: 'Approvals' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Approvals' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Approvals' })).toHaveAttribute('aria-current', 'page');
  });

  it('renders a not-found page for unknown routes', async () => {
    renderAt('/does-not-exist');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });
});

describe('FileIcon', () => {
  it.each([
    ['Budget.xlsx', 'excel', 'XLSX'],
    ['Policy.PDF', 'pdf', 'PDF'],
    ['deck.pptx', 'powerpoint', 'PPTX'],
    ['setup.exe', 'other', 'EXE'],
  ])('%s renders as %s with a text label', (name, kind, label) => {
    const { container } = render(<FileIcon filename={name} />);
    expect(container.querySelector(`[data-kind="${kind}"]`)).not.toBeNull();
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});
