import { Router, type Request } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { validate, validated } from '../../middleware/validate.js';
import { authenticate, requestMeta } from '../auth/auth.middleware.js';
import type { Actor } from '../library/library.base.js';
import { findDocument } from '../library/library.repo.js';
import { principalOf, requirePermission } from '../rbac/rbac.middleware.js';
import { ApprovalsService } from './approvals.service.js';
import { APPROVER_TYPES, MAX_STEPS } from './workflows.service.js';

const uuid = z.string().uuid();
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const step = z
  .object({
    name: z.string().trim().min(1).max(120),
    approverType: z.enum(APPROVER_TYPES),
    roleCode: z.string().max(40).nullable().optional(),
    userUuid: uuid.nullable().optional(),
    groupId: z.number().int().positive().nullable().optional(),
    departmentId: z.number().int().positive().nullable().optional(),
    dueInHours: z
      .number()
      .int()
      .min(1)
      .max(24 * 90)
      .nullable()
      .optional(),
  })
  .strict();
const workflowBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: optionalText(500),
    departmentId: z.number().int().positive().nullable().optional(),
    lockDocument: z.boolean().optional(),
    isActive: z.boolean().optional(),
    steps: z.array(step).min(1).max(MAX_STEPS),
  })
  .strict();

const schemas = {
  workflows: { query: z.object({ documentUuid: uuid.optional() }) },
  workflowId: { params: z.object({ id: z.coerce.number().int().positive() }) },
  createWorkflow: { body: workflowBody },
  updateWorkflow: {
    params: z.object({ id: z.coerce.number().int().positive() }),
    body: workflowBody.partial().strict(),
  },
  submit: {
    params: z.object({ uuid }),
    body: z
      .object({
        workflowId: z.number().int().positive(),
        title: z.string().trim().min(1).max(200),
        note: optionalText(5000),
      })
      .strict(),
  },
  doc: { params: z.object({ uuid }) },
  list: {
    query: z.object({
      box: z.enum(['to-review', 'mine', 'all']).default('to-review'),
      status: z.enum(['in_progress', 'approved', 'rejected', 'changes_requested', 'cancelled']).optional(),
    }),
  },
  approval: { params: z.object({ uuid }) },
  decision: {
    params: z.object({ uuid }),
    body: z
      .object({ action: z.enum(['approve', 'reject', 'request_changes']), comment: optionalText(5000) })
      .strict(),
  },
  note: { params: z.object({ uuid }), body: z.object({ comment: optionalText(5000) }).strict() },
  comment: {
    params: z.object({ uuid }),
    body: z.object({ comment: z.string().trim().min(1).max(5000) }).strict(),
  },
};

/** Approval workflows and approvals (docs/04 §3.8). */
export function approvalsRouter(ctx: AppContext): Router {
  const router = Router();
  const service = new ApprovalsService(ctx);
  const signedIn = authenticate(ctx);
  const actor = async (req: Request): Promise<Actor> => ({
    principal: await principalOf(ctx, req),
    meta: requestMeta(req),
  });

  // --- Workflow templates -------------------------------------------------------
  router.get('/approval-workflows', signedIn, validate(schemas.workflows), async (req, res) => {
    const { query } = validated<typeof schemas.workflows>(req);
    const p = await principalOf(ctx, req);
    if (query.documentUuid) {
      // Workflows usable for this document (needs view access to know its department).
      const doc = await findDocument(ctx.db, { uuid: query.documentUuid });
      const visible = doc && (await service.resolver(p).document(doc)).has('document.view');
      res.json(
        visible ? await service.workflows.list(p, { departmentId: doc.department_id, usableOnly: true }) : [],
      );
      return;
    }
    res.json(await service.workflows.list(p));
  });
  router.get('/approval-workflows/:id', signedIn, validate(schemas.workflowId), async (req, res) => {
    const { params } = validated<typeof schemas.workflowId>(req);
    res.json(await service.workflows.get(params.id));
  });
  const manage = requirePermission(ctx, 'admin.workflows.manage');
  router.post('/approval-workflows', signedIn, manage, validate(schemas.createWorkflow), async (req, res) => {
    const { body } = validated<typeof schemas.createWorkflow>(req);
    res.status(201).json(await service.workflows.create(await principalOf(ctx, req), requestMeta(req), body));
  });
  router.patch(
    '/approval-workflows/:id',
    signedIn,
    manage,
    validate(schemas.updateWorkflow),
    async (req, res) => {
      const { params, body } = validated<typeof schemas.updateWorkflow>(req);
      res.json(
        await service.workflows.update(await principalOf(ctx, req), requestMeta(req), params.id, body),
      );
    },
  );

  // --- Approvals -------------------------------------------------------------------
  router.post('/documents/:uuid/approvals', signedIn, validate(schemas.submit), async (req, res) => {
    const { params, body } = validated<typeof schemas.submit>(req);
    res.status(201).json(await service.submit(await actor(req), params.uuid, body));
  });
  router.get('/documents/:uuid/approvals', signedIn, validate(schemas.doc), async (req, res) => {
    const { params } = validated<typeof schemas.doc>(req);
    res.json(await service.forDocument(await principalOf(ctx, req), params.uuid));
  });
  router.get('/approvals', signedIn, validate(schemas.list), async (req, res) => {
    const { query } = validated<typeof schemas.list>(req);
    res.json(await service.list(await principalOf(ctx, req), query.box, query.status));
  });
  router.get('/approvals/count', signedIn, async (req, res) => {
    res.json({ toReview: await service.toReviewCount(await principalOf(ctx, req)) });
  });
  router.get('/approvals/:uuid', signedIn, validate(schemas.approval), async (req, res) => {
    const { params } = validated<typeof schemas.approval>(req);
    res.json(await service.detail(await principalOf(ctx, req), params.uuid));
  });
  router.post('/approvals/:uuid/decision', signedIn, validate(schemas.decision), async (req, res) => {
    const { params, body } = validated<typeof schemas.decision>(req);
    res.json(await service.decide(await actor(req), params.uuid, body));
  });
  router.post('/approvals/:uuid/comments', signedIn, validate(schemas.comment), async (req, res) => {
    const { params, body } = validated<typeof schemas.comment>(req);
    res.status(201).json(await service.comment(await actor(req), params.uuid, body.comment));
  });
  router.post('/approvals/:uuid/cancel', signedIn, validate(schemas.note), async (req, res) => {
    const { params, body } = validated<typeof schemas.note>(req);
    res.json(await service.cancel(await actor(req), params.uuid, body.comment ?? null));
  });
  router.post('/approvals/:uuid/resubmit', signedIn, validate(schemas.note), async (req, res) => {
    const { params, body } = validated<typeof schemas.note>(req);
    res.json(await service.resubmit(await actor(req), params.uuid, body.comment ?? null));
  });
  return router;
}
