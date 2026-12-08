import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { apiPost } from '../api/client';
import { endSession, onSessionEnded, refreshSession, setAccessToken, type AuthResponse } from './session';
import { AuthContext, type AuthContextValue, type Status } from './context';
import type { Me } from './types';

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUserState] = useState<Me | null>(null);

  const apply = useCallback((res: AuthResponse | null) => {
    if (res) {
      setAccessToken(res.accessToken);
      setUserState(res.user);
      setStatus('authenticated');
    } else {
      setAccessToken(null);
      setUserState(null);
      setStatus('anonymous');
    }
  }, []);

  // Restore the session from the refresh cookie on page load.
  useEffect(() => {
    let cancelled = false;
    void refreshSession().then((res) => {
      if (!cancelled) apply(res);
    });
    return () => {
      cancelled = true;
    };
  }, [apply]);

  useEffect(
    () =>
      onSessionEnded(() => {
        queryClient.clear();
        apply(null);
      }),
    [apply, queryClient],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      async login(employeeId, password) {
        const res = await apiPost<AuthResponse | { mfaRequired: true; mfaToken: string }>('/auth/login', {
          employeeId,
          password,
        });
        if ('mfaRequired' in res) return { kind: 'mfa_required', mfaToken: res.mfaToken };
        apply(res);
        return { kind: 'signed_in' };
      },
      async verifyMfa(mfaToken, input) {
        apply(await apiPost<AuthResponse>('/auth/mfa/verify', { mfaToken, ...input }));
      },
      async logout() {
        try {
          await apiPost('/auth/logout', undefined, { csrf: true });
        } finally {
          endSession();
        }
      },
      async reload() {
        apply(await refreshSession());
      },
      setUser: setUserState,
    }),
    [status, user, apply],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
