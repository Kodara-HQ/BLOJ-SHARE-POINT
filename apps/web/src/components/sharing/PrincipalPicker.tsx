import { Building2, Search, Shield, User, Users, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { searchUsers, useDepartments, useGroups, useRoles, type UserSummary } from '../../api/admin';
import type { Principal, PrincipalType } from '../../api/sharing';

export const PRINCIPAL_ICONS: Record<PrincipalType, LucideIcon> = {
  user: User,
  department: Building2,
  group: Users,
  role: Shield,
};

const TYPE_LABEL: Record<PrincipalType, string> = {
  user: 'Person',
  department: 'Department',
  group: 'Group',
  role: 'Role',
};

export function PrincipalLabel({ principal, muted }: { principal: Principal; muted?: boolean }) {
  const Icon = PRINCIPAL_ICONS[principal.type];
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        className={
          muted
            ? 'flex size-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-400'
            : 'flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700'
        }
        aria-hidden
      >
        <Icon className="size-3.5" />
      </span>
      <span className="min-w-0">
        <span
          className={muted ? 'block truncate text-slate-500' : 'block truncate font-medium text-slate-900'}
        >
          {principal.name}
        </span>
        <span className="block truncate text-xs text-slate-500">
          {TYPE_LABEL[principal.type]}
          {principal.detail ? ` · ${principal.detail}` : ''}
        </span>
      </span>
    </span>
  );
}

const fromUser = (u: UserSummary): Principal => ({
  type: 'user',
  key: u.uuid,
  name: u.displayName,
  detail: u.email,
});

/**
 * Type-ahead over people (server search), departments and groups (and roles for permission
 * entries). Selecting adds a principal; already-chosen ones are hidden.
 */
export function PrincipalPicker({
  label,
  onSelect,
  exclude = [],
  allowRoles = false,
}: {
  label: string;
  onSelect: (p: Principal) => void;
  exclude?: readonly Principal[];
  allowRoles?: boolean;
}) {
  const id = useId();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [people, setPeople] = useState<Principal[]>([]);
  const departments = useDepartments();
  const groups = useGroups();
  const roles = useRoles();
  const excluded = new Set(exclude.map((p) => `${p.type}:${p.key}`));

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      searchUsers(term, ctrl.signal).then(
        (r) => setPeople(r.data.map(fromUser)),
        () => setPeople([]),
      );
    }, 200);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  const term = q.trim().toLowerCase();
  const others = useMemo(() => {
    if (!term) return [];
    const match = (s: string) => s.toLowerCase().includes(term);
    const list: Principal[] = [
      ...(departments.data ?? [])
        .filter((d) => d.isActive && (match(d.name) || match(d.code)))
        .map((d) => ({ type: 'department' as const, key: String(d.id), name: d.name, detail: d.code })),
      ...(groups.data ?? [])
        .filter((g) => match(g.name))
        .map((g) => ({
          type: 'group' as const,
          key: String(g.id),
          name: g.name,
          detail: g.department?.code ?? null,
        })),
      ...(allowRoles ? (roles.data ?? []) : [])
        .filter((r) => match(r.name) || match(r.code))
        .map((r) => ({ type: 'role' as const, key: r.code, name: r.name, detail: null })),
    ];
    return list;
  }, [term, departments.data, groups.data, roles.data, allowRoles]);

  const results = [...(term.length >= 2 ? people : []), ...others]
    .filter((p) => !excluded.has(`${p.type}:${p.key}`))
    .slice(0, 12);

  const choose = (p: Principal) => {
    onSelect(p);
    setQ('');
    setPeople([]);
    setActive(0);
  };

  return (
    <div className="relative">
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
        {label}
      </label>
      <div className="relative mt-1">
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400"
          aria-hidden
        />
        <input
          id={id}
          type="search"
          role="combobox"
          aria-expanded={open && results.length > 0}
          aria-controls={`${id}-list`}
          aria-activedescendant={open && results[active] ? `${id}-opt-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (!results.length) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => (a + 1) % results.length);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => (a - 1 + results.length) % results.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              choose(results[active]!);
            }
          }}
          placeholder={allowRoles ? 'People, departments, groups or roles' : 'People, departments or groups'}
          className="h-10 w-full rounded-[var(--radius-control)] border border-slate-300 bg-white pr-3 pl-9 text-sm focus:border-brand-500 focus:outline-none"
        />
      </div>
      {open && results.length > 0 && (
        <ul
          id={`${id}-list`}
          role="listbox"
          className="absolute z-10 mt-1 max-h-72 w-full overflow-y-auto rounded-[var(--radius-control)] border border-slate-200 bg-white py-1 shadow-lg"
        >
          {results.map((p, i) => (
            <li
              key={`${p.type}:${p.key}`}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(p)}
              className={
                i === active
                  ? 'cursor-pointer bg-slate-50 px-3 py-2 text-sm'
                  : 'cursor-pointer px-3 py-2 text-sm'
              }
            >
              <PrincipalLabel principal={p} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
