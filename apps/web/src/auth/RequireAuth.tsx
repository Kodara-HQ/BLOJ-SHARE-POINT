import { Loader2 } from 'lucide-react';
import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router';
import { useAuth } from './context';
import { safeNext } from './safeNext';

export function FullPageSpinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex h-dvh items-center justify-center" role="status" aria-live="polite">
      <Loader2 className="size-6 animate-spin text-brand-600" aria-hidden />
      <span className="sr-only">{label}</span>
    </div>
  );
}

/**
 * Gate for signed-in areas. `mode="setup"` is for the forced account-setup screens, which are
 * reachable while the session still has restrictions; everything else requires a full session.
 */
export function RequireAuth({ mode = 'full' }: { mode?: 'full' | 'setup' }) {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <FullPageSpinner label="Checking your session…" />;
  if (status === 'anonymous' || !user) {
    const next = location.pathname + location.search;
    return <Navigate to={`/login${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`} replace />;
  }
  if (mode === 'full') {
    if (user.restrictions.includes('password_change'))
      return <Navigate to="/account-setup/password" replace />;
    if (user.restrictions.includes('mfa_setup')) return <Navigate to="/account-setup/mfa" replace />;
  }
  if (mode === 'setup' && user.restrictions.length === 0) return <Navigate to="/" replace />;
  return <Outlet />;
}

/** Only for signed-out pages (login, reset): bounce signed-in users to the app. */
export function RedirectIfAuthenticated() {
  const { status } = useAuth();
  const [params] = useSearchParams();
  if (status === 'loading') return <FullPageSpinner />;
  // Also the hand-off after a successful sign-in: continue to the page the user asked for.
  if (status === 'authenticated') return <Navigate to={safeNext(params.get('next'))} replace />;
  return <Outlet />;
}
