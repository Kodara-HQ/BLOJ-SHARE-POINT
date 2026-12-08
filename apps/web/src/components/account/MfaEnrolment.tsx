import { useEffect, useState, type FormEvent } from 'react';
import { apiPost } from '../../api/client';
import { FormError } from '../auth/PasswordErrors';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { Skeleton } from '../ui/Skeleton';
import { RecoveryCodes } from './RecoveryCodes';

interface SetupResponse {
  secret: string;
  otpauthUrl: string;
  qrSvg: string;
}

/**
 * Authenticator enrolment: QR code → confirm a code → show recovery codes once.
 * `onFinished` runs when the user has acknowledged the recovery codes.
 */
export function MfaEnrolment({ onFinished }: { onFinished: () => void | Promise<void> }) {
  const [setup, setSetup] = useState<SetupResponse | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiPost<SetupResponse>('/auth/mfa/setup').then(
      (res) => !cancelled && setSetup(res),
      (err: unknown) => !cancelled && setError(err),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  async function onConfirm(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ recoveryCodes: string[] }>('/auth/mfa/confirm', {
        code: code.replace(/\s/g, ''),
      });
      setCodes(res.recoveryCodes);
    } catch (err) {
      setError(err);
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  if (codes) {
    return (
      <div className="space-y-4">
        <RecoveryCodes codes={codes} />
        <Button
          onClick={() => {
            setBusy(true);
            void Promise.resolve(onFinished()).finally(() => setBusy(false));
          }}
          disabled={busy}
        >
          I’ve saved my codes
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
        <li>Open an authenticator app (Microsoft Authenticator, Google Authenticator, 1Password…).</li>
        <li>Scan the QR code, or enter the key manually.</li>
        <li>Type the 6-digit code it shows.</li>
      </ol>
      {setup ? (
        <div className="flex flex-col items-center gap-2">
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(setup.qrSvg)}`}
            alt="QR code for your authenticator app"
            className="size-44 rounded border border-slate-200 bg-white p-2"
          />
          <p className="text-xs text-slate-500">
            Key: <code className="font-mono break-all text-slate-800 select-all">{setup.secret}</code>
          </p>
        </div>
      ) : (
        !error && <Skeleton className="mx-auto size-44" />
      )}
      <form onSubmit={onConfirm} className="space-y-4" noValidate>
        <FormError error={error} />
        <Field
          label="Verification code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoComplete="one-time-code"
          inputMode="numeric"
          maxLength={7}
          placeholder="123 456"
          required
        />
        <Button type="submit" disabled={busy || !setup || code.replace(/\s/g, '').length !== 6}>
          {busy ? 'Checking…' : 'Turn on two-step verification'}
        </Button>
      </form>
    </div>
  );
}
