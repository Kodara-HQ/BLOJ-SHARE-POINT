import { Building2, Clock, FolderClosed, RotateCcw, Search, Star, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { errorMessage } from '../../api/client';
import {
  formatDate,
  libraryApi,
  useFavourites,
  useLibraries,
  useLibraryMutation,
  useRecent,
  useRecycleBin,
  useSearch,
  type LibraryType,
  type RecycleItem,
} from '../../api/library';
import { useMe } from '../../auth/context';
import { FileIcon } from '../../components/library/FileIcon';
import { ItemCollection } from '../../components/library/ItemCollection';
import { useItemActions } from '../../components/library/ItemActions';
import { FormError } from '../../components/auth/PasswordErrors';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { Skeleton } from '../../components/ui/Skeleton';
import { FolderView, NoAccess, useViewMode, ViewToggle } from './FolderView';

function PageHeading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <h1 className="flex-1 text-2xl font-bold tracking-tight text-brand-700">{title}</h1>
      {children}
    </div>
  );
}

const ListSkeleton = () => (
  <div className="space-y-2">
    {Array.from({ length: 6 }, (_, i) => (
      <Skeleton key={i} className="h-10 w-full" />
    ))}
  </div>
);

export function FolderPage() {
  const { uuid } = useParams();
  return uuid ? <FolderView key={uuid} uuid={uuid} /> : <NoAccess />;
}

/** My Documents / Company Documents: the library's root folder. */
export function LibraryRootPage({
  type,
  title,
}: {
  type: Exclude<LibraryType, 'department'>;
  title: string;
}) {
  const libraries = useLibraries();
  if (libraries.isPending) return <ListSkeleton />;
  if (libraries.isError)
    return <ErrorState error={libraries.error} onRetry={() => void libraries.refetch()} />;
  const lib = libraries.data.find((l) => l.type === type);
  if (!lib) return <NoAccess />;
  return <FolderView key={lib.root.uuid} uuid={lib.root.uuid} heading={title} />;
}

export function DepartmentLibrariesPage() {
  const libraries = useLibraries();
  if (libraries.isPending) return <ListSkeleton />;
  if (libraries.isError)
    return <ErrorState error={libraries.error} onRetry={() => void libraries.refetch()} />;
  const departments = libraries.data.filter((l) => l.type === 'department');
  return (
    <>
      <PageHeading title="Department Workspaces" />
      {departments.length === 0 ? (
        <EmptyState icon={Building2} title="No department workspaces">
          You aren’t a member of a department yet. An administrator can add you to one.
        </EmptyState>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {departments.map((d) => (
            <li key={d.root.uuid}>
              <Link
                to={`/folders/${d.root.uuid}`}
                className="flex items-center gap-3 rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-4 shadow-card hover:border-brand-200 hover:shadow-card-hover"
              >
                <FolderClosed className="size-8 fill-amber-100 text-amber-500" aria-hidden />
                <div>
                  <p className="font-semibold text-slate-900">{d.name}</p>
                  <p className="text-sm text-slate-500">{d.root.department?.code}</p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function RecentPage() {
  const recent = useRecent();
  const [view, setView] = useViewMode();
  const actions = useItemActions();
  return (
    <>
      <PageHeading title="Recent Documents">
        <ViewToggle view={view} onChange={setView} />
      </PageHeading>
      {recent.isPending ? (
        <ListSkeleton />
      ) : recent.isError ? (
        <ErrorState error={recent.error} onRetry={() => void recent.refetch()} />
      ) : recent.data.length === 0 ? (
        <EmptyState icon={Clock} title="Nothing opened yet">
          Documents you open or download appear here.
        </EmptyState>
      ) : (
        <ItemCollection items={recent.data} view={view} onAction={actions.run} showLocation />
      )}
      {actions.element}
    </>
  );
}

export function FavouritesPage() {
  const favourites = useFavourites();
  const [view, setView] = useViewMode();
  const actions = useItemActions();
  const items = favourites.data ? [...favourites.data.folders, ...favourites.data.documents] : [];
  return (
    <>
      <PageHeading title="Favourites">
        <ViewToggle view={view} onChange={setView} />
      </PageHeading>
      {favourites.isPending ? (
        <ListSkeleton />
      ) : favourites.isError ? (
        <ErrorState error={favourites.error} onRetry={() => void favourites.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon={Star} title="No favourites yet">
          Use “Add to favourites” in a document’s or folder’s menu to keep it here.
        </EmptyState>
      ) : (
        <ItemCollection items={items} view={view} onAction={actions.run} showLocation />
      )}
      {actions.element}
    </>
  );
}

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const results = useSearch(params);
  const [view, setView] = useViewMode();
  const actions = useItemActions();
  const q = params.get('q') ?? '';
  const type = params.get('type') ?? '';
  const items = results.data ? [...results.data.folders, ...results.data.documents] : [];
  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHeading title={q ? `Results for “${q}”` : 'Search'}>
        <label className="sr-only" htmlFor="search-type">
          File type
        </label>
        <select
          id="search-type"
          value={type}
          onChange={(e) => setParam('type', e.target.value)}
          className="h-9 rounded-[var(--radius-control)] border border-slate-300 bg-white px-2 text-sm"
        >
          <option value="">All types</option>
          <option value="docx,doc,odt,rtf,txt">Documents</option>
          <option value="xlsx,xls,ods,csv">Spreadsheets</option>
          <option value="pptx,ppt,odp">Presentations</option>
          <option value="pdf">PDF</option>
          <option value="png,jpg,jpeg,gif">Images</option>
        </select>
        <ViewToggle view={view} onChange={setView} />
      </PageHeading>
      {!q && !type ? (
        <EmptyState icon={Search} title="Search the library">
          Type in the search box at the top. Results only include items you have access to.
        </EmptyState>
      ) : results.isPending ? (
        <ListSkeleton />
      ) : results.isError ? (
        <ErrorState error={results.error} onRetry={() => void results.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon={Search} title="No matches">
          Try fewer or different words, or another file type.
        </EmptyState>
      ) : (
        <>
          <p className="mb-2 text-sm text-slate-600" aria-live="polite">
            {results.data.total} document{results.data.total === 1 ? '' : 's'}
            {results.data.folders.length
              ? ` and ${results.data.folders.length} folder${results.data.folders.length === 1 ? '' : 's'}`
              : ''}
          </p>
          <ItemCollection items={items} view={view} onAction={actions.run} showLocation />
        </>
      )}
      {actions.element}
    </>
  );
}

function daysLeft(iso: string): string {
  const days = Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));
  return days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`;
}

export function RecycleBinPage() {
  const me = useMe();
  const bin = useRecycleBin();
  const isAdmin = me.roles.some((r) => r.code === 'super_admin' || r.code === 'company_admin');
  const [purging, setPurging] = useState<RecycleItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const restore = useLibraryMutation((i: RecycleItem) => libraryApi.restore(i.kind, i.item.uuid));
  const purge = useLibraryMutation((i: RecycleItem) => libraryApi.purge(i.kind, i.item.uuid));

  return (
    <>
      <PageHeading title="Recycle Bin" />
      {error && (
        <div className="mb-3">
          <Alert tone="error">{error}</Alert>
        </div>
      )}
      {bin.isPending ? (
        <ListSkeleton />
      ) : bin.isError ? (
        <ErrorState error={bin.error} onRetry={() => void bin.refetch()} />
      ) : bin.data.length === 0 ? (
        <EmptyState icon={Trash2} title="The Recycle Bin is empty">
          Deleted documents and folders stay here for a while so they can be restored.
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  Name
                </th>
                <th scope="col" className="hidden px-3 py-2 font-medium md:table-cell">
                  Original location
                </th>
                <th scope="col" className="hidden px-3 py-2 font-medium md:table-cell">
                  Deleted by
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Deleted
                </th>
                <th scope="col" className="px-3 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bin.data.map((entry) => (
                <tr key={entry.item.uuid}>
                  <td className="max-w-0 px-3 py-2">
                    <div className="flex items-center gap-2">
                      {entry.kind === 'folder' ? (
                        <FolderClosed className="size-5 shrink-0 fill-amber-100 text-amber-500" aria-hidden />
                      ) : (
                        <FileIcon filename={entry.item.name} size="sm" />
                      )}
                      <span className="truncate font-medium text-slate-900" title={entry.item.name}>
                        {entry.item.name}
                      </span>
                    </div>
                  </td>
                  <td className="hidden px-3 py-2 text-slate-600 md:table-cell">{entry.originalLocation}</td>
                  <td className="hidden px-3 py-2 text-slate-600 md:table-cell">{entry.deletedBy ?? '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                    {formatDate(entry.deletedAt)}
                    <span className="block text-xs text-slate-500">Purged {daysLeft(entry.purgeAfter)}</span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="secondary"
                        className="h-8"
                        disabled={restore.isPending}
                        onClick={() => {
                          setError(null);
                          restore.mutate(entry, { onError: (err) => setError(errorMessage(err)) });
                        }}
                      >
                        <RotateCcw className="size-4" aria-hidden /> Restore
                      </Button>
                      {isAdmin && (
                        <Button
                          variant="ghost"
                          className="h-8 text-red-700"
                          onClick={() => setPurging(entry)}
                          aria-label={`Delete ${entry.item.name} permanently`}
                        >
                          <Trash2 className="size-4" aria-hidden />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {purging && (
        <Dialog
          title={`Delete “${purging.item.name}” permanently?`}
          description="This removes it and all of its versions for good. It can’t be undone."
          onClose={() => setPurging(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setPurging(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={purge.isPending}
                onClick={() => purge.mutate(purging, { onSuccess: () => setPurging(null) })}
              >
                Delete permanently
              </Button>
            </>
          }
        >
          <FormError error={purge.error} />
        </Dialog>
      )}
    </>
  );
}
