import clsx from 'clsx';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type { ReactNode } from 'react';

const STYLES = {
  error: { box: 'border-red-200 bg-red-50 text-red-800', icon: AlertTriangle, iconColor: 'text-red-600' },
  success: {
    box: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    icon: CheckCircle2,
    iconColor: 'text-emerald-600',
  },
  warning: {
    box: 'border-amber-200 bg-amber-50 text-amber-900',
    icon: AlertTriangle,
    iconColor: 'text-amber-600',
  },
  info: { box: 'border-brand-100 bg-brand-50 text-slate-800', icon: Info, iconColor: 'text-brand-600' },
} as const;

export function Alert({ tone = 'info', children }: { tone?: keyof typeof STYLES; children: ReactNode }) {
  const s = STYLES[tone];
  const Icon = s.icon;
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={clsx('flex gap-2 rounded-[var(--radius-control)] border p-3 text-sm', s.box)}
    >
      <Icon className={clsx('mt-0.5 size-4 shrink-0', s.iconColor)} aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
