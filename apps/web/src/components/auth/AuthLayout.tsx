import { CircleCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { APP_NAME } from '../../brand';
import { Logo } from '../layout/Logo';

const POINTS = ['Departmental access', 'Version history', 'Approvals built in'];

export function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="bg-dots flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="grid w-full max-w-5xl items-center gap-12 lg:grid-cols-[1.1fr_1fr]">
        <section className="hidden lg:block" aria-hidden>
          <h2 className="text-5xl leading-[1.08] font-bold tracking-tight text-brand-700">
            Every document, <span className="text-highlight">in its place.</span>
          </h2>
          <p className="mt-5 max-w-md text-lg text-slate-600">
            One secure home for your company’s files: each department sees its own, edits together and keeps
            every version.
          </p>
          <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-3 text-sm text-slate-700">
            {POINTS.map((p) => (
              <li key={p} className="flex items-center gap-2">
                <CircleCheck className="size-4 text-accent-500" />
                {p}
              </li>
            ))}
          </ul>
        </section>
        <div className="mx-auto w-full max-w-sm">
          <div className="mb-6 flex items-center justify-center gap-2.5 text-lg font-bold tracking-tight text-brand-700 lg:justify-start">
            <Logo />
            {APP_NAME}
          </div>
          <div className="rounded-[var(--radius-dialog)] border border-slate-200/70 bg-white p-7 shadow-card">
            <h1 className="text-xl font-bold tracking-tight text-brand-700">{title}</h1>
            {subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}
            <div className="mt-5">{children}</div>
          </div>
        </div>
      </div>
    </main>
  );
}
