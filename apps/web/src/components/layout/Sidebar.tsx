import clsx from 'clsx';
import { FileStack, X } from 'lucide-react';
import { NavLink } from 'react-router';
import { useApprovalCount } from '../../api/approvals';
import { useUnreadCount } from '../../api/notifications';
import { useMe } from '../../auth/context';
import { canSeeAdministration } from '../../auth/permissions';
import { APP_NAME } from '../../brand';
import { NAV_ITEMS, type NavItem } from './navigation';

interface SidebarProps {
  open: boolean;
  onClose: () => void;
}

function ApprovalBadge() {
  const count = useApprovalCount().data ?? 0;
  if (!count) return null;
  return (
    <span
      className="ml-auto rounded-full bg-brand-600 px-1.5 text-xs font-semibold text-white"
      aria-label={`${count} waiting for your review`}
    >
      {count}
    </span>
  );
}

function UnreadBadge() {
  const count = useUnreadCount().data ?? 0;
  if (!count) return null;
  return (
    <span
      className="ml-auto rounded-full bg-slate-200 px-1.5 text-xs font-semibold text-slate-700"
      aria-label={`${count} unread`}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

function NavEntry({ item, onNavigate }: { item: NavItem; onNavigate: () => void }) {
  const Icon = item.icon;
  return (
    <li>
      <NavLink
        to={item.to}
        end={item.to === '/'}
        onClick={onNavigate}
        className={({ isActive }) =>
          clsx(
            'flex items-center gap-3 rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium transition-colors',
            isActive
              ? 'bg-brand-50 text-brand-700'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
          )
        }
      >
        <Icon className="size-4 shrink-0" aria-hidden />
        <span className="truncate">{item.label}</span>
        {item.to === '/approvals' && <ApprovalBadge />}
        {item.to === '/notifications' && <UnreadBadge />}
      </NavLink>
    </li>
  );
}

export function Sidebar({ open, onClose }: SidebarProps) {
  const main = NAV_ITEMS.filter((i) => i.group !== 'admin');
  const me = useMe();
  // Only shown to people with administration tasks; the API enforces access regardless.
  const admin = canSeeAdministration(me) ? NAV_ITEMS.filter((i) => i.group === 'admin') : [];

  return (
    <>
      {/* Mobile backdrop */}
      <div
        className={clsx('fixed inset-0 z-30 bg-slate-900/40 lg:hidden', open ? 'block' : 'hidden')}
        onClick={onClose}
        aria-hidden
      />
      <aside
        id="app-sidebar"
        className={clsx(
          'fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-slate-200 bg-white transition-transform lg:static lg:translate-x-0',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-14 items-center justify-between gap-2 border-b border-slate-200 px-4">
          <div className="flex items-center gap-2 font-semibold text-slate-900">
            <FileStack className="size-5 text-brand-600" aria-hidden />
            {APP_NAME}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-[var(--radius-control)] p-1 text-slate-500 hover:bg-slate-100 lg:hidden"
            aria-label="Close navigation"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-3">
          <ul className="space-y-0.5">
            {main.map((item) => (
              <NavEntry key={item.to} item={item} onNavigate={onClose} />
            ))}
          </ul>
          {admin.length > 0 && (
            <>
              <div className="my-3 border-t border-slate-200" />
              <ul className="space-y-0.5">
                {admin.map((item) => (
                  <NavEntry key={item.to} item={item} onNavigate={onClose} />
                ))}
              </ul>
            </>
          )}
        </nav>
      </aside>
    </>
  );
}
