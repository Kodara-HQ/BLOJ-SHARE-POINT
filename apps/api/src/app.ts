import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Env } from './config/env.js';
import type { Logger } from './lib/logger.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { healthRouter, type ReadinessCheck } from './modules/health/health.routes.js';

export interface AppDeps {
  env: Pick<Env, 'NODE_ENV' | 'PUBLIC_BASE_URL'> & Partial<Pick<Env, 'API_RATE_LIMIT_PER_MINUTE'>>;
  logger: Logger;
  version: string;
  readinessChecks: Record<string, ReadinessCheck>;
  /** Extra routers mounted under /api/v1 (used by later phases and by tests). */
  routers?: express.Router[];
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  // Caddy runs on the same host; trust only the loopback proxy for client IPs.
  app.set('trust proxy', 'loopback');

  app.use(
    pinoHttp({
      logger: deps.logger,
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id =
          typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      autoLogging: { ignore: (req) => req.url?.startsWith('/api/v1/health') ?? false },
    }),
  );
  app.use(helmet());
  app.use(cors({ origin: deps.env.PUBLIC_BASE_URL, credentials: true }));

  const api = express.Router();
  // Health endpoints are mounted before the rate limiter so monitoring is never throttled.
  api.use(healthRouter({ version: deps.version, checks: deps.readinessChecks }));
  api.use(
    rateLimit({
      windowMs: 60_000,
      // Per client address. VPN and branch traffic must reach the server un-NATed (docs/runbooks/install.md).
      limit: deps.env.API_RATE_LIMIT_PER_MINUTE ?? 300,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: (req, res) => {
        res.status(429).json({
          error: { code: 'RATE_LIMITED', message: 'Too many requests, slow down', requestId: String(req.id) },
        });
      },
    }),
  );
  api.use(express.json({ limit: '1mb' }));
  api.use(express.urlencoded({ extended: false, limit: '1mb' }));
  api.use(cookieParser());
  for (const router of deps.routers ?? []) api.use(router);

  app.use('/api/v1', api);
  app.use(notFoundHandler);
  app.use(errorHandler(deps.logger));
  return app;
}
