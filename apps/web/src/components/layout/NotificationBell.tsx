import clsx from 'clsx';
import { Bell, CheckCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  timeAgo,
  useLatestNotifications,
  useMarkRead,
  useUnreadCount,
  type AppNotification,
} from '../../api/notifications';
import { Skeleton } from '../ui/Skeleton';

/** Header bell: unread badge and the latest 10, with "View all" (docs/06 §2). */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const count = useUnreadCount().data ?? 0;
  const latest = useLatestNotifications(open);
  const markRead = useMarkRead();
  const navigate = useNavigate();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const openItem = (n: AppNotification) => {
    if (!n.read) markRead.mutate({ ids: [n.id] });
    setOpen(false);
    if (n.link) void navigate(n.link);
  };

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        className="relative rounded-[var(--radius-control)] p-2 text-slate-600 hover:bg-slate-100"
        aria-label={count ? `Notifications, ${count} unread` : 'Notifications'}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((o) => !o)}
      >
        <Bell className="size-5" aria-hidden />
        {count > 0 && (
          <span className="absolute top-1 right-1 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] leading-4 font-semibold text-white">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-96 max-w-[calc(100vw-1rem)] rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2">
            <h2 className="text-sm font-semibold text-slate-900">Notifications</h2>
            {count > 0 && (
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline"
                onClick={() => markRead.mutate({ all: true })}
              >
                <CheckCheck className="size-3.5" aria-hidden /> Mark all read
              </button>
            )}
          </div>
          <div className="max-h-96 overflow-y-auto">
            {latest.isPending ? (
              <div className="space-y-2 p-4">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : latest.isError ? (
              <p className="p-4 text-sm text-red-700">Couldn’t load notifications.</p>
            ) : latest.data.items.length === 0 ? (
              <p className="p-6 text-center text-sm text-slate-500">You’re all caught up.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {latest.data.items.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => openItem(n)}
                      className={clsx(
                        'flex w-full gap-3 px-4 py-3 text-left hover:bg-slate-50',
                        !n.read && 'bg-brand-50/40',
                      )}
                    >
                      <span
                        className={clsx(
                          'mt-1.5 size-2 shrink-0 rounded-full',
                          n.read ? 'bg-transparent' : 'bg-brand-600',
                        )}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1">
                        <span
                          className={clsx(
                            'block text-sm',
                            n.read ? 'text-slate-700' : 'font-medium text-slate-900',
                          )}
                        >
                          {n.title}
                          {!n.read && <span className="sr-only"> (unread)</span>}
                        </span>
                        <span className="mt-0.5 block text-xs text-slate-500">{timeAgo(n.createdAt)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <Link
            to="/notifications"
            onClick={() => setOpen(false)}
            className="block border-t border-slate-200 px-4 py-2 text-center text-sm font-medium text-brand-700 hover:bg-slate-50"
          >
            View all
          </Link>
        </div>
      )}
    </div>
  );
}
