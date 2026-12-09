import { ArrowLeft, Plus, Trash2, UsersRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  adminApi,
  adminKeys,
  useAdminMutation,
  useDepartments,
  useGroup,
  useGroups,
  type Group,
} from '../../api/admin';
import { useMe } from '../../auth/context';
import { canCompanyWide, managedDepartments } from '../../auth/permissions';
import type { Me } from '../../auth/types';
import { UserPicker } from '../../components/admin/UserPicker';
import { FormError } from '../../components/auth/PasswordErrors';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { Field } from '../../components/ui/Field';
import { SelectField } from '../../components/ui/SelectField';
import { Skeleton } from '../../components/ui/Skeleton';

function canManageGroup(me: Me, group: Pick<Group, 'department'>): boolean {
  if (canCompanyWide(me, 'admin.users.manage')) return true;
  const managed = managedDepartments(me);
  return group.department !== null && (managed === 'all' || managed.includes(group.department.id));
}

function NewGroupDialog({ onClose }: { onClose: () => void }) {
  const me = useMe();
  const navigate = useNavigate();
  const departments = useDepartments();
  const companyWide = canCompanyWide(me, 'admin.users.manage');
  const managed = managedDepartments(me);
  const deptOptions = (departments.data ?? []).filter(
    (d) => companyWide || managed === 'all' || managed.includes(d.id),
  );
  const [form, setForm] = useState({
    name: '',
    description: '',
    departmentId: companyWide ? '' : String(deptOptions[0]?.id ?? ''),
  });
  const create = useAdminMutation(
    () =>
      adminApi.createGroup({ ...form, departmentId: form.departmentId ? Number(form.departmentId) : null }),
    [adminKeys.groups],
  );

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const group = await create.mutateAsync(undefined).catch(() => null);
    if (group) navigate(`/admin/groups/${group.id}`);
  }

  return (
    <Dialog
      title="New group"
      description="Groups make sharing and approvals easier to manage."
      onClose={onClose}
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError error={create.error} />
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
        <SelectField
          label="Belongs to"
          value={form.departmentId}
          onChange={(e) => setForm((f) => ({ ...f, departmentId: e.target.value }))}
          options={[
            ...(companyWide ? [{ value: '', label: 'Whole company' }] : []),
            ...deptOptions.map((d) => ({ value: String(d.id), label: d.name })),
          ]}
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={create.isPending || form.name.trim().length < 2}>
            Create group
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function GroupsPage() {
  const groups = useGroups();
  const [creating, setCreating] = useState(false);
  if (groups.isPending) return <Skeleton className="h-64 w-full" />;
  if (groups.isError) return <ErrorState error={groups.error} onRetry={() => void groups.refetch()} />;
  return (
    <section className="space-y-4" aria-label="Groups">
      <div className="flex justify-end">
        <Button onClick={() => setCreating(true)}>
          <Plus className="size-4" aria-hidden /> New group
        </Button>
      </div>
      {groups.data.length === 0 ? (
        <EmptyState icon={UsersRound} title="No groups yet">
          Create a group to share folders or route approvals to several people at once.
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-2 font-medium">Group</th>
                <th className="px-4 py-2 font-medium">Belongs to</th>
                <th className="px-4 py-2 font-medium">Members</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {groups.data.map((g) => (
                <tr key={g.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2">
                    <Link
                      to={`/admin/groups/${g.id}`}
                      className="font-medium text-slate-900 hover:text-brand-700 hover:underline"
                    >
                      {g.name}
                    </Link>
                    {g.description && <div className="text-xs text-slate-500">{g.description}</div>}
                  </td>
                  <td className="px-4 py-2">
                    {g.department ? <Badge>{g.department.code}</Badge> : 'Whole company'}
                  </td>
                  <td className="px-4 py-2">{g.memberCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <NewGroupDialog onClose={() => setCreating(false)} />}
    </section>
  );
}

export function GroupDetailPage() {
  const id = Number(useParams().id);
  const me = useMe();
  const navigate = useNavigate();
  const group = useGroup(id);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const invalidate = [adminKeys.group(id), adminKeys.groups];
  const add = useAdminMutation((uuid: string) => adminApi.addGroupMember(id, uuid), invalidate);
  const remove = useAdminMutation((uuid: string) => adminApi.removeGroupMember(id, uuid), invalidate);
  const del = useAdminMutation(() => adminApi.deleteGroup(id), [adminKeys.groups]);

  if (group.isPending) return <Skeleton className="h-64 w-full" />;
  if (group.isError) return <ErrorState error={group.error} onRetry={() => void group.refetch()} />;
  const g = group.data;
  const manage = canManageGroup(me, g);

  return (
    <div className="space-y-5">
      <Link
        to="/admin/groups"
        className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> All groups
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">{g.name}</h2>
          <p className="text-sm text-slate-600">
            {g.department ? g.department.name : 'Whole company'}
            {g.description && ` · ${g.description}`}
          </p>
        </div>
        {manage && (
          <Button variant="secondary" onClick={() => setConfirmDelete(true)}>
            <Trash2 className="size-4" aria-hidden /> Delete group
          </Button>
        )}
      </div>
      <section className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 shadow-card">
        <h3 className="mb-4 text-base font-semibold text-slate-900">Members ({g.memberCount})</h3>
        <FormError error={add.error ?? remove.error} />
        {manage && (
          <div className="mb-4 max-w-md">
            <UserPicker
              label="Add a member"
              exclude={g.members.map((m) => m.uuid)}
              onSelect={(u) => add.mutate(u.uuid)}
            />
          </div>
        )}
        {g.members.length === 0 ? (
          <p className="text-sm text-slate-600">No members yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-[var(--radius-control)] border border-slate-200">
            {g.members.map((m) => (
              <li key={m.uuid} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <div>
                  <span className="font-medium text-slate-900">{m.displayName}</span>
                  <span className="ml-2 text-slate-500">{m.email}</span>
                  {m.department && <span className="ml-2 text-xs text-slate-400">{m.department}</span>}
                </div>
                {manage && (
                  <Button
                    variant="ghost"
                    aria-label={`Remove ${m.displayName}`}
                    onClick={() => remove.mutate(m.uuid)}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {confirmDelete && (
        <Dialog
          title={`Delete ${g.name}?`}
          description="Members keep their accounts. Groups still used in permissions or shares can’t be deleted."
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={del.isPending}
                onClick={() =>
                  del.mutate(undefined, { onSuccess: () => navigate('/admin/groups', { replace: true }) })
                }
              >
                Delete group
              </Button>
            </>
          }
        >
          <FormError error={del.error} />
        </Dialog>
      )}
    </div>
  );
}
