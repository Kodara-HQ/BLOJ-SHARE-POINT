import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';

interface ErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}

function requestIdOf(req: { id?: unknown }): string | undefined {
  return req.id === undefined ? undefined : String(req.id);
}

export const notFoundHandler: RequestHandler = (req, res) => {
  const body: ErrorBody = {
    error: { code: 'ROUTE_NOT_FOUND', message: 'Route not found', requestId: requestIdOf(req) },
  };
  res.status(404).json(body);
};

/** Maps any thrown error to the standard error envelope. Never leaks stack traces or SQL. */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, next) => {
    if (res.headersSent) return next(err);
    const requestId = requestIdOf(req);

    let status = 500;
    let body: ErrorBody['error'] = { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' };

    if (err instanceof AppError) {
      status = err.status;
      body = { code: err.code, message: err.message, details: err.details };
    } else if (err instanceof ZodError) {
      status = 400;
      body = {
        code: 'VALIDATION_FAILED',
        message: 'The request is invalid',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      };
    } else if (typeof err === 'object' && err !== null && 'type' in err) {
      // body-parser errors
      const type = (err as { type?: string }).type;
      if (type === 'entity.parse.failed') {
        status = 400;
        body = { code: 'INVALID_JSON', message: 'Request body is not valid JSON' };
      } else if (type === 'entity.too.large') {
        status = 413;
        body = { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' };
      }
    }

    if (status >= 500) logger.error({ err, requestId }, 'Unhandled error');
    else logger.debug({ code: body.code, requestId }, 'Request failed');

    res.status(status).json({ error: { ...body, requestId } } satisfies ErrorBody);
  };
}
