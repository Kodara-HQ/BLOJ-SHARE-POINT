/**
 * SQL form of the policy engine's visibility rule, for list and search queries (docs/03 §4).
 * An item is visible when effectivePermissions() would return a non-empty set, i.e. when any
 * single rule grants any action. This module must stay in step with policy.ts; the RBAC matrix
 * integration test checks both paths on the same fixture tree.
 *
 * Aliases are fixed: documents are `d`, the containing folder is `f` (for folder listings `f` is
 * the folder itself). Only constant SQL fragments are used; every value is a binding.
 */
import { DOCUMENT_PERMISSIONS, type DocumentPermission } from '@dmcs/shared';
import type { Knex } from 'knex';
import {
  ACL_FLAG_COLUMNS,
  APPROVAL_COMPANY_ROLES,
  COMPANY_LIBRARY_DEPARTMENT_PERMISSIONS,
  isLockExempt,
  LOCK_REMOVES,
  OPEN_APPROVAL_STATUSES,
  ownerRuleApplies,
} from './policy.js';
import { isDocumentPermission, type Principal } from './principal.js';

type Kind = 'document' | 'folder';

const CONFIDENTIAL =
  "EXISTS (SELECT 1 FROM folders cf WHERE cf.is_confidential = 1 AND f.path LIKE CONCAT(cf.path, '%'))";
const IN_DELETED_FOLDER =
  "EXISTS (SELECT 1 FROM folders zf WHERE zf.deleted_at IS NOT NULL AND f.path LIKE CONCAT(zf.path, '%'))";
/** Ancestor-or-self folders of f whose ACL still applies (no inheritance break below them). */
const ACL_CHAIN =
  "SELECT a.id FROM folders a WHERE f.path LIKE CONCAT(a.path, '%') AND NOT EXISTS (" +
  "SELECT 1 FROM folders b WHERE b.inherit_permissions = 0 AND f.path LIKE CONCAT(b.path, '%') " +
  "AND b.path LIKE CONCAT(a.path, '_%'))";
const SHARE_CHAIN = "SELECT a.id FROM folders a WHERE f.path LIKE CONCAT(a.path, '%')";

interface GrantSummary {
  superCompany: boolean;
  otherCompany: boolean;
  departments: number[];
  companyLibraryViaDepartment: boolean;
  own: boolean;
  aclColumns: string[];
  shareEdit: boolean;
}

function summarise(p: Principal, allowed: ReadonlySet<DocumentPermission>): GrantSummary {
  const s: GrantSummary = {
    superCompany: false,
    otherCompany: false,
    departments: [],
    companyLibraryViaDepartment: false,
    own: false,
    aclColumns: DOCUMENT_PERMISSIONS.filter((perm) => allowed.has(perm)).map(
      (perm) => ACL_FLAG_COLUMNS[perm],
    ),
    shareEdit: allowed.has('document.edit'),
  };
  const departments = new Set<number>();
  for (const g of p.grants) {
    if (!isDocumentPermission(g.permission) || !allowed.has(g.permission)) continue;
    if (g.scope === 'company') {
      if (g.role === 'super_admin') s.superCompany = true;
      else s.otherCompany = true;
    } else if (g.scope === 'department') {
      if (g.departmentId !== null) departments.add(g.departmentId);
      if (COMPANY_LIBRARY_DEPARTMENT_PERMISSIONS.includes(g.permission)) s.companyLibraryViaDepartment = true;
    } else if (g.scope === 'own') {
      s.own = true;
    }
  }
  s.departments = [...departments];
  return s;
}

/** Rules that make an item visible, for one lock state. */
function grantRules(q: Knex.QueryBuilder, p: Principal, kind: Kind, s: GrantSummary, now: Date): void {
  const owner = kind === 'document' ? 'd.owner_id' : 'f.owner_id';
  const dept = kind === 'document' ? 'd.department_id' : 'f.department_id';
  const members = [...p.departmentIds];

  if (s.superCompany) q.orWhere('f.library_type', '<>', 'personal');
  if (s.otherCompany) {
    q.orWhere((w) =>
      w
        .where('f.library_type', '<>', 'personal')
        .andWhere((c) => c.whereRaw(`NOT ${CONFIDENTIAL}`).orWhereIn(dept, members)),
    );
  }
  if (s.departments.length) {
    q.orWhere((w) => w.where('f.library_type', 'department').whereIn(dept, s.departments));
  }
  if (s.companyLibraryViaDepartment) {
    q.orWhere((w) => w.where('f.library_type', 'company').whereRaw(`NOT ${CONFIDENTIAL}`));
  }
  if (s.own || ownerRuleApplies(p)) q.orWhere(owner, p.userId);

  // Explicit ACL entries granting any allowed action.
  if (s.aclColumns.length) {
    q.orWhereExists((sub) => {
      sub
        .select('dp.id')
        .from('document_permissions as dp')
        .where((t) => {
          if (kind === 'document') t.whereRaw('dp.document_id = d.id');
          t.orWhereRaw(`dp.folder_id IN (${ACL_CHAIN})`);
        })
        .where((who) => {
          who
            .where('dp.principal_user_id', p.userId)
            .orWhereIn('dp.principal_department_id', members)
            .orWhereIn('dp.principal_group_id', [...p.groupIds])
            .orWhereIn('dp.principal_role_id', [...p.roleIds]);
        })
        .where((flags) => {
          for (const col of s.aclColumns) flags.orWhere(`dp.${col}`, 1);
        });
    });
  }

  // Approvers of an open approval on the document (policy rule 6b).
  if (kind === 'document') {
    q.orWhereExists((sub) => {
      sub
        .select('s.id')
        .from('approval_steps as s')
        .join('approvals as a', 'a.id', 's.approval_id')
        .whereRaw('a.document_id = d.id')
        .where((any) =>
          any.where('s.decided_by', p.userId).orWhere((openStep) =>
            openStep.whereIn('a.status', OPEN_APPROVAL_STATUSES).where((who) => {
              who.where((u) =>
                u
                  .whereIn('s.approver_type', ['user', 'department_head'])
                  .where('s.approver_user_id', p.userId),
              );
              if (p.groupIds.size) {
                who.orWhere((g) =>
                  g.where('s.approver_type', 'group').whereIn('s.approver_group_id', [...p.groupIds]),
                );
              }
              for (const r of p.roles) {
                who.orWhere((rq) => {
                  rq.where('s.approver_type', 'role').where('s.approver_role_id', r.roleId);
                  if (!APPROVAL_COMPANY_ROLES.has(r.code)) {
                    const dept = r.departmentId ?? p.primaryDepartmentId;
                    rq.where((d) => {
                      d.whereNull('s.approver_department_id');
                      if (dept !== null) d.orWhere('s.approver_department_id', dept);
                    });
                  }
                });
              }
            }),
          ),
        );
    });
  }

  // Active shares on the item or any ancestor folder.
  q.orWhereExists((sub) => {
    sub
      .select('ds.id')
      .from('document_shares as ds')
      .where((t) => {
        if (kind === 'document') t.whereRaw('ds.document_id = d.id');
        t.orWhereRaw(`ds.folder_id IN (${SHARE_CHAIN})`);
      })
      .whereNull('ds.revoked_at')
      .where((e) => e.whereNull('ds.expires_at').orWhere('ds.expires_at', '>', now))
      .where((who) => {
        who
          .where('ds.target_user_id', p.userId)
          .orWhereIn('ds.target_department_id', members)
          .orWhereIn('ds.target_group_id', [...p.groupIds]);
      })
      .where((flags) => {
        flags.where('ds.can_view', 1).orWhere('ds.can_download', 1);
        if (s.shareEdit) flags.orWhere('ds.can_edit', 1);
      });
  });
}

/**
 * Restricts `query` (which must select from `documents as d` joined to `folders as f` on
 * d.folder_id, or from `folders as f` for kind 'folder') to live items the principal can see.
 */
export function applyVisibility(
  query: Knex.QueryBuilder,
  p: Principal,
  kind: Kind,
  now = new Date(),
): Knex.QueryBuilder {
  if (!p.active) return query.whereRaw('1 = 0');
  if (kind === 'document') query.whereNull('d.deleted_at');
  query.whereNull('f.deleted_at').whereRaw(`NOT ${IN_DELETED_FOLDER}`);

  const all = new Set<DocumentPermission>(DOCUMENT_PERMISSIONS);
  const whenLocked = isLockExempt(p)
    ? all
    : new Set(DOCUMENT_PERMISSIONS.filter((perm) => !LOCK_REMOVES.includes(perm)));
  const unlocked = summarise(p, all);

  if (kind === 'folder') return query.where((q) => grantRules(q, p, kind, unlocked, now));

  const locked = summarise(p, whenLocked);
  return query.where((outer) =>
    outer
      .orWhere((branch) =>
        branch.where('d.is_locked', 0).andWhere((q) => grantRules(q, p, kind, unlocked, now)),
      )
      .orWhere((branch) =>
        branch.where('d.is_locked', 1).andWhere((q) => grantRules(q, p, kind, locked, now)),
      ),
  );
}

/** `documents as d` joined to its folder, restricted to what the principal can see. */
export function visibleDocumentsQuery(db: Knex, p: Principal, now = new Date()): Knex.QueryBuilder {
  return applyVisibility(
    db('documents as d').join('folders as f', 'f.id', 'd.folder_id'),
    p,
    'document',
    now,
  );
}

export function visibleFoldersQuery(db: Knex, p: Principal, now = new Date()): Knex.QueryBuilder {
  return applyVisibility(db('folders as f'), p, 'folder', now);
}
