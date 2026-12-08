import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeNext } from './safeNext';
import { describeUserAgent } from '../lib/userAgent';
import {
  mockApi,
  refreshAs,
  renderApp,
  signedIn,
  signedOut,
  TEST_USER,
  type Handler,
} from '../test/renderApp';

const route =
  (method: string, path: string, reply: ReturnType<Handler>): Handler =>
  (req) =>
    req.method === method && req.path === `/api/v1${path}` ? reply : undefined;

afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = 'dmcs_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
});

describe('route guards', () => {
  it('sends signed-out visitors to the login page and remembers where they were going', async () => {
    mockApi(signedOut);
    const router = renderApp('/approvals?tab=mine');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent('/approvals?tab=mine')}`);
  });

  it('does not attempt a refresh when the browser holds no session cookies', async () => {
    const calls = mockApi(refreshAs());
    renderApp('/', { csrfCookie: false });
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/v1/auth/refresh')).toBe(false);
  });

  it('forces a password change before anything else', async () => {
    mockApi(refreshAs(signedIn({ restrictions: ['password_change', 'mfa_setup'] })));
    const router = renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Choose your own password' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/account-setup/password');
  });

  it('forces MFA enrolment once the password is done', async () => {
    mockApi(
      refreshAs(signedIn({ restrictions: ['mfa_setup'] })),
      route('POST', '/auth/mfa/setup', {
        status: 200,
        body: {
          secret: 'JBSWY3DPEHPK3PXP',
          otpauthUrl: 'otpauth://x',
          qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
        },
      }),
    );
    renderApp('/documents');
    expect(await screen.findByRole('heading', { name: 'Set up two-step verification' })).toBeInTheDocument();
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /QR code/ })).toHaveAttribute(
      'src',
      expect.stringMatching(/^data:image\/svg\+xml/),
    );
  });

  it('keeps signed-in users away from the login page and setup pages', async () => {
    mockApi(refreshAs());
    const router = renderApp('/login');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    await router.navigate('/account-setup/mfa');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });
});

describe('login', () => {
  it('signs in with a password and continues to the requested page', async () => {
    const calls = mockApi(signedOut, route('POST', '/auth/login', signedIn()));
    const router = renderApp('/login?next=%2Fapprovals');
    await userEvent.type(await screen.findByLabelText('Email'), 'ama.mensah@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/approvals'));
    expect(calls.find((c) => c.path === '/api/v1/auth/login')?.body).toEqual({
      email: 'ama.mensah@example.com',
      password: 'correct horse battery',
    });
  });

  it('asks for a TOTP code when MFA is required, with a recovery-code fallback', async () => {
    const calls = mockApi(
      signedOut,
      route('POST', '/auth/login', {
        status: 200,
        body: { mfaRequired: true, mfaToken: 'challenge-token-123' },
      }),
      route('POST', '/auth/mfa/verify', signedIn({ mfaEnabled: true })),
    );
    const router = renderApp('/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'ama.mensah@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { name: 'Two-step verification' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Use a recovery code' }));
    await userEvent.type(screen.getByLabelText('Recovery code'), 'ABCD-EFGH');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(calls.find((c) => c.path === '/api/v1/auth/mfa/verify')?.body).toEqual({
      mfaToken: 'challenge-token-123',
      recoveryCode: 'ABCD-EFGH',
    });
  });

  it('explains a locked account with the wait time', async () => {
    mockApi(
      signedOut,
      route('POST', '/auth/login', {
        status: 423,
        body: { error: { code: 'ACCOUNT_LOCKED', message: 'Locked', details: { retryAfterSeconds: 600 } } },
      }),
    );
    renderApp('/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'ama.mensah@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again in 10 minutes');
  });

  it('shows the server message for wrong credentials', async () => {
    mockApi(
      signedOut,
      route('POST', '/auth/login', {
        status: 401,
        body: { error: { code: 'INVALID_CREDENTIALS', message: 'Incorrect email or password' } },
      }),
    );
    renderApp('/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'ama.mensah@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect email or password');
  });

  it.each([
    ['/approvals', '/approvals'],
    ['//evil.example.com', '/'],
    ['/\\evil.example.com', '/'],
    ['https://evil.example.com', '/'],
    [null, '/'],
  ])('only follows same-site next=%s', (next, expected) => {
    expect(safeNext(next)).toBe(expected);
  });
});

describe('password reset', () => {
  it('reads the token from the URL fragment and lists policy problems', async () => {
    const calls = mockApi(
      signedOut,
      route('POST', '/auth/password/reset', {
        status: 400,
        body: {
          error: {
            code: 'WEAK_PASSWORD',
            message: 'Choose a stronger password',
            details: ['Use at least 12 characters'],
          },
        },
      }),
    );
    renderApp('/reset-password#token=reset-token-abcdefghijklmnop');
    await userEvent.type(await screen.findByLabelText('New password'), 'short');
    await userEvent.type(screen.getByLabelText('Confirm new password'), 'short');
    await userEvent.click(screen.getByRole('button', { name: 'Set new password' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Choose a stronger password');
    expect(within(alert).getByText('Use at least 12 characters')).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/api/v1/auth/password/reset')?.body).toEqual({
      token: 'reset-token-abcdefghijklmnop',
      newPassword: 'short',
    });
  });

  it('blocks submission when the confirmation does not match', async () => {
    mockApi(signedOut);
    renderApp('/reset-password#token=reset-token-abcdefghijklmnop');
    await userEvent.type(await screen.findByLabelText('New password'), 'violet-tractor-umbrella');
    await userEvent.type(screen.getByLabelText('Confirm new password'), 'violet-tractor-umbrellx');
    expect(screen.getByText('Passwords do not match')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set new password' })).toBeDisabled();
  });

  it('confirms a forgot-password request without revealing whether the account exists', async () => {
    mockApi(signedOut, route('POST', '/auth/password/forgot', { status: 202, body: { message: 'ok' } }));
    renderApp('/forgot-password');
    await userEvent.type(await screen.findByLabelText('Email'), 'someone@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByText(/If an account exists for someone@example.com/)).toBeInTheDocument();
  });
});

describe('session handling', () => {
  it('refreshes once and retries when the access token has expired', async () => {
    let healthCalls = 0;
    let refreshes = 0;
    const calls = mockApi(
      (req) => {
        if (req.path !== '/api/v1/auth/refresh') return undefined;
        refreshes++;
        return refreshes === 1
          ? signedIn()
          : { status: 200, body: { accessToken: 'second-token', expiresIn: 900, user: TEST_USER } };
      },
      (req) => {
        if (req.path !== '/api/v1/health') return undefined;
        healthCalls++;
        return healthCalls === 1
          ? { status: 401, body: { error: { code: 'TOKEN_EXPIRED', message: 'expired' } } }
          : { status: 200, body: { status: 'ok', version: '0.1.0', uptimeSeconds: 1 } };
      },
    );
    renderApp('/');
    expect(await screen.findByText('API v0.1.0')).toBeInTheDocument();
    expect(refreshes).toBe(2);
    expect(
      calls
        .filter((c) => c.path === '/api/v1/health')
        .at(-1)
        ?.headers.get('Authorization'),
    ).toBe('Bearer second-token');
  });

  it('sends the CSRF cookie value with refresh and sign-out, then returns to login', async () => {
    document.cookie = 'dmcs_csrf=csrf-abc; path=/';
    const calls = mockApi(refreshAs(), route('POST', '/auth/logout', { status: 204 }));
    const router = renderApp('/');
    await userEvent.click(await screen.findByRole('button', { name: /Account menu for Ama Mensah/ }));
    expect(screen.getByText('Finance')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(calls.find((c) => c.path === '/api/v1/auth/refresh')?.headers.get('X-CSRF-Token')).toBe(
      'csrf-abc',
    );
    expect(calls.find((c) => c.path === '/api/v1/auth/logout')?.headers.get('X-CSRF-Token')).toBe('csrf-abc');
  });

  it('signs the user out when the server reports the session was revoked', async () => {
    mockApi(
      refreshAs(),
      route('GET', '/health', {
        status: 401,
        body: { error: { code: 'SESSION_REVOKED', message: 'revoked' } },
      }),
    );
    const router = renderApp('/');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });
});

describe('security page', () => {
  it('lists sessions and revokes another device', async () => {
    const sessions = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        ipAddress: '10.8.0.2',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130 Edg/130',
        signedInAt: '2026-12-01T08:00:00Z',
        lastActiveAt: '2026-12-08T08:00:00Z',
        expiresAt: '2026-12-15T08:00:00Z',
        current: true,
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        ipAddress: '10.8.0.7',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
        signedInAt: '2026-12-02T08:00:00Z',
        lastActiveAt: '2026-12-07T08:00:00Z',
        expiresAt: '2026-12-14T08:00:00Z',
        current: false,
      },
    ];
    const calls = mockApi(
      refreshAs(),
      route('GET', '/auth/mfa', { status: 200, body: { enabled: false, recoveryCodesRemaining: 0 } }),
      route('GET', '/auth/sessions', { status: 200, body: { data: sessions } }),
      route('GET', '/me/login-history', { status: 200, body: { data: [] } }),
      route('DELETE', `/auth/sessions/${sessions[1]!.id}`, { status: 204 }),
    );
    renderApp('/account/security');
    expect(await screen.findByText('Edge on Windows')).toBeInTheDocument();
    expect(screen.getByText('This device')).toBeInTheDocument();
    expect(screen.getByText('Safari on iOS')).toBeInTheDocument();
    expect(screen.getByText(/Off\. Add a code/)).toBeInTheDocument();
    // Only the other device gets a sign-out button.
    const buttons = screen.getAllByRole('button', { name: 'Sign out' });
    expect(buttons).toHaveLength(1);
    await userEvent.click(buttons[0]!);
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'DELETE' && c.path.endsWith(sessions[1]!.id))).toBe(true),
    );
  });
});

describe('describeUserAgent', () => {
  it.each([
    [null, 'Unknown device'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Firefox/131.0', 'Firefox on macOS'],
    ['Mozilla/5.0 (Linux; Android 15) Chrome/130 Mobile', 'Chrome on Android'],
  ])('%s → %s', (ua, expected) => {
    expect(describeUserAgent(ua)).toBe(expected);
  });
});
