import { Router, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { validate, validated } from '../../middleware/validate.js';
import { authenticate, authOf, requestMeta } from './auth.middleware.js';
import { AuthService, type SessionGrant } from './auth.service.js';
import { clearSessionCookies, refreshTokenOf, requireCsrf, setSessionCookies } from './cookies.js';
import { PASSWORD_MAX_LENGTH } from './passwords.js';

export interface AuthRouterOptions {
  /** Login + MFA attempts per IP per minute. */
  loginPerMinute?: number;
  /** Password-reset requests per IP per 15 minutes. */
  resetPer15Minutes?: number;
}

const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(1).max(PASSWORD_MAX_LENGTH);
/** Any text up to the column size: unknown or malformed IDs fail like a wrong password. */
const employeeId = z.string().trim().min(1).max(64);

const schemas = {
  login: { body: z.object({ employeeId, password }) },
  mfaVerify: {
    body: z
      .object({
        mfaToken: z.string().min(10).max(2000),
        code: z
          .string()
          .regex(/^\d{6}$/)
          .optional(),
        recoveryCode: z.string().min(8).max(20).optional(),
      })
      .refine((b) => Boolean(b.code) !== Boolean(b.recoveryCode), 'Provide either code or recoveryCode'),
  },
  forgot: { body: z.object({ email }) },
  reset: { body: z.object({ token: z.string().min(20).max(200), newPassword: password }) },
  change: { body: z.object({ currentPassword: password, newPassword: password }) },
  mfaConfirm: { body: z.object({ code: z.string().regex(/^\d{6}$/) }) },
  mfaDisable: { body: z.object({ password, code: z.string().regex(/^\d{6}$/) }) },
  passwordOnly: { body: z.object({ password }) },
  sessionId: { params: z.object({ id: z.string().uuid() }) },
};

function limiter(limit: number, windowMs: number) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many attempts. Wait a moment and try again.',
          requestId: String(req.id),
        },
      });
    },
  });
}

export function authRouter(ctx: AppContext, opts: AuthRouterOptions = {}): Router {
  const router = Router();
  const auth = new AuthService(ctx);
  const loginLimiter = limiter(opts.loginPerMinute ?? 10, 60_000);
  const resetLimiter = limiter(opts.resetPer15Minutes ?? 5, 15 * 60_000);
  const signedIn = authenticate(ctx, { allowRestricted: true });
  const fullAccess = authenticate(ctx);

  const sendGrant = (res: Response, grant: SessionGrant) => {
    setSessionCookies(res, ctx.env, grant.refreshToken, grant.sessionExpiresAt);
    res.json({ accessToken: grant.accessToken, expiresIn: grant.expiresIn, user: grant.user });
  };

  router.post('/auth/login', loginLimiter, validate(schemas.login), async (req, res) => {
    const { body } = validated<typeof schemas.login>(req);
    const result = await auth.login(body.employeeId, body.password, requestMeta(req));
    if (result.kind === 'mfa_required') {
      res.json({ mfaRequired: true, mfaToken: result.mfaToken });
      return;
    }
    sendGrant(res, result);
  });

  router.post('/auth/mfa/verify', loginLimiter, validate(schemas.mfaVerify), async (req, res) => {
    const { body } = validated<typeof schemas.mfaVerify>(req);
    sendGrant(res, await auth.verifyMfa(body.mfaToken, body, requestMeta(req)));
  });

  router.post('/auth/refresh', requireCsrf, async (req, res) => {
    const token = refreshTokenOf(req);
    if (!token) {
      res
        .status(401)
        .json({ error: { code: 'NO_SESSION', message: 'Not signed in', requestId: String(req.id) } });
      return;
    }
    try {
      sendGrant(res, await auth.refresh(token, requestMeta(req)));
    } catch (err) {
      // Keep the cookie for a superseded refresh (another tab rotated it); clear it otherwise.
      if (!(err instanceof Error && 'code' in err && err.code === 'REFRESH_SUPERSEDED'))
        clearSessionCookies(res, ctx.env);
      throw err;
    }
  });

  router.post('/auth/logout', requireCsrf, async (req, res) => {
    await auth.logout(refreshTokenOf(req), requestMeta(req));
    clearSessionCookies(res, ctx.env);
    res.status(204).end();
  });

  router.post('/auth/logout-all', signedIn, async (req, res) => {
    await auth.logoutAll(authOf(req).user.id, requestMeta(req));
    clearSessionCookies(res, ctx.env);
    res.status(204).end();
  });

  router.post('/auth/password/forgot', resetLimiter, validate(schemas.forgot), async (req, res) => {
    const { body } = validated<typeof schemas.forgot>(req);
    await auth.requestPasswordReset(body.email, requestMeta(req));
    res.status(202).json({ message: 'If an account exists for that email, a reset link has been sent.' });
  });

  router.post('/auth/password/reset', resetLimiter, validate(schemas.reset), async (req, res) => {
    const { body } = validated<typeof schemas.reset>(req);
    await auth.resetPassword(body.token, body.newPassword, requestMeta(req));
    clearSessionCookies(res, ctx.env);
    res.status(204).end();
  });

  router.post('/auth/password/change', signedIn, validate(schemas.change), async (req, res) => {
    const { body } = validated<typeof schemas.change>(req);
    const { user, familyId } = authOf(req);
    await auth.changePassword(user, familyId, body.currentPassword, body.newPassword, requestMeta(req));
    res.status(204).end();
  });

  router.get('/auth/mfa', signedIn, async (req, res) => {
    const { user } = authOf(req);
    res.json({
      enabled: Boolean(user.mfa_enabled),
      recoveryCodesRemaining: user.mfa_enabled ? await auth.remainingRecoveryCodes(user.id) : 0,
    });
  });

  router.post('/auth/mfa/setup', signedIn, async (req, res) => {
    res.json(await auth.beginMfaSetup(authOf(req).user));
  });

  router.post('/auth/mfa/confirm', signedIn, validate(schemas.mfaConfirm), async (req, res) => {
    const { body } = validated<typeof schemas.mfaConfirm>(req);
    const { user, familyId } = authOf(req);
    res.json({ recoveryCodes: await auth.confirmMfaSetup(user, familyId, body.code, requestMeta(req)) });
  });

  router.delete('/auth/mfa', fullAccess, validate(schemas.mfaDisable), async (req, res) => {
    const { body } = validated<typeof schemas.mfaDisable>(req);
    await auth.disableMfa(authOf(req).user, body.password, body.code, requestMeta(req));
    res.status(204).end();
  });

  router.post('/auth/mfa/recovery-codes', fullAccess, validate(schemas.passwordOnly), async (req, res) => {
    const { body } = validated<typeof schemas.passwordOnly>(req);
    res.json({
      recoveryCodes: await auth.regenerateRecoveryCodes(authOf(req).user, body.password, requestMeta(req)),
    });
  });

  router.get('/auth/sessions', signedIn, async (req, res) => {
    const { user, familyId } = authOf(req);
    res.json({ data: await auth.listSessions(user.id, familyId) });
  });

  router.delete('/auth/sessions/:id', fullAccess, validate(schemas.sessionId), async (req, res) => {
    const { params } = validated<typeof schemas.sessionId>(req);
    await auth.revokeSession(authOf(req).user.id, params.id, requestMeta(req));
    res.status(204).end();
  });

  return router;
}
