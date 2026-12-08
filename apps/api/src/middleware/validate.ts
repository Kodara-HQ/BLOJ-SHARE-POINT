import type { RequestHandler } from 'express';
import type { z, ZodTypeAny } from 'zod';

interface Schemas {
  params?: ZodTypeAny;
  query?: ZodTypeAny;
  body?: ZodTypeAny;
}

export interface Validated {
  params?: unknown;
  query?: unknown;
  body?: unknown;
}

declare module 'express-serve-static-core' {
  interface Request {
    validated?: Validated;
  }
}

/**
 * Validates params/query/body with zod (unknown keys stripped) and stores the parsed
 * values on req.validated. Throws ZodError -> 400 VALIDATION_FAILED via errorHandler.
 */
export function validate(schemas: Schemas): RequestHandler {
  return (req, _res, next) => {
    req.validated = {
      params: schemas.params?.parse(req.params),
      query: schemas.query?.parse(req.query),
      body: schemas.body?.parse(req.body),
    };
    next();
  };
}

/** Typed accessor for handlers: `const { body } = validated<typeof schemas>(req)`. */
export function validated<S extends Schemas>(req: { validated?: Validated }) {
  return (req.validated ?? {}) as {
    [K in keyof S]: S[K] extends ZodTypeAny ? z.infer<S[K]> : never;
  };
}
