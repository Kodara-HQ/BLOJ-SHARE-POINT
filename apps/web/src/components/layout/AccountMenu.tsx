import { LogOut, ShieldCheck, UserRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useAuth, useMe } from '../../auth/context';

function initials(first: string, last: string): string {
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
}

export function AccountMenu() {
  const me = useMe();
  const { logout } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const item = 'flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50';
  return (
    <div ref={ref} className="relative ml-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex size-8 items-center justify-center rounded-full bg-accent-500 text-xs font-bold text-brand-900 hover:bg-accent-400"
        aria-label={`Account menu for ${me.displayName}`}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {initials(me.firstName, me.lastName)}
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-2 w-64 overflow-hidden rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card shadow-lg"
        >
          <div className="border-b border-slate-100 px-3 py-3">
            <p className="truncate text-sm font-medium text-slate-900">{me.displayName}</p>
            <p className="truncate text-xs text-slate-500">{me.email}</p>
            {me.department && (
              <span className="mt-2 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700">
                {me.department.name}
              </span>
            )}
          </div>
          <Link role="menuitem" to="/account/profile" className={item} onClick={() => setOpen(false)}>
            <UserRound className="size-4 text-slate-500" aria-hidden /> Profile
          </Link>
          <Link role="menuitem" to="/account/security" className={item} onClick={() => setOpen(false)}>
            <ShieldCheck className="size-4 text-slate-500" aria-hidden /> Security
          </Link>
          <button
            role="menuitem"
            type="button"
            className={`${item} border-t border-slate-100`}
            onClick={() => void logout()}
          >
            <LogOut className="size-4 text-slate-500" aria-hidden /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}
