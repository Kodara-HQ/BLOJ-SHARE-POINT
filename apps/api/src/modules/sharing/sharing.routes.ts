import { DOCUMENT_PERMISSIONS } from '@dmcs/shared';
import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { validate, validated } from '../../middleware/validate.js';
import { authenticate, requestMeta } from '../auth/auth.middleware.js';
import type { Actor } from '../library/library.base.js';
import { sendFile } from '../library/library.routes.js';
import { principalOf } from '../rbac/rbac.middleware.js';
import { ExternalLinksService } from './externalLinks.service.js';
import { MAX_RECIPIENTS, SharingService, type ItemKind } from './sharing.service.js';

const uuid = z.string().uuid();
const id = z.coerce.number().int().positive();
const recipient = z.discriminatedUnion('type', [
  z.object({ type: z.literal('user'), uuid }).strict(),
  z.object({ type: z.literal('department'), id: z.number().int().positive() }).strict(),
  z.object({ type: z.literal('group'), id: z.number().int().positive() }).strict(),
]);
const principal = z.discriminatedUnion('type', [
  ...recipient.options,
  z.object({ type: z.literal('role'), code: z.string().min(1).max(40) }).strict(),
]);
const permissions = z.array(z.enum(DOCUMENT_PERMISSIONS)).min(1);
const futureDate = z.coerce.date();
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const schemas = {
  item: { params: z.object({ uuid }) },
  entry: { params: z.object({ uuid, id }) },
  addPermission: {
    params: z.object({ uuid }),
    body: z.object({ principal, permissions }).strict(),
  },
  updatePermission: { params: z.object({ uuid, id }), body: z.object({ permissions }).strict() },
  inheritance: {
    params: z.object({ uuid }),
    body: z.object({ inherit: z.boolean(), copyInherited: z.boolean().default(true) }).strict(),
  },
  createShares: {
    body: z
      .object({
        targetType: z.enum(['document', 'folder']),
        targetUuid: uuid,
        recipients: z.array(recipient).min(1).max(MAX_RECIPIENTS),
        canEdit: z.boolean().default(false),
        canDownload: z.boolean().default(true),
        expiresAt: futureDate.nullable().optional(),
        message: optionalText(500),
      })
      .strict(),
  },
  updateShare: {
    params: z.object({ id }),
    body: z
      .object({
        canEdit: z.boolean().optional(),
        canDownload: z.boolean().optional(),
        expiresAt: futureDate.nullable().optional(),
      })
      .strict(),
  },
  shareId: { params: z.object({ id }) },
  createLink: {
    body: z
      .object({
        documentUuid: uuid,
        expiresAt: futureDate,
        canDownload: z.boolean().default(false),
        password: z.string().min(8).max(128).nullable().optional(),
        maxDownloads: z.number().int().min(1).max(10_000).nullable().optional(),
      })
      .strict(),
  },
  token: { params: z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }) },
  openLink: {
    params: z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
    body: z
      .object({
        password: z.string().max(128).nullable().optional(),
        inline: z.boolean().default(false),
      })
      .strict(),
  },
};

const KINDS: [path: string, kind: ItemKind][] = [
  ['documents', 'document'],
  ['folders', 'folder'],
];

export function sharingRouter(ctx: AppContext, opts: { publicPerMinute?: number } = {}): Router {
  const router = Router();
  const sharing = new SharingService(ctx);
  const external = new ExternalLinksService(ctx);
  const signedIn = authenticate(ctx);
  const actor = async (req: Request): Promise<Actor> => ({
    principal: await principalOf(ctx, req),
    meta: requestMeta(req),
  });
  const publicLimit = rateLimit({
    windowMs: 60_000,
    limit: opts.publicPerMinute ?? 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many attempts, try again shortly',
          requestId: String(req.id),
        },
      });
    },
  });

  router.get('/sharing/settings', signedIn, async (req, res) => {
    res.json(await external.settingsFor(await principalOf(ctx, req)));
  });

  // --- Explicit permissions and shares on an item ----------------------------
  for (const [path, kind] of KINDS) {
    router.get(`/${path}/:uuid/permissions`, signedIn, validate(schemas.item), async (req, res) => {
      const { params } = validated<typeof schemas.item>(req);
      res.json(await sharing.permissions(await principalOf(ctx, req), kind, params.uuid));
    });
    router.post(`/${path}/:uuid/permissions`, signedIn, validate(schemas.addPermission), async (req, res) => {
      const { params, body } = validated<typeof schemas.addPermission>(req);
      res.status(201).json(await sharing.addPermission(await actor(req), kind, params.uuid, body));
    });
    router.patch(
      `/${path}/:uuid/permissions/:id`,
      signedIn,
      validate(schemas.updatePermission),
      async (req, res) => {
        const { params, body } = validated<typeof schemas.updatePermission>(req);
        res.json(
          await sharing.updatePermission(await actor(req), kind, params.uuid, params.id, body.permissions),
        );
      },
    );
    router.delete(`/${path}/:uuid/permissions/:id`, signedIn, validate(schemas.entry), async (req, res) => {
      const { params } = validated<typeof schemas.entry>(req);
      res.json(await sharing.removePermission(await actor(req), kind, params.uuid, params.id));
    });
    router.get(`/${path}/:uuid/shares`, signedIn, validate(schemas.item), async (req, res) => {
      const { params } = validated<typeof schemas.item>(req);
      res.json({ data: await sharing.shares(await principalOf(ctx, req), kind, params.uuid) });
    });
  }

  router.put('/folders/:uuid/inheritance', signedIn, validate(schemas.inheritance), async (req, res) => {
    const { params, body } = validated<typeof schemas.inheritance>(req);
    res.json(await sharing.setInheritance(await actor(req), params.uuid, body));
  });

  // --- Shares ------------------------------------------------------------------
  router.post('/shares', signedIn, validate(schemas.createShares), async (req, res) => {
    const { body } = validated<typeof schemas.createShares>(req);
    res.status(201).json({ data: await sharing.createShares(await actor(req), body) });
  });
  router.patch('/shares/:id', signedIn, validate(schemas.updateShare), async (req, res) => {
    const { params, body } = validated<typeof schemas.updateShare>(req);
    res.json({ data: await sharing.updateShare(await actor(req), params.id, body) });
  });
  router.delete('/shares/:id', signedIn, validate(schemas.shareId), async (req, res) => {
    const { params } = validated<typeof schemas.shareId>(req);
    await sharing.revokeShare(await actor(req), params.id);
    res.status(204).end();
  });

  router.get('/views/shared-with-me', signedIn, async (req, res) => {
    res.json(await sharing.sharedWithMe(await principalOf(ctx, req)));
  });
  router.get('/views/shared-by-me', signedIn, async (req, res) => {
    res.json({ data: await sharing.sharedByMe(await principalOf(ctx, req)) });
  });

  // --- External links ----------------------------------------------------------
  router.get('/documents/:uuid/external-links', signedIn, validate(schemas.item), async (req, res) => {
    const { params } = validated<typeof schemas.item>(req);
    res.json({ data: await external.list(await principalOf(ctx, req), params.uuid) });
  });
  router.post('/external-links', signedIn, validate(schemas.createLink), async (req, res) => {
    const { body } = validated<typeof schemas.createLink>(req);
    const { link, token } = await external.create(await actor(req), body);
    // The token is only ever returned here.
    res.status(201).json({ link, url: `/s/${token}` });
  });
  router.delete('/external-links/:id', signedIn, validate(schemas.shareId), async (req, res) => {
    const { params } = validated<typeof schemas.shareId>(req);
    await external.revoke(await actor(req), params.id);
    res.status(204).end();
  });

  // Public: no account. Rate-limited per IP; responses are never cached.
  router.get('/public/links/:token', publicLimit, validate(schemas.token), async (req, res) => {
    const { params } = validated<typeof schemas.token>(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json(await external.describe(params.token));
  });
  router.post('/public/links/:token/file', publicLimit, validate(schemas.openLink), async (req, res) => {
    const { params, body } = validated<typeof schemas.openLink>(req);
    const file = await external.open(params.token, body, requestMeta(req));
    await sendFile(res, file, body.inline);
  });

  return router;
}
