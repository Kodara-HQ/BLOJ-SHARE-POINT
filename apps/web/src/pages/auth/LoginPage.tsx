import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiError } from '../../api/client';
import { useAuth } from '../../auth/context';
import { safeNext } from '../../auth/safeNext';
import { AuthLayout } from '../../components/auth/AuthLayout';
import { FormError } from '../../components/auth/PasswordErrors';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';

function lockedMessage(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.code !== 'ACCOUNT_LOCKED') return null;
  const seconds = (err.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds ?? 0;
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, or reset your password.`;
}

export function LoginPage() {
  const { login, verifyMfa } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));

  const [employeeId, setEmployeeId] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmitPassword(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const outcome = await login(employeeId, password);
      if (outcome.kind === 'mfa_required') setMfaToken(outcome.mfaToken);
      else navigate(next, { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function onSubmitCode(e: FormEvent) {
    e.preventDefault();
    if (!mfaToken) return;
    setBusy(true);
    setError(null);
    try {
      await verifyMfa(mfaToken, useRecovery ? { recoveryCode: code } : { code: code.replace(/\s/g, '') });
      navigate(next, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MFA_CHALLENGE_EXPIRED') {
        setMfaToken(null);
        setPassword('');
      }
      setError(err);
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  if (mfaToken) {
    return (
      <AuthLayout
        title="Two-step verification"
        subtitle={
          useRecovery
            ? 'Enter one of your recovery codes.'
            : 'Enter the 6-digit code from your authenticator app.'
        }
      >
        <form onSubmit={onSubmitCode} className="space-y-4" noValidate>
          {error ? (
            <FormError error={lockedMessage(error) ? new Error(lockedMessage(error)!) : error} />
          ) : null}
          <Field
            label={useRecovery ? 'Recovery code' : 'Verification code'}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="one-time-code"
            inputMode={useRecovery ? 'text' : 'numeric'}
            pattern={useRecovery ? undefined : '[0-9 ]*'}
            maxLength={useRecovery ? 20 : 7}
            placeholder={useRecovery ? 'XXXX-XXXX' : '123 456'}
            autoFocus
            required
          />
          <Button type="submit" className="w-full" disabled={busy || code.trim().length < 6}>
            {busy ? 'Verifying…' : 'Verify'}
          </Button>
          <div className="flex justify-between text-sm">
            <button
              type="button"
              className="font-medium text-brand-600 hover:underline"
              onClick={() => {
                setUseRecovery((v) => !v);
                setCode('');
                setError(null);
              }}
            >
              {useRecovery ? 'Use authenticator code' : 'Use a recovery code'}
            </button>
            <button
              type="button"
              className="text-slate-600 hover:underline"
              onClick={() => setMfaToken(null)}
            >
              Back
            </button>
          </div>
        </form>
      </AuthLayout>
    );
  }

  const locked = lockedMessage(error);
  return (
    <AuthLayout title="Sign in" subtitle="Use your Employee ID and password.">
      <form onSubmit={onSubmitPassword} className="space-y-4" noValidate>
        {locked ? <Alert tone="error">{locked}</Alert> : <FormError error={error} />}
        <Field
          label="Employee ID"
          autoComplete="username"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={32}
          placeholder="e.g. FIN-0042"
          value={employeeId}
          onChange={(e) => setEmployeeId(e.target.value)}
          autoFocus
          required
        />
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <Button type="submit" className="w-full" disabled={busy || !employeeId.trim() || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
        <p className="text-center text-sm">
          <Link to="/forgot-password" className="font-medium text-brand-600 hover:underline">
            Forgot your password?
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}
