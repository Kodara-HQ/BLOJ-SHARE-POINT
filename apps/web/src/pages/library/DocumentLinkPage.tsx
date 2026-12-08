import { FileQuestion } from 'lucide-react';
import { Link, Navigate, useParams } from 'react-router';
import { useDocument } from '../../api/library';
import { EmptyState } from '../../components/ui/EmptyState';
import { Skeleton } from '../../components/ui/Skeleton';

/** `/documents/:uuid` (links in notifications and emails): opens the document in its folder. */
export function DocumentLinkPage() {
  const { uuid } = useParams();
  const doc = useDocument(uuid);
  if (doc.isPending) return <Skeleton className="h-40 w-full" />;
  if (doc.isError)
    return (
      <EmptyState
        icon={FileQuestion}
        title="This document isn’t available"
        action={
          <Link className="text-sm text-brand-700 hover:underline" to="/notifications">
            Back to notifications
          </Link>
        }
      >
        It may have been deleted, or your access to it changed.
      </EmptyState>
    );
  return <Navigate replace to={`/folders/${doc.data.folderUuid}?open=${doc.data.uuid}`} />;
}
