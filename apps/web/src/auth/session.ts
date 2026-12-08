/**
 * In-memory session state. The access token never touches localStorage (XSS-stealable);
 * the refresh token lives in an HttpOnly cookie the browser sends only to /api/v1/auth.
 */
import type { Me } from './types';

export interface AuthResponse {
  accessToken: string;
  expiresIn: number;
  user: Me;
}

let accessToken: string | null = null;
let inflight: Promise<AuthResponse | null> | null = null;
const endedListeners = new Set<() => void>();

export const getAccessToken = () => accessToken;
export const setAccessToken = (token: string | null) => {
  accessToken = token;
};

export function onSessionEnded(listener: () => void): () => void {
  endedListeners.add(listener);
  return () => endedListeners.delete(listener);
}

export function endSession(): void {
  accessToken = null;
  for (const l of endedListeners) l();
}

export function csrfToken(): string {
  const match = document.cookie.match(/(?:^|;\s*)dmcs_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]!) : '';
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Network failures resolve to null (treated as signed out) rather than hanging the app. */
async function doRefresh(): Promise<AuthResponse | null> {
  // The CSRF cookie is issued together with the refresh cookie; without it there is no session
  // to restore, so skip a request that could only fail.
  if (!csrfToken()) {
    accessToken = null;
    return null;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
    });
    if (res.ok) {
      const body = (await res.json()) as AuthResponse;
      accessToken = body.accessToken;
      return body;
    }
    const code = ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    // Another tab rotated the cookie first; the browser already holds the new one, so retry.
    if (code === 'REFRESH_SUPERSEDED') {
      await sleep(150 * (attempt + 1));
      continue;
    }
    break;
  }
  accessToken = null;
  return null;
}

/**
 * Single-flight refresh. Within a tab concurrent callers share one request; across tabs the
 * Web Locks API serialises refreshes so rotation never looks like token theft.
 */
export function refreshSession(): Promise<AuthResponse | null> {
  if (!inflight) {
    const run = (): Promise<AuthResponse | null> => doRefresh().catch(() => null);
    const locked: Promise<AuthResponse | null> =
      typeof navigator !== 'undefined' && navigator.locks
        ? // lib.dom types the result as Promise<Promise<T>>; at runtime it resolves to T.
          (navigator.locks.request('dmcs-session-refresh', run) as unknown as Promise<AuthResponse | null>)
        : run();
    const current = locked.finally(() => {
      inflight = null;
    });
    inflight = current;
    return current;
  }
  return inflight;
}
