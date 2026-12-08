import { DEPARTMENT_CODE_PATTERN, PERMISSION_CODES, PERMISSION_SCOPES, ROLE_CODES } from '@dmcs/shared';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { validate, validated } from '../../middleware/validate.js';
import { authenticate, requestMeta } from '../auth/auth.middleware.js';
import { principalOf, requirePermission } from '../rbac/rbac.middleware.js';
import { DepartmentsService, MEMBER_ROLES } from './departments.service.js';
import { GroupsService } from './groups.service.js';
import { RolesService } from './roles.service.js';

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();
const id = z.coerce.number().int().positive();
/** Storage area names that departments can't take. */
const RESERVED_CODES = ['COMPANY', 'PERSONAL'];

const schemas = {
  id: { params: z.object({ id }) },
  createDepartment: {
    body: z
      .object({
        code: z
          .string()
          .trim()
          .toUpperCase()
          .regex(DEPARTMENT_CODE_PATTERN, '2–16 capital letters, digits or _')
          .refine((c) => !RESERVED_CODES.includes(c), 'This code is reserved'),
        name: z.string().trim().min(2).max(120),
        description: text(500),
        headUserUuid: z.string().uuid().nullable().optional(),
        storageQuotaBytes: z.number().int().positive().nullable().optional(),
      })
      .strict(),
  },
  updateDepartment: {
    params: z.object({ id }),
    body: z
      .object({
        name: z.string().trim().min(2).max(120).optional(),
        description: text(500),
        headUserUuid: z.string().uuid().nullable().optional(),
        storageQuotaBytes: z.number().int().positive().nullable().optional(),
        isActive: z.boolean().optional(),
      })
      .strict(),
  },
  addMember: {
    params: z.object({ id }),
    body: z
      .object({ userUuid: z.string().uuid(), roleCode: z.enum(MEMBER_ROLES).default('employee') })
      .strict(),
  },
  member: { params: z.object({ id, userUuid: z.string().uuid() }) },
  createGroup: {
    body: z
      .object({
        name: z.string().trim().min(2).max(120),
        description: text(500),
        departmentId: z.number().int().positive().nullable().optional(),
      })
      .strict(),
  },
  updateGroup: {
    params: z.object({ id }),
    body: z.object({ name: z.string().trim().min(2).max(120).optional(), description: text(500) }).strict(),
  },
  groupMember: { params: z.object({ id }), body: z.object({ userUuid: z.string().uuid() }).strict() },
  rolePermissions: {
    params: z.object({ code: z.enum(ROLE_CODES) }),
    body: z
      .object({ permissions: z.partialRecord(z.enum(PERMISSION_CODES), z.enum(PERMISSION_SCOPES)) })
      .strict(),
  },
};

export function orgRouter(ctx: AppContext): Router {
  const router = Router();
  const departments = new DepartmentsService(ctx);
  const groups = new GroupsService(ctx);
  const roles = new RolesService(ctx);
  const signedIn = authenticate(ctx);
  const meta = requestMeta;

  // --- Departments ----------------------------------------------------------
  router.get('/departments', signedIn, async (req, res) => {
    res.json({ data: await departments.list(DepartmentsService.seesInactive(await principalOf(ctx, req))) });
  });

  router.post(
    '/departments',
    signedIn,
    requirePermission(ctx, 'admin.departments.manage'),
    validate(schemas.createDepartment),
    async (req, res) => {
      const { body } = validated<typeof schemas.createDepartment>(req);
      res.status(201).json(await departments.create(await principalOf(ctx, req), body, meta(req)));
    },
  );

  router.get('/departments/:id', signedIn, validate(schemas.id), async (req, res) => {
    res.json(await departments.get(validated<typeof schemas.id>(req).params.id));
  });

  router.patch(
    '/departments/:id',
    signedIn,
    requirePermission(ctx, 'admin.departments.manage'),
    validate(schemas.updateDepartment),
    async (req, res) => {
      const { params, body } = validated<typeof schemas.updateDepartment>(req);
      res.json(await departments.update(await principalOf(ctx, req), params.id, body, meta(req)));
    },
  );

  router.get('/departments/:id/members', signedIn, validate(schemas.id), async (req, res) => {
    const { params } = validated<typeof schemas.id>(req);
    departments.assertCanManageMembers(await principalOf(ctx, req), params.id);
    res.json({ data: await departments.members(params.id) });
  });

  router.post('/departments/:id/members', signedIn, validate(schemas.addMember), async (req, res) => {
    const { params, body } = validated<typeof schemas.addMember>(req);
    res.json({ data: await departments.addMember(await principalOf(ctx, req), params.id, body, meta(req)) });
  });

  router.delete(
    '/departments/:id/members/:userUuid',
    signedIn,
    validate(schemas.member),
    async (req, res) => {
      const { params } = validated<typeof schemas.member>(req);
      res.json({
        data: await departments.removeMember(
          await principalOf(ctx, req),
          params.id,
          params.userUuid,
          meta(req),
        ),
      });
    },
  );

  // --- Groups ---------------------------------------------------------------
  router.get('/groups', signedIn, async (_req, res) => {
    res.json({ data: await groups.list() });
  });

  router.post('/groups', signedIn, validate(schemas.createGroup), async (req, res) => {
    const { body } = validated<typeof schemas.createGroup>(req);
    res.status(201).json(await groups.create(await principalOf(ctx, req), body, meta(req)));
  });

  router.get('/groups/:id', signedIn, validate(schemas.id), async (req, res) => {
    res.json(await groups.get(validated<typeof schemas.id>(req).params.id));
  });

  router.patch('/groups/:id', signedIn, validate(schemas.updateGroup), async (req, res) => {
    const { params, body } = validated<typeof schemas.updateGroup>(req);
    res.json(await groups.update(await principalOf(ctx, req), params.id, body, meta(req)));
  });

  router.delete('/groups/:id', signedIn, validate(schemas.id), async (req, res) => {
    await groups.remove(await principalOf(ctx, req), validated<typeof schemas.id>(req).params.id, meta(req));
    res.status(204).end();
  });

  router.post('/groups/:id/members', signedIn, validate(schemas.groupMember), async (req, res) => {
    const { params, body } = validated<typeof schemas.groupMember>(req);
    res.json(await groups.addMember(await principalOf(ctx, req), params.id, body.userUuid, meta(req)));
  });

  router.delete('/groups/:id/members/:userUuid', signedIn, validate(schemas.member), async (req, res) => {
    const { params } = validated<typeof schemas.member>(req);
    res.json(await groups.removeMember(await principalOf(ctx, req), params.id, params.userUuid, meta(req)));
  });

  // --- Roles ----------------------------------------------------------------
  router.get('/roles', signedIn, async (_req, res) => {
    res.json({ data: await roles.list() });
  });

  router.put(
    '/roles/:code/permissions',
    signedIn,
    requirePermission(ctx, 'admin.roles.manage'),
    validate(schemas.rolePermissions),
    async (req, res) => {
      const { params, body } = validated<typeof schemas.rolePermissions>(req);
      res.json(
        await roles.setPermissions(await principalOf(ctx, req), params.code, body.permissions, meta(req)),
      );
    },
  );

  return router;
}
