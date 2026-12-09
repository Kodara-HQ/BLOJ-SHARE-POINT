import type { NavItem } from '../components/layout/navigation';
import { EmptyState } from '../components/ui/EmptyState';

/** Page frame for sections whose feature module lands in a later roadmap phase. */
export function SectionPage({ item }: { item: NavItem }) {
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-brand-700">{item.label}</h1>
        <p className="text-sm text-slate-600">{item.description}</p>
      </header>
      <EmptyState icon={item.icon} title="Not available yet">
        This section is delivered in roadmap phase {item.phase}.
      </EmptyState>
    </div>
  );
}
