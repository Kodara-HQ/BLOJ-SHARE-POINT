import { EMPLOYEE_ID_MAX, ROLES, type RoleCode } from '@dmcs/shared';
import { ArrowLeft, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import {
  adminApi,
  adminKeys,
  useAdminMutation,
  useDepartments,
  useUser,
  type AdminUser,
} from '../../api/admin';
import { useMe } from '../../auth/context';
import { FormError } from '../../components/auth/PasswordErrors';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { ErrorState } from '../../components/ui/ErrorState';
import { Field } from '../../components/ui/Field';
import { SelectField } from '../../components/ui/SelectField';
import { Skeleton } from '../../components/ui/Skeleton';
import { DeleteUser } from './DeleteUser';
import { PasswordSetter, type PasswordValue } from './PasswordSetter';
import { assignableRoles, statusOf } from './userHelpers';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const SCOPED: RoleCode[] = ['dept_head', 'dept_admin'];

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 shadow-card">
      <h2 className="mb-4 text-base font-semibold text-slate-900">{title}</h2>
      {children}
    </section>
  );
}

function ProfileForm({ user }: { user: AdminUser }) {
  const departments = useDepartments();
  const [form, setForm] = useState({
    firstName: user.firstName,
    lastName: user.lastName,
    employeeId: user.employeeId,
    email: user.email,
    jobTitle: user.jobTitle ?? '',
    phone: user.phone ?? '',
    departmentId: user.department ? String(user.department.id) : '',
  });
  const [saved, setSaved] = useState(false);
  const save = useAdminMutation(
    () =>
      adminApi.updateUser(user.uuid, {
        ...form,
        employeeId: form.employeeId.trim().toUpperCase(),
        departmentId: form.departmentId ? Number(form.departmentId) : null,
      }),
    [adminKeys.users, adminKeys.departments],
  );
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setSaved(false);
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    await save.mutateAsync(undefined).then(
      () => setSaved(true),
      () => undefined,
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {saved && <Alert tone="success">Saved.</Alert>}
      <FormError error={save.error} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="First name" value={form.firstName} onChange={set('firstName')} required />
        <Field label="Last name" value={form.lastName} onChange={set('lastName')} required />
        <Field
          label="Employee ID"
          hint="Used to sign in"
          value={form.employeeId}
          onChange={set('employeeId')}
          maxLength={EMPLOYEE_ID_MAX}
          spellCheck={false}
          required
        />
        <Field label="Email" type="email" value={form.email} onChange={set('email')} required />
        <Field label="Job title" value={form.jobTitle} onChange={set('jobTitle')} />
        <Field label="Phone" type="tel" value={form.phone} onChange={set('phone')} />
        <SelectField
          label="Department"
          value={form.departmentId}
          onChange={set('departmentId')}
          options={[
            { value: '', label: 'No department' },
            ...(departments.data ?? []).map((d) => ({ value: String(d.id), label: d.name })),
          ]}
        />
      </div>
      <Button type="submit" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save profile'}
      </Button>
    </form>
  );
}

function RolesEditor({ user }: { user: AdminUser }) {
  const me = useMe();
  const departments = useDepartments();
  const assignable = new Set(assignableRoles(me.roles).map((r) => r.code));
  const [rows, setRows] = useState(user.roles.map((r) => ({ code: r.code, departmentId: r.departmentId })));
  const [adding, setAdding] = useState<{ code: RoleCode; departmentId: string }>({
    code: 'employee',
    departmentId: '',
  });
  const [saved, setSaved] = useState(false);
  const save = useAdminMutation(
    () =>
      adminApi.setRoles(
        user.uuid,
        rows.map((r) => ({ roleCode: r.code, departmentId: r.departmentId })),
      ),
    [adminKeys.users],
  );
  const deptName = (id: number | null) =>
    id === null
      ? user.department
        ? `${user.department.name} (primary)`
        : 'Primary department'
      : departments.data?.find((d) => d.id === id)?.name;
  const dirty =
    JSON.stringify(
      [...rows].sort((a, b) => `${a.code}${a.departmentId}`.localeCompare(`${b.code}${b.departmentId}`)),
    ) !==
    JSON.stringify(
      user.roles
        .map((r) => ({ code: r.code, departmentId: r.departmentId }))
        .sort((a, b) => `${a.code}${a.departmentId}`.localeCompare(`${b.code}${b.departmentId}`)),
    );

  function add() {
    const departmentId =
      SCOPED.includes(adding.code) && adding.departmentId ? Number(adding.departmentId) : null;
    if (rows.some((r) => r.code === adding.code && r.departmentId === departmentId)) return;
    setSaved(false);
    setRows((rs) => [...rs, { code: adding.code, departmentId }]);
  }

  return (
    <div className="space-y-4">
      {saved && <Alert tone="success">Roles updated.</Alert>}
      <FormError error={save.error} />
      {rows.length === 0 ? (
        <p className="text-sm text-slate-600">No roles: this user can only see items shared with them.</p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-[var(--radius-control)] border border-slate-200">
          {rows.map((r) => {
            const role = ROLES.find((x) => x.code === r.code)!;
            const locked = !assignable.has(r.code);
            return (
              <li
                key={`${r.code}-${r.departmentId}`}
                className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <div>
                  <span className="font-medium text-slate-900">{role.name}</span>
                  {SCOPED.includes(r.code) && (
                    <span className="ml-2 text-slate-500">· {deptName(r.departmentId)}</span>
                  )}
                  {locked && <span className="ml-2 text-xs text-slate-400">(above your rank)</span>}
                </div>
                <Button
                  variant="ghost"
                  disabled={locked}
                  aria-label={`Remove ${role.name}`}
                  onClick={() => {
                    setSaved(false);
                    setRows((rs) => rs.filter((x) => x !== r));
                  }}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <SelectField
          label="Add role"
          value={adding.code}
          onChange={(e) => setAdding((a) => ({ ...a, code: e.target.value as RoleCode }))}
          options={ROLES.filter((r) => assignable.has(r.code)).map((r) => ({ value: r.code, label: r.name }))}
        />
        {SCOPED.includes(adding.code) && (
          <SelectField
            label="For department"
            value={adding.departmentId}
            onChange={(e) => setAdding((a) => ({ ...a, departmentId: e.target.value }))}
            options={[
              { value: '', label: 'Their primary department' },
              ...(departments.data ?? []).map((d) => ({ value: String(d.id), label: d.name })),
            ]}
          />
        )}
        <Button variant="secondary" className="h-10" onClick={add}>
          <Plus className="size-4" aria-hidden /> Add
        </Button>
      </div>
      <Button
        disabled={!dirty || save.isPending}
        onClick={() => save.mutate(undefined, { onSuccess: () => setSaved(true) })}
      >
        {save.isPending ? 'Saving…' : 'Save roles'}
      </Button>
    </div>
  );
}

type Action = 'activate' | 'deactivate' | 'unlock' | 'reset-mfa';

const ACTIONS: Record<Action, { label: string; confirm: string; done: string; danger?: boolean }> = {
  deactivate: {
    label: 'Deactivate account',
    confirm: 'They will be signed out everywhere and can’t sign in until reactivated. Their documents stay.',
    done: 'Account deactivated.',
    danger: true,
  },
  activate: {
    label: 'Reactivate account',
    confirm: 'They will be able to sign in again.',
    done: 'Account reactivated.',
  },
  unlock: {
    label: 'Unlock sign-in',
    confirm: 'Clears the failed-attempt lockout.',
    done: 'Sign-in unlocked.',
  },
  'reset-mfa': {
    label: 'Reset two-step verification',
    confirm:
      'For a lost phone. They’ll be signed out and must set up two-step verification again if their role requires it.',
    done: 'Two-step verification reset.',
    danger: true,
  },
};

/** Administrator sets the password directly (no email). Also activates accounts with no password yet. */
function SetPasswordButton({ user, onDone }: { user: AdminUser; onDone: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<PasswordValue>({ password: '', mustChangePassword: true });
  const save = useAdminMutation(() => adminApi.setPassword(user.uuid, value), [adminKeys.users]);
  const close = () => {
    setOpen(false);
    setValue({ password: '', mustChangePassword: true });
    save.reset();
  };
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Set password
      </Button>
      {open && (
        <Dialog
          title="Set password"
          description={`For ${user.displayName} (${user.employeeId}). They are signed out everywhere and use this password next time. Give it to them yourself; nothing is emailed.`}
          onClose={close}
          footer={
            <>
              <Button variant="secondary" onClick={close}>
                Cancel
              </Button>
              <Button
                disabled={!value.password || save.isPending}
                onClick={() =>
                  save.mutate(undefined, {
                    onSuccess: () => {
                      onDone(
                        user.status === 'pending'
                          ? 'Password set. The account is now active.'
                          : 'Password set. They have been signed out everywhere.',
                      );
                      close();
                    },
                  })
                }
              >
                {save.isPending ? 'Saving…' : 'Set password'}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <FormError error={save.error} />
            <PasswordSetter value={value} onChange={setValue} />
          </div>
        </Dialog>
      )}
    </>
  );
}

function AccountActions({ user }: { user: AdminUser }) {
  const [pending, setPending] = useState<Action | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = useAdminMutation((a: Action) => adminApi.userAction(user.uuid, a), [adminKeys.users]);
  const available: Action[] = [
    ...(user.status === 'deactivated' ? (['activate'] as const) : (['deactivate'] as const)),
    ...(user.lockedUntil || user.status === 'locked' ? (['unlock'] as const) : []),
    ...(user.mfaEnabled ? (['reset-mfa'] as const) : []),
  ];
  const label = (a: Action) => ACTIONS[a].label;

  return (
    <div className="space-y-3">
      {done && <Alert tone="success">{done}</Alert>}
      {run.isError && !pending && <FormError error={run.error} />}
      <div className="flex flex-wrap gap-2">
        {user.status !== 'deactivated' && (
          <SetPasswordButton user={user} onDone={(message) => setDone(message)} />
        )}
        {available.map((a) => (
          <Button key={a} variant={ACTIONS[a].danger ? 'danger' : 'secondary'} onClick={() => setPending(a)}>
            {label(a)}
          </Button>
        ))}
      </div>
      {pending && (
        <Dialog
          title={`${label(pending)}?`}
          description={ACTIONS[pending].confirm}
          onClose={() => setPending(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setPending(null)}>
                Cancel
              </Button>
              <Button
                variant={ACTIONS[pending].danger ? 'danger' : 'primary'}
                disabled={run.isPending}
                onClick={() =>
                  run.mutate(pending, {
                    onSuccess: () => {
                      setDone(ACTIONS[pending].done);
                      setPending(null);
                    },
                  })
                }
              >
                {label(pending)}
              </Button>
            </>
          }
        >
          <p className="text-sm text-slate-700">
            {user.displayName} · {user.employeeId} · {user.email}
          </p>
          {run.isError && (
            <div className="mt-3">
              <FormError error={run.error} />
            </div>
          )}
        </Dialog>
      )}
    </div>
  );
}

export function UserDetailPage() {
  const { uuid = '' } = useParams();
  const me = useMe();
  const user = useUser(uuid);

  if (user.isPending) return <Skeleton className="h-96 w-full" />;
  if (user.isError) return <ErrorState error={user.error} onRetry={() => void user.refetch()} />;
  const u = user.data;
  const s = statusOf(u);
  const self = u.email === me.email;

  return (
    <div className="space-y-5">
      <Link
        to="/admin/users"
        className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> All users
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold text-slate-900">{u.displayName}</h2>
        <Badge tone={s.tone}>{s.label}</Badge>
        {u.mfaEnabled ? <Badge tone="success">2-step on</Badge> : <Badge>2-step off</Badge>}
      </div>
      <p className="text-sm text-slate-600">
        Created {dateTime.format(new Date(u.createdAt))} · Last sign-in{' '}
        {u.lastLoginAt ? dateTime.format(new Date(u.lastLoginAt)) : 'never'}
      </p>
      {self && (
        <Alert tone="info">
          This is your own account. Change it from <Link to="/account/profile">Profile</Link> and{' '}
          <Link to="/account/security">Security</Link>; another administrator manages your roles and status.
        </Alert>
      )}
      {!self && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card title="Profile">
            <ProfileForm user={u} />
          </Card>
          <div className="space-y-5">
            <Card title="Roles">
              <RolesEditor user={u} />
            </Card>
            <Card title="Account">
              <AccountActions user={u} />
              {me.roles.some((r) => r.code === 'super_admin') && (
                <div className="mt-4 border-t border-slate-200 pt-4">
                  <DeleteUser user={u} />
                </div>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
