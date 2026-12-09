import clsx from 'clsx';
import {
  Activity,
  CheckCircle2,
  CheckSquare,
  Database,
  FileText,
  FolderClosed,
  HardDrive,
  PenLine,
  Upload,
  Users,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { quotaPercent, useDashboard, type Dashboard } from '../api/dashboard';
import { useLiveness, useReadiness } from '../api/health';
import { formatBytes, type DocumentItem } from '../api/library';
import { describeActivity, timeAgo } from '../api/notifications';
import { FileIcon } from '../components/library/FileIcon';
import { ErrorState } from '../components/ui/ErrorState';
import { Skeleton } from '../components/ui/Skeleton';

const CHECK_META: Record<string, { label: string; icon: LucideIcon }> = {
  database: { label: 'Database', icon: Database },
  storage: { label: 'Document storage', icon: HardDrive },
  malwareScanner: { label: 'Malware scanning', icon: CheckCircle2 },
};

function Card({
  title,
  icon: Icon,
  action,
  children,
  className,
}: {
  title: string;
  icon: LucideIcon;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = `card-${title.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <section
      aria-labelledby={id}
      className={clsx(
        'rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 shadow-card',
        className,
      )}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id={id} className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Icon className="size-4 text-brand-600" aria-hidden />
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Kpi({
  label,
  value,
  icon: Icon,
  to,
  children,
}: {
  label: string;
  value: string;
  icon: LucideIcon;
  to?: string;
  children?: ReactNode;
}) {
  const body = (
    <>
      <div className="flex items-center justify-between">
        <span className="text-sm text-slate-600">{label}</span>
        <Icon className="size-4 text-slate-400" aria-hidden />
      </div>
      <p className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">{value}</p>
      {children}
    </>
  );
  const cls =
    'block rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-4 shadow-card transition-colors';
  return to ? (
    <Link to={to} className={clsx(cls, 'hover:border-brand-300')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function DocList({
  docs,
  empty,
  when,
}: {
  docs: DocumentItem[];
  empty: string;
  when: (d: DocumentItem) => string | null;
}) {
  if (!docs.length) return <p className="py-3 text-sm text-slate-500">{empty}</p>;
  return (
    <ul className="divide-y divide-slate-100">
      {docs.map((d) => {
        const at = when(d);
        return (
          <li key={d.uuid}>
            <Link
              to={`/documents/${d.uuid}`}
              className="-mx-2 flex items-center gap-3 rounded px-2 py-2 text-sm hover:bg-slate-50"
            >
              <FileIcon filename={d.name} size="sm" />
              <span className="min-w-0 flex-1 truncate text-slate-800">{d.name}</span>
              <span className="shrink-0 text-xs text-slate-500">
                {d.owner?.displayName}
                {at && <> · {timeAgo(at)}</>}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function Kpis({ d }: { d: Dashboard }) {
  const pct = d.quota ? quotaPercent(d.quota.usedBytes, d.quota.quotaBytes) : 0;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Kpi label="Documents" value={d.totals.documents.toLocaleString()} icon={FileText} />
      <Kpi label="Folders" value={d.totals.folders.toLocaleString()} icon={FolderClosed} />
      <Kpi label="Storage" value={formatBytes(d.totals.storageBytes)} icon={HardDrive}>
        {d.quota ? (
          <div className="mt-2">
            <div
              className="h-1.5 overflow-hidden rounded-full bg-slate-100"
              role="progressbar"
              aria-label={`${d.quota.department} quota used`}
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className={clsx(
                  'h-full rounded-full',
                  pct >= 90 ? 'bg-red-500' : pct >= 75 ? 'bg-amber-500' : 'bg-brand-600',
                )}
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {d.quota.department}: {formatBytes(d.quota.usedBytes)} of {formatBytes(d.quota.quotaBytes)}
            </p>
          </div>
        ) : (
          <p className="mt-1 text-xs text-slate-500">Across everything you can open</p>
        )}
      </Kpi>
      <Kpi
        label="Waiting for your review"
        value={d.totals.pendingApprovals.toLocaleString()}
        icon={CheckSquare}
        to="/approvals"
      />
    </div>
  );
}

function SystemStatusCard() {
  const readiness = useReadiness();
  const liveness = useLiveness();
  return (
    <Card
      title="System status"
      icon={Activity}
      action={liveness.data && <span className="text-xs text-slate-500">API v{liveness.data.version}</span>}
    >
      {readiness.isPending && <Skeleton className="h-12 w-full" />}
      {readiness.isError && <ErrorState error={readiness.error} onRetry={() => void readiness.refetch()} />}
      {readiness.data && (
        <ul className="divide-y divide-slate-100">
          {Object.entries(readiness.data.checks).map(([name, state]) => {
            const meta = CHECK_META[name] ?? { label: name, icon: Activity };
            const ok = state === 'ok';
            return (
              <li key={name} className="flex items-center justify-between py-2 text-sm">
                <span className="flex items-center gap-2 text-slate-700">
                  <meta.icon className="size-4 text-slate-400" aria-hidden />
                  {meta.label}
                </span>
                <span className={clsx('flex items-center gap-1', ok ? 'text-emerald-700' : 'text-red-700')}>
                  {ok ? (
                    <CheckCircle2 className="size-4" aria-hidden />
                  ) : (
                    <XCircle className="size-4" aria-hidden />
                  )}
                  {ok ? 'Operational' : 'Unavailable'}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

export function DashboardPage() {
  const dashboard = useDashboard();
  const d = dashboard.data;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-brand-700">Dashboard</h1>
          <p className="text-sm text-slate-600">Your documents, approvals and team activity at a glance.</p>
        </div>
        <Link
          to="/my-documents"
          className="inline-flex h-9 items-center gap-2 rounded-[var(--radius-control)] bg-brand-600 px-3 text-sm font-medium text-white hover:bg-brand-700"
        >
          <Upload className="size-4" aria-hidden />
          Upload to My Documents
        </Link>
      </header>

      {dashboard.isPending && (
        <div
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
          aria-busy="true"
          aria-label="Loading dashboard"
        >
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
      )}
      {dashboard.isError && <ErrorState error={dashboard.error} onRetry={() => void dashboard.refetch()} />}

      {!d && (
        // Service status doesn't depend on the dashboard data: show it while loading or on error.
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="lg:col-start-3">
            <SystemStatusCard />
          </div>
        </div>
      )}
      {d && (
        <>
          <Kpis d={d} />
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="space-y-6 lg:col-span-2">
              <div className="grid gap-6 md:grid-cols-2">
                <Card title="Recent uploads" icon={Upload}>
                  <DocList docs={d.recentUploads} empty="Nothing uploaded yet." when={(x) => x.createdAt} />
                </Card>
                <Card title="Recently modified" icon={PenLine}>
                  <DocList docs={d.recentlyModified} empty="No changes yet." when={(x) => x.lastModifiedAt} />
                </Card>
              </div>
              <Card
                title="Shared with me"
                icon={Users}
                action={
                  <Link to="/shared-with-me" className="text-xs font-medium text-brand-700 hover:underline">
                    View all
                  </Link>
                }
              >
                {d.sharedWithMe.folders.length === 0 && d.sharedWithMe.documents.length === 0 ? (
                  <p className="py-3 text-sm text-slate-500">Nothing has been shared with you yet.</p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {d.sharedWithMe.folders.map((f) => (
                      <li key={f.uuid}>
                        <Link
                          to={`/folders/${f.uuid}`}
                          className="-mx-2 flex items-center gap-3 rounded px-2 py-2 text-sm hover:bg-slate-50"
                        >
                          <FolderClosed className="size-4 text-amber-500" aria-hidden />
                          <span className="flex-1 truncate text-slate-800">{f.name}</span>
                          <span className="text-xs text-slate-500">{f.owner?.displayName}</span>
                        </Link>
                      </li>
                    ))}
                    {d.sharedWithMe.documents.map((doc) => (
                      <li key={doc.uuid}>
                        <Link
                          to={`/documents/${doc.uuid}`}
                          className="-mx-2 flex items-center gap-3 rounded px-2 py-2 text-sm hover:bg-slate-50"
                        >
                          <FileIcon filename={doc.name} size="sm" />
                          <span className="flex-1 truncate text-slate-800">{doc.name}</span>
                          <span className="text-xs text-slate-500">{doc.owner?.displayName}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              <Card title="Recent activity" icon={Activity}>
                {d.recentActivity.length === 0 ? (
                  <p className="py-3 text-sm text-slate-500">No activity in the last 30 days.</p>
                ) : (
                  <ol className="space-y-2">
                    {d.recentActivity.map((a) => (
                      <li key={a.id} className="text-sm">
                        <span className="font-medium text-slate-800">{a.actor?.displayName ?? 'System'}</span>{' '}
                        <span className="text-slate-600">{describeActivity(a)}</span>{' '}
                        <Link to={`/documents/${a.document.uuid}`} className="text-brand-700 hover:underline">
                          {a.document.name}
                        </Link>
                        <span className="ml-1 text-xs text-slate-500">· {timeAgo(a.createdAt)}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </Card>
            </div>

            <div className="space-y-6">
              <Card title="Editing now" icon={PenLine}>
                {d.activeCollaborators.length === 0 ? (
                  <p className="py-1 text-sm text-slate-500">No one is editing a document you can see.</p>
                ) : (
                  <ul className="space-y-3">
                    {d.activeCollaborators.map((c) => (
                      <li key={c.document.uuid} className="text-sm">
                        <Link
                          to={`/documents/${c.document.uuid}`}
                          className="font-medium text-brand-700 hover:underline"
                        >
                          {c.document.name}
                        </Link>
                        <p className="text-xs text-slate-600">
                          {c.users.map((u) => u.displayName).join(', ')}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              {d.myDepartment && (
                <Card title={d.myDepartment.name} icon={Users}>
                  <p className="text-xs text-slate-500">
                    {d.myDepartment.memberCount} {d.myDepartment.memberCount === 1 ? 'member' : 'members'}
                  </p>
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {d.myDepartment.members.map((m) => (
                      <li
                        key={m.uuid}
                        title={m.jobTitle ?? undefined}
                        className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700"
                      >
                        {m.displayName}
                      </li>
                    ))}
                  </ul>
                  <h3 className="mt-4 text-xs font-semibold tracking-wide text-slate-500 uppercase">
                    Latest documents
                  </h3>
                  <DocList
                    docs={d.myDepartment.latestDocuments}
                    empty="No documents in your department yet."
                    when={(x) => x.lastModifiedAt ?? x.createdAt}
                  />
                </Card>
              )}
              <SystemStatusCard />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
