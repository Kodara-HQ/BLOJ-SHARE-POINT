import clsx from 'clsx';
import { ArrowDown, ArrowUp, Folder, Lock, ShieldAlert, Star } from 'lucide-react';
import { useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { formatBytes, formatDate, type LibraryItem, type SortKey } from '../../api/library';
import { FileIcon } from './FileIcon';
import { ItemMenu, type ItemAction } from './ItemActions';

export type ViewMode = 'list' | 'grid';

interface Props {
  items: LibraryItem[];
  view: ViewMode;
  onAction: (action: ItemAction, item: LibraryItem) => void;
  sort?: { key: SortKey; order: 'asc' | 'desc'; onChange: (key: SortKey) => void };
  /** Extra column showing where each item lives (search, recent, favourites). */
  showLocation?: boolean;
  /** Called when files are dropped onto a folder row/card. */
  onDropFiles?: (folderUuid: string, files: FileList) => void;
  /** One more column in list view (e.g. who shared an item). */
  extraColumn?: { header: string; render: (item: LibraryItem) => ReactNode };
}

function ItemName({ item, onAction }: { item: LibraryItem; onAction: Props['onAction'] }) {
  const cls =
    'truncate font-medium text-slate-900 hover:text-brand-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';
  return item.kind === 'folder' ? (
    <Link to={`/folders/${item.uuid}`} className={cls} title={item.name}>
      {item.name}
    </Link>
  ) : (
    <button
      type="button"
      className={clsx(cls, 'text-left')}
      title={item.name}
      onClick={() => onAction('open', item)}
    >
      {item.name}
    </button>
  );
}

function Flags({ item }: { item: LibraryItem }) {
  return (
    <>
      {item.isFavourite && (
        <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-500" aria-label="Favourite" />
      )}
      {item.kind === 'folder' && item.isConfidential && (
        <ShieldAlert className="size-3.5 shrink-0 text-red-600" aria-label="Confidential" />
      )}
      {item.kind === 'document' && item.isLocked && (
        <Lock className="size-3.5 shrink-0 text-amber-700" aria-label="Locked" />
      )}
    </>
  );
}

function location(item: LibraryItem): string {
  if (item.department) return item.department.name;
  return item.library === 'company' ? 'Company' : 'Personal';
}

/** Folders and documents as a sortable table or a card grid (docs/06 "List view" / "Grid view"). */
export function ItemCollection({
  items,
  view,
  onAction,
  sort,
  showLocation,
  onDropFiles,
  extraColumn,
}: Props) {
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const dropProps = (item: LibraryItem) =>
    item.kind === 'folder' && onDropFiles && item.effectivePermissions.includes('document.upload')
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            e.stopPropagation();
            setDropTarget(item.uuid);
          },
          onDragLeave: () => setDropTarget(null),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            setDropTarget(null);
            if (e.dataTransfer.files.length) onDropFiles(item.uuid, e.dataTransfer.files);
          },
        }
      : {};

  const onContextMenu = (e: MouseEvent, item: LibraryItem) => {
    e.preventDefault();
    setMenuFor(item.uuid);
  };
  const onKeyDown = (e: KeyboardEvent, item: LibraryItem) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') onAction('open', item);
    else if (e.key === 'F2') onAction('rename', item);
    else if (e.key === 'Delete') onAction('delete', item);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const el = e.currentTarget as HTMLElement;
      const sibling = (
        e.key === 'ArrowDown' ? el.nextElementSibling : el.previousElementSibling
      ) as HTMLElement | null;
      sibling?.focus();
    }
  };

  const menu = (item: LibraryItem) => (
    <ItemMenu
      item={item}
      onAction={onAction}
      open={menuFor === item.uuid}
      onOpenChange={(open) => setMenuFor(open ? item.uuid : null)}
    />
  );

  if (view === 'grid') {
    return (
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {items.map((item) => (
          <li
            key={item.uuid}
            tabIndex={0}
            onKeyDown={(e) => onKeyDown(e, item)}
            onContextMenu={(e) => onContextMenu(e, item)}
            onDoubleClick={() => onAction('open', item)}
            {...dropProps(item)}
            className={clsx(
              'group relative flex flex-col gap-2 rounded-[var(--radius-card)] border bg-white p-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
              dropTarget === item.uuid
                ? 'border-brand-500 bg-brand-50'
                : 'border-slate-200 hover:border-brand-300',
            )}
          >
            <div className="flex items-start justify-between">
              {item.kind === 'folder' ? (
                <Folder className="size-12 fill-amber-100 text-amber-500" aria-hidden />
              ) : (
                <FileIcon filename={item.name} size="lg" />
              )}
              {menu(item)}
            </div>
            <div className="flex min-w-0 items-center gap-1">
              <ItemName item={item} onAction={onAction} />
              <Flags item={item} />
            </div>
            <p className="text-xs text-slate-500">
              {item.kind === 'document'
                ? `${formatBytes(item.sizeBytes)} · ${formatDate(item.lastModifiedAt)}`
                : formatDate(item.updatedAt)}
            </p>
          </li>
        ))}
      </ul>
    );
  }

  const header = (key: SortKey | null, label: string, className?: string) => {
    const active = sort && key && sort.key === key;
    return (
      <th
        scope="col"
        className={clsx('px-3 py-2 font-medium', className)}
        aria-sort={active ? (sort.order === 'asc' ? 'ascending' : 'descending') : undefined}
      >
        {sort && key ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 hover:text-slate-900"
            onClick={() => sort.onChange(key)}
          >
            {label}
            {active &&
              (sort.order === 'asc' ? (
                <ArrowUp className="size-3" aria-hidden />
              ) : (
                <ArrowDown className="size-3" aria-hidden />
              ))}
          </button>
        ) : (
          label
        )}
      </th>
    );
  };

  return (
    <div className="overflow-x-auto rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card">
      <table className="w-full text-left text-sm">
        <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-slate-500">
          <tr>
            {header('name', 'Name', 'w-full')}
            {header('owner', 'Owner', 'hidden md:table-cell')}
            {showLocation && header(null, 'Location', 'hidden md:table-cell')}
            {extraColumn && header(null, extraColumn.header, 'hidden sm:table-cell')}
            {header('size', 'Size', 'hidden md:table-cell')}
            {header('modifiedAt', 'Last modified', 'whitespace-nowrap')}
            <th scope="col" className="px-3 py-2">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {items.map((item) => (
            <tr
              key={item.uuid}
              tabIndex={0}
              onKeyDown={(e) => onKeyDown(e, item)}
              onContextMenu={(e) => onContextMenu(e, item)}
              onDoubleClick={() => onAction('open', item)}
              {...dropProps(item)}
              className={clsx(
                'focus:outline-none focus-visible:bg-brand-50',
                dropTarget === item.uuid ? 'bg-brand-50' : 'hover:bg-slate-50',
              )}
            >
              <td className="max-w-0 px-3 py-2">
                <div className="flex items-center gap-2">
                  {item.kind === 'folder' ? (
                    <Folder className="size-5 shrink-0 fill-amber-100 text-amber-500" aria-hidden />
                  ) : (
                    <FileIcon filename={item.name} size="sm" />
                  )}
                  <ItemName item={item} onAction={onAction} />
                  <Flags item={item} />
                </div>
              </td>
              <td className="hidden px-3 py-2 whitespace-nowrap text-slate-600 md:table-cell">
                {item.owner?.displayName ?? '—'}
              </td>
              {showLocation && (
                <td className="hidden px-3 py-2 whitespace-nowrap text-slate-600 md:table-cell">
                  {location(item)}
                </td>
              )}
              {extraColumn && (
                <td className="hidden px-3 py-2 text-slate-600 sm:table-cell">{extraColumn.render(item)}</td>
              )}
              <td className="hidden px-3 py-2 whitespace-nowrap text-slate-600 md:table-cell">
                {item.kind === 'document' ? formatBytes(item.sizeBytes) : '—'}
              </td>
              <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                {item.kind === 'document'
                  ? `${formatDate(item.lastModifiedAt)}${item.lastModifiedBy ? ` · ${item.lastModifiedBy.displayName}` : ''}`
                  : formatDate(item.updatedAt)}
              </td>
              <td className="px-2 py-1 text-right">{menu(item)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
