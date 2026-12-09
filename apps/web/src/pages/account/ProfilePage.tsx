import { useState, type FormEvent } from 'react';
import { apiPatch } from '../../api/client';
import { useAuth, useMe } from '../../auth/context';
import type { Me } from '../../auth/types';
import { FormError } from '../../components/auth/PasswordErrors';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { NotificationPreferences } from '../../components/notifications/NotificationPreferences';

export function ProfilePage() {
  const me = useMe();
  const { setUser } = useAuth();
  const [form, setForm] = useState({
    firstName: me.firstName,
    lastName: me.lastName,
    jobTitle: me.jobTitle ?? '',
    phone: me.phone ?? '',
  });
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setSaved(false);
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const updated = await apiPatch<Me>('/me', {
        firstName: form.firstName,
        lastName: form.lastName,
        jobTitle: form.jobTitle.trim() || null,
        phone: form.phone.trim() || null,
      });
      setUser(updated);
      setSaved(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold tracking-tight text-brand-700">Profile</h1>
      <section className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 shadow-card">
        <dl className="mb-5 grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-slate-500">Employee ID</dt>
            <dd className="font-mono text-slate-900">{me.employeeId}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Email</dt>
            <dd className="text-slate-900">{me.email}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Department</dt>
            <dd className="text-slate-900">{me.department?.name ?? 'Not assigned'}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-slate-500">Roles</dt>
            <dd className="text-slate-900">{me.roles.map((r) => r.name).join(', ') || 'None'}</dd>
          </div>
        </dl>
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          {saved && <Alert tone="success">Profile saved.</Alert>}
          <FormError error={error} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="First name"
              value={form.firstName}
              onChange={set('firstName')}
              autoComplete="given-name"
              maxLength={80}
              required
            />
            <Field
              label="Last name"
              value={form.lastName}
              onChange={set('lastName')}
              autoComplete="family-name"
              maxLength={80}
              required
            />
            <Field
              label="Job title"
              value={form.jobTitle}
              onChange={set('jobTitle')}
              autoComplete="organization-title"
              maxLength={120}
            />
            <Field
              label="Phone"
              type="tel"
              value={form.phone}
              onChange={set('phone')}
              autoComplete="tel"
              maxLength={40}
            />
          </div>
          <p className="text-xs text-slate-500">
            Employee ID, email, department and roles are managed by your administrator.
          </p>
          <Button type="submit" disabled={busy || !form.firstName.trim() || !form.lastName.trim()}>
            {busy ? 'Saving…' : 'Save changes'}
          </Button>
        </form>
      </section>
      <NotificationPreferences />
    </div>
  );
}
