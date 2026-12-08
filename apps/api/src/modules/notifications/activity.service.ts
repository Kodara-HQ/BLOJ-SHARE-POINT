import { LibraryBase } from '../library/library.base.js';
import type { Principal } from '../rbac/principal.js';

export interface ActivityDto {
  id: number;
  action: string;
  actor: { uuid: string; displayName: string } | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

/** Who-shared-with-whom and who-downloaded-what are for people who manage access to the item. */
export const SENSITIVE_ACTIONS = [
  /^permission\./,
  /^share\./,
  /^external_link\./,
  /^folder\.inheritance_/,
  /\.downloaded$/,
  /\.editor_opened$/,
];

/** Item activity (docs/04 §3.9): the audit trail of one document or folder, for people who can see it. */
export class ActivityService extends LibraryBase {
  async forItem(
    p: Principal,
    kind: 'document' | 'folder',
    uuid: string,
    limit = 100,
  ): Promise<ActivityDto[]> {
    const resolver = this.resolver(p);
    const { row, perms } =
      kind === 'document'
        ? await this.documentFor(resolver, uuid, 'document.view')
        : await this.folderFor(resolver, uuid, 'document.view');
    const showSensitive = perms.has('document.manage_permissions');
    const rows = await this.db('activity_logs as l')
      .leftJoin('users as u', 'u.id', 'l.actor_id')
      .where({ 'l.entity_type': kind, 'l.entity_id': row.id })
      .orderBy('l.id', 'desc')
      .limit(Math.min(limit, 200) * 2)
      .select<
        {
          id: number;
          action: string;
          details: unknown;
          created_at: Date;
          u_uuid: string | null;
          first_name: string | null;
          last_name: string | null;
        }[]
      >('l.id', 'l.action', 'l.details', 'l.created_at', 'u.uuid as u_uuid', 'u.first_name', 'u.last_name');
    return rows
      .filter((r) => showSensitive || !SENSITIVE_ACTIONS.some((re) => re.test(r.action)))
      .slice(0, limit)
      .map((r) => ({
        id: Number(r.id),
        action: r.action,
        actor: r.u_uuid ? { uuid: r.u_uuid, displayName: `${r.first_name} ${r.last_name}` } : null,
        details:
          (typeof r.details === 'string'
            ? (JSON.parse(r.details) as Record<string, unknown>)
            : (r.details as Record<string, unknown> | null)) ?? null,
        createdAt: new Date(r.created_at).toISOString(),
      }));
  }
}
