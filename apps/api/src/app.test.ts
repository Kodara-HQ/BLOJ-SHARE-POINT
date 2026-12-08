import express from 'express';
import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp, type AppDeps } from './app.js';
import { AppError } from './lib/errors.js';
import { validate, validated } from './middleware/validate.js';

const logger = pino({ level: 'silent' });

function makeApp(overrides: Partial<AppDeps> = {}) {
  const testRouter = express.Router();
  testRouter.get('/boom/app-error', () => {
    throw new AppError(409, 'NAME_TAKEN', 'A document with this name already exists');
  });
  testRouter.get('/boom/unexpected', () => {
    throw new Error('ER_ACCESS_DENIED_ERROR: secret SQL details');
  });
  testRouter.get('/boom/async', async () => {
    await Promise.resolve();
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
  });
  const bodySchema = { body: z.object({ name: z.string().min(1).max(255) }) };
  testRouter.post('/echo', validate(bodySchema), (req, res) => {
    res.json(validated<typeof bodySchema>(req).body);
  });

  return createApp({
    env: { NODE_ENV: 'test', PUBLIC_BASE_URL: 'https://documents.example.com' },
    logger,
    version: '9.9.9',
    readinessChecks: { database: async () => {}, storage: async () => {} },
    routers: [testRouter],
    ...overrides,
  });
}

describe('health', () => {
  it('GET /api/v1/health returns liveness', async () => {
    const res = await request(makeApp()).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', version: '9.9.9' });
  });

  it('GET /api/v1/health/ready returns 200 when all checks pass', async () => {
    const res = await request(makeApp()).get('/api/v1/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok', storage: 'ok' } });
  });

  it('GET /api/v1/health/ready returns 503 without leaking error details', async () => {
    const app = makeApp({
      readinessChecks: {
        database: async () => {
          throw new Error('connect ECONNREFUSED 127.0.0.1:3306 password=hunter2');
        },
        storage: async () => {},
      },
    });
    const res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', checks: { database: 'fail', storage: 'ok' } });
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });

  it('treats a hanging check as failed', async () => {
    const app = createApp({
      env: { NODE_ENV: 'test', PUBLIC_BASE_URL: 'https://x.example.com' },
      logger,
      version: '1',
      readinessChecks: { slow: () => new Promise(() => {}) },
    });
    // health router default timeout is 3 s; the request must still complete.
    const res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(503);
  });
});

describe('error envelope', () => {
  it('maps AppError to its status and code with a request id', async () => {
    const res = await request(makeApp()).get('/api/v1/boom/app-error');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'NAME_TAKEN',
      message: 'A document with this name already exists',
    });
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('catches async errors (Express 5)', async () => {
    const res = await request(makeApp()).get('/api/v1/boom/async');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('DOCUMENT_NOT_FOUND');
  });

  it('hides internal error details', async () => {
    const res = await request(makeApp()).get('/api/v1/boom/unexpected');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toMatch(/ER_ACCESS_DENIED|secret|stack/);
  });

  it('returns 404 ROUTE_NOT_FOUND for unknown routes', async () => {
    const res = await request(makeApp()).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
  });

  it('returns 400 INVALID_JSON for malformed bodies', async () => {
    const res = await request(makeApp())
      .post('/api/v1/echo')
      .set('Content-Type', 'application/json')
      .send('{"name":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('returns 413 for oversized bodies', async () => {
    const res = await request(makeApp())
      .post('/api/v1/echo')
      .send({ name: 'x'.repeat(1_100_000) });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('validation', () => {
  it('returns 400 VALIDATION_FAILED with field paths', async () => {
    const res = await request(makeApp()).post('/api/v1/echo').send({ name: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.details[0].path).toBe('name');
  });

  it('strips unknown keys', async () => {
    const res = await request(makeApp()).post('/api/v1/echo').send({ name: 'Budget.xlsx', isAdmin: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ name: 'Budget.xlsx' });
  });
});

describe('request ids & security headers', () => {
  it('propagates a well-formed incoming X-Request-Id', async () => {
    const res = await request(makeApp()).get('/api/v1/health').set('X-Request-Id', 'abcdef12-3456');
    expect(res.headers['x-request-id']).toBe('abcdef12-3456');
  });

  it('replaces a malformed X-Request-Id', async () => {
    const res = await request(makeApp()).get('/api/v1/health').set('X-Request-Id', '<script>');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('sets helmet headers and hides x-powered-by', async () => {
    const res = await request(makeApp()).get('/api/v1/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('only allows the configured CORS origin', async () => {
    const ok = await request(makeApp()).get('/api/v1/health').set('Origin', 'https://documents.example.com');
    expect(ok.headers['access-control-allow-origin']).toBe('https://documents.example.com');
    const bad = await request(makeApp()).get('/api/v1/health').set('Origin', 'https://evil.example.com');
    expect(bad.headers['access-control-allow-origin']).not.toBe('https://evil.example.com');
  });

  it('sends rate-limit headers on API routes', async () => {
    const res = await request(makeApp()).get('/api/v1/nope');
    expect(res.headers['ratelimit-policy'] ?? res.headers['ratelimit']).toBeDefined();
  });
});
