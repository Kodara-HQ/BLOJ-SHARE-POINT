import {
  DEFAULT_DEPARTMENTS,
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_SYSTEM_SETTINGS,
  PERMISSION_CODES,
  PERMISSION_LABELS,
  ROLES,
  permissionCategory,
} from '@dmcs/shared';
import type { Knex } from 'knex';

export const DEFAULT_CATEGORIES = [
  'Policy',
  'Procedure',
  'Contract',
  'Invoice',
  'Report',
  'Minutes',
  'Correspondence',
  'Template',
  'Other',
] as const;

/**
 * Reference data. Safe to run repeatedly:
 *  - role/permission *metadata* is refreshed from @dmcs/shared;
 *  - role grants, departments, settings and categories are only inserted when missing,
 *    so changes made by administrators are never overwritten.
 */
export async function seedReferenceData(knex: Knex): Promise<void> {
  await knex.transaction(async (trx) => {
    await trx('roles')
      .insert(
        ROLES.map((r) => ({
          code: r.code,
          name: r.name,
          rank_level: r.rankLevel,
          description: r.description,
          is_system: 1,
        })),
      )
      .onConflict('code')
      .merge(['name', 'rank_level', 'description', 'is_system']);

    await trx('permissions')
      .insert(
        PERMISSION_CODES.map((code) => ({
          code,
          category: permissionCategory(code),
          name: PERMISSION_LABELS[code],
        })),
      )
      .onConflict('code')
      .merge(['category', 'name']);

    const roleIds = new Map<string, number>(
      (await trx('roles').select<{ id: number; code: string }[]>('id', 'code')).map((r) => [r.code, r.id]),
    );
    const permissionIds = new Map<string, number>(
      (await trx('permissions').select<{ id: number; code: string }[]>('id', 'code')).map((p) => [
        p.code,
        p.id,
      ]),
    );

    // Only seed grants for roles that have none yet (first install / newly added role).
    const rolesWithGrants = new Set(
      (await trx('role_permissions').distinct<{ role_id: number }[]>('role_id')).map((r) => r.role_id),
    );
    const grants = Object.entries(DEFAULT_ROLE_PERMISSIONS).flatMap(([roleCode, perms]) => {
      const roleId = roleIds.get(roleCode);
      if (roleId === undefined) throw new Error(`Role ${roleCode} missing after insert`);
      if (rolesWithGrants.has(roleId)) return [];
      return Object.entries(perms).map(([permCode, scope]) => {
        const permissionId = permissionIds.get(permCode);
        if (permissionId === undefined) throw new Error(`Permission ${permCode} missing after insert`);
        return { role_id: roleId, permission_id: permissionId, scope };
      });
    });
    if (grants.length) await trx('role_permissions').insert(grants);

    await trx('departments')
      .insert(DEFAULT_DEPARTMENTS.map((d) => ({ code: d.code, name: d.name })))
      .onConflict('code')
      .ignore();

    await trx('system_settings')
      .insert(
        Object.entries(DEFAULT_SYSTEM_SETTINGS).map(([key, s]) => ({
          setting_key: key,
          value: JSON.stringify(s.value),
          description: s.description,
        })),
      )
      .onConflict('setting_key')
      .ignore();

    await trx('categories')
      .insert(DEFAULT_CATEGORIES.map((name) => ({ name })))
      .onConflict('name')
      .ignore();
  });
}
