import { FileQuestion } from 'lucide-react';
import { Link } from 'react-router';
import { EmptyState } from '../components/ui/EmptyState';

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-6xl">
      <EmptyState
        icon={FileQuestion}
        title="Page not found"
        action={
          <Link to="/" className="text-sm font-medium text-brand-600 hover:underline">
            Back to dashboard
          </Link>
        }
      >
        The page you are looking for doesn’t exist, or you don’t have access to it.
      </EmptyState>
    </div>
  );
}
