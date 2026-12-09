import clsx from 'clsx';
import { Bell, CheckCheck, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import {
  CATEGORIES,
  CATEGORY_LABEL,
  dayGroup,
  timeAgo,
  useMarkRead,
  useNotifications,
  useUnreadCount,
  type AppNotification,
  type Category,
} from '../../api/notifications';
import { formatDateTime } from '../../api/library';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { Skeleton } from '../../components/ui/Skeleton';

const GROUPS = ['Today', 'This week', 'Earlier'] as const;

/** All notifications, grouped Today / This week / Earlier, filterable by type (docs/06 §3). */
export function NotificationsPage() {
  const [category, setCategory] = useState<Category | undefined>();
  const [unread, setUnread] = useState(false);
  const list = useNotifications({ category, unread });
  const count = useUnreadCount().data ?? 0;
  const markRead = useMarkRead();
  const navigate = useNavigate();

  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const open = (n: AppNotification) => {
    if (!n.read) markRead.mutate({ ids: [n.id] });
    if (n.link) void navigate(n.link);
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight text-brand-700">Notifications</h1>
        {count > 0 && <span className="text-sm text-slate-500">{count} unread</span>}
        <Button
          variant="secondary"
          className="ml-auto"
          disabled={count === 0 || markRead.isPending}
          onClick={() => markRead.mutate({ all: true })}
        >
          <CheckCheck className="size-4" aria-hidden /> Mark all read
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter notifications">
        {[undefined, ...CATEGORIES].map((c) => (
          <button
            key={c ?? 'all'}
            type="button"
            aria-pressed={category === c}
            onClick={() => setCategory(c)}
            className={clsx(
              'rounded-full border px-3 py-1 text-sm',
              category === c
                ? 'border-brand-600 bg-brand-50 font-medium text-brand-700'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50',
            )}
          >
            {c ? CATEGORY_LABEL[c] : 'All'}
          </button>
        ))}
        <label className="ml-auto inline-flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={unread} onChange={(e) => setUnread(e.target.checked)} />
          Unread only
        </label>
      </div>

      {list.isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon={Bell} title={unread || category ? 'Nothing here' : 'No notifications yet'}>
          {unread || category
            ? 'No notifications match this filter.'
            : 'Shares, edits, approvals and access changes that involve you will show up here.'}
        </EmptyState>
      ) : (
        <>
          {GROUPS.map((g) => {
            const inGroup = items.filter((n) => dayGroup(n.createdAt) === g);
            if (!inGroup.length) return null;
            return (
              <section key={g} aria-label={g}>
                <h2 className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">{g}</h2>
                <ul className="divide-y divide-slate-100 overflow-hidden rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card">
                  {inGroup.map((n) => (
                    <li key={n.id}>
                      <button
                        type="button"
                        onClick={() => open(n)}
                        disabled={!n.link && n.read}
                        className={clsx(
                          'flex w-full items-start gap-3 px-4 py-3 text-left enabled:hover:bg-slate-50',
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
                          {n.body && <span className="mt-0.5 block text-sm text-slate-600">{n.body}</span>}
                          <span className="mt-0.5 block text-xs text-slate-500">
                            {CATEGORY_LABEL[n.category]} ·{' '}
                            <time dateTime={n.createdAt} title={formatDateTime(n.createdAt)}>
                              {timeAgo(n.createdAt)}
                            </time>
                          </span>
                        </span>
                        {n.link && (
                          <ChevronRight className="mt-1 size-4 shrink-0 text-slate-400" aria-hidden />
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          {list.hasNextPage && (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
