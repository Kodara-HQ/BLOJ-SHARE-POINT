import { Download, ScrollText, ShieldAlert, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useDepartments, type UserSummary } from '../../api/admin';
import { downloadAuditCsv, useAuditLog, useLoginHistory, type AuditFilter } from '../../api/adminOps';
import { errorMessage } from '../../api/client';
import { useMe } from '../../auth/context';
import { scopeOf } from '../../auth/permissions';
import { UserPicker } from '../../components/admin/UserPicker';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { Field } from '../../components/ui/Field';
import { SelectField } from '../../components/ui/SelectField';
import { Skeleton } from '../../components/ui/Skeleton';

const ACTION_GROUPS = [
  { value: '', label: 'All actions' },
  { value: 'auth.', label: 'Sign-in and security' },
  { value: 'document.', label: 'Documents' },
  { value: 'folder.', label: 'Folders' },
  { value: 'share.', label: 'Sharing' },
  { value: 'permission.', label: 'Access changes' },
  { value: 'approval.', label: 'Approvals' },
  { value: 'user.', label: 'User administration' },
  { value: 'settings.', label: 'System settings' },
  { value: 'retention.', label: 'Retention policies' },
  { value: 'audit.', label: 'Log exports' },
];

const FAILURE_LABEL: Record<string, string> = {
  bad_password: 'Wrong password',
  unknown_user: 'Unknown account',
  locked: 'Account locked',
  deactivated: 'Account deactivated',
  mfa_failed: 'Wrong MFA code',
  rate_limited: 'Too many attempts',
};

/** <input type="date"> value → ISO bounds (start of day, or start of the next day for "to"). */
const dayStart = (v: string, next = false) => {
  if (!v) return undefined;
  const d = new Date(`${v}T00:00:00`);
  if (next) d.setDate(d.getDate() + 1);
  return d.toISOString();
};

const when = (iso: string) => new Date(iso).toLocaleString();

export function ActivityLogPage() {
  const me = useMe();
  const companyWide = scopeOf(me, 'admin.audit.view') === 'company';
  const departments = useDepartments();
  const [actor, setActor] = useState<UserSummary | null>(null);
  const [action, setAction] = useState('');
  const [department, setDepartment] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const filter: AuditFilter = {
    actor: actor?.uuid,
    action: action || undefined,
    department: department ? Number(department) : undefined,
    from: dayStart(from),
    to: dayStart(to, true),
  };
  const log = useAuditLog(filter);
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];

  const exportCsv = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await downloadAuditCsv(filter);
    } catch (err) {
      setExportError(errorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">
        {companyWide
          ? 'Everything that happened in the system. Entries can’t be changed or deleted.'
          : 'Activity in the departments you head. Entries can’t be changed or deleted.'}
      </p>
      <div className="grid gap-3 rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-4 shadow-card sm:grid-cols-2 lg:grid-cols-5">
        {actor ? (
          <div className="space-y-1">
            <span className="block text-sm font-medium text-slate-700">Person</span>
            <button
              type="button"
              onClick={() => setActor(null)}
              className="flex h-10 w-full items-center justify-between rounded-[var(--radius-control)] border border-slate-300 px-3 text-sm"
              aria-label={`Clear person filter (${actor.displayName})`}
            >
              <span className="truncate">{actor.displayName}</span>
              <X className="size-4 text-slate-500" aria-hidden />
            </button>
          </div>
        ) : (
          <UserPicker label="Person" onSelect={setActor} />
        )}
        <SelectField
          label="Action"
          value={action}
          options={ACTION_GROUPS}
          onChange={(e) => setAction(e.target.value)}
        />
        {companyWide && (
          <SelectField
            label="Department"
            value={department}
            options={[
              { value: '', label: 'All departments' },
              ...(departments.data ?? []).map((d) => ({ value: String(d.id), label: d.name })),
            ]}
            onChange={(e) => setDepartment(e.target.value)}
          />
        )}
        <Field
          label="From"
          type="date"
          value={from}
          max={to || undefined}
          onChange={(e) => setFrom(e.target.value)}
        />
        <Field
          label="To"
          type="date"
          value={to}
          min={from || undefined}
          onChange={(e) => setTo(e.target.value)}
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-slate-500" aria-live="polite">
          {log.data && `${items.length}${log.hasNextPage ? '+' : ''} entries`}
        </span>
        <Button variant="secondary" onClick={() => void exportCsv()} disabled={exporting}>
          <Download className="size-4" aria-hidden />
          {exporting ? 'Preparing…' : 'Export CSV'}
        </Button>
      </div>
      {exportError && <Alert tone="error">{exportError}</Alert>}

      {log.isPending && <Skeleton className="h-64 w-full" />}
      {log.isError && <ErrorState error={log.error} onRetry={() => void log.refetch()} />}
      {log.data && items.length === 0 && (
        <EmptyState icon={ScrollText} title="No matching entries">
          Try a wider date range or fewer filters.
        </EmptyState>
      )}
      {items.length > 0 && (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Time</th>
                <th className="px-3 py-2 font-medium">Person</th>
                <th className="px-3 py-2 font-medium">Action</th>
                <th className="px-3 py-2 font-medium">Item</th>
                <th className="px-3 py-2 font-medium">Department</th>
                <th className="px-3 py-2 font-medium">IP address</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((e) => (
                <tr key={e.id} className="align-top">
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600">{when(e.createdAt)}</td>
                  <td className="px-3 py-2">
                    {e.actor ? (
                      <span title={e.actor.email}>{e.actor.displayName}</span>
                    ) : (
                      <span className="text-slate-500">System</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <code className="text-xs text-slate-800">{e.action}</code>
                    {e.details && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-xs text-brand-700">Details</summary>
                        <pre className="mt-1 max-w-md overflow-x-auto rounded bg-slate-50 p-2 text-xs whitespace-pre-wrap text-slate-700">
                          {JSON.stringify(e.details, null, 2)}
                        </pre>
                      </details>
                    )}
                  </td>
                  <td className="max-w-xs truncate px-3 py-2" title={e.entityLabel ?? undefined}>
                    {e.entityLabel ?? <span className="text-slate-400">—</span>}
                  </td>
                  <td className="px-3 py-2">
                    {e.department?.name ?? <span className="text-slate-400">—</span>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600">{e.ip ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {log.hasNextPage && (
        <div className="text-center">
          <Button
            variant="secondary"
            onClick={() => void log.fetchNextPage()}
            disabled={log.isFetchingNextPage}
          >
            {log.isFetchingNextPage ? 'Loading…' : 'Load older entries'}
          </Button>
        </div>
      )}
    </div>
  );
}

export function LoginHistoryPage() {
  const [failedOnly, setFailedOnly] = useState(true);
  const [accountInput, setAccountInput] = useState('');
  const [account, setAccount] = useState('');
  const history = useLoginHistory(failedOnly, account);
  const items = history.data?.pages.flatMap((p) => p.items) ?? [];
  const summary = history.data?.pages[0]?.summary;

  const search = (e: FormEvent) => {
    e.preventDefault();
    setAccount(accountInput.trim());
  };

  return (
    <div className="space-y-4">
      {summary && (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-4 shadow-card">
            <p className="text-sm text-slate-600">Failed sign-ins, last 24 hours</p>
            <p className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">{summary.failed24h}</p>
          </div>
          <div className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-4 shadow-card">
            <p className="text-sm text-slate-600">Most failures by address (24 h)</p>
            {summary.topSources.length === 0 ? (
              <p className="mt-1 text-sm text-slate-500">None</p>
            ) : (
              <ul className="mt-1 space-y-0.5 text-sm">
                {summary.topSources.map((s) => (
                  <li key={s.ip} className="flex justify-between">
                    <code className="text-xs">{s.ip}</code>
                    <span className="tabular-nums">{s.failures}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      <form onSubmit={search} className="flex flex-wrap items-end gap-3">
        <Field
          label="Account"
          placeholder="Employee ID or email"
          value={accountInput}
          onChange={(e) => setAccountInput(e.target.value)}
          className="w-72"
        />
        <Button type="submit" variant="secondary">
          Search
        </Button>
        <label className="flex h-10 items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} />
          Failed attempts only
        </label>
      </form>

      {history.isPending && <Skeleton className="h-64 w-full" />}
      {history.isError && <ErrorState error={history.error} onRetry={() => void history.refetch()} />}
      {history.data && items.length === 0 && (
        <EmptyState icon={ShieldAlert} title={failedOnly ? 'No failed sign-ins' : 'No sign-ins'}>
          Nothing matches these filters.
        </EmptyState>
      )}
      {items.length > 0 && (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Time</th>
                <th className="px-3 py-2 font-medium">Account</th>
                <th className="px-3 py-2 font-medium">Result</th>
                <th className="px-3 py-2 font-medium">IP address</th>
                <th className="px-3 py-2 font-medium">Browser</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600">{when(r.createdAt)}</td>
                  <td className="px-3 py-2">
                    {r.user?.displayName ?? <span className="text-slate-500">Unknown</span>}
                    <span className="block font-mono text-xs text-slate-500">{r.identifier}</span>
                  </td>
                  <td className="px-3 py-2">
                    {r.success ? (
                      <Badge tone="success">{r.mfaUsed ? 'Signed in with MFA' : 'Signed in'}</Badge>
                    ) : (
                      <Badge tone="danger">{FAILURE_LABEL[r.failureReason ?? ''] ?? 'Failed'}</Badge>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{r.ip ?? '—'}</td>
                  <td
                    className="max-w-xs truncate px-3 py-2 text-xs text-slate-500"
                    title={r.userAgent ?? undefined}
                  >
                    {r.userAgent ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {history.hasNextPage && (
        <div className="text-center">
          <Button
            variant="secondary"
            onClick={() => void history.fetchNextPage()}
            disabled={history.isFetchingNextPage}
          >
            {history.isFetchingNextPage ? 'Loading…' : 'Load older entries'}
          </Button>
        </div>
      )}
    </div>
  );
}
