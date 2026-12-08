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

function isErrorBody(value: unknown): value is ApiErrorBody {
  return typeof value === 'object' && value !== null && 'error' in value;
}

/**
 * Minimal JSON fetch wrapper. Phase 2 adds the Bearer token and single-flight refresh.
 * `allowStatuses` lets callers read bodies of expected non-2xx responses (e.g. 503 readiness).
 */
export async function apiGet<T>(
  path: string,
  init: { signal?: AbortSignal; allowStatuses?: number[] } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      signal: init.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check your connection or VPN.');
  }
  const body: unknown = await res.json().catch(() => undefined);
  if (res.ok || init.allowStatuses?.includes(res.status)) return body as T;
  if (isErrorBody(body)) {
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
