import { pipeline } from 'node:stream/promises';
import express, { Router, type Express, type Request } from 'express';
import { pinoHttp } from 'pino-http';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { validate, validated } from '../../middleware/validate.js';
import { authenticate, requestMeta } from '../auth/auth.middleware.js';
import { DocumentsService } from '../library/documents.service.js';
import { FoldersService } from '../library/folders.service.js';
import type { Actor } from '../library/library.base.js';
import { MAX_NAME } from '../library/names.js';
import { principalOf } from '../rbac/rbac.middleware.js';
import { BLANK_TYPES } from './blankFiles.js';
import { OnlyofficeService, type CallbackPayload } from './onlyoffice.service.js';

const uuid = z.string().uuid();
const schemas = {
  editorConfig: {
    params: z.object({ uuid }),
    query: z.object({ mode: z.enum(['edit', 'view']).default('edit') }),
  },
  doc: { params: z.object({ uuid }) },
  blank: {
    body: z
      .object({
        folderUuid: uuid,
        name: z.string().trim().min(1).max(MAX_NAME),
        type: z.enum(BLANK_TYPES),
      })
      .strict(),
  },
};

export function createOnlyofficeService(ctx: AppContext): OnlyofficeService {
  const documents = new DocumentsService(ctx);
  const folders = new FoldersService(ctx);
  documents.folders = folders;
  folders.documents = documents;
  return new OnlyofficeService(ctx, documents);
}

/** Browser-facing editor endpoints, mounted under /api/v1 (docs/04 §3.7). */
export function onlyofficeRouter(ctx: AppContext, service = createOnlyofficeService(ctx)): Router {
  const router = Router();
  const signedIn = authenticate(ctx);
  const actor = async (req: Request): Promise<Actor> => ({
    principal: await principalOf(ctx, req),
    meta: requestMeta(req),
  });

  router.get('/editor/settings', signedIn, (_req, res) => {
    res.json({ enabled: service.jwt !== null });
  });
  router.get('/documents/:uuid/editor-config', signedIn, validate(schemas.editorConfig), async (req, res) => {
    const { params, query } = validated<typeof schemas.editorConfig>(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json(await service.editorConfig(await actor(req), params.uuid, query.mode));
  });
  router.post('/documents/:uuid/force-save', signedIn, validate(schemas.doc), async (req, res) => {
    const { params } = validated<typeof schemas.doc>(req);
    res.json(await service.forceSave(await actor(req), params.uuid));
  });
  router.get('/documents/:uuid/collaborators', signedIn, validate(schemas.doc), async (req, res) => {
    const { params } = validated<typeof schemas.doc>(req);
    res.json(await service.collaborators(await principalOf(ctx, req), params.uuid));
  });
  router.post('/documents/new', signedIn, validate(schemas.blank), async (req, res) => {
    const { body } = validated<typeof schemas.blank>(req);
    res.status(201).json(await service.createBlank(await actor(req), body));
  });
  return router;
}

const versionId = z.coerce.number().int().positive();

/**
 * The internal listener (docs/04 §3.7): only the Document Server talks to it, and every request
 * must carry a JWT signed with the shared secret. It is never proxied by Caddy and is firewalled
 * to the Document Server's address.
 */
export function createInternalApp(ctx: AppContext, service = createOnlyofficeService(ctx)): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(
    pinoHttp({
      logger: ctx.logger,
      autoLogging: { ignore: (req) => req.url === '/internal/onlyoffice/health' },
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  app.get('/internal/onlyoffice/health', (_req, res) => {
    res.json({ status: service.jwt ? 'ok' : 'disabled' });
  });

  app.get('/internal/onlyoffice/files/:versionId', async (req, res) => {
    const id = versionId.safeParse(req.params.versionId);
    const jwt = service.jwt;
    const file =
      id.success && jwt
        ? await service.fileForServer(id.data, jwt.fromHeader(req.headers[jwt.header.toLowerCase()]))
        : null;
    if (!file) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Length', String(file.sizeBytes));
    res.setHeader('Cache-Control', 'no-store');
    await pipeline(file.stream(), res);
  });

  app.post('/internal/onlyoffice/callback/:documentUuid', async (req, res) => {
    const jwt = service.jwt;
    const docUuid = uuid.safeParse(req.params.documentUuid);
    if (!jwt || !docUuid.success) {
      res.status(404).json({ error: 1 });
      return;
    }
    // With JWT enabled the Document Server sends the whole payload signed, in the body ("token")
    // and/or in the header (wrapped in "payload"). Only the signed copy is trusted.
    const body = (req.body ?? {}) as { token?: unknown };
    const fromBody = await jwt.verify(typeof body.token === 'string' ? body.token : null);
    const fromHeader = fromBody
      ? null
      : await jwt.verify(jwt.fromHeader(req.headers[jwt.header.toLowerCase()]));
    const signed = (fromBody ?? (fromHeader?.payload as Record<string, unknown> | undefined)) as
      CallbackPayload | undefined;
    if (!signed) {
      ctx.logger.warn({ documentUuid: docUuid.data }, 'ONLYOFFICE callback with a missing or invalid JWT');
      res.status(401).json({ error: 1 });
      return;
    }
    const error = await service.callback(docUuid.data, signed, requestMeta(req));
    res.json({ error });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });
  // Any unexpected failure: tell the Document Server to retry (it keeps the changes).
  app.use((err: unknown, _req: Request, res: express.Response, _next: express.NextFunction) => {
    ctx.logger.error({ err }, 'Internal ONLYOFFICE endpoint failed');
    if (!res.headersSent) res.status(500).json({ error: 1 });
  });
  return app;
}
