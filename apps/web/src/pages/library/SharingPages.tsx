import { Share2, Users } from 'lucide-react';
import { formatDate, type LibraryItem } from '../../api/library';
import { useSharedByMe, useSharedWithMe, type Share, type ShareInfo } from '../../api/sharing';
import { ItemCollection } from '../../components/library/ItemCollection';
import { useItemActions } from '../../components/library/ItemActions';
import { Badge } from '../../components/ui/Badge';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { Skeleton } from '../../components/ui/Skeleton';
import { useViewMode, ViewToggle } from './FolderView';

function Heading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <h1 className="flex-1 text-2xl font-bold tracking-tight text-brand-700">{title}</h1>
      {children}
    </div>
  );
}

const Loading = () => (
  <div className="space-y-2">
    {Array.from({ length: 5 }, (_, i) => (
      <Skeleton key={i} className="h-10 w-full" />
    ))}
  </div>
);

function SharedFrom({ share }: { share: ShareInfo }) {
  return (
    <span className="block">
      <span className="block text-slate-700">{share.sharedBy?.displayName ?? 'Someone'}</span>
      <span className="block text-xs text-slate-500">
        {share.canEdit ? 'Can edit' : 'Can view'} · {formatDate(share.sharedAt)}
        {share.expiresAt ? ` · until ${formatDate(share.expiresAt)}` : ''}
      </span>
    </span>
  );
}

export function SharedWithMePage() {
  const shared = useSharedWithMe();
  const [view, setView] = useViewMode();
  const actions = useItemActions();
  const items: (LibraryItem & { share: ShareInfo })[] = shared.data
    ? [...shared.data.folders, ...shared.data.documents]
    : [];
  const info = new Map(items.map((i) => [i.uuid, i.share]));
  return (
    <>
      <Heading title="Shared with me">
        <ViewToggle view={view} onChange={setView} />
      </Heading>
      {shared.isPending ? (
        <Loading />
      ) : shared.isError ? (
        <ErrorState error={shared.error} onRetry={() => void shared.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon={Users} title="Nothing has been shared with you yet">
          When someone shares a document or folder with you, your department or one of your groups, it shows
          up here.
        </EmptyState>
      ) : (
        <ItemCollection
          items={items}
          view={view}
          onAction={actions.run}
          showLocation
          extraColumn={{ header: 'Shared by', render: (item) => <SharedFrom share={info.get(item.uuid)!} /> }}
        />
      )}
      {actions.element}
    </>
  );
}

function Recipients({ shares }: { shares: Share[] }) {
  const shown = shares.slice(0, 3);
  const expired = shares.filter((s) => s.status === 'expired').length;
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span className="text-slate-700">
        {shown.map((s) => s.recipient.name).join(', ')}
        {shares.length > shown.length ? ` +${shares.length - shown.length}` : ''}
      </span>
      {expired > 0 && <Badge tone="warning">{expired} expired</Badge>}
    </span>
  );
}

export function SharedByMePage() {
  const shared = useSharedByMe();
  const [view, setView] = useViewMode();
  const actions = useItemActions();
  const rows = shared.data ?? [];
  const byItem = new Map(rows.map((r) => [r.item.uuid, r.shares]));
  return (
    <>
      <Heading title="Shared by me">
        <ViewToggle view={view} onChange={setView} />
      </Heading>
      {shared.isPending ? (
        <Loading />
      ) : shared.isError ? (
        <ErrorState error={shared.error} onRetry={() => void shared.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState icon={Share2} title="You haven’t shared anything yet">
          Use “Share…” in a document’s or folder’s menu to give others access.
        </EmptyState>
      ) : (
        <ItemCollection
          items={rows.map((r) => r.item)}
          view={view}
          onAction={actions.run}
          showLocation
          extraColumn={{
            header: 'Shared with',
            render: (item) => <Recipients shares={byItem.get(item.uuid)!} />,
          }}
        />
      )}
      {actions.element}
    </>
  );
}
