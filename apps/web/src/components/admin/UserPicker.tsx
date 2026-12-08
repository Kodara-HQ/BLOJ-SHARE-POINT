import { Search } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { searchUsers, type UserSummary } from '../../api/admin';

/** Type-ahead search over the user directory. */
export function UserPicker({
  label,
  onSelect,
  exclude = [],
}: {
  label: string;
  onSelect: (user: UserSummary) => void;
  exclude?: readonly string[];
}) {
  const id = useId();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<UserSummary[]>([]);
  const [open, setOpen] = useState(false);
  // A stable key so a new array from the parent doesn't re-run the search on every render.
  const excludeKey = exclude.join(',');

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      searchUsers(term, ctrl.signal).then(
        (r) => setResults(r.data.filter((u) => !excludeKey.split(',').includes(u.uuid))),
        () => setResults([]),
      );
    }, 200);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q, excludeKey]);

  const shown = q.trim().length >= 2 ? results : [];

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
          aria-expanded={open && shown.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          autoComplete="off"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          placeholder="Search by name or email"
          className="h-10 w-full rounded-[var(--radius-control)] border border-slate-300 bg-white pr-3 pl-9 text-sm focus:border-brand-500 focus:outline-none"
        />
      </div>
      {open && shown.length > 0 && (
        <ul
          id={`${id}-list`}
          role="listbox"
          className="absolute z-10 mt-1 max-h-64 w-full overflow-y-auto rounded-[var(--radius-control)] border border-slate-200 bg-white py-1 shadow-lg"
        >
          {shown.map((u) => (
            <li
              key={u.uuid}
              role="option"
              aria-selected={false}
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onSelect(u);
                setQ('');
                setResults([]);
                setOpen(false);
              }}
              className="cursor-pointer px-3 py-2 text-sm hover:bg-slate-50"
            >
              <span className="font-medium text-slate-900">{u.displayName}</span>
              <span className="ml-2 text-slate-500">{u.email}</span>
              {u.department && <span className="ml-2 text-xs text-slate-400">{u.department.code}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
