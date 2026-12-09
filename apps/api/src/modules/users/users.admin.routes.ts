import { EMPLOYEE_ID_PATTERN, ROLE_CODES } from '@dmcs/shared';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { validate, validated } from '../../middleware/validate.js';
import { authenticate, requestMeta } from '../auth/auth.middleware.js';
import { principalOf, requirePermission } from '../rbac/rbac.middleware.js';
import { UsersAdminService } from './users.admin.service.js';

const name = z.string().trim().min(1).max(80);
const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();
const phone = nullableText(40).refine(
  (v) => v === null || v === undefined || /^[+\d][\d\s()-]{3,39}$/.test(v),
  'Invalid phone number',
);
const email = z.string().trim().toLowerCase().email().max(254);
const employeeId = z
  .string()
  .trim()
  .toUpperCase()
  .regex(EMPLOYEE_ID_PATTERN, 'Use letters, digits, dot, dash or underscore (up to 32)');
const departmentId = z.number().int().positive().nullable();
const password = z.string().min(1).max(128);
const mustChangePassword = z.boolean().default(true);
const roles = z
  .array(z.object({ roleCode: z.enum(ROLE_CODES), departmentId: departmentId.default(null) }))
  .max(20);
const uuidParam = { params: z.object({ uuid: z.string().uuid() }) };

const schemas = {
  list: {
    query: z.object({
      q: z.string().trim().max(100).optional(),
      departmentId: z.coerce.number().int().positive().optional(),
      status: z.enum(['pending', 'active', 'locked', 'deactivated']).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    }),
  },
  create: {
    body: z
      .object({
        employeeId,
        email,
        firstName: name,
        lastName: name,
        jobTitle: nullableText(120),
        phone,
        departmentId: departmentId.optional(),
        roles: roles.default([{ roleCode: 'employee', departmentId: null }]),
        password,
        mustChangePassword,
      })
      .strict(),
  },
  password: { ...uuidParam, body: z.object({ password, mustChangePassword }).strict() },
  update: {
    ...uuidParam,
    body: z
      .object({
        employeeId: employeeId.optional(),
        email: email.optional(),
        firstName: name.optional(),
        lastName: name.optional(),
        jobTitle: nullableText(120),
        phone,
        departmentId: departmentId.optional(),
      })
      .strict(),
  },
  roles: { ...uuidParam, body: z.object({ roles }).strict() },
  uuid: uuidParam,
};

export function usersAdminRouter(ctx: AppContext): Router {
  const router = Router();
  const service = new UsersAdminService(ctx);
  const signedIn = authenticate(ctx);
  const admin = [signedIn, requirePermission(ctx, 'admin.users.manage')];

  // Directory (everyone) / full listing (user administrators).
  router.get('/users', signedIn, validate(schemas.list), async (req, res) => {
    const { query } = validated<typeof schemas.list>(req);
    res.json(await service.list(await principalOf(ctx, req), query));
  });

  router.post('/users', ...admin, validate(schemas.create), async (req, res) => {
    const { body } = validated<typeof schemas.create>(req);
    res.status(201).json(await service.create(await principalOf(ctx, req), body, requestMeta(req)));
  });

  router.get('/users/:uuid', ...admin, validate(schemas.uuid), async (req, res) => {
    res.json(await service.get(validated<typeof schemas.uuid>(req).params.uuid));
  });

  router.patch('/users/:uuid', ...admin, validate(schemas.update), async (req, res) => {
    const { params, body } = validated<typeof schemas.update>(req);
    res.json(await service.update(await principalOf(ctx, req), params.uuid, body, requestMeta(req)));
  });

  router.post('/users/:uuid/password', ...admin, validate(schemas.password), async (req, res) => {
    const { params, body } = validated<typeof schemas.password>(req);
    res.json(await service.setPassword(await principalOf(ctx, req), params.uuid, body, requestMeta(req)));
  });
  router.put('/users/:uuid/roles', ...admin, validate(schemas.roles), async (req, res) => {
    const { params, body } = validated<typeof schemas.roles>(req);
    res.json(await service.setRoles(await principalOf(ctx, req), params.uuid, body.roles, requestMeta(req)));
  });

  const action = (
    path: string,
    run: (s: UsersAdminService, ...a: Parameters<UsersAdminService['activate']>) => Promise<unknown>,
  ) =>
    router.post(`/users/:uuid/${path}`, ...admin, validate(schemas.uuid), async (req, res) => {
      const result = await run(
        service,
        await principalOf(ctx, req),
        validated<typeof schemas.uuid>(req).params.uuid,
        requestMeta(req),
      );
      if (result === undefined) res.status(204).end();
      else res.json(result);
    });

  action('activate', (s, ...a) => s.activate(...a));
  action('deactivate', (s, ...a) => s.deactivate(...a));
  action('unlock', (s, ...a) => s.unlock(...a));
  action('reset-password', (s, ...a) => s.sendPasswordLink(...a));
  action('reset-mfa', (s, ...a) => s.resetMfa(...a));

  return router;
}
