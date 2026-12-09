import clsx from 'clsx';
import {
  ChevronRight,
  FolderPlus,
  KeyRound,
  LayoutGrid,
  List,
  Lock,
  Share2,
  ShieldAlert,
  Star,
  FilePlus2,
  Upload,
  UploadCloud,
} from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { DetailsPanel } from '../../components/library/DetailsPanel';
import { ApiError } from '../../api/client';
import {
  can,
  libraryApi,
  useChildren,
  useFolder,
  useLibraryMutation,
  type LibraryItem,
  type SortKey,
} from '../../api/library';
import { ItemCollection, type ViewMode } from '../../components/library/ItemCollection';
import { useEditorEnabled } from '../../api/editor';
import { NewDocumentDialog, NewFolderDialog, useItemActions } from '../../components/library/ItemActions';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { Skeleton } from '../../components/ui/Skeleton';
import { uploadQueue } from '../../stores/uploadQueue';

const VIEW_KEY = 'dmcs.library.view';

export function useViewMode(): [ViewMode, (v: ViewMode) => void] {
  const [view, setView] = useState<ViewMode>(() =>
    localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list',
  );
  return [
    view,
    (v) => {
      localStorage.setItem(VIEW_KEY, v);
      setView(v);
    },
  ];
}

export function ViewToggle({ view, onChange }: { view: ViewMode; onChange: (v: ViewMode) => void }) {
  return (
    <div
      className="inline-flex rounded-[var(--radius-control)] border border-slate-300 bg-white p-0.5"
      role="group"
      aria-label="View"
    >
      {(['list', 'grid'] as const).map((v) => {
        const Icon = v === 'list' ? List : LayoutGrid;
        return (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            aria-label={v === 'list' ? 'List view' : 'Grid view'}
            onClick={() => onChange(v)}
            className={clsx(
              'rounded p-1.5',
              view === v ? 'bg-slate-100 text-slate-900' : 'text-slate-500 hover:text-slate-800',
            )}
          >
            <Icon className="size-4" aria-hidden />
          </button>
        );
      })}
    </div>
  );
}

export function NoAccess() {
  return (
    <EmptyState
      icon={Lock}
      title="You don’t have access to this item"
      action={
        <Link className="text-sm text-brand-700 hover:underline" to="/">
          Go to the dashboard
        </Link>
      }
    >
      It may have been deleted or moved, or it was never shared with you.
    </EmptyState>
  );
}

/** One folder: breadcrumbs, toolbar, drag-and-drop upload and its contents (docs/06 "Library"). */
export function FolderView({ uuid, heading }: { uuid: string; heading?: ReactNode }) {
  const folder = useFolder(uuid);
  const [sort, setSort] = useState<{ key: SortKey; order: 'asc' | 'desc' }>({ key: 'name', order: 'asc' });
  const children = useChildren(uuid, sort.key, sort.order);
  const [view, setView] = useViewMode();
  const [newFolder, setNewFolder] = useState(false);
  const [newFile, setNewFile] = useState(false);
  const editor = useEditorEnabled();
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const actions = useItemActions();
  const favourite = useLibraryMutation((on: boolean) => libraryApi.favourite({ kind: 'folder', uuid }, on));
  // ?open=<document uuid>: deep links (notifications, emails) open that document's details.
  const [params, setParams] = useSearchParams();
  const openDoc = params.get('open');

  if (folder.isError) {
    if (folder.error instanceof ApiError && [403, 404].includes(folder.error.status)) return <NoAccess />;
    return <ErrorState error={folder.error} onRetry={() => void folder.refetch()} />;
  }
  const f = folder.data?.folder;
  const canUpload = f ? can(f, 'document.upload') : false;

  const upload = (target: string, files: FileList | File[]) => uploadQueue.add(target, Array.from(files));
  const items: LibraryItem[] = children.data ? [...children.data.folders, ...children.data.documents] : [];

  return (
    <section
      className="relative min-h-[60vh] space-y-4"
      aria-labelledby="folder-heading"
      onDragOver={(e) => {
        if (!canUpload || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!canUpload) return;
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) upload(uuid, e.dataTransfer.files);
      }}
    >
      {folder.data && folder.data.breadcrumb.length > 0 && (
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1 text-sm text-slate-600">
            {folder.data.breadcrumb.map((b) => (
              <li key={b.uuid} className="flex items-center gap-1">
                <Link to={`/folders/${b.uuid}`} className="hover:text-slate-900 hover:underline">
                  {b.name}
                </Link>
                <ChevronRight className="size-3.5 text-slate-400" aria-hidden />
              </li>
            ))}
          </ol>
        </nav>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {f ? (
            <h1 id="folder-heading" className="truncate text-2xl font-bold tracking-tight text-brand-700">
              {heading ?? f.name}
            </h1>
          ) : (
            <Skeleton className="h-7 w-48" />
          )}
          {f?.isConfidential && (
            <Badge tone="danger">
              <ShieldAlert className="mr-1 size-3" aria-hidden /> Confidential
            </Badge>
          )}
          {f && !f.isRoot && (
            <button
              type="button"
              onClick={() => favourite.mutate(!f.isFavourite)}
              aria-pressed={f.isFavourite}
              aria-label={f.isFavourite ? 'Remove folder from favourites' : 'Add folder to favourites'}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-amber-500"
            >
              <Star
                className={clsx('size-4', f.isFavourite && 'fill-amber-400 text-amber-500')}
                aria-hidden
              />
            </button>
          )}
        </div>
        {f && can(f, 'document.share') && (
          <Button variant="secondary" onClick={() => actions.run('share', f)}>
            <Share2 className="size-4" aria-hidden /> Share
          </Button>
        )}
        {f && can(f, 'document.manage_permissions') && (
          <Button variant="ghost" onClick={() => actions.run('access', f)} aria-label="Manage access">
            <KeyRound className="size-4" aria-hidden />
          </Button>
        )}
        {canUpload && (
          <>
            {editor && (
              <Button variant="secondary" onClick={() => setNewFile(true)}>
                <FilePlus2 className="size-4" aria-hidden /> New file
              </Button>
            )}
            <Button variant="secondary" onClick={() => setNewFolder(true)}>
              <FolderPlus className="size-4" aria-hidden /> New folder
            </Button>
            <Button onClick={() => fileInput.current?.click()}>
              <Upload className="size-4" aria-hidden /> Upload
            </Button>
            <input
              ref={fileInput}
              type="file"
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                if (e.target.files?.length) upload(uuid, e.target.files);
                e.target.value = '';
              }}
            />
          </>
        )}
        <ViewToggle view={view} onChange={setView} />
      </div>

      {children.isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : children.isError ? (
        <ErrorState error={children.error} onRetry={() => void children.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={UploadCloud}
          title="This folder is empty"
          action={
            canUpload && (
              <Button onClick={() => fileInput.current?.click()}>
                <Upload className="size-4" aria-hidden /> Upload
              </Button>
            )
          }
        >
          {canUpload ? 'Drag files here or upload them.' : 'Nothing has been added here yet.'}
        </EmptyState>
      ) : (
        <ItemCollection
          items={items}
          view={view}
          onAction={actions.run}
          onDropFiles={(target, files) => upload(target, files)}
          sort={{
            key: sort.key,
            order: sort.order,
            onChange: (key) =>
              setSort((s) => ({ key, order: s.key === key && s.order === 'asc' ? 'desc' : 'asc' })),
          }}
        />
      )}
      {children.data && children.data.totalDocuments > children.data.documents.length && (
        <p className="text-sm text-slate-500">
          Showing the first {children.data.documents.length} of {children.data.totalDocuments} documents. Use
          search to find others.
        </p>
      )}

      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[var(--radius-card)] border-2 border-dashed border-brand-500 bg-brand-50/80">
          <p className="flex items-center gap-2 text-base font-medium text-brand-800">
            <UploadCloud className="size-6" aria-hidden /> Drop files to upload to {f?.name}
          </p>
        </div>
      )}
      {newFolder && <NewFolderDialog parentUuid={uuid} onClose={() => setNewFolder(false)} />}
      {newFile && <NewDocumentDialog folderUuid={uuid} type="docx" onClose={() => setNewFile(false)} />}
      {actions.element}
      {openDoc && (
        <DetailsPanel
          uuid={openDoc}
          onClose={() =>
            setParams(
              (prev) => {
                prev.delete('open');
                return prev;
              },
              { replace: true },
            )
          }
        />
      )}
    </section>
  );
}
