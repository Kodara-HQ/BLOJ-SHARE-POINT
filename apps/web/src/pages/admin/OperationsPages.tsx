import clsx from 'clsx';
import { Archive, HardDrive } from 'lucide-react';
import { useState } from 'react';
import {
  BACKUP_JOB_LABEL,
  useAdminOverview,
  useBackups,
  type BackupStatus,
  type BackupSummary,
  type ServiceHealth,
} from '../../api/adminOps';
import { formatBytes } from '../../api/library';
import { timeAgo } from '../../api/notifications';
import { Badge, type BadgeTone } from '../../components/ui/Badge';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { SelectField } from '../../components/ui/SelectField';
import { Skeleton } from '../../components/ui/Skeleton';

const HEALTH: Record<ServiceHealth, { label: string; tone: BadgeTone }> = {
  ok: { label: 'Operational', tone: 'success' },
  down: { label: 'Unavailable', tone: 'danger' },
  disabled: { label: 'Turned off', tone: 'neutral' },
};
const SERVICE_LABEL: Record<string, string> = {
  database: 'Database',
  storage: 'Document storage',
  malwareScanner: 'Malware scanning (ClamAV)',
  documentServer: 'Online editing (ONLYOFFICE)',
};
const BACKUP_TONE: Record<BackupStatus, BadgeTone> = {
  success: 'success',
  warning: 'warning',
  failed: 'danger',
  running: 'brand',
};

const panel = 'rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 shadow-card';
const shortDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className={clsx(panel, 'p-4')}>
      <p className="text-sm text-slate-600">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

/** Uploads per day as simple bars (values are in the table's accessible labels). */
function UploadsChart({ days }: { days: { day: string; uploads: number; bytes: number }[] }) {
  const max = Math.max(1, ...days.map((d) => d.uploads));
  return (
    <figure>
      <ol className="flex h-32 items-end gap-1" aria-label="Uploads per day, last 14 days">
        {days.map((d) => (
          <li
            key={d.day}
            className="group relative flex h-full flex-1 flex-col justify-end"
            aria-label={`${shortDay(d.day)}: ${d.uploads} uploads, ${formatBytes(d.bytes)}`}
          >
            <div
              className="min-h-px rounded-t bg-brand-500 group-hover:bg-brand-700"
              style={{ height: `${(d.uploads / max) * 100}%` }}
              title={`${shortDay(d.day)}: ${d.uploads} uploads (${formatBytes(d.bytes)})`}
            />
          </li>
        ))}
      </ol>
      <figcaption className="mt-1 flex justify-between text-xs text-slate-500">
        <span>{days[0] && shortDay(days[0].day)}</span>
        <span>Today</span>
      </figcaption>
    </figure>
  );
}

function BackupRows({ runs }: { runs: BackupSummary[] }) {
  if (!runs.length)
    return (
      <p className="text-sm text-slate-500">
        No backup has reported yet. Check the scheduled tasks on the server.
      </p>
    );
  return (
    <ul className="divide-y divide-slate-100">
      {runs.map((b) => (
        <li key={b.job} className="flex items-center justify-between gap-3 py-2 text-sm">
          <span className="text-slate-700">{BACKUP_JOB_LABEL[b.job] ?? b.job}</span>
          <span className="flex items-center gap-2 text-xs text-slate-500">
            {timeAgo(b.startedAt)}
            <Badge tone={BACKUP_TONE[b.status]}>{b.status}</Badge>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function OverviewPage() {
  const overview = useAdminOverview();
  if (overview.isPending) return <Skeleton className="h-64 w-full" />;
  if (overview.isError) return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />;
  const o = overview.data;
  const totalUploads = o.uploadsPerDay.reduce((s, d) => s + d.uploads, 0);

  return (
    <div className="space-y-6">
      {o.scope === 'department' && (
        <p className="text-sm text-slate-600">Figures cover the departments you administer.</p>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Users"
          value={o.users.total.toLocaleString()}
          hint={`${o.users.active} active · ${o.users.pending} pending · ${o.users.locked} locked`}
        />
        <Stat
          label="Storage used"
          value={formatBytes(o.storage.totalBytes)}
          hint={`${o.storage.documents.toLocaleString()} documents, all versions`}
        />
        <Stat label="Signed-in sessions" value={o.activeSessions.toLocaleString()} />
        <Stat
          label="Failed sign-ins (24 h)"
          value={o.failedLogins24h.toLocaleString()}
          hint={o.failedLogins24h > 20 ? 'Unusually high: check Login history' : undefined}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <section className={clsx(panel, 'lg:col-span-2')} aria-labelledby="uploads-heading">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 id="uploads-heading" className="text-sm font-semibold text-slate-900">
              Uploads per day
            </h2>
            <span className="text-xs text-slate-500">{totalUploads} in the last 14 days</span>
          </div>
          <UploadsChart days={o.uploadsPerDay} />
        </section>
        <section className={panel} aria-labelledby="health-heading">
          <h2 id="health-heading" className="mb-3 text-sm font-semibold text-slate-900">
            Services
          </h2>
          <ul className="divide-y divide-slate-100">
            {Object.entries(o.health).map(([name, state]) => (
              <li key={name} className="flex items-center justify-between py-2 text-sm">
                <span className="text-slate-700">{SERVICE_LABEL[name] ?? name}</span>
                <Badge tone={HEALTH[state].tone}>{HEALTH[state].label}</Badge>
              </li>
            ))}
          </ul>
          {o.lastBackups && (
            <>
              <h3 className="mt-4 mb-1 text-xs font-semibold tracking-wide text-slate-500 uppercase">
                Last backups
              </h3>
              <BackupRows runs={o.lastBackups} />
            </>
          )}
        </section>
      </div>

      <section className={panel} aria-labelledby="storage-heading">
        <h2
          id="storage-heading"
          className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900"
        >
          <HardDrive className="size-4 text-brand-600" aria-hidden />
          Storage by library
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-2 font-medium">Library</th>
                <th className="py-2 text-right font-medium">Documents</th>
                <th className="py-2 text-right font-medium">In Recycle Bin</th>
                <th className="py-2 text-right font-medium">Current versions</th>
                <th className="py-2 text-right font-medium">All versions</th>
                <th className="py-2 pl-4 font-medium">Quota</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {o.storage.areas.map((a) => {
                const pct = a.quotaBytes
                  ? Math.min(100, Math.round((a.totalBytes / a.quotaBytes) * 100))
                  : null;
                return (
                  <tr key={a.area}>
                    <td className="py-2 text-slate-800">{a.label}</td>
                    <td className="py-2 text-right tabular-nums">{a.documents.toLocaleString()}</td>
                    <td className="py-2 text-right tabular-nums">{a.inRecycleBin.toLocaleString()}</td>
                    <td className="py-2 text-right tabular-nums">{formatBytes(a.currentBytes)}</td>
                    <td className="py-2 text-right tabular-nums">{formatBytes(a.totalBytes)}</td>
                    <td className="py-2 pl-4">
                      {pct === null ? (
                        <span className="text-xs text-slate-500">Unlimited</span>
                      ) : (
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-24 overflow-hidden rounded-full bg-slate-100">
                            <div
                              className={clsx(
                                'h-full',
                                pct >= 90 ? 'bg-red-500' : pct >= 75 ? 'bg-amber-500' : 'bg-brand-600',
                              )}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="text-xs text-slate-600">
                            {pct}% of {formatBytes(a.quotaBytes!)}
                          </span>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

const JOB_OPTIONS = [
  { value: '', label: 'All jobs' },
  ...Object.entries(BACKUP_JOB_LABEL).map(([value, label]) => ({ value, label })),
];

export function BackupsPage() {
  const [job, setJob] = useState('');
  const backups = useBackups(job);

  return (
    <div className="space-y-6">
      <p className="text-sm text-slate-600">
        Reports written by the backup and restore-drill scripts on the server (see the operations runbook).
      </p>
      {backups.isPending && <Skeleton className="h-48 w-full" />}
      {backups.isError && <ErrorState error={backups.error} onRetry={() => void backups.refetch()} />}
      {backups.data && (
        <>
          <section className={panel} aria-labelledby="latest-heading">
            <h2 id="latest-heading" className="mb-2 text-sm font-semibold text-slate-900">
              Latest run of each job
            </h2>
            <BackupRows runs={backups.data.latest} />
          </section>
          <section className={panel} aria-labelledby="history-heading">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <h2 id="history-heading" className="text-sm font-semibold text-slate-900">
                History
              </h2>
              <SelectField
                label="Job"
                hideLabel
                className="w-56"
                value={job}
                options={JOB_OPTIONS}
                onChange={(e) => setJob(e.target.value)}
              />
            </div>
            {backups.data.items.length === 0 ? (
              <EmptyState icon={Archive} title="No backup runs reported">
                Runs appear here once the scheduled backup tasks are installed.
              </EmptyState>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-slate-500">
                    <tr>
                      <th className="py-2 font-medium">Started</th>
                      <th className="py-2 font-medium">Job</th>
                      <th className="py-2 font-medium">Target</th>
                      <th className="py-2 font-medium">Status</th>
                      <th className="py-2 text-right font-medium">Size</th>
                      <th className="py-2 pl-4 font-medium">Message</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {backups.data.items.map((b) => (
                      <tr key={b.id}>
                        <td className="py-2 whitespace-nowrap" title={b.startedAt}>
                          {new Date(b.startedAt).toLocaleString()}
                        </td>
                        <td className="py-2">{BACKUP_JOB_LABEL[b.job] ?? b.job}</td>
                        <td className="py-2">{b.target}</td>
                        <td className="py-2">
                          <Badge tone={BACKUP_TONE[b.status]}>{b.status}</Badge>
                        </td>
                        <td className="py-2 text-right tabular-nums">
                          {b.bytes === null ? '—' : formatBytes(b.bytes)}
                        </td>
                        <td
                          className="max-w-xs truncate py-2 pl-4 text-slate-600"
                          title={b.message ?? undefined}
                        >
                          {b.message ?? ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
