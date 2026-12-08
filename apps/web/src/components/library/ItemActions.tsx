import clsx from 'clsx';
import {
  ChevronRight,
  Copy,
  Download,
  Eye,
  FolderInput,
  FolderOpen,
  Info,
  MoreHorizontal,
  KeyRound,
  Pencil,
  Share2,
  Star,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { errorMessage } from '../../api/client';
import {
  can,
  downloadDocument,
  fileLink,
  libraryApi,
  PREVIEWABLE,
  useChildren,
  useLibraries,
  useLibraryMutation,
  type DocumentItem,
  type LibraryItem,
} from '../../api/library';
import { FormError } from '../auth/PasswordErrors';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Skeleton } from '../ui/Skeleton';
import { ManageAccessDialog } from '../sharing/ManageAccessDialog';
import { ShareDialog } from '../sharing/ShareDialog';
import { DetailsPanel } from './DetailsPanel';

export type ItemAction =
  | 'open'
  | 'preview'
  | 'download'
  | 'share'
  | 'access'
  | 'rename'
  | 'move'
  | 'copy'
  | 'favourite'
  | 'details'
  | 'delete';

interface MenuEntry {
  action: ItemAction;
  label: string;
  icon: LucideIcon;
  danger?: boolean;
}

export function availableActions(item: LibraryItem): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (item.kind === 'folder') entries.push({ action: 'open', label: 'Open', icon: FolderOpen });
  if (item.kind === 'document' && PREVIEWABLE.includes(item.fileKind)) {
    entries.push({ action: 'preview', label: 'Preview', icon: Eye });
  }
  if (item.kind === 'document' && can(item, 'document.download')) {
    entries.push({ action: 'download', label: 'Download', icon: Download });
  }
  if (can(item, 'document.share')) entries.push({ action: 'share', label: 'Share…', icon: Share2 });
  if (can(item, 'document.manage_permissions'))
    entries.push({ action: 'access', label: 'Manage access', icon: KeyRound });
  const root = item.kind === 'folder' && item.isRoot;
  if (!root && can(item, 'document.rename'))
    entries.push({ action: 'rename', label: 'Rename', icon: Pencil });
  if (!root && can(item, 'document.move')) {
    entries.push({ action: 'move', label: 'Move to…', icon: FolderInput });
    entries.push({ action: 'copy', label: 'Copy to…', icon: Copy });
  }
  entries.push({
    action: 'favourite',
    label: item.isFavourite ? 'Remove from favourites' : 'Add to favourites',
    icon: Star,
  });
  if (item.kind === 'document') entries.push({ action: 'details', label: 'Details & versions', icon: Info });
  if (!root && can(item, 'document.delete'))
    entries.push({ action: 'delete', label: 'Delete', icon: Trash2, danger: true });
  return entries;
}

/** The ⋯ menu for a row or card. Also used as the right-click menu. */
export function ItemMenu({
  item,
  onAction,
  open,
  onOpenChange,
}: {
  item: LibraryItem;
  onAction: (action: ItemAction, item: LibraryItem) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const entries = availableActions(item);

  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onOpenChange(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onOpenChange]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        aria-label={`Actions for ${item.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          onOpenChange(!open);
        }}
      >
        <MoreHorizontal className="size-4" aria-hidden />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1 w-56 rounded-[var(--radius-control)] border border-slate-200 bg-white py-1 shadow-lg"
        >
          {entries.map((e) => (
            <button
              key={e.action}
              type="button"
              role="menuitem"
              className={clsx(
                'flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm focus:outline-none',
                e.danger
                  ? 'text-red-700 hover:bg-red-50 focus:bg-red-50'
                  : 'text-slate-700 hover:bg-slate-50 focus:bg-slate-100',
              )}
              onClick={(ev) => {
                ev.stopPropagation();
                onOpenChange(false);
                onAction(e.action, item);
              }}
            >
              <e.icon className="size-4" aria-hidden />
              {e.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

function RenameDialog({ item, onClose }: { item: LibraryItem; onClose: () => void }) {
  const [name, setName] = useState(item.name);
  const rename = useLibraryMutation((n: string): Promise<LibraryItem> =>
    item.kind === 'folder'
      ? libraryApi.updateFolder(item.uuid, { name: n })
      : libraryApi.updateDocument(item.uuid, { name: n }),
  );
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    rename.mutate(name.trim(), { onSuccess: onClose });
  };
  return (
    <Dialog title={`Rename ${item.kind}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError error={rename.error} />
        <Field
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onFocus={(e) => {
            // Select the name without the extension, like a desktop file manager.
            const dot = item.kind === 'document' ? e.target.value.lastIndexOf('.') : -1;
            e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length);
          }}
          maxLength={255}
          required
        />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={rename.isPending || !name.trim() || name.trim() === item.name}>
            Rename
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function NewFolderDialog({ parentUuid, onClose }: { parentUuid: string; onClose: () => void }) {
  const [name, setName] = useState('');
  const create = useLibraryMutation((n: string) => libraryApi.createFolder(parentUuid, n));
  return (
    <Dialog title="New folder" onClose={onClose}>
      <form
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(name.trim(), { onSuccess: onClose });
        }}
      >
        <FormError error={create.error} />
        <Field
          label="Folder name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={255}
          required
        />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={create.isPending || !name.trim()}>
            Create folder
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteDialog({ item, onClose }: { item: LibraryItem; onClose: () => void }) {
  const remove = useLibraryMutation(() => libraryApi.remove(item));
  return (
    <Dialog
      title={`Delete “${item.name}”?`}
      description={
        item.kind === 'folder'
          ? 'The folder and everything in it move to the Recycle Bin, where they can be restored.'
          : 'The document moves to the Recycle Bin, where it can be restored.'
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={remove.isPending}
            onClick={() => remove.mutate(undefined, { onSuccess: onClose })}
          >
            Delete
          </Button>
        </>
      }
    >
      <FormError error={remove.error} />
    </Dialog>
  );
}

/** Browses libraries and folders to pick a destination the user can upload into. */
function FolderPicker({
  value,
  onChange,
  exclude,
}: {
  value: { uuid: string; name: string } | null;
  onChange: (f: { uuid: string; name: string; canUpload: boolean }) => void;
  exclude?: string;
}) {
  const libraries = useLibraries();
  const [trail, setTrail] = useState<{ uuid: string; name: string }[]>([]);
  const current = trail[trail.length - 1];
  const children = useChildren(current?.uuid, 'name', 'asc');

  if (!current) {
    if (libraries.isPending) return <Skeleton className="h-40 w-full" />;
    return (
      <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-[var(--radius-control)] border border-slate-200">
        {(libraries.data ?? []).map((lib) => (
          <li key={lib.root.uuid}>
            <button
              type="button"
              className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-slate-50"
              onClick={() => {
                setTrail([{ uuid: lib.root.uuid, name: lib.name }]);
                onChange({
                  uuid: lib.root.uuid,
                  name: lib.name,
                  canUpload: can(lib.root, 'document.upload'),
                });
              }}
            >
              {lib.name}
              <ChevronRight className="size-4 text-slate-400" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="space-y-2">
      <nav aria-label="Destination path" className="flex flex-wrap items-center gap-1 text-sm">
        <button type="button" className="text-brand-700 hover:underline" onClick={() => setTrail([])}>
          Libraries
        </button>
        {trail.map((t, i) => (
          <span key={t.uuid} className="flex items-center gap-1">
            <ChevronRight className="size-3 text-slate-400" aria-hidden />
            <button
              type="button"
              className={clsx(
                i === trail.length - 1 ? 'font-medium text-slate-900' : 'text-brand-700 hover:underline',
              )}
              onClick={() => setTrail(trail.slice(0, i + 1))}
            >
              {t.name}
            </button>
          </span>
        ))}
      </nav>
      {children.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-[var(--radius-control)] border border-slate-200">
          {(children.data?.folders ?? [])
            .filter((f) => f.uuid !== exclude)
            .map((f) => (
              <li key={f.uuid}>
                <button
                  type="button"
                  className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-slate-50"
                  onClick={() => {
                    setTrail([...trail, { uuid: f.uuid, name: f.name }]);
                    onChange({ uuid: f.uuid, name: f.name, canUpload: can(f, 'document.upload') });
                  }}
                >
                  {f.name}
                  <ChevronRight className="size-4 text-slate-400" aria-hidden />
                </button>
              </li>
            ))}
          {children.data?.folders.length === 0 && (
            <li className="px-3 py-2 text-sm text-slate-500">No subfolders</li>
          )}
        </ul>
      )}
      {value && (
        <p className="text-sm text-slate-600">
          Destination: <strong>{value.name}</strong>
        </p>
      )}
    </div>
  );
}

function MoveCopyDialog({
  item,
  mode,
  onClose,
}: {
  item: LibraryItem;
  mode: 'move' | 'copy';
  onClose: () => void;
}) {
  const [target, setTarget] = useState<{ uuid: string; name: string; canUpload: boolean } | null>(null);
  const run = useLibraryMutation((uuid: string) =>
    mode === 'move' ? libraryApi.move(item, uuid) : libraryApi.copy(item, uuid),
  );
  const verb = mode === 'move' ? 'Move' : 'Copy';
  return (
    <Dialog
      title={`${verb} “${item.name}”`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!target?.canUpload || run.isPending}
            onClick={() => target && run.mutate(target.uuid, { onSuccess: onClose })}
          >
            {verb} here
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <FormError error={run.error} />
        <FolderPicker
          value={target}
          onChange={setTarget}
          exclude={item.kind === 'folder' ? item.uuid : undefined}
        />
        {target && !target.canUpload && <Alert tone="warning">You can’t add items to this folder.</Alert>}
      </div>
    </Dialog>
  );
}

export function PreviewDialog({ item, onClose }: { item: DocumentItem; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fileLink(item.uuid, { inline: true }).then(
      (u) => live && setUrl(u),
      (err: unknown) => live && setError(errorMessage(err)),
    );
    return () => {
      live = false;
    };
  }, [item.uuid]);
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-slate-900/80"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview of ${item.name}`}
    >
      <div className="flex items-center gap-3 bg-slate-900 px-4 py-2 text-white">
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{item.name}</p>
        {can(item, 'document.download') && (
          <Button variant="secondary" onClick={() => void downloadDocument(item.uuid)}>
            <Download className="size-4" aria-hidden /> Download
          </Button>
        )}
        <Button variant="secondary" onClick={onClose} autoFocus>
          Close
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-4" onClick={onClose}>
        {error && <Alert tone="error">{error}</Alert>}
        {!url && !error && <Skeleton className="h-full w-full max-w-4xl" />}
        {url && item.fileKind === 'image' && (
          <img
            src={url}
            alt={item.name}
            className="max-h-full max-w-full object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        )}
        {url && item.fileKind !== 'image' && (
          <iframe
            src={url}
            title={item.name}
            className="h-full w-full max-w-5xl rounded bg-white"
            onClick={(e) => e.stopPropagation()}
          />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Hook tying it together
// ---------------------------------------------------------------------------

/** Handles a chosen action: navigation and downloads run immediately, others open a dialog. */
export function useItemActions() {
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<{ action: ItemAction; item: LibraryItem } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const favourite = useLibraryMutation((item: LibraryItem) => libraryApi.favourite(item, !item.isFavourite));

  const run = (action: ItemAction, item: LibraryItem) => {
    setError(null);
    switch (action) {
      case 'open':
        if (item.kind === 'folder') navigate(`/folders/${item.uuid}`);
        else if (PREVIEWABLE.includes(item.fileKind)) setDialog({ action: 'preview', item });
        else setDialog({ action: 'details', item });
        return;
      case 'download':
        downloadDocument(item.uuid).catch((err: unknown) => setError(errorMessage(err)));
        return;
      case 'favourite':
        favourite.mutate(item, { onError: (err) => setError(errorMessage(err)) });
        return;
      default:
        setDialog({ action, item });
    }
  };

  const close = () => setDialog(null);
  const element = (
    <>
      {error && (
        <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2">
          <Alert tone="error">{error}</Alert>
        </div>
      )}
      {dialog?.action === 'share' && <ShareDialog item={dialog.item} onClose={close} />}
      {dialog?.action === 'access' && <ManageAccessDialog item={dialog.item} onClose={close} />}
      {dialog?.action === 'rename' && <RenameDialog item={dialog.item} onClose={close} />}
      {dialog?.action === 'delete' && <DeleteDialog item={dialog.item} onClose={close} />}
      {(dialog?.action === 'move' || dialog?.action === 'copy') && (
        <MoveCopyDialog item={dialog.item} mode={dialog.action} onClose={close} />
      )}
      {dialog?.action === 'preview' && dialog.item.kind === 'document' && (
        <PreviewDialog item={dialog.item} onClose={close} />
      )}
      {dialog?.action === 'details' && dialog.item.kind === 'document' && (
        <DetailsPanel uuid={dialog.item.uuid} onClose={close} />
      )}
    </>
  );
  return { run, element };
}
