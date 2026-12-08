/**
 * Phase 7 gate: approvals over HTTP against MySQL 8. A full multi-step scenario (department head
 * → group → Company Administrator), every unauthorised-approver case, reject / request changes /
 * resubmit / cancel, locking, and workflow administration.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_DEPARTMENTS, type RoleCode } from '@dmcs/shared';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { AppContext } from '../../src/context.js';
import type { Knex } from '../../src/db/knex.js';
import { approvalsRouter } from '../../src/modules/approvals/approvals.routes.js';
import { authRouter } from '../../src/modules/auth/auth.routes.js';
import { generateTotpSecret, timeStep, totpAt } from '../../src/modules/auth/totp.js';
import { libraryRouter } from '../../src/modules/library/library.routes.js';
import { DisabledScanner } from '../../src/modules/library/scanner.js';
import { StorageService } from '../../src/modules/library/storage.service.js';
import { sharingRouter } from '../../src/modules/sharing/sharing.routes.js';
import { ensureStorageLayout } from '../../src/modules/storage/paths.js';
import {
  createTestUser,
  DEFAULT_PASSWORD,
  hasTestDb,
  openTestDb,
  resetData,
  testContext,
} from '../helpers/testDb.js';

const PDF = (n = 0) =>
  Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n% ${n}\ntrailer << /Root 1 0 R >>\n%%EOF\n`);

describe.skipIf(!hasTestDb)('approvals (HTTP + MySQL)', () => {
  let db: Knex;
  let ctx: AppContext;
  let app: ReturnType<typeof createApp>;
  let storageRoot: string;

  beforeAll(async () => {
    db = await openTestDb();
    storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dmcs-approvals-'));
  });
  afterAll(async () => {
    await db?.destroy();
    await fs.rm(storageRoot, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await resetData(db);
    await fs.rm(storageRoot, { recursive: true, force: true });
    await ensureStorageLayout(
      storageRoot,
      DEFAULT_DEPARTMENTS.map((d) => d.code),
    );
    ctx = testContext(db);
    ctx.storage = new StorageService(storageRoot);
    ctx.scanner = new DisabledScanner();
    app = createApp({
      env: ctx.env,
      logger: pino({ level: 'silent' }),
      version: 'test',
      readinessChecks: {},
      routers: [
        authRouter(ctx, { loginPerMinute: 1000, resetPer15Minutes: 1000 }),
        libraryRouter(ctx),
        sharingRouter(ctx, { publicPerMinute: 1000 }),
        approvalsRouter(ctx),
      ],
    });
    await createTestUser(db, { roles: [{ code: 'super_admin' }] });
  });

  async function actor(
    roles: { code: RoleCode; departmentCode?: string }[] = [{ code: 'employee' }],
    dept = 'FIN',
  ) {
    const secret = generateTotpSecret();
    const user = await createTestUser(db, {
      departmentCode: dept,
      roles,
      mfaSecret: secret,
      mfaKey: ctx.mfaKey,
    });
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ employeeId: user.employeeId, password: DEFAULT_PASSWORD });
    const verify = await request(app)
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: login.body.mfaToken, code: totpAt(secret, timeStep()) });
    expect(verify.status).toBe(200);
    const auth = `Bearer ${verify.body.accessToken as string}`;
    const uuid = (await db('users').where({ id: user.id }).first<{ uuid: string }>('uuid')).uuid;
    return {
      ...user,
      uuid,
      get: (p: string) => request(app).get(`/api/v1${p}`).set('Authorization', auth),
      post: (p: string, body?: object) =>
        request(app).post(`/api/v1${p}`).set('Authorization', auth).send(body),
      patch: (p: string, body: object) =>
        request(app).patch(`/api/v1${p}`).set('Authorization', auth).send(body),
      upload: (url: string, name: string, data: Buffer) =>
        request(app)
          .post(`/api/v1${url}`)
          .set('Authorization', auth)
          .attach('files', data, { filename: name, contentType: 'application/pdf' }),
    };
  }
  type Actor = Awaited<ReturnType<typeof actor>>;

  const deptId = async (code: string) =>
    (await db('departments').where({ code }).first<{ id: number }>('id')).id;
  async function setHead(code: string, a: Actor) {
    await db('departments').where({ code }).update({ head_user_id: a.id });
  }
  async function group(name: string, members: Actor[]): Promise<number> {
    const [id] = await db('user_groups').insert({ name });
    await db('user_group_members').insert(members.map((m) => ({ group_id: id, user_id: m.id })));
    return id!;
  }
  async function upload(a: Actor, name = 'budget.pdf'): Promise<string> {
    const libs = (await a.get('/libraries')).body as { type: string; root: { uuid: string } }[];
    const root = libs.find((l) => l.type === 'department')!.root.uuid;
    const res = await a.upload(`/documents/upload?folderUuid=${root}`, name, PDF());
    expect(res.body.results?.[0]?.status, JSON.stringify(res.body)).toBe('uploaded');
    return res.body.results[0].document.uuid as string;
  }
  const doc = (uuid: string) =>
    db('documents')
      .where({ uuid })
      .first<{ status: string; is_locked: number; lock_reason: string | null }>(
        'status',
        'is_locked',
        'lock_reason',
      );
  const notes = (a: Actor, type: string) =>
    db('notifications').where({ user_id: a.id, type }).count({ n: '*' });

  /** Company Administrator + a workflow: Department Head → group → Company Administrator. */
  async function setup() {
    const admin = await actor([{ code: 'company_admin' }], 'ADM');
    const head = await actor([{ code: 'dept_head', departmentCode: 'FIN' }]);
    await setHead('FIN', head);
    const reviewer = await actor();
    const reviewers = await group('Finance reviewers', [reviewer]);
    const wf = await admin.post('/approval-workflows', {
      name: 'Finance sign-off',
      description: 'Budget documents',
      steps: [
        { name: 'Department Head review', approverType: 'department_head', dueInHours: 48 },
        { name: 'Finance reviewers', approverType: 'group', groupId: reviewers },
        { name: 'Management', approverType: 'role', roleCode: 'company_admin' },
      ],
    });
    expect(wf.status, JSON.stringify(wf.body)).toBe(201);
    const submitter = await actor();
    return { admin, head, reviewer, submitter, workflowId: wf.body.id as number };
  }
  const submit = (a: Actor, docUuid: string, workflowId: number, title = 'Q1 budget') =>
    a.post(`/documents/${docUuid}/approvals`, { workflowId, title, note: 'Please review' });
  const decide = (a: Actor, uuid: string, action: string, comment?: string) =>
    a.post(`/approvals/${uuid}/decision`, { action, ...(comment ? { comment } : {}) });

  // -------------------------------------------------------------------------

  it('runs a full three-step approval and rejects every unauthorised approver', async () => {
    const { admin, head, reviewer, submitter, workflowId } = await setup();
    const colleague = await actor(); // same department, not assigned
    const hrHead = await actor([{ code: 'dept_head', departmentCode: 'HR' }], 'HR');
    const docUuid = await upload(submitter);

    const res = await submit(submitter, docUuid, workflowId);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const a = res.body as {
      uuid: string;
      versionNumber: number;
      steps: { status: string; approver: { label: string } }[];
    };
    expect(a.versionNumber).toBe(1);
    expect(a.steps.map((s) => s.status)).toEqual(['pending', 'waiting', 'waiting']);
    expect(a.steps[0]!.approver.label).toMatch(/Head of Finance/);
    expect(await doc(docUuid)).toMatchObject({ status: 'in_review', is_locked: 1 });
    // Locked: no new versions, no rename, while under review.
    expect((await submitter.upload(`/documents/${docUuid}/versions`, 'budget.pdf', PDF(2))).status).toBe(423);
    expect((await submitter.patch(`/documents/${docUuid}`, { name: 'x.pdf' })).status).toBeGreaterThanOrEqual(
      403,
    );
    expect(await notes(head, 'approval.requested')).toEqual([{ n: 1 }]);
    expect(await notes(reviewer, 'approval.requested')).toEqual([{ n: 0 }]);

    // Step 1: only the Finance head.
    expect((await decide(submitter, a.uuid, 'approve')).body.error.code).toBe('SELF_APPROVAL');
    expect((await decide(colleague, a.uuid, 'approve')).body.error.code).toBe('NOT_AN_APPROVER');
    expect((await decide(reviewer, a.uuid, 'approve')).body.error.code).toBe('NOT_AN_APPROVER');
    expect((await decide(admin, a.uuid, 'approve')).body.error.code).toBe('NOT_AN_APPROVER');
    expect((await decide(hrHead, a.uuid, 'approve')).status).toBe(404); // can't even see it
    expect((await head.get('/approvals?box=to-review')).body.map((x: { uuid: string }) => x.uuid)).toEqual([
      a.uuid,
    ]);
    expect((await colleague.get('/approvals?box=to-review')).body).toEqual([]);
    expect((await head.get('/approvals/count')).body).toEqual({ toReview: 1 });

    let r = await decide(head, a.uuid, 'approve', 'Numbers look right');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.steps.map((s: { status: string }) => s.status)).toEqual(['approved', 'pending', 'waiting']);
    // The head can't decide step 2 too.
    expect((await decide(head, a.uuid, 'approve')).body.error.code).toBe('NOT_AN_APPROVER');
    expect(await notes(reviewer, 'approval.requested')).toEqual([{ n: 1 }]);

    r = await decide(reviewer, a.uuid, 'approve');
    expect(r.body.steps.map((s: { status: string }) => s.status)).toEqual([
      'approved',
      'approved',
      'pending',
    ]);
    expect((await admin.get('/approvals?box=to-review')).body).toHaveLength(1);

    r = await decide(admin, a.uuid, 'approve');
    expect(r.body).toMatchObject({ status: 'approved', canDecide: false, currentStep: null });
    expect(r.body.completedAt).not.toBeNull();
    expect(await doc(docUuid)).toMatchObject({ status: 'approved', is_locked: 0, lock_reason: null });
    expect(await notes(submitter, 'approval.approved')).toEqual([{ n: 1 }]);
    expect((await decide(admin, a.uuid, 'approve')).status).toBe(409);

    // Timeline and audit trail.
    const detail = (await submitter.get(`/approvals/${a.uuid}`)).body;
    expect(detail.comments.map((c: { action: string }) => c.action)).toEqual([
      'submit',
      'approve',
      'approve',
      'approve',
    ]);
    expect(detail.comments[1].comment).toBe('Numbers look right');
    expect(detail.steps[0].decidedBy.uuid).toBe(head.uuid);
    expect(
      await db('activity_logs').where('action', 'like', 'approval.%').orderBy('id').pluck('action'),
    ).toEqual([
      'approval.submitted',
      'approval.step_approved',
      'approval.step_approved',
      'approval.step_approved',
    ]);

    // A later edit makes the document a draft again; the approval still names version 1.
    expect((await submitter.upload(`/documents/${docUuid}/versions`, 'budget.pdf', PDF(3))).status).toBe(201);
    expect((await doc(docUuid))!.status).toBe('draft');
    const history = (await submitter.get(`/documents/${docUuid}/approvals`)).body;
    expect(history[0]).toMatchObject({ status: 'approved', versionNumber: 1 });
    // The version list still marks which version was approved.
    const versions = (await submitter.get(`/documents/${docUuid}/versions`)).body as {
      versionNumber: number;
      approved: boolean;
    }[];
    expect(versions.map((v) => [v.versionNumber, v.approved])).toEqual([
      [2, false],
      [1, true],
    ]);
  });

  it('reject needs a comment, ends the approval and unlocks the document', async () => {
    const { head, submitter, workflowId } = await setup();
    const docUuid = await upload(submitter);
    const { uuid } = (await submit(submitter, docUuid, workflowId)).body as { uuid: string };
    const noComment = await decide(head, uuid, 'reject');
    expect(noComment.status).toBe(400);
    expect(noComment.body.error.code).toBe('COMMENT_REQUIRED');
    const r = await decide(head, uuid, 'reject', 'Wrong quarter');
    expect(r.body.status).toBe('rejected');
    expect(r.body.steps.map((s: { status: string }) => s.status)).toEqual(['rejected', 'skipped', 'skipped']);
    expect(await doc(docUuid)).toMatchObject({ status: 'rejected', is_locked: 0 });
    expect(await notes(submitter, 'approval.rejected')).toEqual([{ n: 1 }]);
  });

  it('request changes → edit → resubmit binds the new version and starts again', async () => {
    const { head, reviewer, submitter, workflowId } = await setup();
    const docUuid = await upload(submitter);
    const { uuid } = (await submit(submitter, docUuid, workflowId)).body as { uuid: string };
    await decide(head, uuid, 'approve');
    const back = await decide(reviewer, uuid, 'request_changes', 'Add the totals');
    expect(back.body).toMatchObject({ status: 'changes_requested', canResubmit: false });
    expect(await doc(docUuid)).toMatchObject({ status: 'draft', is_locked: 0 });
    expect((await submitter.get(`/approvals/${uuid}`)).body.canResubmit).toBe(true);

    // The submitter fixes it (allowed now that it is unlocked)...
    expect((await submitter.upload(`/documents/${docUuid}/versions`, 'budget.pdf', PDF(4))).status).toBe(201);
    // ... nobody else may resubmit, and a second approval can't start while this one is open.
    expect((await head.post(`/approvals/${uuid}/resubmit`, {})).status).toBe(403);
    expect((await submit(submitter, docUuid, workflowId)).body.error.code).toBe('APPROVAL_IN_PROGRESS');

    const again = await submitter.post(`/approvals/${uuid}/resubmit`, { comment: 'Totals added' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({ status: 'in_progress', versionNumber: 2, isCurrentVersion: true });
    expect(again.body.steps.map((s: { status: string }) => s.status)).toEqual([
      'pending',
      'waiting',
      'waiting',
    ]);
    expect(await doc(docUuid)).toMatchObject({ status: 'in_review', is_locked: 1 });
    expect(await notes(head, 'approval.requested')).toEqual([{ n: 2 }]);
  });

  it('only the submitter or a workflow administrator can cancel', async () => {
    const { admin, head, submitter, workflowId } = await setup();
    const docUuid = await upload(submitter);
    const { uuid } = (await submit(submitter, docUuid, workflowId)).body as { uuid: string };
    expect((await head.post(`/approvals/${uuid}/cancel`, {})).status).toBe(403);
    const r = await submitter.post(`/approvals/${uuid}/cancel`, { comment: 'Wrong file' });
    expect(r.body.status).toBe('cancelled');
    expect(await doc(docUuid)).toMatchObject({ status: 'draft', is_locked: 0 });
    expect((await decide(head, uuid, 'approve')).status).toBe(409);
    // A new approval can start; an administrator may cancel it.
    const second = (await submit(submitter, docUuid, workflowId, 'Q1 budget v2')).body as { uuid: string };
    expect((await admin.post(`/approvals/${second.uuid}/cancel`, {})).body.status).toBe('cancelled');
    expect(await notes(submitter, 'approval.cancelled')).toEqual([{ n: 1 }]);
  });

  it('refuses submissions without edit access, without an approver, or with a foreign workflow', async () => {
    const { admin, head, submitter, workflowId } = await setup();
    const docUuid = await upload(submitter);
    // View-only via a share: can't submit.
    const hr = await actor([{ code: 'employee' }], 'HR');
    await submitter.post('/shares', {
      targetType: 'document',
      targetUuid: docUuid,
      recipients: [{ type: 'user', uuid: hr.uuid }],
    });
    expect((await submit(hr, docUuid, workflowId)).status).toBe(403);
    // The head can't approve their own submission, and is the only step-1 approver.
    const headDoc = await upload(head, 'head.pdf');
    const own = await submit(head, headDoc, workflowId);
    expect(own.status).toBe(422);
    expect(own.body.error.code).toBe('NO_APPROVER');
    // No head for the department.
    await db('departments').where({ code: 'FIN' }).update({ head_user_id: null });
    expect((await submit(submitter, docUuid, workflowId)).body.error.message).toMatch(/no department head/);
    // A workflow restricted to HR can't be used for a Finance document.
    const hrWf = await admin.post('/approval-workflows', {
      name: 'HR only',
      departmentId: await deptId('HR'),
      steps: [{ name: 'Admin', approverType: 'role', roleCode: 'company_admin' }],
    });
    expect((await submit(submitter, docUuid, hrWf.body.id)).body.error.code).toBe('WORKFLOW_NOT_AVAILABLE');
    expect(
      (await submitter.get(`/approval-workflows?documentUuid=${docUuid}`)).body.map(
        (w: { name: string }) => w.name,
      ),
    ).toEqual(['Finance sign-off']);
    expect(await db('approvals').count({ n: '*' })).toEqual([{ n: 0 }]);
  });

  it('workflow templates: only administrators manage them; edits never touch running approvals', async () => {
    const { admin, head, submitter, workflowId } = await setup();
    const steps = [{ name: 'Check', approverType: 'role', roleCode: 'company_admin' }];
    expect((await submitter.post('/approval-workflows', { name: 'Mine', steps })).status).toBe(403);
    expect((await head.post('/approval-workflows', { name: 'Mine', steps })).status).toBe(403);
    expect((await admin.post('/approval-workflows', { name: 'Finance sign-off', steps })).status).toBe(409);
    const bad = await admin.post('/approval-workflows', {
      name: 'Bad',
      steps: [{ name: 'x', approverType: 'role', roleCode: 'viewer' }],
    });
    expect(bad.body.error.code).toBe('ROLE_CANNOT_APPROVE');
    expect((await admin.post('/approval-workflows', { name: 'Empty', steps: [] })).status).toBe(400);

    const docUuid = await upload(submitter);
    const { uuid } = (await submit(submitter, docUuid, workflowId)).body as { uuid: string };
    const changed = await admin.patch(`/approval-workflows/${workflowId}`, { steps, lockDocument: false });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body).toMatchObject({ lockDocument: false, activeApprovals: 1 });
    expect(changed.body.steps).toHaveLength(1);
    // The running approval keeps its three-step snapshot and the head still decides step 1.
    expect((await submitter.get(`/approvals/${uuid}`)).body.steps).toHaveLength(3);
    expect((await decide(head, uuid, 'approve')).status).toBe(200);
    // Deactivated workflows can't be used for new submissions.
    await admin.patch(`/approval-workflows/${workflowId}`, { isActive: false });
    const other = await upload(submitter, 'other.pdf');
    expect((await submit(submitter, other, workflowId)).body.error.code).toBe('WORKFLOW_NOT_AVAILABLE');
    expect((await submitter.get('/approvals?box=all')).status).toBe(403);
    expect((await admin.get('/approvals?box=all')).body).toHaveLength(1);
  });

  it('comments notify the submitter and the current approvers; outsiders cannot comment', async () => {
    const { head, submitter, workflowId } = await setup();
    const outsider = await actor([{ code: 'employee' }], 'OPS');
    const docUuid = await upload(submitter);
    const { uuid } = (await submit(submitter, docUuid, workflowId)).body as { uuid: string };
    const r = await head.post(`/approvals/${uuid}/comments`, { comment: 'Is Q4 included?' });
    expect(r.status).toBe(201);
    expect(r.body.comments.at(-1)).toMatchObject({ action: 'comment', comment: 'Is Q4 included?' });
    expect(await notes(submitter, 'approval.comment')).toEqual([{ n: 1 }]);
    expect((await outsider.post(`/approvals/${uuid}/comments`, { comment: 'hi' })).status).toBe(404);
    expect((await outsider.get(`/approvals/${uuid}`)).status).toBe(404);
  });
});
