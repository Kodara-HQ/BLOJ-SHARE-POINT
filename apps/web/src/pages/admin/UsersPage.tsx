import { EMPLOYEE_ID_MAX, isValidEmployeeId } from '@dmcs/shared';
import { ChevronLeft, ChevronRight, UserPlus, UsersRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  adminApi,
  adminKeys,
  useAdminMutation,
  useDepartments,
  useUsers,
  type UserStatus,
} from '../../api/admin';
import { useMe } from '../../auth/context';
import { FormError } from '../../components/auth/PasswordErrors';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { Field } from '../../components/ui/Field';
import { SelectField } from '../../components/ui/SelectField';
import { Skeleton } from '../../components/ui/Skeleton';
import { PasswordSetter, type PasswordValue } from './PasswordSetter';
import { assignableRoles, STATUS_LABELS, statusOf } from './userHelpers';

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

const PAGE_SIZE = 25;

function AddEmployeeDialog({ onClose }: { onClose: () => void }) {
  const me = useMe();
  const navigate = useNavigate();
  const departments = useDepartments();
  const roles = assignableRoles(me.roles);
  const [form, setForm] = useState({
    employeeId: '',
    email: '',
    firstName: '',
    lastName: '',
    jobTitle: '',
    departmentId: '',
    roleCode: 'employee',
  });
  const [password, setPassword] = useState<PasswordValue>({ password: '', mustChangePassword: true });
  const create = useAdminMutation(
    () => adminApi.createUser(body()),
    [adminKeys.users, adminKeys.departments],
  );
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  function body() {
    const departmentId = form.departmentId ? Number(form.departmentId) : null;
    const scoped = form.roleCode === 'dept_head' || form.roleCode === 'dept_admin';
    return {
      employeeId: form.employeeId.trim().toUpperCase(),
      email: form.email,
      firstName: form.firstName,
      lastName: form.lastName,
      jobTitle: form.jobTitle,
      departmentId,
      roles: [{ roleCode: form.roleCode, departmentId: scoped ? departmentId : null }],
      password: password.password,
      mustChangePassword: password.mustChangePassword,
    };
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const user = await create.mutateAsync(body()).catch(() => null);
    if (user) navigate(`/admin/users/${user.uuid}`);
  }

  const scopedWithoutDept =
    (form.roleCode === 'dept_head' || form.roleCode === 'dept_admin') && !form.departmentId;
  return (
    <Dialog
      title="Add an employee"
      description="The account is ready to use straight away. Give them their Employee ID and password yourself; nothing is emailed."
      onClose={onClose}
    >
      <form id="add-employee" onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError error={create.error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Employee ID"
            hint="Used to sign in. Letters, numbers, . _ -"
            value={form.employeeId}
            onChange={set('employeeId')}
            maxLength={EMPLOYEE_ID_MAX}
            autoCapitalize="characters"
            spellCheck={false}
            required
          />
          <Field label="Work email" type="email" value={form.email} onChange={set('email')} required />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name" value={form.firstName} onChange={set('firstName')} required />
          <Field label="Last name" value={form.lastName} onChange={set('lastName')} required />
        </div>
        <Field label="Job title" value={form.jobTitle} onChange={set('jobTitle')} />
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Department"
            value={form.departmentId}
            onChange={set('departmentId')}
            options={[
              { value: '', label: 'No department' },
              ...(departments.data ?? [])
                .filter((d) => d.isActive)
                .map((d) => ({ value: String(d.id), label: d.name })),
            ]}
          />
          <SelectField
            label="Role"
            value={form.roleCode}
            onChange={set('roleCode')}
            options={roles.map((r) => ({ value: r.code, label: r.name }))}
          />
        </div>
        {scopedWithoutDept && (
          <p className="text-xs text-amber-700">Choose the department this role applies to.</p>
        )}
        <PasswordSetter value={password} onChange={setPassword} />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={
              create.isPending ||
              !isValidEmployeeId(form.employeeId) ||
              !form.email ||
              !form.firstName.trim() ||
              !form.lastName.trim() ||
              !password.password ||
              scopedWithoutDept
            }
          >
            {create.isPending ? 'Adding…' : 'Add employee'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function UsersPage() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<UserStatus | ''>('');
  const [departmentId, setDepartmentId] = useState<number | ''>('');
  const [page, setPage] = useState(0);
  const [inviting, setInviting] = useState(false);
  const departments = useDepartments();
  const users = useUsers({
    q: q.trim() || undefined,
    status,
    departmentId,
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
  });
  const total = users.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <section className="space-y-4" aria-labelledby="users-heading">
      <div className="flex flex-wrap items-end gap-3">
        <h2 id="users-heading" className="sr-only">
          Users
        </h2>
        <Field
          label="Search users"
          type="search"
          className="min-w-56 flex-1"
          placeholder="Name, email or Employee ID"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(0);
          }}
        />
        <SelectField
          label="Status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as UserStatus | '');
            setPage(0);
          }}
          options={[
            { value: '', label: 'Any status' },
            ...Object.entries(STATUS_LABELS).map(([value, s]) => ({ value, label: s.label })),
          ]}
        />
        <SelectField
          label="Department"
          value={String(departmentId)}
          onChange={(e) => {
            setDepartmentId(e.target.value ? Number(e.target.value) : '');
            setPage(0);
          }}
          options={[
            { value: '', label: 'All departments' },
            ...(departments.data ?? []).map((d) => ({ value: String(d.id), label: d.name })),
          ]}
        />
        <Button onClick={() => setInviting(true)} className="h-10">
          <UserPlus className="size-4" aria-hidden /> Add employee
        </Button>
      </div>

      {users.isPending ? (
        <Skeleton className="h-64 w-full" />
      ) : users.isError ? (
        <ErrorState error={users.error} onRetry={() => void users.refetch()} />
      ) : users.data.data.length === 0 ? (
        <EmptyState icon={UsersRound} title="No users found">
          Try another search or filter.
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-2 font-medium">Name</th>
                <th className="px-4 py-2 font-medium">Department</th>
                <th className="px-4 py-2 font-medium">Roles</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium">Last sign-in</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.data.data.map((u) => {
                const s = statusOf(u);
                return (
                  <tr key={u.uuid} className="hover:bg-slate-50">
                    <td className="px-4 py-2">
                      <Link
                        to={`/admin/users/${u.uuid}`}
                        className="font-medium text-slate-900 hover:text-brand-700 hover:underline"
                      >
                        {u.displayName}
                      </Link>
                      <div className="text-xs text-slate-500">
                        <span className="font-mono">{u.employeeId}</span> · {u.email}
                      </div>
                    </td>
                    <td className="px-4 py-2">{u.department?.name ?? '—'}</td>
                    <td className="px-4 py-2">
                      <div className="flex flex-wrap gap-1">
                        {u.roles.map((r) => (
                          <Badge key={`${r.code}-${r.departmentId}`} tone="brand">
                            {r.name}
                          </Badge>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-2">
                      <Badge tone={s.tone}>{s.label}</Badge>
                      {u.mfaEnabled && <span className="ml-1 text-xs text-slate-500">2SV</span>}
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap text-slate-600">
                      {u.lastLoginAt ? dateFmt.format(new Date(u.lastLoginAt)) : 'Never'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>
            {page * PAGE_SIZE + 1}–{Math.min(total, (page + 1) * PAGE_SIZE)} of {total}
          </span>
          <div className="flex gap-1">
            <Button
              variant="secondary"
              disabled={page === 0}
              onClick={() => setPage((p) => p - 1)}
              aria-label="Previous page"
            >
              <ChevronLeft className="size-4" aria-hidden />
            </Button>
            <Button
              variant="secondary"
              disabled={page + 1 >= pages}
              onClick={() => setPage((p) => p + 1)}
              aria-label="Next page"
            >
              <ChevronRight className="size-4" aria-hidden />
            </Button>
          </div>
        </div>
      )}

      {inviting && <AddEmployeeDialog onClose={() => setInviting(false)} />}
    </section>
  );
}
