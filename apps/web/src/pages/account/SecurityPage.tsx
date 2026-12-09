import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, LogOut, Monitor, ShieldCheck, ShieldOff } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { apiDelete, apiGet, apiPost } from '../../api/client';
import { useAuth, useMe } from '../../auth/context';
import { endSession } from '../../auth/session';
import { ChangePasswordForm } from '../../components/account/ChangePasswordForm';
import { MfaEnrolment } from '../../components/account/MfaEnrolment';
import { RecoveryCodes } from '../../components/account/RecoveryCodes';
import { FormError } from '../../components/auth/PasswordErrors';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/ErrorState';
import { Field } from '../../components/ui/Field';
import { Skeleton } from '../../components/ui/Skeleton';
import { describeUserAgent } from '../../lib/userAgent';

interface SessionSummary {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  signedInAt: string;
  lastActiveAt: string;
  expiresAt: string;
  current: boolean;
}

interface LoginEvent {
  success: boolean;
  failureReason: string | null;
  mfaUsed: boolean;
  ipAddress: string | null;
  userAgent: string | null;
  at: string;
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const fmt = (iso: string) => dateTime.format(new Date(iso));

const FAILURE_LABELS: Record<string, string> = {
  bad_password: 'Wrong password',
  unknown_user: 'Unknown account',
  locked: 'Account locked',
  deactivated: 'Account disabled',
  mfa_failed: 'Wrong verification code',
};

function Card({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 shadow-card">
      <h2 className="mb-4 flex items-center gap-2 text-base font-semibold text-slate-900">
        {icon}
        {title}
      </h2>
      {children}
    </section>
  );
}

function PasswordSection() {
  const [done, setDone] = useState(false);
  return (
    <Card title="Password" icon={<KeyRound className="size-4 text-slate-500" aria-hidden />}>
      {done && (
        <div className="mb-4">
          <Alert tone="success">Password changed. Your other devices have been signed out.</Alert>
        </div>
      )}
      <ChangePasswordForm
        onDone={() => {
          setDone(true);
        }}
      />
    </Card>
  );
}

function MfaSection() {
  const queryClient = useQueryClient();
  const { reload } = useAuth();
  const status = useQuery({
    queryKey: ['auth', 'mfa'],
    queryFn: ({ signal }) =>
      apiGet<{ enabled: boolean; recoveryCodesRemaining: number }>('/auth/mfa', { signal }),
  });
  const [mode, setMode] = useState<'idle' | 'enrol' | 'disable' | 'regenerate'>('idle');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setMode('idle');
    setPassword('');
    setCode('');
    setError(null);
  };
  const refreshStatus = async () => {
    await queryClient.invalidateQueries({ queryKey: ['auth', 'mfa'] });
    await reload();
  };

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'disable') {
        await apiDelete('/auth/mfa', { password, code: code.replace(/\s/g, '') });
        reset();
        await refreshStatus();
      } else {
        const res = await apiPost<{ recoveryCodes: string[] }>('/auth/mfa/recovery-codes', { password });
        reset();
        setNewCodes(res.recoveryCodes);
        await queryClient.invalidateQueries({ queryKey: ['auth', 'mfa'] });
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const icon = <ShieldCheck className="size-4 text-slate-500" aria-hidden />;
  if (status.isPending)
    return (
      <Card title="Two-step verification" icon={icon}>
        <Skeleton className="h-16 w-full" />
      </Card>
    );
  if (status.isError)
    return (
      <Card title="Two-step verification" icon={icon}>
        <ErrorState error={status.error} onRetry={() => void status.refetch()} />
      </Card>
    );

  const { enabled, recoveryCodesRemaining } = status.data;
  return (
    <Card title="Two-step verification" icon={icon}>
      {newCodes ? (
        <div className="space-y-4">
          <RecoveryCodes codes={newCodes} />
          <Button onClick={() => setNewCodes(null)}>Done</Button>
        </div>
      ) : mode === 'enrol' ? (
        <MfaEnrolment
          onFinished={async () => {
            reset();
            await refreshStatus();
          }}
        />
      ) : mode === 'disable' || mode === 'regenerate' ? (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <p className="text-sm text-slate-700">
            {mode === 'disable'
              ? 'Confirm your password and a current code to turn off two-step verification.'
              : 'Generating new codes invalidates all your existing recovery codes.'}
          </p>
          <FormError error={error} />
          <Field
            label="Password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          {mode === 'disable' && (
            <Field
              label="Verification code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={7}
              required
            />
          )}
          <div className="flex gap-2">
            <Button
              type="submit"
              variant={mode === 'disable' ? 'danger' : 'primary'}
              disabled={busy || !password || (mode === 'disable' && code.replace(/\s/g, '').length !== 6)}
            >
              {mode === 'disable' ? 'Turn off' : 'Generate new codes'}
            </Button>
            <Button variant="secondary" onClick={reset}>
              Cancel
            </Button>
          </div>
        </form>
      ) : enabled ? (
        <div className="space-y-4">
          <p className="flex items-center gap-2 text-sm text-emerald-700">
            <ShieldCheck className="size-4" aria-hidden /> On. You’ll be asked for a code at each sign-in.
          </p>
          <p className="text-sm text-slate-600">
            {recoveryCodesRemaining} recovery code{recoveryCodesRemaining === 1 ? '' : 's'} left.
          </p>
          {recoveryCodesRemaining <= 3 && (
            <Alert tone="info">You’re running low on recovery codes. Generate a new set.</Alert>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setMode('regenerate')}>
              New recovery codes
            </Button>
            <Button variant="ghost" onClick={() => setMode('disable')}>
              Turn off
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="flex items-center gap-2 text-sm text-amber-700">
            <ShieldOff className="size-4" aria-hidden /> Off. Add a code from your phone to protect your
            account.
          </p>
          <Button onClick={() => setMode('enrol')}>Set up two-step verification</Button>
        </div>
      )}
    </Card>
  );
}

function SessionsSection() {
  const queryClient = useQueryClient();
  const sessions = useQuery({
    queryKey: ['auth', 'sessions'],
    queryFn: ({ signal }) => apiGet<{ data: SessionSummary[] }>('/auth/sessions', { signal }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => apiDelete(`/auth/sessions/${encodeURIComponent(id)}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['auth', 'sessions'] }),
  });
  const signOutAll = useMutation({
    mutationFn: () => apiPost('/auth/logout-all'),
    onSuccess: () => endSession(),
  });

  return (
    <Card title="Where you’re signed in" icon={<Monitor className="size-4 text-slate-500" aria-hidden />}>
      {sessions.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : sessions.isError ? (
        <ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} />
      ) : (
        <ul className="divide-y divide-slate-100">
          {sessions.data.data.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-3 py-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium text-slate-900">
                  {describeUserAgent(s.userAgent)}
                  {s.current && (
                    <span className="ml-2 rounded bg-brand-50 px-1.5 py-0.5 text-xs text-brand-700">
                      This device
                    </span>
                  )}
                </p>
                <p className="text-slate-500">
                  {s.ipAddress ?? 'Unknown address'} · signed in {fmt(s.signedInAt)} · active{' '}
                  {fmt(s.lastActiveAt)}
                </p>
              </div>
              {!s.current && (
                <Button variant="secondary" disabled={revoke.isPending} onClick={() => revoke.mutate(s.id)}>
                  Sign out
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {revoke.isError && <FormError error={revoke.error} />}
      <div className="mt-4 border-t border-slate-100 pt-4">
        <Button variant="secondary" disabled={signOutAll.isPending} onClick={() => signOutAll.mutate()}>
          <LogOut className="size-4" aria-hidden /> Sign out everywhere
        </Button>
        {signOutAll.isError && <FormError error={signOutAll.error} />}
      </div>
    </Card>
  );
}

function LoginHistorySection() {
  const history = useQuery({
    queryKey: ['me', 'login-history'],
    queryFn: ({ signal }) => apiGet<{ data: LoginEvent[] }>('/me/login-history', { signal }),
  });
  return (
    <Card title="Recent sign-in activity" icon={<KeyRound className="size-4 text-slate-500" aria-hidden />}>
      {history.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : history.isError ? (
        <ErrorState error={history.error} onRetry={() => void history.refetch()} />
      ) : history.data.data.length === 0 ? (
        <p className="text-sm text-slate-500">No sign-ins recorded yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2 pr-4 font-medium">When</th>
                <th className="py-2 pr-4 font-medium">Result</th>
                <th className="py-2 pr-4 font-medium">Device</th>
                <th className="py-2 font-medium">Address</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {history.data.data.map((h, i) => (
                <tr key={`${h.at}-${i}`}>
                  <td className="py-2 pr-4 whitespace-nowrap">{fmt(h.at)}</td>
                  <td className={h.success ? 'py-2 pr-4 text-emerald-700' : 'py-2 pr-4 text-red-700'}>
                    {h.success
                      ? `Signed in${h.mfaUsed ? ' with code' : ''}`
                      : (FAILURE_LABELS[h.failureReason ?? ''] ?? 'Failed')}
                  </td>
                  <td className="py-2 pr-4">{describeUserAgent(h.userAgent)}</td>
                  <td className="py-2">{h.ipAddress ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function SecurityPage() {
  useMe();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <h1 className="text-2xl font-bold tracking-tight text-brand-700">Security</h1>
      <PasswordSection />
      <MfaSection />
      <SessionsSection />
      <LoginHistorySection />
    </div>
  );
}
