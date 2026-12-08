import { createContext, useContext } from 'react';
import type { Me } from './types';

export type Status = 'loading' | 'authenticated' | 'anonymous';

export type LoginOutcome = { kind: 'signed_in' } | { kind: 'mfa_required'; mfaToken: string };

export interface AuthContextValue {
  status: Status;
  user: Me | null;
  login(employeeId: string, password: string): Promise<LoginOutcome>;
  verifyMfa(mfaToken: string, input: { code?: string; recoveryCode?: string }): Promise<void>;
  logout(): Promise<void>;
  /** Re-reads the session (new restrictions after a password change or MFA enrolment). */
  reload(): Promise<void>;
  setUser(user: Me): void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** The signed-in user; only use below <RequireAuth>. */
export function useMe(): Me {
  const { user } = useAuth();
  if (!user) throw new Error('useMe used outside an authenticated route');
  return user;
}
