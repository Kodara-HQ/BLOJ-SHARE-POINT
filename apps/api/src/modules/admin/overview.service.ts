import { DEFAULT_DEPARTMENTS } from '@dmcs/shared';
import type { AppContext } from '../../context.js';
import { forbidden } from '../../lib/errors.js';
import { adminScope, type Principal } from '../rbac/principal.js';
import { checkStorageWritable } from '../storage/paths.js';

export type ServiceHealth = 'ok' | 'down' | 'disabled';

export interface StorageArea {
  /** Department code, COMPANY, or PERSONAL (every personal library together). */
  area: string;
  label: string;
  departmentId: number | null;
  documents: number;
  inRecycleBin: number;
  /** Current versions of live documents. */
  currentBytes: number;
  /** Every stored version, Recycle Bin included: what the department quota counts. */
  totalBytes: number;
  quotaBytes: number | null;
}

export interface BackupSummary {
  job: string;
  target: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  bytes: number | null;
  message: string | null;
}

export interface AdminOverviewDto {
  scope: 'company' | 'department';
  users: { total: number; active: number; pending: number; locked: number; deactivated: number };
  storage: { areas: StorageArea[]; totalBytes: number; currentBytes: number; documents: number };
  uploadsPerDay: { day: string; uploads: number; bytes: number }[];
  activeSessions: number;
  failedLogins24h: number;
  health: {
    database: ServiceHealth;
    storage: ServiceHealth;
    malwareScanner: ServiceHealth;
    documentServer: ServiceHealth;
  };
  /** Latest run of each backup job; null when the caller can't see backup reports. */
  lastBackups: BackupSummary[] | null;
}

export const UPLOAD_DAYS = 14;
const CHECK_TIMEOUT_MS = 3000;

async function probe(check: () => Promise<unknown>): Promise<ServiceHealth> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS);
      }),
    ]);
    return 'ok';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/**
 * GET /admin/overview (docs/04 §3.10). Needs admin.storage.view; an administrator scoped to some
 * departments sees only those departments' users and storage.
 */
export class OverviewService {
  constructor(private readonly ctx: AppContext) {}

  async overview(p: Principal, now = new Date()): Promise<AdminOverviewDto> {
    const scope = adminScope(p, 'admin.storage.view');
    if (!scope) throw forbidden();
    const company = scope.scope === 'company';
    const deptIds = [...scope.departmentIds];
    const db = this.ctx.db;

    const departments = await db('departments').select<
      { id: number; code: string; name: string; storage_quota_bytes: number | string | null }[]
    >('id', 'code', 'name', 'storage_quota_bytes');
    const byCode = new Map(departments.map((d) => [d.code, d]));
    const visibleCodes = company
      ? null
      : new Set(departments.filter((d) => deptIds.includes(d.id)).map((d) => d.code));

    const usersQuery = db('users').groupBy('status');
    if (!company) usersQuery.whereIn('department_id', deptIds);
    const from = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (UPLOAD_DAYS - 1)),
    );
    const uploadsQuery = db('document_versions as v')
      .join('documents as d', 'd.id', 'v.document_id')
      .where('v.source', 'upload')
      .where('v.created_at', '>=', from)
      .groupByRaw("DATE_FORMAT(v.created_at, '%Y-%m-%d')")
      .select<{ day: string; uploads: number; bytes: string | null }[]>(
        db.raw("DATE_FORMAT(v.created_at, '%Y-%m-%d') as day"),
        db.raw('COUNT(*) as uploads'),
        db.raw('SUM(v.size_bytes) as bytes'),
      );
    if (!company) uploadsQuery.whereIn('d.department_id', deptIds);

    const [userRows, docRows, versionRows, uploads, sessions, failed, backups, health] = await Promise.all([
      usersQuery.select<{ status: string; n: number }[]>('status', db.raw('COUNT(*) as n')),
      db('documents')
        .groupBy('storage_area')
        .select<{ storage_area: string; live: string; binned: string; current: string | null }[]>(
          'storage_area',
          db.raw('SUM(deleted_at IS NULL) as live'),
          db.raw('SUM(deleted_at IS NOT NULL) as binned'),
          db.raw('SUM(CASE WHEN deleted_at IS NULL THEN size_bytes ELSE 0 END) as current'),
        ),
      db('document_versions as v')
        .join('documents as d', 'd.id', 'v.document_id')
        .groupBy('d.storage_area')
        .select<{ storage_area: string; total: string | null }[]>(
          'd.storage_area',
          db.raw('SUM(v.size_bytes) as total'),
        ),
      uploadsQuery,
      company
        ? db('sessions')
            .whereNull('revoked_at')
            .where('expires_at', '>', now)
            .countDistinct<{ n: number }[]>({ n: 'family_id' })
        : db('sessions as s')
            .join('users as u', 'u.id', 's.user_id')
            .whereIn('u.department_id', deptIds)
            .whereNull('s.revoked_at')
            .where('s.expires_at', '>', now)
            .countDistinct<{ n: number }[]>({ n: 's.family_id' }),
      company
        ? db('login_history')
            .where('success', 0)
            .where('created_at', '>=', new Date(now.getTime() - 86_400_000))
            .count<{ n: number }[]>({ n: 'id' })
        : db('login_history as h')
            .join('users as u', 'u.id', 'h.user_id')
            .whereIn('u.department_id', deptIds)
            .where('h.success', 0)
            .where('h.created_at', '>=', new Date(now.getTime() - 86_400_000))
            .count<{ n: number }[]>({ n: 'h.id' }),
      adminScope(p, 'admin.backups.view') ? this.lastBackups() : Promise.resolve(null),
      this.health(),
    ]);

    // Fold personal libraries (PERSONAL/<id>) into one row.
    const areas = new Map<string, StorageArea>();
    const areaOf = (raw: string) => (raw.startsWith('PERSONAL/') ? 'PERSONAL' : raw);
    const row = (area: string): StorageArea => {
      let a = areas.get(area);
      if (!a) {
        const dept = byCode.get(area);
        a = {
          area,
          label:
            dept?.name ??
            (area === 'COMPANY' ? 'Company library' : area === 'PERSONAL' ? 'Personal libraries' : area),
          departmentId: dept?.id ?? null,
          documents: 0,
          inRecycleBin: 0,
          currentBytes: 0,
          totalBytes: 0,
          quotaBytes: dept?.storage_quota_bytes ? Number(dept.storage_quota_bytes) : null,
        };
        areas.set(area, a);
      }
      return a;
    };
    // Every department shows, even before its first upload.
    for (const d of departments) if (!visibleCodes || visibleCodes.has(d.code)) row(d.code);
    if (company) {
      row('COMPANY');
      row('PERSONAL');
    }
    for (const r of docRows) {
      const area = areaOf(r.storage_area);
      if (visibleCodes && !visibleCodes.has(area)) continue;
      const a = row(area);
      a.documents += Number(r.live);
      a.inRecycleBin += Number(r.binned);
      a.currentBytes += Number(r.current ?? 0);
    }
    for (const r of versionRows) {
      const area = areaOf(r.storage_area);
      if (visibleCodes && !visibleCodes.has(area)) continue;
      row(area).totalBytes += Number(r.total ?? 0);
    }
    const order = new Map<string, number>(DEFAULT_DEPARTMENTS.map((d, i) => [d.code, i]));
    const list = [...areas.values()].sort(
      (a, b) =>
        (a.departmentId === null ? 1 : 0) - (b.departmentId === null ? 1 : 0) ||
        (order.get(a.area) ?? 99) - (order.get(b.area) ?? 99) ||
        a.label.localeCompare(b.label),
    );

    const users = { total: 0, active: 0, pending: 0, locked: 0, deactivated: 0 };
    for (const r of userRows) {
      const n = Number(r.n);
      users.total += n;
      if (r.status in users) users[r.status as keyof typeof users] += n;
    }

    const perDay = new Map(uploads.map((u) => [u.day, u]));
    const uploadsPerDay = Array.from({ length: UPLOAD_DAYS }, (_, i) => {
      const day = dayKey(new Date(from.getTime() + i * 86_400_000));
      const u = perDay.get(day);
      return { day, uploads: Number(u?.uploads ?? 0), bytes: Number(u?.bytes ?? 0) };
    });

    return {
      scope: company ? 'company' : 'department',
      users,
      storage: {
        areas: list,
        totalBytes: list.reduce((s, a) => s + a.totalBytes, 0),
        currentBytes: list.reduce((s, a) => s + a.currentBytes, 0),
        documents: list.reduce((s, a) => s + a.documents, 0),
      },
      uploadsPerDay,
      activeSessions: Number(sessions[0]?.n ?? 0),
      failedLogins24h: Number(failed[0]?.n ?? 0),
      health,
      lastBackups: backups,
    };
  }

  async lastBackups(): Promise<BackupSummary[]> {
    const latest = this.ctx.db('backup_runs').groupBy('job').select('job', this.ctx.db.raw('MAX(id) as id'));
    const rows = await this.ctx
      .db('backup_runs as b')
      .join(latest.as('l'), 'l.id', 'b.id')
      .orderBy('b.job')
      .select<
        {
          job: string;
          target: string;
          status: string;
          started_at: Date;
          finished_at: Date | null;
          bytes: number | string | null;
          message: string | null;
        }[]
      >('b.job', 'b.target', 'b.status', 'b.started_at', 'b.finished_at', 'b.bytes', 'b.message');
    return rows.map(toBackupSummary);
  }

  private async health(): Promise<AdminOverviewDto['health']> {
    const { env } = this.ctx;
    const [database, storage, malwareScanner, documentServer] = await Promise.all([
      probe(() => this.ctx.db.raw('SELECT 1')),
      probe(() => checkStorageWritable(env.STORAGE_ROOT)),
      env.CLAMAV_ENABLED ? probe(() => this.ctx.scanner.ping()) : Promise.resolve<ServiceHealth>('disabled'),
      env.ONLYOFFICE_ENABLED
        ? probe(async () => {
            // The Document Server answers "true" here when it is ready to open documents.
            const res = await fetch(
              new URL('healthcheck', env.ONLYOFFICE_INTERNAL_URL.replace(/\/?$/, '/')),
              {
                signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
                redirect: 'error',
              },
            );
            if (!res.ok || (await res.text()).trim() !== 'true') throw new Error('not ready');
          })
        : Promise.resolve<ServiceHealth>('disabled'),
    ]);
    return { database, storage, malwareScanner, documentServer };
  }
}

export function toBackupSummary(r: {
  job: string;
  target: string;
  status: string;
  started_at: Date;
  finished_at: Date | null;
  bytes: number | string | null;
  message: string | null;
}): BackupSummary {
  return {
    job: r.job,
    target: r.target,
    status: r.status,
    startedAt: new Date(r.started_at).toISOString(),
    finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
    bytes: r.bytes === null ? null : Number(r.bytes),
    message: r.message,
  };
}
