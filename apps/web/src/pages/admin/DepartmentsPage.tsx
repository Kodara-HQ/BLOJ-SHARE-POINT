import { ArrowLeft, Building2, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  adminApi,
  adminKeys,
  useAdminMutation,
  useDepartments,
  useMembers,
  type Department,
  type UserSummary,
} from '../../api/admin';
import { useMe } from '../../auth/context';
import { can, canCompanyWide, managedDepartments } from '../../auth/permissions';
import { UserPicker } from '../../components/admin/UserPicker';
import { FormError } from '../../components/auth/PasswordErrors';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { Field } from '../../components/ui/Field';
import { SelectField } from '../../components/ui/SelectField';
import { Skeleton } from '../../components/ui/Skeleton';

function NewDepartmentDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({ code: '', name: '', description: '' });
  const create = useAdminMutation(() => adminApi.createDepartment(form), [adminKeys.departments]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const dept = await create.mutateAsync(undefined).catch(() => null);
    if (dept) navigate(`/admin/departments/${dept.id}`);
  }

  return (
    <Dialog
      title="New department"
      description="Creates a department workspace and its storage folder."
      onClose={onClose}
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError error={create.error} />
        <Field
          label="Code"
          value={form.code}
          onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))}
          hint="2–16 capital letters, digits or _. Used as the storage folder name and can’t be changed later."
          maxLength={16}
          required
        />
        <Field
          label="Name"
          value={form.name}
          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          required
        />
        <Field
          label="Description"
          value={form.description}
          onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={create.isPending || form.code.length < 2 || form.name.trim().length < 2}
          >
            {create.isPending ? 'Creating…' : 'Create department'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function DepartmentsPage() {
  const me = useMe();
  const departments = useDepartments();
  const [creating, setCreating] = useState(false);
  const canCreate = canCompanyWide(me, 'admin.departments.manage');
  const managed = managedDepartments(me);
  const visible = (d: Department) => canCreate || managed === 'all' || managed.includes(d.id);

  if (departments.isPending) return <Skeleton className="h-64 w-full" />;
  if (departments.isError)
    return <ErrorState error={departments.error} onRetry={() => void departments.refetch()} />;
  const list = departments.data.filter(visible);

  return (
    <section className="space-y-4" aria-label="Departments">
      {canCreate && (
        <div className="flex justify-end">
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" aria-hidden /> New department
          </Button>
        </div>
      )}
      {list.length === 0 ? (
        <EmptyState icon={Building2} title="No departments to manage" />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((d) => (
            <li key={d.id}>
              <Link
                to={`/admin/departments/${d.id}`}
                className="block h-full rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-4 shadow-card hover:border-brand-200 hover:shadow-card-hover"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">{d.name}</span>
                  <Badge>{d.code}</Badge>
                </div>
                <p className="mt-2 text-sm text-slate-600">
                  {d.memberCount} member{d.memberCount === 1 ? '' : 's'} · Head:{' '}
                  {d.head?.displayName ?? 'not set'}
                </p>
                {!d.isActive && (
                  <div className="mt-2">
                    <Badge tone="warning">Inactive</Badge>
                  </div>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {creating && <NewDepartmentDialog onClose={() => setCreating(false)} />}
    </section>
  );
}

function DepartmentSettings({ dept }: { dept: Department }) {
  const [form, setForm] = useState({
    name: dept.name,
    description: dept.description ?? '',
    isActive: dept.isActive,
  });
  const [head, setHead] = useState<{ uuid: string; displayName: string } | null>(dept.head);
  const [saved, setSaved] = useState(false);
  const save = useAdminMutation(
    () =>
      adminApi.updateDepartment(dept.id, {
        ...form,
        headUserUuid: head?.uuid ?? null,
      }),
    [adminKeys.departments, adminKeys.members(dept.id)],
  );

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined, { onSuccess: () => setSaved(true) });
      }}
    >
      {saved && <Alert tone="success">Department saved.</Alert>}
      <FormError error={save.error} />
      <Field
        label="Name"
        value={form.name}
        onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
      />
      <Field
        label="Description"
        value={form.description}
        onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
      />
      <div className="space-y-2">
        <p className="text-sm font-medium text-slate-700">Department head</p>
        {head ? (
          <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-slate-200 px-3 py-2 text-sm">
            {head.displayName}
            <Button variant="ghost" onClick={() => setHead(null)}>
              Remove
            </Button>
          </div>
        ) : (
          <UserPicker
            label="Choose a head"
            onSelect={(u) => setHead({ uuid: u.uuid, displayName: u.displayName })}
          />
        )}
        <p className="text-xs text-slate-500">
          The head is given the Department Head role for this department.
        </p>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={form.isActive}
          onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
          className="size-4 rounded border-slate-300"
        />
        Active
      </label>
      <Button type="submit" disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save department'}
      </Button>
    </form>
  );
}

function MembersPanel({ dept }: { dept: Department }) {
  const members = useMembers(dept.id);
  const [roleCode, setRoleCode] = useState<'employee' | 'viewer'>('employee');
  const [removing, setRemoving] = useState<{ uuid: string; displayName: string } | null>(null);
  const invalidate = [adminKeys.members(dept.id), adminKeys.departments, adminKeys.users];
  const add = useAdminMutation((u: UserSummary) => adminApi.addMember(dept.id, u.uuid, roleCode), invalidate);
  const remove = useAdminMutation((uuid: string) => adminApi.removeMember(dept.id, uuid), invalidate);

  return (
    <div className="space-y-4">
      <FormError error={add.error} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-64 flex-1">
          <UserPicker
            label="Add a member"
            exclude={members.data?.map((m) => m.uuid) ?? []}
            onSelect={(u) => add.mutate(u)}
          />
        </div>
        <SelectField
          label="As"
          value={roleCode}
          onChange={(e) => setRoleCode(e.target.value as 'employee' | 'viewer')}
          options={[
            { value: 'employee', label: 'Employee' },
            { value: 'viewer', label: 'Viewer' },
          ]}
        />
      </div>
      {members.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : members.isError ? (
        <ErrorState error={members.error} onRetry={() => void members.refetch()} />
      ) : members.data.length === 0 ? (
        <p className="text-sm text-slate-600">No members yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-[var(--radius-control)] border border-slate-200">
          {members.data.map((m) => (
            <li key={m.uuid} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <div className="min-w-0">
                <p className="font-medium text-slate-900">{m.displayName}</p>
                <p className="truncate text-slate-500">
                  {m.email}
                  {m.jobTitle && ` · ${m.jobTitle}`}
                </p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {m.roles.map((r) => (
                    <Badge key={`${r.code}-${r.departmentId}`} tone="brand">
                      {r.name}
                    </Badge>
                  ))}
                  {m.status !== 'active' && (
                    <Badge tone="warning">
                      <span className="capitalize">{m.status}</span>
                    </Badge>
                  )}
                </div>
              </div>
              <Button variant="ghost" aria-label={`Remove ${m.displayName}`} onClick={() => setRemoving(m)}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {removing && (
        <Dialog
          title={`Remove ${removing.displayName}?`}
          description={`They leave ${dept.name} and lose any roles scoped to it. Their account and documents stay.`}
          onClose={() => setRemoving(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(removing.uuid, { onSuccess: () => setRemoving(null) })}
              >
                Remove member
              </Button>
            </>
          }
        >
          <FormError error={remove.error} />
        </Dialog>
      )}
    </div>
  );
}

export function DepartmentDetailPage() {
  const id = Number(useParams().id);
  const me = useMe();
  const departments = useDepartments();
  if (departments.isPending) return <Skeleton className="h-96 w-full" />;
  if (departments.isError)
    return <ErrorState error={departments.error} onRetry={() => void departments.refetch()} />;
  const dept = departments.data.find((d) => d.id === id);
  if (!dept) return <EmptyState icon={Building2} title="Department not found" />;
  const managed = managedDepartments(me);
  const canEdit = canCompanyWide(me, 'admin.departments.manage');
  const canMembers =
    can(me, 'admin.department_members.manage') && (managed === 'all' || managed.includes(dept.id));

  return (
    <div className="space-y-5">
      <Link
        to="/admin/departments"
        className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> All departments
      </Link>
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold text-slate-900">{dept.name}</h2>
        <Badge>{dept.code}</Badge>
        {!dept.isActive && <Badge tone="warning">Inactive</Badge>}
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        {canEdit && (
          <section className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 shadow-card">
            <h3 className="mb-4 text-base font-semibold text-slate-900">Settings</h3>
            <DepartmentSettings dept={dept} />
          </section>
        )}
        {canMembers && (
          <section className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 shadow-card">
            <h3 className="mb-4 text-base font-semibold text-slate-900">Members</h3>
            <MembersPanel dept={dept} />
          </section>
        )}
      </div>
    </div>
  );
}
