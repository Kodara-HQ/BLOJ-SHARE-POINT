import { Activity, CheckCircle2, Database, HardDrive, LayoutDashboard, XCircle } from 'lucide-react';
import { useLiveness, useReadiness } from '../api/health';
import { EmptyState } from '../components/ui/EmptyState';
import { ErrorState } from '../components/ui/ErrorState';
import { Skeleton } from '../components/ui/Skeleton';

const CHECK_META: Record<string, { label: string; icon: typeof Database }> = {
  database: { label: 'Database', icon: Database },
  storage: { label: 'Document storage', icon: HardDrive },
};

function SystemStatusCard() {
  const readiness = useReadiness();
  const liveness = useLiveness();

  return (
    <section
      aria-labelledby="system-status"
      className="rounded-[var(--radius-card)] border border-slate-200 bg-white p-5 shadow-sm"
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 id="system-status" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Activity className="size-4 text-brand-600" aria-hidden />
          System status
        </h2>
        {liveness.data && <span className="text-xs text-slate-500">API v{liveness.data.version}</span>}
      </div>

      {readiness.isPending && (
        <div className="space-y-2" aria-busy="true" aria-label="Loading system status">
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-full" />
        </div>
      )}

      {readiness.isError && <ErrorState error={readiness.error} onRetry={() => void readiness.refetch()} />}

      {readiness.data && (
        <ul className="divide-y divide-slate-100">
          {Object.entries(readiness.data.checks).map(([name, state]) => {
            const meta = CHECK_META[name] ?? { label: name, icon: Activity };
            const Icon = meta.icon;
            const ok = state === 'ok';
            return (
              <li key={name} className="flex items-center justify-between py-2 text-sm">
                <span className="flex items-center gap-2 text-slate-700">
                  <Icon className="size-4 text-slate-400" aria-hidden />
                  {meta.label}
                </span>
                <span
                  className={
                    ok ? 'flex items-center gap-1 text-emerald-700' : 'flex items-center gap-1 text-red-700'
                  }
                >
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
    </section>
  );
}

export function DashboardPage() {
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Dashboard</h1>
        <p className="text-sm text-slate-600">Your documents, approvals and team activity at a glance.</p>
      </header>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <EmptyState icon={LayoutDashboard} title="Your workspace dashboard is on its way">
            Document totals, recent files, shared items, pending approvals and live collaborators appear here
            once the document library is in place (roadmap phase 9).
          </EmptyState>
        </div>
        <SystemStatusCard />
      </div>
    </div>
  );
}
