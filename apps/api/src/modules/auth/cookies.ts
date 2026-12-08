import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import type { Env } from '../../config/env.js';
import { safeEqual } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { randomToken } from '../../lib/crypto.js';

export const REFRESH_COOKIE = 'dmcs_rt';
export const CSRF_COOKIE = 'dmcs_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const REFRESH_PATH = '/api/v1/auth';

function secure(env: Pick<Env, 'PUBLIC_BASE_URL' | 'NODE_ENV'>): boolean {
  return env.NODE_ENV === 'production' || env.PUBLIC_BASE_URL.startsWith('https://');
}

/** Refresh token: HttpOnly, only sent to the auth endpoints. CSRF token: readable by the SPA (double submit). */
export function setSessionCookies(
  res: Response,
  env: Pick<Env, 'PUBLIC_BASE_URL' | 'NODE_ENV'>,
  refreshToken: string,
  expiresAt: Date,
): void {
  const base: CookieOptions = { secure: secure(env), sameSite: 'strict', expires: expiresAt };
  res.cookie(REFRESH_COOKIE, refreshToken, { ...base, httpOnly: true, path: REFRESH_PATH });
  res.cookie(CSRF_COOKIE, randomToken(24), { ...base, httpOnly: false, path: '/' });
}

export function clearSessionCookies(res: Response, env: Pick<Env, 'PUBLIC_BASE_URL' | 'NODE_ENV'>): void {
  res.clearCookie(REFRESH_COOKIE, {
    secure: secure(env),
    sameSite: 'strict',
    httpOnly: true,
    path: REFRESH_PATH,
  });
  res.clearCookie(CSRF_COOKIE, { secure: secure(env), sameSite: 'strict', path: '/' });
}

export function refreshTokenOf(req: Request): string | undefined {
  const value: unknown = req.cookies?.[REFRESH_COOKIE];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Double-submit CSRF check for the cookie-authenticated endpoints (refresh, logout). */
export const requireCsrf: RequestHandler = (req, _res, next) => {
  const cookie: unknown = req.cookies?.[CSRF_COOKIE];
  const header = req.get(CSRF_HEADER);
  if (typeof cookie !== 'string' || !header || !safeEqual(cookie, header)) {
    throw new AppError(403, 'CSRF_FAILED', 'Security check failed. Reload the page and try again.');
  }
  next();
};
