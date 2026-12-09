import clsx from 'clsx';
import { FileStack } from 'lucide-react';

/** App mark: a teal tile with an orange accent dot. */
export function Logo({ className, inverted }: { className?: string; inverted?: boolean }) {
  return (
    <span
      className={clsx(
        'relative inline-flex size-8 shrink-0 items-center justify-center rounded-[10px]',
        inverted ? 'bg-white/10 text-white' : 'bg-brand-600 text-white',
        className,
      )}
      aria-hidden
    >
      <FileStack className="size-[18px]" />
      <span
        className={clsx(
          'absolute -top-1 -right-1 size-2.5 rounded-full bg-accent-500 ring-2',
          inverted ? 'ring-brand-700' : 'ring-white',
        )}
      />
    </span>
  );
}
