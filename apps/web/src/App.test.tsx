import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from './api/queryClient';
import { FileIcon } from './components/library/FileIcon';
import { routes } from './router';

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = createQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

function mockFetch(handler: (url: string) => { status: number; body: unknown }) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const { status, body } = handler(String(input));
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    }),
  );
}

describe('app shell', () => {
  beforeEach(() => {
    mockFetch((url) =>
      url.endsWith('/health/ready')
        ? { status: 200, body: { status: 'ok', checks: { database: 'ok', storage: 'ok' } } }
        : { status: 200, body: { status: 'ok', version: '0.1.0', uptimeSeconds: 1 } },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('renders every sidebar section from the brief, in order', () => {
    renderAt('/');
    const nav = screen.getByRole('navigation', { name: 'Main' });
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
      'Administration',
    ]);
  });

  it('shows live system status from the API on the dashboard', async () => {
    renderAt('/');
    expect(await screen.findByText('Database')).toBeInTheDocument();
    expect(screen.getAllByText('Operational')).toHaveLength(2);
    expect(await screen.findByText('API v0.1.0')).toBeInTheDocument();
  });

  it('shows a degraded dependency when readiness returns 503', async () => {
    mockFetch((url) =>
      url.endsWith('/health/ready')
        ? { status: 503, body: { status: 'degraded', checks: { database: 'fail', storage: 'ok' } } }
        : { status: 200, body: { status: 'ok', version: '0.1.0', uptimeSeconds: 1 } },
    );
    renderAt('/');
    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
  });

  it('shows an error state with the request reference when the API fails', async () => {
    mockFetch(() => ({
      status: 500,
      body: {
        error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred', requestId: 'req-12345678' },
      },
    }));
    renderAt('/');
    expect(await screen.findByRole('alert')).toHaveTextContent('An unexpected error occurred');
    expect(screen.getByText('req-12345678')).toBeInTheDocument();
  });

  it('navigates between sections and marks the active link', async () => {
    renderAt('/');
    await userEvent.click(screen.getByRole('link', { name: 'Approvals' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Approvals' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Approvals' })).toHaveAttribute('aria-current', 'page');
  });

  it('renders a not-found page for unknown routes', () => {
    renderAt('/does-not-exist');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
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
