import clsx from 'clsx';
import { Navigate, NavLink, Outlet } from 'react-router';
import { useMe } from '../../auth/context';
import { ADMIN_TABS } from './adminTabs';
import { EmptyState } from '../../components/ui/EmptyState';
import { ShieldAlert } from 'lucide-react';

export function AdminLayout() {
  const me = useMe();
  const tabs = ADMIN_TABS.filter((t) => t.visible(me));
  if (!tabs.length) {
    return (
      <div className="mx-auto max-w-3xl">
        <EmptyState icon={ShieldAlert} title="No administration access">
          Your role doesn’t include any administration tasks. Ask an administrator if you need access.
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-brand-700">Administration</h1>
        <p className="text-sm text-slate-600">People, access, retention, audit trail and system health.</p>
      </header>
      <nav aria-label="Administration" className="flex gap-1 overflow-x-auto border-b border-slate-200">
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            className={({ isActive }) =>
              clsx(
                '-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap',
                isActive
                  ? 'border-brand-600 text-brand-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900',
              )
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}

/** /admin → the first tab the user may open. */
export function AdminIndex() {
  const me = useMe();
  const first = ADMIN_TABS.find((t) => t.visible(me));
  return first ? <Navigate to={first.to} replace /> : null;
}

/** Guards a single admin page (direct links included). */
export function RequireAdminTab({ tab, children }: { tab: string; children: React.ReactNode }) {
  const me = useMe();
  const def = ADMIN_TABS.find((t) => t.to === tab);
  if (!def || !def.visible(me)) return <Navigate to="/admin" replace />;
  return <>{children}</>;
}
