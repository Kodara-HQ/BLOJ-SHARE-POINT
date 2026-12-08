import type { Request, RequestHandler } from 'express';
import type { AppContext } from '../../context.js';
import { AppError } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import type { UserRow } from '../users/users.repo.js';
import type { Knex } from 'knex';
import { TokenError, type AccessClaims, type Restriction } from './tokens.js';

export interface AuthState {
  user: UserRow;
  /** Session family id (stable for one login). */
  familyId: string;
  restrictions: Restriction[];
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthState;
  }
}

export function requestMeta(req: Request): RequestMeta {
  return { ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null };
}

/** The authenticated state; only call after `authenticate`. */
export function authOf(req: Request): AuthState {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth;
}

/** The user behind a verified access token, if its session is still live (any status). */
export function sessionUser(
  db: Knex,
  claims: Pick<AccessClaims, 'sub' | 'sid'>,
): Promise<UserRow | undefined> {
  return db<UserRow>('users as u')
    .join('sessions as s', 's.user_id', 'u.id')
    .where({ 'u.uuid': claims.sub, 's.family_id': claims.sid })
    .whereNull('s.revoked_at')
    .where('s.expires_at', '>', new Date())
    .first('u.*');
}

/**
 * Verifies the Bearer access token AND that its session is still live and the user active.
 * The DB check makes logout, "sign out everywhere" and deactivation take effect immediately.
 */
export function authenticate(ctx: AppContext, opts: { allowRestricted?: boolean } = {}): RequestHandler {
  return async (req, _res, next) => {
    const header = req.get('authorization');
    const match = header?.match(/^Bearer ([A-Za-z0-9._-]+)$/);
    if (!match) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');

    let claims;
    try {
      claims = await ctx.tokens.verifyAccess(match[1]!);
    } catch (err) {
      if (err instanceof TokenError && err.reason === 'expired') {
        throw new AppError(401, 'TOKEN_EXPIRED', 'Access token expired');
      }
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    const user = await sessionUser(ctx.db, claims);
    if (!user) throw new AppError(401, 'SESSION_REVOKED', 'Your session has ended. Please sign in again.');
    if (user.status !== 'active') throw new AppError(401, 'ACCOUNT_DISABLED', 'This account is not active');

    if (claims.rst.length && !opts.allowRestricted) {
      throw new AppError(403, 'ACTION_REQUIRED', 'Complete the required account setup first', {
        restrictions: claims.rst,
      });
    }
    req.auth = { user, familyId: claims.sid, restrictions: claims.rst };
    next();
  };
}
