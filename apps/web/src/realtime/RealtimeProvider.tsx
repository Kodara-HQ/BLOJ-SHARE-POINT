import { useQueryClient } from '@tanstack/react-query';
import { Bell, WifiOff, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { io, type Socket } from 'socket.io-client';
import { approvalKeys } from '../api/approvals';
import { notificationKeys } from '../api/notifications';
import { endSession, getAccessToken, refreshSession } from '../auth/session';
import { RealtimeContext, type RealtimeStatus } from './context';

interface Pushed {
  type: string;
  category: string;
  title: string;
  link: string | null;
}

/** Codes that mean the session itself is over; anything else is worth a token refresh. */
const FINAL = new Set(['SESSION_REVOKED', 'ACCOUNT_DISABLED', 'ACTION_REQUIRED']);

/**
 * One Socket.IO connection per signed-in tab (docs/04 §4). Pushes only tell the app what to
 * refetch; data still comes from the REST API. An expired access token is refreshed and the
 * socket reconnects; a revoked session signs the tab out.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  // Created once, connected while mounted.
  const [socket] = useState<Socket>(() =>
    io({
      path: '/socket.io',
      auth: (cb) => cb({ token: getAccessToken() }),
      reconnectionDelayMax: 10_000,
      autoConnect: false,
    }),
  );
  const [status, setStatus] = useState<RealtimeStatus>('connecting');
  const [toast, setToast] = useState<Pushed | null>(null);
  // Only mention a lost connection once it has lasted a few seconds.
  const [showOffline, setShowOffline] = useState(false);

  useEffect(() => {
    const s = socket;
    let retries = 0;
    const reauthenticate = async () => {
      if (retries++ >= 3) return;
      const res = await refreshSession();
      if (res) s.connect();
      else endSession();
    };

    let offlineTimer: ReturnType<typeof setTimeout> | undefined;
    const goneQuiet = () => {
      setStatus('reconnecting');
      clearTimeout(offlineTimer);
      offlineTimer = setTimeout(() => setShowOffline(true), 4_000);
    };

    s.on('connect', () => {
      retries = 0;
      clearTimeout(offlineTimer);
      setShowOffline(false);
      setStatus((prev) => {
        // Catch up on anything missed while disconnected.
        if (prev === 'reconnecting') void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
        return 'connected';
      });
    });
    s.on('disconnect', (reason) => {
      goneQuiet();
      // The server closed it: the access token expired (or the session ended; the refresh tells).
      if (reason === 'io server disconnect') void reauthenticate();
    });
    s.on('connect_error', (err) => {
      goneQuiet();
      const code = (err as Error & { data?: { code?: string } }).data?.code;
      if (code && FINAL.has(code)) endSession();
      else if (code) void reauthenticate(); // rejected by the server: no automatic retry
    });
    s.on('session:revoked', () => endSession());
    s.on('notification:new', (n: Pushed) => {
      void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
      if (n.category === 'approvals') void queryClient.invalidateQueries({ queryKey: approvalKeys.all });
      setToast(n);
    });
    s.on('notification:read', () => void queryClient.invalidateQueries({ queryKey: notificationKeys.all }));
    s.connect();
    return () => {
      clearTimeout(offlineTimer);
      for (const e of [
        'connect',
        'disconnect',
        'connect_error',
        'session:revoked',
        'notification:new',
        'notification:read',
      ])
        s.off(e);
      s.disconnect();
    };
  }, [socket, queryClient]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6_000);
    return () => clearTimeout(t);
  }, [toast]);

  return (
    <RealtimeContext.Provider value={{ socket, status }}>
      {showOffline && (
        <div
          role="status"
          className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-2 bg-amber-100 px-3 py-1 text-xs font-medium text-amber-900"
        >
          <WifiOff className="size-3.5" aria-hidden /> Reconnecting… Live updates are paused.
        </div>
      )}
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed right-4 bottom-4 z-50 w-80 max-w-[calc(100vw-2rem)]"
      >
        {toast && (
          <div className="pointer-events-auto flex items-start gap-3 rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card p-3 text-sm shadow-lg">
            <Bell className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-slate-900">{toast.title}</p>
              {toast.link && (
                <Link
                  to={toast.link}
                  className="mt-1 inline-block text-xs font-medium text-brand-700 hover:underline"
                  onClick={() => setToast(null)}
                >
                  Open
                </Link>
              )}
            </div>
            <button
              type="button"
              className="rounded p-0.5 text-slate-400 hover:bg-slate-100"
              onClick={() => setToast(null)}
              aria-label="Dismiss"
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>
        )}
      </div>
    </RealtimeContext.Provider>
  );
}
