import type { Knex } from 'knex';
import { badRequest } from '../../lib/errors.js';

/** Who an ACL entry or share is for, as the API receives it. Roles are only valid in ACLs. */
export type PrincipalInput =
  | { type: 'user'; uuid: string }
  | { type: 'department'; id: number }
  | { type: 'group'; id: number }
  | { type: 'role'; code: string };

export type PrincipalType = PrincipalInput['type'];

/** How a principal is shown to clients. `key` is the uuid (users), id (departments, groups) or code (roles). */
export interface PrincipalDto {
  type: PrincipalType;
  key: string;
  name: string;
  detail: string | null;
}

export interface ResolvedPrincipal {
  type: PrincipalType;
  id: number;
  dto: PrincipalDto;
}

/** Looks a principal up; inactive users and departments are rejected. */
export async function resolvePrincipal(db: Knex, input: PrincipalInput): Promise<ResolvedPrincipal> {
  const missing = () => badRequest('PRINCIPAL_NOT_FOUND', `That ${input.type} doesn’t exist or isn’t active`);
  switch (input.type) {
    case 'user': {
      const u = await db('users')
        .where({ uuid: input.uuid, status: 'active' })
        .first<UserLookup | undefined>('id', 'uuid', 'first_name', 'last_name', 'email');
      if (!u) throw missing();
      return { type: 'user', id: u.id, dto: userDto(u) };
    }
    case 'department': {
      const d = await db('departments')
        .where({ id: input.id, is_active: 1 })
        .first<DeptLookup | undefined>('id', 'code', 'name');
      if (!d) throw missing();
      return { type: 'department', id: d.id, dto: deptDto(d) };
    }
    case 'group': {
      const g = await db('user_groups').where({ id: input.id }).first<GroupLookup | undefined>('id', 'name');
      if (!g) throw missing();
      return { type: 'group', id: g.id, dto: groupDto(g) };
    }
    case 'role': {
      const r = await db('roles')
        .where({ code: input.code })
        .first<RoleLookup | undefined>('id', 'code', 'name');
      if (!r) throw missing();
      return { type: 'role', id: r.id, dto: roleDto(r) };
    }
  }
}

interface UserLookup {
  id: number;
  uuid: string;
  first_name: string;
  last_name: string;
  email: string;
}
interface DeptLookup {
  id: number;
  code: string;
  name: string;
}
interface GroupLookup {
  id: number;
  name: string;
}
interface RoleLookup {
  id: number;
  code: string;
  name: string;
}

const userDto = (u: UserLookup): PrincipalDto => ({
  type: 'user',
  key: u.uuid,
  name: `${u.first_name} ${u.last_name}`,
  detail: u.email,
});
const deptDto = (d: DeptLookup): PrincipalDto => ({
  type: 'department',
  key: String(d.id),
  name: d.name,
  detail: d.code,
});
const groupDto = (g: GroupLookup): PrincipalDto => ({
  type: 'group',
  key: String(g.id),
  name: g.name,
  detail: null,
});
const roleDto = (r: RoleLookup): PrincipalDto => ({ type: 'role', key: r.code, name: r.name, detail: null });

/** Principal columns of a document_permissions or document_shares row. */
export interface PrincipalColumns {
  user: number | null;
  department: number | null;
  group: number | null;
  role?: number | null;
}

/** Describes many principals with one query per type. */
export async function describePrincipals(
  db: Knex,
  rows: readonly PrincipalColumns[],
): Promise<(c: PrincipalColumns) => PrincipalDto> {
  const ids = (pick: (r: PrincipalColumns) => number | null | undefined) => [
    ...new Set(rows.map(pick).filter((v): v is number => typeof v === 'number')),
  ];
  const [users, depts, groups, roles] = await Promise.all([
    lookup(
      db,
      'users',
      ids((r) => r.user),
      ['id', 'uuid', 'first_name', 'last_name', 'email'],
      userDto,
    ),
    lookup(
      db,
      'departments',
      ids((r) => r.department),
      ['id', 'code', 'name'],
      deptDto,
    ),
    lookup(
      db,
      'user_groups',
      ids((r) => r.group),
      ['id', 'name'],
      groupDto,
    ),
    lookup(
      db,
      'roles',
      ids((r) => r.role),
      ['id', 'code', 'name'],
      roleDto,
    ),
  ]);
  const unknown: PrincipalDto = { type: 'user', key: '', name: 'Unknown', detail: null };
  return (c) =>
    (typeof c.user === 'number'
      ? users.get(c.user)
      : typeof c.department === 'number'
        ? depts.get(c.department)
        : typeof c.group === 'number'
          ? groups.get(c.group)
          : typeof c.role === 'number'
            ? roles.get(c.role)
            : undefined) ?? unknown;
}

async function lookup<R extends { id: number }>(
  db: Knex,
  table: string,
  ids: number[],
  columns: string[],
  toDto: (r: R) => PrincipalDto,
): Promise<Map<number, PrincipalDto>> {
  if (!ids.length) return new Map();
  const rows = (await db(table)
    .whereIn('id', ids)
    .select(...columns)) as R[];
  return new Map(rows.map((r) => [r.id, toDto(r)]));
}
