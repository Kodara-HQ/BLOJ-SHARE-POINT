import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { validate, validated } from '../../middleware/validate.js';
import { authenticate, authOf } from '../auth/auth.middleware.js';
import { principalOf } from '../rbac/rbac.middleware.js';
import { ActivityService } from './activity.service.js';
import { NOTIFICATION_CATEGORIES } from './categories.js';

const schemas = {
  list: {
    query: z.object({
      unread: z.enum(['true', 'false']).optional(),
      category: z.enum(NOTIFICATION_CATEGORIES).optional(),
      before: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    }),
  },
  read: {
    body: z.union([
      z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }).strict(),
      z.object({ all: z.literal(true) }).strict(),
    ]),
  },
  prefs: {
    body: z.object({ email: z.partialRecord(z.enum(NOTIFICATION_CATEGORIES), z.boolean()) }).strict(),
  },
  activity: {
    query: z.object({ entityType: z.enum(['document', 'folder']), entityUuid: z.string().uuid() }),
  },
};

/** Notification inbox, email preferences and item activity (docs/04 §3.9). */
export function notificationsRouter(ctx: AppContext): Router {
  const router = Router();
  const signedIn = authenticate(ctx);
  const activity = new ActivityService(ctx);

  router.get('/notifications', signedIn, validate(schemas.list), async (req, res) => {
    const { query } = validated<typeof schemas.list>(req);
    res.json(
      await ctx.notifications.list(authOf(req).user.id, {
        unread: query.unread === 'true',
        category: query.category,
        before: query.before,
        limit: query.limit,
      }),
    );
  });
  router.get('/notifications/count', signedIn, async (req, res) => {
    res.json({ unread: await ctx.notifications.unreadCount(authOf(req).user.id) });
  });
  router.post('/notifications/read', signedIn, validate(schemas.read), async (req, res) => {
    const { body } = validated<typeof schemas.read>(req);
    const updated = await ctx.notifications.markRead(authOf(req).user.id, body);
    res.json({ updated, unread: await ctx.notifications.unreadCount(authOf(req).user.id) });
  });
  router.get('/me/notification-preferences', signedIn, async (req, res) => {
    res.json(await ctx.notifications.preferences(authOf(req).user.id));
  });
  router.put('/me/notification-preferences', signedIn, validate(schemas.prefs), async (req, res) => {
    const { body } = validated<typeof schemas.prefs>(req);
    res.json(await ctx.notifications.setPreferences(authOf(req).user.id, body.email));
  });
  router.get('/activity', signedIn, validate(schemas.activity), async (req, res) => {
    const { query } = validated<typeof schemas.activity>(req);
    res.json(await activity.forItem(await principalOf(ctx, req), query.entityType, query.entityUuid));
  });
  return router;
}
