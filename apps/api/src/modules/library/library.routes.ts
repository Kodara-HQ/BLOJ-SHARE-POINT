import { pipeline } from 'node:stream/promises';
import { DEFAULT_ALLOWED_EXTENSIONS, fileTypeFor } from '@dmcs/shared';
import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { validate, validated } from '../../middleware/validate.js';
import { authenticate, authOf, requestMeta } from '../auth/auth.middleware.js';
import { loadPrincipal } from '../rbac/principal.js';
import { principalOf } from '../rbac/rbac.middleware.js';
import { DocumentsService, TAG_PATTERN } from './documents.service.js';
import { FileLinkService } from './fileLinks.js';
import { FoldersService } from './folders.service.js';
import type { Actor } from './library.base.js';
import { MAX_NAME } from './names.js';
import { ViewsService } from './views.service.js';

const uuid = z.string().uuid();
const uuidParam = { params: z.object({ uuid }) };
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable();
const itemName = z.string().trim().min(1).max(MAX_NAME);
const extensions = z
  .string()
  .optional()
  .transform((v) => (v ? v.split(',').map((s) => s.trim().toLowerCase()) : undefined))
  .refine((v) => !v || v.every((e) => DEFAULT_ALLOWED_EXTENSIONS.includes(e)), 'Unknown file type');
const kindParam = z.object({ type: z.enum(['document', 'folder']), uuid });
const target = { ...uuidParam, body: z.object({ targetFolderUuid: uuid }).strict() };
const versionParams = z.object({ uuid, versionId: z.coerce.number().int().positive() });

const schemas = {
  children: {
    ...uuidParam,
    query: z.object({
      sort: z.enum(['name', 'modifiedAt', 'size', 'owner', 'type']).default('name'),
      order: z.enum(['asc', 'desc']).default('asc'),
      type: extensions,
      limit: z.coerce.number().int().min(1).max(500).default(200),
      offset: z.coerce.number().int().min(0).default(0),
    }),
  },
  createFolder: {
    body: z.object({ parentUuid: uuid, name: itemName, description: text(1000).optional() }).strict(),
  },
  updateFolder: {
    ...uuidParam,
    body: z
      .object({
        name: itemName.optional(),
        description: text(1000).optional(),
        isConfidential: z.boolean().optional(),
        inheritPermissions: z.boolean().optional(),
      })
      .strict(),
  },
  upload: {
    query: z.object({
      folderUuid: uuid,
      conflict: z.enum(['rename', 'version', 'fail']).default('rename'),
    }),
  },
  newVersion: { ...uuidParam, query: z.object({ changeDescription: text(1000).optional() }) },
  updateDocument: {
    ...uuidParam,
    body: z
      .object({
        name: itemName.optional(),
        description: text(5000).optional(),
        categoryId: z.number().int().positive().nullable().optional(),
        tags: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
      })
      .strict(),
  },
  file: {
    ...uuidParam,
    query: z.object({ versionId: z.coerce.number().int().positive().optional() }),
  },
  link: {
    ...uuidParam,
    query: z.object({
      versionId: z.coerce.number().int().positive().optional(),
      inline: z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    }),
  },
  token: { params: z.object({ token: z.string().min(20).max(2000) }) },
  version: { params: versionParams },
  restoreVersion: {
    params: versionParams,
    body: z.object({ changeDescription: text(1000).optional() }).strict(),
  },
  versionNote: { params: versionParams, body: z.object({ changeDescription: text(1000) }).strict() },
  search: {
    query: z.object({
      q: z.string().trim().max(200).optional(),
      type: extensions,
      departmentId: z.coerce.number().int().positive().optional(),
      tag: z.string().trim().max(50).optional(),
      owner: uuid.optional(),
      modifiedFrom: z.coerce.date().optional(),
      modifiedTo: z.coerce.date().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    }),
  },
  kind: { params: kindParam },
  tags: { query: z.object({ q: z.string().trim().max(50).optional() }) },
  createTag: { body: z.object({ name: z.string().trim().regex(TAG_PATTERN) }).strict() },
  transfer: { ...uuidParam, body: z.object({ toUserUuid: uuid }).strict() },
  deleteUser: { ...uuidParam, body: z.object({ transferToUuid: uuid }).strict() },
};

/** RFC 6266 / 5987 Content-Disposition with an ASCII fallback. */
export function contentDisposition(kind: 'inline' | 'attachment', filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

type Opened = Pick<
  Awaited<ReturnType<DocumentsService['open']>>,
  'name' | 'mimeType' | 'sizeBytes' | 'extension' | 'stream'
>;

export async function sendFile(res: Response, file: Opened, inline: boolean): Promise<void> {
  const kind = fileTypeFor(file.extension)?.kind;
  res.setHeader('Content-Type', kind === 'text' ? `${file.mimeType}; charset=utf-8` : file.mimeType);
  res.setHeader('Content-Length', String(file.sizeBytes));
  res.setHeader('Content-Disposition', contentDisposition(inline ? 'inline' : 'attachment', file.name));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (inline) {
    // User content is never allowed to run script in our origin.
    res.setHeader(
      'Content-Security-Policy',
      kind === 'pdf'
        ? // Chrome's built-in viewer counts as a plugin, so object-src must allow the PDF itself.
          "default-src 'none'; object-src 'self'; frame-ancestors 'self'"
        : "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'",
    );
  }
  await pipeline(file.stream(), res);
}

export function libraryRouter(ctx: AppContext): Router {
  const router = Router();
  const folders = new FoldersService(ctx);
  const documents = new DocumentsService(ctx);
  const views = new ViewsService(ctx);
  folders.documents = documents;
  documents.folders = folders;
  views.folders = folders;
  views.documents = documents;
  const links = new FileLinkService(ctx.env.JWT_ACCESS_SECRET);

  const signedIn = authenticate(ctx);
  const actor = async (req: Request): Promise<Actor> => ({
    principal: await principalOf(ctx, req),
    meta: requestMeta(req),
  });
  const uploadLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `upload:${authOf(req).user.id}`,
    handler: (req, res) => {
      res.status(429).json({
        error: { code: 'RATE_LIMITED', message: 'Too many uploads, slow down', requestId: String(req.id) },
      });
    },
  });

  // --- Libraries and folders -------------------------------------------------
  router.get('/libraries', signedIn, async (req, res) => {
    res.json(await folders.libraries(await principalOf(ctx, req)));
  });
  router.get('/folders/:uuid', signedIn, validate(uuidParam), async (req, res) => {
    const { params } = validated<typeof uuidParam>(req);
    res.json(await folders.get(await principalOf(ctx, req), params.uuid));
  });
  router.get('/folders/:uuid/children', signedIn, validate(schemas.children), async (req, res) => {
    const { params, query } = validated<typeof schemas.children>(req);
    res.json(
      await folders.children(await principalOf(ctx, req), params.uuid, {
        sort: query.sort,
        order: query.order,
        types: query.type,
        limit: query.limit,
        offset: query.offset,
      }),
    );
  });
  router.post('/folders', signedIn, validate(schemas.createFolder), async (req, res) => {
    const { body } = validated<typeof schemas.createFolder>(req);
    res.status(201).json(await folders.create(await actor(req), body));
  });
  router.patch('/folders/:uuid', signedIn, validate(schemas.updateFolder), async (req, res) => {
    const { params, body } = validated<typeof schemas.updateFolder>(req);
    res.json(await folders.update(await actor(req), params.uuid, body));
  });
  router.post('/folders/:uuid/move', signedIn, validate(target), async (req, res) => {
    const { params, body } = validated<typeof target>(req);
    res.json(await folders.move(await actor(req), params.uuid, body.targetFolderUuid));
  });
  router.post('/folders/:uuid/copy', signedIn, validate(target), async (req, res) => {
    const { params, body } = validated<typeof target>(req);
    res.status(201).json(await folders.copy(await actor(req), params.uuid, body.targetFolderUuid));
  });
  router.delete('/folders/:uuid', signedIn, validate(uuidParam), async (req, res) => {
    const { params } = validated<typeof uuidParam>(req);
    await folders.remove(await actor(req), params.uuid);
    res.status(204).end();
  });

  // --- Documents ---------------------------------------------------------------
  router.post('/documents/upload', signedIn, uploadLimit, validate(schemas.upload), async (req, res) => {
    const { query } = validated<typeof schemas.upload>(req);
    res.json(await documents.upload(await actor(req), req, query.folderUuid, query.conflict));
  });
  router.get('/documents/:uuid', signedIn, validate(uuidParam), async (req, res) => {
    const { params } = validated<typeof uuidParam>(req);
    res.json(await documents.get(await actor(req), params.uuid));
  });
  router.patch('/documents/:uuid', signedIn, validate(schemas.updateDocument), async (req, res) => {
    const { params, body } = validated<typeof schemas.updateDocument>(req);
    res.json(await documents.update(await actor(req), params.uuid, body));
  });
  router.post('/documents/:uuid/move', signedIn, validate(target), async (req, res) => {
    const { params, body } = validated<typeof target>(req);
    res.json(await documents.move(await actor(req), params.uuid, body.targetFolderUuid));
  });
  router.post('/documents/:uuid/copy', signedIn, validate(target), async (req, res) => {
    const { params, body } = validated<typeof target>(req);
    res.status(201).json(await documents.copy(await actor(req), params.uuid, body.targetFolderUuid));
  });
  router.delete('/documents/:uuid', signedIn, validate(uuidParam), async (req, res) => {
    const { params } = validated<typeof uuidParam>(req);
    await documents.remove(await actor(req), params.uuid);
    res.status(204).end();
  });
  router.get('/documents/:uuid/download', signedIn, validate(schemas.file), async (req, res) => {
    const { params, query } = validated<typeof schemas.file>(req);
    await sendFile(
      res,
      await documents.open(await actor(req), params.uuid, { versionId: query.versionId, inline: false }),
      false,
    );
  });
  router.get('/documents/:uuid/preview', signedIn, validate(schemas.file), async (req, res) => {
    const { params, query } = validated<typeof schemas.file>(req);
    await sendFile(
      res,
      await documents.open(await actor(req), params.uuid, { versionId: query.versionId, inline: true }),
      true,
    );
  });
  router.get('/documents/:uuid/download-link', signedIn, validate(schemas.link), async (req, res) => {
    const { params, query } = validated<typeof schemas.link>(req);
    const a = await actor(req);
    // Check now so the caller gets a clear error instead of a dead link.
    const { row } = await documents.documentFor(
      documents.resolver(a.principal),
      params.uuid,
      query.inline ? 'document.view' : 'document.download',
    );
    const { token, expiresAt } = await links.issue({
      userId: a.principal.userId,
      documentUuid: row.uuid,
      versionId: query.versionId ?? null,
      inline: query.inline,
    });
    res.json({ url: `/api/v1/files/${token}`, expiresAt: expiresAt.toISOString() });
  });
  // Redeemed without a bearer token; the signed link names the user and permissions are re-checked.
  router.get('/files/:token', validate(schemas.token), async (req, res) => {
    const { params } = validated<typeof schemas.token>(req);
    const claims = await links.redeem(params.token);
    if (!claims) throw notFound('LINK_EXPIRED', 'This link has expired. Go back and try again.');
    const principal = await loadPrincipal(ctx.db, claims.userId).catch(() => null);
    if (!principal?.active) throw forbidden();
    const file = await documents.open({ principal, meta: requestMeta(req) }, claims.documentUuid, {
      versionId: claims.versionId ?? undefined,
      inline: claims.inline,
    });
    await sendFile(res, file, claims.inline);
  });

  // --- Versions ----------------------------------------------------------------
  router.post(
    '/documents/:uuid/versions',
    signedIn,
    uploadLimit,
    validate(schemas.newVersion),
    async (req, res) => {
      const { params, query } = validated<typeof schemas.newVersion>(req);
      res
        .status(201)
        .json(
          await documents.uploadVersion(await actor(req), req, params.uuid, query.changeDescription ?? null),
        );
    },
  );
  router.get('/documents/:uuid/versions', signedIn, validate(uuidParam), async (req, res) => {
    const { params } = validated<typeof uuidParam>(req);
    res.json(await documents.versions(await principalOf(ctx, req), params.uuid));
  });
  router.get(
    '/documents/:uuid/versions/:versionId/download',
    signedIn,
    validate(schemas.version),
    async (req, res) => {
      const { params } = validated<typeof schemas.version>(req);
      await sendFile(
        res,
        await documents.open(await actor(req), params.uuid, { versionId: params.versionId, inline: false }),
        false,
      );
    },
  );
  router.post(
    '/documents/:uuid/versions/:versionId/restore',
    signedIn,
    validate(schemas.restoreVersion),
    async (req, res) => {
      const { params, body } = validated<typeof schemas.restoreVersion>(req);
      res
        .status(201)
        .json(
          await documents.restoreVersion(
            await actor(req),
            params.uuid,
            params.versionId,
            body.changeDescription ?? null,
          ),
        );
    },
  );
  router.patch(
    '/documents/:uuid/versions/:versionId',
    signedIn,
    validate(schemas.versionNote),
    async (req, res) => {
      const { params, body } = validated<typeof schemas.versionNote>(req);
      res.json(
        await documents.updateVersionNote(
          await actor(req),
          params.uuid,
          params.versionId,
          body.changeDescription,
        ),
      );
    },
  );

  // --- Views, search, favourites -------------------------------------------------
  router.get('/views/recent', signedIn, async (req, res) => {
    res.json(await views.recent(await principalOf(ctx, req)));
  });
  router.get('/views/favourites', signedIn, async (req, res) => {
    res.json(await views.favourites(await principalOf(ctx, req)));
  });
  router.get('/views/my-documents', signedIn, async (req, res) => {
    res.json(await views.myDocuments(await principalOf(ctx, req)));
  });
  router.get('/search', signedIn, validate(schemas.search), async (req, res) => {
    const { query } = validated<typeof schemas.search>(req);
    res.json(
      await views.search(await principalOf(ctx, req), {
        q: query.q,
        types: query.type,
        departmentId: query.departmentId,
        tag: query.tag,
        ownerUuid: query.owner,
        modifiedFrom: query.modifiedFrom,
        modifiedTo: query.modifiedTo,
        limit: query.limit,
        offset: query.offset,
      }),
    );
  });
  router.post('/favourites/:type/:uuid', signedIn, validate(schemas.kind), async (req, res) => {
    const { params } = validated<typeof schemas.kind>(req);
    await views.setFavourite(await principalOf(ctx, req), params.type, params.uuid, true);
    res.status(204).end();
  });
  router.delete('/favourites/:type/:uuid', signedIn, validate(schemas.kind), async (req, res) => {
    const { params } = validated<typeof schemas.kind>(req);
    await views.setFavourite(await principalOf(ctx, req), params.type, params.uuid, false);
    res.status(204).end();
  });

  // --- Recycle Bin -----------------------------------------------------------------
  router.get('/recycle-bin', signedIn, async (req, res) => {
    res.json(await views.recycleBin(await principalOf(ctx, req)));
  });
  router.post('/recycle-bin/:type/:uuid/restore', signedIn, validate(schemas.kind), async (req, res) => {
    const { params } = validated<typeof schemas.kind>(req);
    await views.restore(await actor(req), params.type, params.uuid);
    res.status(204).end();
  });
  router.delete('/recycle-bin/:type/:uuid', signedIn, validate(schemas.kind), async (req, res) => {
    const { params } = validated<typeof schemas.kind>(req);
    await views.purge(await actor(req), params.type, params.uuid);
    res.status(204).end();
  });

  // --- Tags, categories, ownership transfer ------------------------------------------
  router.get('/tags', signedIn, validate(schemas.tags), async (req, res) => {
    const { query } = validated<typeof schemas.tags>(req);
    res.json(await views.tags(query.q));
  });
  router.post('/tags', signedIn, validate(schemas.createTag), async (req, res) => {
    const { body } = validated<typeof schemas.createTag>(req);
    const p = await principalOf(ctx, req);
    if (!p.grants.some((g) => g.permission === 'document.upload' || g.permission === 'document.edit')) {
      throw forbidden();
    }
    await documents.tagIds(ctx.db, [body.name], p.userId);
    res.status(201).json({ name: body.name });
  });
  router.get('/categories', signedIn, async (_req, res) => {
    res.json(await views.categories());
  });
  router.delete('/users/:uuid', signedIn, validate(schemas.deleteUser), async (req, res) => {
    const { params, body } = validated<typeof schemas.deleteUser>(req);
    await views.deleteUser(await actor(req), params.uuid, body.transferToUuid);
    res.status(204).end();
  });
  router.post('/users/:uuid/transfer-ownership', signedIn, validate(schemas.transfer), async (req, res) => {
    const { params, body } = validated<typeof schemas.transfer>(req);
    res.json(await views.transferOwnership(await actor(req), params.uuid, body.toUserUuid));
  });

  return router;
}
