import type { PermissionCode } from '@dmcs/shared';
import type { NextFunction, Request, Response } from 'express';
import type { AppContext } from '../../context.js';
import { forbidden } from '../../lib/errors.js';
import { authOf } from '../auth/auth.middleware.js';
import { adminScope, loadPrincipal, type Principal } from './principal.js';

declare module 'express-serve-static-core' {
  interface Request {
    principal?: Promise<Principal>;
  }
}

/** The signed-in user's principal, loaded once per request. Requires `authenticate` first. */
export function principalOf(ctx: AppContext, req: Request): Promise<Principal> {
  req.principal ??= loadPrincipal(ctx.db, authOf(req).user.id);
  return req.principal;
}

/** Rejects with 403 unless the user holds `code` at any scope (finer checks happen in services). */
export function requirePermission(ctx: AppContext, ...anyOf: PermissionCode[]) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const p = await principalOf(ctx, req);
      if (!anyOf.some((code) => adminScope(p, code))) throw forbidden();
      next();
    } catch (err) {
      next(err);
    }
  };
}
