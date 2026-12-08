import { useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router';
import { apiPost } from '../../api/client';
import { AuthLayout } from '../../components/auth/AuthLayout';
import { FormError, PASSWORD_HINT } from '../../components/auth/PasswordErrors';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';

export function ResetPasswordPage() {
  // The token arrives in the URL fragment so it never reaches server logs or Referer headers.
  const { hash } = useLocation();
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = confirm.length > 0 && password !== confirm;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (mismatch) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost('/auth/password/reset', { token, newPassword: password });
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <AuthLayout title="Reset link missing">
        <Alert tone="error">
          This page needs the link from your reset email. Request a new one if it expired.
        </Alert>
        <Link
          to="/forgot-password"
          className="mt-4 block text-center text-sm font-medium text-brand-600 hover:underline"
        >
          Request a new link
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Choose a new password">
      {done ? (
        <div className="space-y-4">
          <Alert tone="success">
            Your password has been changed. For security, you’ve been signed out on all devices.
          </Alert>
          <Link to="/login" className="block text-center text-sm font-medium text-brand-600 hover:underline">
            Sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormError error={error} />
          <Field
            label="New password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            hint={PASSWORD_HINT}
            autoFocus
            required
          />
          <Field
            label="Confirm new password"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            error={mismatch ? 'Passwords do not match' : null}
            required
          />
          <Button type="submit" className="w-full" disabled={busy || !password || mismatch}>
            {busy ? 'Saving…' : 'Set new password'}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
