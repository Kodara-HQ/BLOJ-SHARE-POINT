import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { validate, validated } from '../../middleware/validate.js';
import { authenticate, authOf } from '../auth/auth.middleware.js';
import { buildMe, findUserById } from './users.repo.js';

const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const schemas = {
  update: {
    body: z
      .object({
        firstName: z.string().trim().min(1).max(80).optional(),
        lastName: z.string().trim().min(1).max(80).optional(),
        jobTitle: nullableText(120),
        phone: nullableText(40).refine(
          (v) => v === null || v === undefined || /^[+\d][\d\s()-]{3,39}$/.test(v),
          'Invalid phone number',
        ),
      })
      .strict(),
  },
};

export function meRouter(ctx: AppContext): Router {
  const router = Router();

  router.get('/me', authenticate(ctx, { allowRestricted: true }), async (req, res) => {
    const { user, restrictions } = authOf(req);
    res.json(await buildMe(ctx.db, user, restrictions));
  });

  router.patch('/me', authenticate(ctx), validate(schemas.update), async (req, res) => {
    const { body } = validated<typeof schemas.update>(req);
    const { user, restrictions } = authOf(req);
    const changes = {
      ...(body.firstName !== undefined && { first_name: body.firstName }),
      ...(body.lastName !== undefined && { last_name: body.lastName }),
      ...(body.jobTitle !== undefined && { job_title: body.jobTitle }),
      ...(body.phone !== undefined && { phone: body.phone }),
    };
    if (Object.keys(changes).length) {
      await ctx.db('users').where({ id: user.id }).update(changes);
      await ctx.audit.record({
        actorId: user.id,
        action: 'user.profile_updated',
        entityType: 'user',
        entityId: user.id,
        details: { fields: Object.keys(changes) },
        ip: req.ip ?? null,
      });
    }
    res.json(await buildMe(ctx.db, (await findUserById(ctx.db, user.id))!, restrictions));
  });

  router.get('/me/login-history', authenticate(ctx), async (req, res) => {
    const rows = await ctx
      .db('login_history')
      .where({ user_id: authOf(req).user.id })
      .orderBy('created_at', 'desc')
      .limit(50)
      .select<
        {
          success: number;
          failure_reason: string | null;
          mfa_used: number;
          ip_address: string | null;
          user_agent: string | null;
          created_at: Date;
        }[]
      >('success', 'failure_reason', 'mfa_used', 'ip_address', 'user_agent', 'created_at');
    res.json({
      data: rows.map((r) => ({
        success: Boolean(r.success),
        failureReason: r.failure_reason,
        mfaUsed: Boolean(r.mfa_used),
        ipAddress: r.ip_address,
        userAgent: r.user_agent,
        at: r.created_at.toISOString(),
      })),
    });
  });

  return router;
}
