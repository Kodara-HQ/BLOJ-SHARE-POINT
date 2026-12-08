import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import { createQueryClient } from '../api/queryClient';
import { AuthProvider } from '../auth/AuthProvider';
import { setAccessToken } from '../auth/session';
import type { Me } from '../auth/types';
import { routes } from '../router';

export interface MockRequest {
  method: string;
  path: string;
  body: unknown;
  headers: Headers;
}
export type MockReply = { status: number; body?: unknown } | undefined;
export type Handler = (req: MockRequest) => MockReply;

export const TEST_USER: Me = {
  uuid: '6f1c2f7e-0000-4000-8000-000000000001',
  employeeId: 'FIN-0042',
  email: 'ama.mensah@example.com',
  firstName: 'Ama',
  lastName: 'Mensah',
  displayName: 'Ama Mensah',
  jobTitle: 'Accountant',
  phone: null,
  department: { id: 2, code: 'FIN', name: 'Finance' },
  roles: [{ code: 'employee', name: 'Employee', departmentId: null }],
  permissions: { 'document.view': 'department' },
  mfaEnabled: false,
  lastLoginAt: null,
  restrictions: [],
};

export const signedIn = (user: Partial<Me> = {}): MockReply => ({
  status: 200,
  body: { accessToken: 'test-access-token', expiresIn: 900, user: { ...TEST_USER, ...user } },
});

const HEALTH: Handler = ({ path }) =>
  path === '/api/v1/health/ready'
    ? { status: 200, body: { status: 'ok', checks: { database: 'ok', storage: 'ok' } } }
    : path === '/api/v1/health'
      ? { status: 200, body: { status: 'ok', version: '0.1.0', uptimeSeconds: 1 } }
      : undefined;

/**
 * Stubs fetch with the given handlers (first non-undefined reply wins; health endpoints are
 * answered by default) and returns the recorded requests.
 */
export function mockApi(...handlers: Handler[]): MockRequest[] {
  const calls: MockRequest[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), 'http://localhost');
      const req: MockRequest = {
        method: (init.method ?? 'GET').toUpperCase(),
        path: url.pathname,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
        headers: new Headers(init.headers),
      };
      calls.push(req);
      for (const h of [...handlers, HEALTH]) {
        const reply = h(req);
        if (reply) {
          return reply.status === 204
            ? new Response(null, { status: 204 })
            : new Response(JSON.stringify(reply.body ?? {}), {
                status: reply.status,
                headers: { 'Content-Type': 'application/json' },
              });
        }
      }
      return new Response(
        JSON.stringify({
          error: { code: 'ROUTE_NOT_FOUND', message: `No mock for ${req.method} ${req.path}` },
        }),
        {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }),
  );
  return calls;
}

/** `/auth/refresh` answers as signed in (optionally as a specific user). */
export const refreshAs =
  (reply: MockReply = signedIn()): Handler =>
  ({ method, path }) =>
    method === 'POST' && path === '/api/v1/auth/refresh' ? reply : undefined;

export const signedOut: Handler = refreshAs({
  status: 401,
  body: { error: { code: 'REFRESH_INVALID', message: 'Signed out' } },
});

export function renderApp(path: string, { csrfCookie = true } = {}) {
  setAccessToken(null);
  // A browser holding a session also holds the readable CSRF cookie issued with it.
  if (csrfCookie && !document.cookie.includes('dmcs_csrf=')) document.cookie = 'dmcs_csrf=test-csrf; path=/';
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = createQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return router;
}
