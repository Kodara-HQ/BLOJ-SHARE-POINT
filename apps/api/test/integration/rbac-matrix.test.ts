/**
 * RBAC matrix (docs/03 §5): every role × document permission × relationship to the item,
 * checked through the policy engine against MySQL, plus the overrides (ACLs, inheritance breaks,
 * shares, locks, deactivation, Recycle Bin). Every scenario also asserts that the SQL visibility
 * predicate returns exactly the items the code path says are viewable.
 */
import {
  DEFAULT_ROLE_PERMISSIONS,
  DOCUMENT_PERMISSIONS,
  type DocumentPermission,
  type RoleCode,
  ROLE_CODES,
} from '@dmcs/shared';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  COMPANY_LIBRARY_DEPARTMENT_PERMISSIONS,
  effectivePermissions,
  loadDocumentContext,
  loadFolderContext,
  OWNER_PERMISSIONS,
  type DocumentAction,
} from '../../src/modules/rbac/policy.js';
import { loadPrincipal, type Principal } from '../../src/modules/rbac/principal.js';
import { visibleDocumentsQuery, visibleFoldersQuery } from '../../src/modules/rbac/visibility.js';
import {
  PermissionResolver,
  type DocumentPermissionRow,
  type FolderPermissionRow,
} from '../../src/modules/library/permissions.js';
import { createDocument, createFolder, departmentId, type TestFolder } from '../helpers/library.js';
import { createTestUser, hasTestDb, openTestDb, resetData } from '../helpers/testDb.js';

const RELATIONSHIPS = [
  'own_item',
  'same_department',
  'other_department',
  'company_library',
  'confidential_same_department',
  'confidential_other_department',
  'personal_library_of_another_user',
] as const;
type Relationship = (typeof RELATIONSHIPS)[number];

/** Expected result straight from the docs/03 tables (an oracle independent of policy.ts). */
function expected(role: RoleCode, rel: Relationship): Set<DocumentPermission> {
  const grants = DEFAULT_ROLE_PERMISSIONS[role];
  const set = new Set<DocumentPermission>();
  for (const perm of DOCUMENT_PERMISSIONS) {
    const scope = grants[perm];
    let ok = false;
    switch (rel) {
      case 'own_item':
        ok = scope !== undefined || (role !== 'viewer' && OWNER_PERMISSIONS.includes(perm));
        break;
      case 'same_department':
      case 'confidential_same_department':
        ok = scope === 'company' || scope === 'department';
        break;
      case 'other_department':
        ok = scope === 'company';
        break;
      case 'company_library':
        ok =
          scope === 'company' ||
          (scope === 'department' && COMPANY_LIBRARY_DEPARTMENT_PERMISSIONS.includes(perm));
        break;
      case 'confidential_other_department':
        ok = scope === 'company' && role === 'super_admin';
        break;
      case 'personal_library_of_another_user':
        ok = false;
        break;
    }
    if (ok) set.add(perm);
  }
  if (set.size) set.add('document.view');
  return set;
}

async function visibleIds(db: Knex, p: Principal): Promise<number[]> {
  const rows = await visibleDocumentsQuery(db, p).select<{ id: number }[]>('d.id').orderBy('d.id');
  return rows.map((r) => r.id);
}

/** Asserts that the SQL predicate and the policy engine agree on every document and folder. */
async function assertAgreement(db: Knex, userIds: number[]): Promise<void> {
  const docIds = (await db('documents').whereNull('deleted_at').select<{ id: number }[]>('id')).map(
    (r) => r.id,
  );
  const folderIds = (await db('folders').whereNull('deleted_at').select<{ id: number }[]>('id')).map(
    (r) => r.id,
  );
  for (const userId of userIds) {
    const p = await loadPrincipal(db, userId);
    const byCode: number[] = [];
    for (const id of docIds) {
      const ctx = (await loadDocumentContext(db, id))!;
      if (effectivePermissions(p, ctx).has('document.view')) byCode.push(id);
    }
    expect(await visibleIds(db, p), `documents visible to user ${userId}`).toEqual(
      byCode.sort((a, b) => a - b),
    );

    const foldersByCode: number[] = [];
    for (const id of folderIds) {
      const ctx = (await loadFolderContext(db, id))!;
      if (!ctx.deleted && effectivePermissions(p, ctx).has('document.view')) foldersByCode.push(id);
    }
    const sqlFolders = (
      await visibleFoldersQuery(db, p).select<{ id: number }[]>('f.id').orderBy('f.id')
    ).map((r) => r.id);
    expect(sqlFolders, `folders visible to user ${userId}`).toEqual(foldersByCode.sort((a, b) => a - b));

    // The batch resolver used by list endpoints must give exactly the single-item answer,
    // including for items in the Recycle Bin.
    const resolver = new PermissionResolver(db, p);
    const allDocs = await db('documents').select<DocumentPermissionRow[]>(
      'id',
      'folder_id',
      'owner_id',
      'department_id',
      'is_locked',
      'deleted_at',
    );
    const batchDocs = await resolver.forDocuments(allDocs);
    for (const d of allDocs) {
      const single = effectivePermissions(p, (await loadDocumentContext(db, d.id))!);
      expect([...batchDocs.get(d.id)!].sort(), `batch permissions for document ${d.id}`).toEqual(
        [...single].sort(),
      );
    }
    const allFolders = await db('folders').select<FolderPermissionRow[]>(
      'id',
      'parent_id',
      'owner_id',
      'library_type',
      'department_id',
      'inherit_permissions',
      'is_confidential',
      'deleted_at',
    );
    const batchFolders = await resolver.forFolders(allFolders);
    for (const f of allFolders) {
      const single = effectivePermissions(p, (await loadFolderContext(db, f.id))!);
      expect([...batchFolders.get(f.id)!].sort(), `batch permissions for folder ${f.id}`).toEqual(
        [...single].sort(),
      );
    }
  }
}

describe.skipIf(!hasTestDb)('RBAC matrix (policy engine + SQL, MySQL)', () => {
  let db: Knex;
  const actors = {} as Record<RoleCode, number>;
  const items = {} as Record<Exclude<Relationship, 'own_item'>, number>;
  const ownItems = {} as Record<RoleCode, number>;
  let finRoot: TestFolder;
  let hrRoot: TestFolder;
  let companyRoot: TestFolder;
  let finColleague: number;
  let hrUser: number;

  beforeAll(async () => {
    db = await openTestDb();
    await resetData(db);
    // One actor per role, all primarily in Finance.
    for (const role of ROLE_CODES) {
      const deptScoped = role === 'dept_head' || role === 'dept_admin';
      actors[role] = (
        await createTestUser(db, {
          departmentCode: 'FIN',
          roles: [{ code: role, ...(deptScoped && { departmentCode: 'FIN' }) }],
        })
      ).id;
    }
    finColleague = (await createTestUser(db, { departmentCode: 'FIN' })).id;
    hrUser = (await createTestUser(db, { departmentCode: 'HR' })).id;
    const outsider = (await createTestUser(db, { departmentCode: 'OPS' })).id;

    companyRoot = await createFolder(db, { name: 'Company', ownerId: outsider, library: 'company' });
    finRoot = await createFolder(db, {
      name: 'Finance',
      ownerId: finColleague,
      library: 'department',
      departmentCode: 'FIN',
    });
    hrRoot = await createFolder(db, {
      name: 'HR',
      ownerId: hrUser,
      library: 'department',
      departmentCode: 'HR',
    });
    const finConfidential = await createFolder(db, {
      name: 'Payroll',
      ownerId: finColleague,
      parent: finRoot,
      confidential: true,
    });
    const hrConfidential = await createFolder(db, {
      name: 'Cases',
      ownerId: hrUser,
      parent: hrRoot,
      confidential: true,
    });
    const personal = await createFolder(db, { name: 'My Documents', ownerId: hrUser, library: 'personal' });

    items.same_department = await createDocument(db, { folder: finRoot, ownerId: finColleague });
    items.other_department = await createDocument(db, { folder: hrRoot, ownerId: hrUser });
    items.company_library = await createDocument(db, { folder: companyRoot, ownerId: outsider });
    items.confidential_same_department = await createDocument(db, {
      folder: finConfidential,
      ownerId: finColleague,
    });
    items.confidential_other_department = await createDocument(db, {
      folder: hrConfidential,
      ownerId: hrUser,
    });
    items.personal_library_of_another_user = await createDocument(db, { folder: personal, ownerId: hrUser });
    for (const role of ROLE_CODES)
      ownItems[role] = await createDocument(db, { folder: finRoot, ownerId: actors[role] });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  describe('role × permission × relationship', () => {
    const cases = ROLE_CODES.flatMap((role) =>
      RELATIONSHIPS.flatMap((rel) => DOCUMENT_PERMISSIONS.map((perm) => ({ role, rel, perm }))),
    );
    const cache = new Map<string, Set<DocumentAction>>();

    it.each(cases)('$role · $rel · $perm', async ({ role, rel, perm }) => {
      const key = `${role}:${rel}`;
      if (!cache.has(key)) {
        const p = await loadPrincipal(db, actors[role]);
        const itemId = rel === 'own_item' ? ownItems[role] : items[rel];
        cache.set(key, effectivePermissions(p, (await loadDocumentContext(db, itemId))!));
      }
      expect(cache.get(key)!.has(perm)).toBe(expected(role, rel).has(perm));
    });

    it('covers about 400 cells', () => {
      expect(cases.length).toBeGreaterThanOrEqual(400);
    });

    it('SQL visibility agrees with the policy engine for every actor', async () => {
      await assertAgreement(db, [...Object.values(actors), finColleague, hrUser]);
    });
  });

  describe('overrides', () => {
    it('an explicit ACL on a folder grants a Viewer edit rights below it', async () => {
      const viewer = actors.viewer;
      const folder = await createFolder(db, { name: 'Budgets', ownerId: hrUser, parent: hrRoot });
      const doc = await createDocument(db, { folder, ownerId: hrUser });
      await db('document_permissions').insert({
        folder_id: hrRoot.id,
        principal_user_id: viewer,
        can_view: 1,
        can_edit: 1,
      });
      const set = effectivePermissions(
        await loadPrincipal(db, viewer),
        (await loadDocumentContext(db, doc))!,
      );
      expect([...set].sort()).toEqual(['document.edit', 'document.view']);
      await assertAgreement(db, [viewer]);
      await db('document_permissions').where({ principal_user_id: viewer }).delete();
    });

    it('ACLs match groups, roles and departments as principals', async () => {
      const employee = actors.employee;
      const [groupId] = await db('user_groups').insert({ name: 'Auditors' });
      await db('user_group_members').insert({ group_id: groupId, user_id: employee });
      const g = await createDocument(db, { folder: hrRoot, ownerId: hrUser });
      const r = await createDocument(db, { folder: hrRoot, ownerId: hrUser });
      const d = await createDocument(db, { folder: hrRoot, ownerId: hrUser });
      const employeeRole = await db('roles').where({ code: 'employee' }).first<{ id: number }>('id');
      await db('document_permissions').insert([
        { document_id: g, principal_group_id: groupId, can_view: 1 },
        { document_id: r, principal_role_id: employeeRole.id, can_view: 1, can_download: 1 },
        { document_id: d, principal_department_id: await departmentId(db, 'FIN'), can_view: 1 },
      ]);
      const p = await loadPrincipal(db, employee);
      expect(effectivePermissions(p, (await loadDocumentContext(db, g))!).has('document.view')).toBe(true);
      expect(effectivePermissions(p, (await loadDocumentContext(db, r))!).has('document.download')).toBe(
        true,
      );
      expect(effectivePermissions(p, (await loadDocumentContext(db, d))!).has('document.view')).toBe(true);
      // A Finance viewer is not in the group, so the group ACL does not reach them.
      expect(
        effectivePermissions(await loadPrincipal(db, actors.viewer), (await loadDocumentContext(db, g))!)
          .size,
      ).toBe(0);
      await assertAgreement(db, [employee, actors.viewer, hrUser]);
      await db('document_permissions').whereIn('document_id', [g, r, d]).delete();
    });

    it('a folder that breaks inheritance stops ACLs from above', async () => {
      const viewer = actors.viewer;
      const isolated = await createFolder(db, {
        name: 'Isolated',
        ownerId: hrUser,
        parent: hrRoot,
        inherit: false,
      });
      const inner = await createFolder(db, { name: 'Inner', ownerId: hrUser, parent: isolated });
      const doc = await createDocument(db, { folder: inner, ownerId: hrUser });
      await db('document_permissions').insert({
        folder_id: hrRoot.id,
        principal_user_id: viewer,
        can_view: 1,
      });
      const p = await loadPrincipal(db, viewer);
      expect(effectivePermissions(p, (await loadDocumentContext(db, doc))!).size).toBe(0);
      // An ACL on the breaking folder itself still applies below it.
      await db('document_permissions').insert({
        folder_id: isolated.id,
        principal_user_id: viewer,
        can_view: 1,
      });
      expect(effectivePermissions(p, (await loadDocumentContext(db, doc))!).has('document.view')).toBe(true);
      await assertAgreement(db, [viewer]);
      await db('document_permissions').where({ principal_user_id: viewer }).delete();
    });

    it('shares grant view/edit/download until they expire or are revoked', async () => {
      const viewer = actors.viewer;
      const active = await createDocument(db, { folder: hrRoot, ownerId: hrUser });
      const expired = await createDocument(db, { folder: hrRoot, ownerId: hrUser });
      const revoked = await createDocument(db, { folder: hrRoot, ownerId: hrUser });
      const viaFolder = await createFolder(db, { name: 'Shared', ownerId: hrUser, parent: hrRoot });
      const inShared = await createDocument(db, { folder: viaFolder, ownerId: hrUser });
      await db('document_shares').insert([
        {
          document_id: active,
          shared_by: hrUser,
          target_user_id: viewer,
          can_view: 1,
          can_edit: 1,
          can_download: 0,
        },
        {
          document_id: expired,
          shared_by: hrUser,
          target_user_id: viewer,
          expires_at: new Date(Date.now() - 60_000),
        },
        { document_id: revoked, shared_by: hrUser, target_user_id: viewer, revoked_at: new Date() },
        {
          folder_id: viaFolder.id,
          shared_by: hrUser,
          target_department_id: await departmentId(db, 'FIN'),
          can_download: 1,
        },
      ]);
      const p = await loadPrincipal(db, viewer);
      expect([...effectivePermissions(p, (await loadDocumentContext(db, active))!)].sort()).toEqual([
        'document.edit',
        'document.view',
      ]);
      expect(effectivePermissions(p, (await loadDocumentContext(db, expired))!).size).toBe(0);
      expect(effectivePermissions(p, (await loadDocumentContext(db, revoked))!).size).toBe(0);
      expect([...effectivePermissions(p, (await loadDocumentContext(db, inShared))!)].sort()).toEqual([
        'document.download',
        'document.view',
      ]);
      await assertAgreement(db, [viewer, actors.employee]);
    });

    it('a locked document loses edit/rename/move/delete except for Super and Company Admins', async () => {
      const doc = await createDocument(db, { folder: finRoot, ownerId: actors.employee, locked: true });
      const employee = effectivePermissions(
        await loadPrincipal(db, actors.employee),
        (await loadDocumentContext(db, doc))!,
      );
      expect(employee.has('document.view')).toBe(true);
      expect(employee.has('document.download')).toBe(true);
      for (const perm of ['document.edit', 'document.rename', 'document.move', 'document.delete'] as const)
        expect(employee.has(perm)).toBe(false);
      const head = effectivePermissions(
        await loadPrincipal(db, actors.dept_head),
        (await loadDocumentContext(db, doc))!,
      );
      expect(head.has('document.edit')).toBe(false);
      const admin = effectivePermissions(
        await loadPrincipal(db, actors.company_admin),
        (await loadDocumentContext(db, doc))!,
      );
      expect(admin.has('document.edit')).toBe(true);
      await assertAgreement(db, [actors.employee, actors.dept_head, actors.company_admin]);
    });

    it('only Super Admin sees other departments; a Company Admin is limited to their own', async () => {
      const admin = await loadPrincipal(db, actors.company_admin);
      expect(effectivePermissions(admin, (await loadDocumentContext(db, items.other_department))!).size).toBe(
        0,
      );
      expect(effectivePermissions(admin, (await loadDocumentContext(db, items.same_department))!)).toContain(
        'document.edit',
      );
      expect(effectivePermissions(admin, (await loadDocumentContext(db, items.company_library))!)).toContain(
        'document.view',
      );
      const visible = await visibleIds(db, admin);
      expect(visible).not.toContain(items.other_department);
      expect(visible).toContain(items.same_department);
      const superAdmin = await loadPrincipal(db, actors.super_admin);
      expect(await visibleIds(db, superAdmin)).toContain(items.other_department);
    });

    it('approvers can read a document under review, and decided approvers keep that access', async () => {
      const ops = await createTestUser(db, { departmentCode: 'OPS' });
      const doc = await createDocument(db, { folder: hrRoot, ownerId: hrUser });
      const [versionId] = await db('document_versions').insert({
        document_id: doc,
        version_number: 1,
        storage_path: `x/${randomUUID()}`,
        original_filename: 'a.docx',
        size_bytes: 1,
        sha256: '0'.repeat(64),
        mime_type: 'application/octet-stream',
        source: 'upload',
      });
      const [workflowId] = await db('approval_workflows').insert({ name: `wf-${randomUUID()}` });
      const companyAdminRole = (await db('roles')
        .where({ code: 'company_admin' })
        .first<{ id: number }>('id'))!.id;
      const [approvalId] = await db('approvals').insert({
        uuid: randomUUID(),
        document_id: doc,
        version_id: versionId,
        workflow_id: workflowId,
        submitted_by: hrUser,
        title: 'Review',
        submitted_at: new Date(),
      });
      await db('approval_steps').insert([
        {
          approval_id: approvalId,
          step_order: 1,
          name: 'Ops',
          approver_type: 'user',
          approver_user_id: ops.id,
          status: 'pending',
        },
        {
          approval_id: approvalId,
          step_order: 2,
          name: 'Admin',
          approver_type: 'role',
          approver_role_id: companyAdminRole,
        },
      ]);
      const read = ['document.download', 'document.view'];
      const perms = async (userId: number) =>
        [
          ...effectivePermissions(await loadPrincipal(db, userId), (await loadDocumentContext(db, doc))!),
        ].sort();
      expect(await perms(ops.id)).toEqual(read);
      expect(await perms(actors.company_admin)).toEqual(read);
      expect(await perms(finColleague)).toEqual([]);
      await assertAgreement(db, [ops.id, actors.company_admin, finColleague]);

      // Once the approval closes, only those who decided a step keep read access.
      await db('approval_steps')
        .where({ approval_id: approvalId, step_order: 1 })
        .update({ status: 'approved', decided_by: ops.id });
      await db('approvals').where({ id: approvalId }).update({ status: 'rejected' });
      expect(await perms(ops.id)).toEqual(read);
      expect(await perms(actors.company_admin)).toEqual([]);
      await assertAgreement(db, [ops.id, actors.company_admin]);
    });

    it('a deactivated user can do nothing', async () => {
      const user = (await createTestUser(db, { departmentCode: 'FIN', roles: [{ code: 'company_admin' }] }))
        .id;
      await db('users').where({ id: user }).update({ status: 'deactivated' });
      const p = await loadPrincipal(db, user);
      expect(effectivePermissions(p, (await loadDocumentContext(db, items.company_library))!).size).toBe(0);
      expect(await visibleIds(db, p)).toEqual([]);
    });

    it('Recycle Bin items are only visible to the owner and those who could delete them', async () => {
      const doc = await createDocument(db, { folder: finRoot, ownerId: actors.employee, deleted: true });
      const ctx = (await loadDocumentContext(db, doc))!;
      const restore = ['document.restore', 'document.view'];
      expect([...effectivePermissions(await loadPrincipal(db, actors.employee), ctx)].sort()).toEqual(
        restore,
      );
      expect([...effectivePermissions(await loadPrincipal(db, actors.dept_admin), ctx)].sort()).toEqual(
        restore,
      );
      expect(effectivePermissions(await loadPrincipal(db, actors.viewer), ctx).size).toBe(0);
      expect(effectivePermissions(await loadPrincipal(db, finColleague), ctx).size).toBe(0);
      expect(await visibleIds(db, await loadPrincipal(db, actors.employee))).not.toContain(doc);
    });
  });
});
