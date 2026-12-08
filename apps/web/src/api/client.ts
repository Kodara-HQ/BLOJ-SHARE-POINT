import { csrfToken, endSession, getAccessToken, refreshSession } from '../auth/session';

/** Error envelope returned by the API (docs/04 §1). */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly requestId?: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const BASE = '/api/v1';
/** Codes meaning the session is gone for good: the user must sign in again. */
const SESSION_ENDED = new Set(['SESSION_REVOKED', 'SESSION_EXPIRED', 'ACCOUNT_DISABLED']);

function isErrorBody(value: unknown): value is ApiErrorBody {
  return typeof value === 'object' && value !== null && 'error' in value;
}

export interface RequestOptions {
  body?: unknown;
  signal?: AbortSignal;
  /** Non-2xx statuses whose body should be returned instead of thrown (e.g. 503 readiness). */
  allowStatuses?: number[];
  /** Send the CSRF header (cookie-authenticated endpoints). */
  csrf?: boolean;
}

async function send(method: string, path: string, opts: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = getAccessToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.csrf) headers['X-CSRF-Token'] = csrfToken();
  try {
    return await fetch(`${BASE}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check your connection or VPN.');
  }
}

/**
 * JSON request with automatic access-token refresh: on 401 TOKEN_EXPIRED it refreshes once
 * (single-flight) and retries. A definitively ended session notifies the AuthProvider.
 */
export async function apiRequest<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  let res = await send(method, path, opts);
  let body: unknown = res.status === 204 ? undefined : await res.json().catch(() => undefined);

  if (res.status === 401 && isErrorBody(body) && body.error.code === 'TOKEN_EXPIRED') {
    const refreshed = await refreshSession();
    if (!refreshed) {
      endSession();
    } else {
      res = await send(method, path, opts);
      body = res.status === 204 ? undefined : await res.json().catch(() => undefined);
    }
  }

  if (res.ok || opts.allowStatuses?.includes(res.status)) return body as T;
  if (isErrorBody(body)) {
    if (res.status === 401 && SESSION_ENDED.has(body.error.code)) endSession();
    throw new ApiError(
      res.status,
      body.error.code,
      body.error.message,
      body.error.requestId,
      body.error.details,
    );
  }
  throw new ApiError(res.status, 'HTTP_ERROR', `The server responded with ${res.status}`);
}

export const apiGet = <T>(path: string, opts?: Omit<RequestOptions, 'body'>) =>
  apiRequest<T>('GET', path, opts);
export const apiPost = <T>(path: string, body?: unknown, opts?: RequestOptions) =>
  apiRequest<T>('POST', path, { ...opts, body });
export const apiPatch = <T>(path: string, body?: unknown) => apiRequest<T>('PATCH', path, { body });
export const apiPut = <T>(path: string, body?: unknown) => apiRequest<T>('PUT', path, { body });
export const apiDelete = <T>(path: string, body?: unknown) => apiRequest<T>('DELETE', path, { body });

/** Human-readable message for any thrown error. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}
