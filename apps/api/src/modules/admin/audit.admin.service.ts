import type { Knex } from 'knex';
import type { AppContext } from '../../context.js';
import { forbidden } from '../../lib/errors.js';
import type { RequestMeta } from '../audit/audit.service.js';
import { adminScope, type Principal } from '../rbac/principal.js';

export interface AuditFilter {
  actor?: string;
  action?: string;
  entityType?: string;
  department?: number;
  from?: Date;
  to?: Date;
  before?: number;
  limit: number;
}

export interface AuditEntryDto {
  id: number;
  action: string;
  actor: { uuid: string; displayName: string; email: string } | null;
  entityType: string | null;
  entityId: number | null;
  entityLabel: string | null;
  department: { id: number; code: string; name: string } | null;
  ip: string | null;
  userAgent: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface LoginFilter {
  failed?: boolean;
  /** Part of the typed Employee ID, or of the account's email. */
  account?: string;
  from?: Date;
  to?: Date;
  before?: number;
  limit: number;
}

export interface LoginEntryDto {
  id: number;
  /** What was typed at sign-in (the Employee ID). */
  identifier: string;
  user: { uuid: string; displayName: string } | null;
  success: boolean;
  failureReason: string | null;
  mfaUsed: boolean;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

/** Largest CSV export; narrow the filters for more. */
export const EXPORT_LIMIT = 10_000;

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** A spreadsheet must never run a cell as a formula (CSV injection). */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s =
    typeof value === 'string' ? value : value instanceof Date ? value.toISOString() : JSON.stringify(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvRow = (cells: unknown[]) => cells.map(csvCell).join(',');

const parseJson = (v: unknown) =>
  (typeof v === 'string'
    ? (JSON.parse(v) as Record<string, unknown>)
    : (v as Record<string, unknown> | null)) ?? null;

/**
 * Activity log and login history for administrators (docs/04 §3.10). Both need admin.audit.view;
 * a department-scoped holder (Department Head) sees only rows about their departments.
 */
export class AuditAdminService {
  constructor(private readonly ctx: AppContext) {}

  private scope(p: Principal) {
    const s = adminScope(p, 'admin.audit.view');
    if (!s) throw forbidden();
    return s.scope === 'company' ? null : [...s.departmentIds];
  }

  private auditQuery(p: Principal, f: Omit<AuditFilter, 'limit' | 'before'>): Knex.QueryBuilder {
    const departments = this.scope(p);
    if (departments && f.department !== undefined && !departments.includes(f.department)) throw forbidden();
    const q = this.ctx
      .db('activity_logs as l')
      .leftJoin('users as u', 'u.id', 'l.actor_id')
      .leftJoin('departments as dep', 'dep.id', 'l.department_id');
    if (departments) q.whereIn('l.department_id', departments);
    if (f.department !== undefined) q.where('l.department_id', f.department);
    if (f.actor) q.where('u.uuid', f.actor);
    if (f.action) q.where('l.action', 'like', `${likeEscape(f.action)}%`);
    if (f.entityType) q.where('l.entity_type', f.entityType);
    if (f.from) q.where('l.created_at', '>=', f.from);
    if (f.to) q.where('l.created_at', '<', f.to);
    return q;
  }

  async audit(p: Principal, f: AuditFilter): Promise<{ items: AuditEntryDto[]; nextCursor: number | null }> {
    const q = this.auditQuery(p, f)
      .orderBy('l.id', 'desc')
      .limit(f.limit + 1);
    if (f.before) q.where('l.id', '<', f.before);
    const rows = await this.select(q);
    const items = rows.slice(0, f.limit).map(toAuditDto);
    return { items, nextCursor: rows.length > f.limit ? items[items.length - 1]!.id : null };
  }

  /** CSV of the filtered log (newest first). The export itself is audited. */
  async exportCsv(
    p: Principal,
    f: Omit<AuditFilter, 'limit' | 'before'>,
    meta: RequestMeta,
  ): Promise<string> {
    const rows = (await this.select(this.auditQuery(p, f).orderBy('l.id', 'desc').limit(EXPORT_LIMIT))).map(
      toAuditDto,
    );
    await this.ctx.audit.record({
      actorId: p.userId,
      action: 'audit.exported',
      ip: meta.ip,
      userAgent: meta.userAgent,
      details: {
        rows: rows.length,
        filters: {
          ...f,
          from: f.from?.toISOString(),
          to: f.to?.toISOString(),
        },
      },
    });
    const header = [
      'Time (UTC)',
      'Actor',
      'Actor email',
      'Action',
      'Item type',
      'Item',
      'Department',
      'IP address',
      'Details',
    ];
    const lines = rows.map((r) =>
      csvRow([
        r.createdAt,
        r.actor?.displayName ?? 'System',
        r.actor?.email ?? '',
        r.action,
        r.entityType,
        r.entityLabel,
        r.department?.name ?? '',
        r.ip,
        r.details,
      ]),
    );
    return `${csvRow(header)}\r\n${lines.join('\r\n')}${lines.length ? '\r\n' : ''}`;
  }

  async loginHistory(
    p: Principal,
    f: LoginFilter,
    now = new Date(),
  ): Promise<{
    items: LoginEntryDto[];
    nextCursor: number | null;
    summary: { failed24h: number; topSources: { ip: string; failures: number }[] };
  }> {
    const departments = this.scope(p);
    const base = () => {
      const q = this.ctx.db('login_history as h').leftJoin('users as u', 'u.id', 'h.user_id');
      // Attempts on unknown emails belong to no department: company-wide auditors only.
      if (departments) q.whereIn('u.department_id', departments);
      return q;
    };
    const q = base()
      .orderBy('h.id', 'desc')
      .limit(f.limit + 1);
    if (f.failed !== undefined) q.where('h.success', f.failed ? 0 : 1);
    if (f.account) {
      const term = `%${likeEscape(f.account.trim())}%`;
      q.where((w) => w.where('h.identifier_attempted', 'like', term).orWhere('u.email', 'like', term));
    }
    if (f.from) q.where('h.created_at', '>=', f.from);
    if (f.to) q.where('h.created_at', '<', f.to);
    if (f.before) q.where('h.id', '<', f.before);
    const since = new Date(now.getTime() - 86_400_000);
    const [rows, failed, sources] = await Promise.all([
      q.select<
        {
          id: number;
          identifier_attempted: string;
          success: number;
          failure_reason: string | null;
          mfa_used: number;
          ip_address: string | null;
          user_agent: string | null;
          created_at: Date;
          u_uuid: string | null;
          first_name: string | null;
          last_name: string | null;
        }[]
      >(
        'h.id',
        'h.identifier_attempted',
        'h.success',
        'h.failure_reason',
        'h.mfa_used',
        'h.ip_address',
        'h.user_agent',
        'h.created_at',
        'u.uuid as u_uuid',
        'u.first_name',
        'u.last_name',
      ),
      base().where('h.success', 0).where('h.created_at', '>=', since).count<{ n: number }[]>({ n: 'h.id' }),
      base()
        .where('h.success', 0)
        .where('h.created_at', '>=', since)
        .whereNotNull('h.ip_address')
        .groupBy('h.ip_address')
        .orderBy('failures', 'desc')
        .limit(5)
        .select<{ ip_address: string; failures: number }[]>(
          'h.ip_address',
          this.ctx.db.raw('COUNT(*) as failures'),
        ),
    ]);
    const items = rows.slice(0, f.limit).map((r) => ({
      id: Number(r.id),
      identifier: r.identifier_attempted,
      user: r.u_uuid ? { uuid: r.u_uuid, displayName: `${r.first_name} ${r.last_name}` } : null,
      success: Boolean(r.success),
      failureReason: r.failure_reason,
      mfaUsed: Boolean(r.mfa_used),
      ip: r.ip_address,
      userAgent: r.user_agent,
      createdAt: new Date(r.created_at).toISOString(),
    }));
    return {
      items,
      nextCursor: rows.length > f.limit ? items[items.length - 1]!.id : null,
      summary: {
        failed24h: Number(failed[0]?.n ?? 0),
        topSources: sources.map((s) => ({ ip: s.ip_address, failures: Number(s.failures) })),
      },
    };
  }

  private select(q: Knex.QueryBuilder) {
    return q.select<AuditRow[]>(
      'l.id',
      'l.action',
      'l.entity_type',
      'l.entity_id',
      'l.entity_label',
      'l.department_id',
      'l.ip_address',
      'l.user_agent',
      'l.details',
      'l.created_at',
      'u.uuid as u_uuid',
      'u.first_name',
      'u.last_name',
      'u.email',
      'dep.code as dep_code',
      'dep.name as dep_name',
    );
  }
}

interface AuditRow {
  id: number;
  action: string;
  entity_type: string | null;
  entity_id: number | null;
  entity_label: string | null;
  department_id: number | null;
  ip_address: string | null;
  user_agent: string | null;
  details: unknown;
  created_at: Date;
  u_uuid: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  dep_code: string | null;
  dep_name: string | null;
}

function toAuditDto(r: AuditRow): AuditEntryDto {
  return {
    id: Number(r.id),
    action: r.action,
    actor: r.u_uuid
      ? { uuid: r.u_uuid, displayName: `${r.first_name} ${r.last_name}`, email: r.email ?? '' }
      : null,
    entityType: r.entity_type,
    entityId: r.entity_id,
    entityLabel: r.entity_label,
    department:
      r.department_id !== null && r.dep_code
        ? { id: r.department_id, code: r.dep_code, name: r.dep_name ?? r.dep_code }
        : null,
    ip: r.ip_address,
    userAgent: r.user_agent,
    details: parseJson(r.details),
    createdAt: new Date(r.created_at).toISOString(),
  };
}
