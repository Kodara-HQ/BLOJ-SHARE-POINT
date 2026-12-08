import { Bell, CircleHelp, Menu, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { AccountMenu } from './AccountMenu';

interface HeaderProps {
  onOpenSidebar: () => void;
}

export function Header({ onOpenSidebar }: HeaderProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const urlQuery = location.pathname === '/search' ? (params.get('q') ?? '') : '';
  const [query, setQuery] = useState(urlQuery);
  const [shownFor, setShownFor] = useState(urlQuery);
  // Keep the box in step when the URL changes (back/forward, leaving the search page).
  if (shownFor !== urlQuery) {
    setShownFor(urlQuery);
    setQuery(urlQuery);
  }

  // Ctrl/⌘+K focuses global search (docs/06 §2).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-slate-200 bg-white px-4">
      <button
        type="button"
        onClick={onOpenSidebar}
        className="rounded-[var(--radius-control)] p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
        aria-label="Open navigation"
        aria-controls="app-sidebar"
      >
        <Menu className="size-5" aria-hidden />
      </button>

      <form
        role="search"
        className="relative max-w-xl flex-1"
        onSubmit={(e) => {
          e.preventDefault();
          const q = query.trim();
          if (!q) return;
          const next = new URLSearchParams(location.pathname === '/search' ? params : undefined);
          next.set('q', q);
          navigate(`/search?${next.toString()}`);
        }}
      >
        <label htmlFor="global-search" className="sr-only">
          Search documents, people and folders
        </label>
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400"
          aria-hidden
        />
        <input
          ref={searchRef}
          id="global-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search documents and folders…"
          className="h-9 w-full rounded-[var(--radius-control)] border border-slate-200 bg-slate-50 pr-14 pl-9 text-sm placeholder:text-slate-400 focus:border-brand-500 focus:bg-white focus:outline-none"
        />
        <kbd className="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 rounded border border-slate-200 bg-white px-1.5 text-xs text-slate-500 sm:block">
          Ctrl K
        </kbd>
      </form>

      <div className="ml-auto flex items-center gap-1">
        <button
          type="button"
          className="rounded-[var(--radius-control)] p-2 text-slate-600 hover:bg-slate-100"
          aria-label="Help"
        >
          <CircleHelp className="size-5" aria-hidden />
        </button>
        <button
          type="button"
          className="rounded-[var(--radius-control)] p-2 text-slate-600 hover:bg-slate-100"
          aria-label="Notifications"
        >
          <Bell className="size-5" aria-hidden />
        </button>
        <AccountMenu />
      </div>
    </header>
  );
}
