import clsx from 'clsx';
import { useId, type SelectHTMLAttributes } from 'react';

interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  hideLabel?: boolean;
  options: readonly { value: string; label: string }[];
}

export function SelectField({ label, hideLabel, options, className, id, ...select }: SelectFieldProps) {
  const autoId = useId();
  const selectId = id ?? autoId;
  return (
    <div className={clsx('space-y-1', className)}>
      <label
        htmlFor={selectId}
        className={hideLabel ? 'sr-only' : 'block text-sm font-medium text-slate-700'}
      >
        {label}
      </label>
      <select
        id={selectId}
        className="h-10 w-full rounded-[var(--radius-control)] border border-slate-300 bg-white px-3 text-sm focus:border-brand-500 focus:outline-none disabled:bg-slate-50"
        {...select}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
