import {
  CATEGORIES,
  CATEGORY_HINT,
  CATEGORY_LABEL,
  useNotificationPrefs,
  useSaveNotificationPrefs,
} from '../../api/notifications';
import { FormError } from '../auth/PasswordErrors';
import { ErrorState } from '../ui/ErrorState';
import { Skeleton } from '../ui/Skeleton';

/** Per-category email switches. Everything always appears in the in-app inbox. */
export function NotificationPreferences() {
  const prefs = useNotificationPrefs();
  const save = useSaveNotificationPrefs();
  return (
    <section
      aria-labelledby="notification-prefs"
      className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 shadow-card"
    >
      <h2 id="notification-prefs" className="text-base font-semibold text-slate-900">
        Email notifications
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        Everything appears under Notifications in the app. Choose what is also emailed to you; several
        notifications are combined into one email.
      </p>
      <div className="mt-4">
        {prefs.isPending ? (
          <Skeleton className="h-32 w-full" />
        ) : prefs.isError ? (
          <ErrorState error={prefs.error} onRetry={() => void prefs.refetch()} />
        ) : (
          <ul className="divide-y divide-slate-100">
            <FormError error={save.error} />
            {CATEGORIES.map((c) => {
              const id = `email-${c}`;
              return (
                <li key={c} className="flex items-start gap-3 py-3">
                  <input
                    id={id}
                    type="checkbox"
                    className="mt-1"
                    checked={prefs.data.email[c]}
                    disabled={save.isPending}
                    onChange={(e) => save.mutate({ [c]: e.target.checked })}
                    aria-describedby={`${id}-hint`}
                  />
                  <label htmlFor={id} className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-slate-900">{CATEGORY_LABEL[c]}</span>
                    <span id={`${id}-hint`} className="block text-sm text-slate-500">
                      {CATEGORY_HINT[c]}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
