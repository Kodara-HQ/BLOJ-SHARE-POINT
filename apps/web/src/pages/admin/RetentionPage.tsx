import { Plus, Timer } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useDepartments } from '../../api/admin';
import {
  describeDays,
  RETENTION_ACTION_LABEL,
  RETENTION_ACTIONS,
  useCategories,
  useRetentionPolicies,
  useSaveRetentionPolicy,
  type RetentionAction,
  type RetentionPolicy,
} from '../../api/adminOps';
import { errorMessage } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { Field } from '../../components/ui/Field';
import { SelectField } from '../../components/ui/SelectField';
import { Skeleton } from '../../components/ui/Skeleton';

function PolicyDialog({ policy, onClose }: { policy: RetentionPolicy | null; onClose: () => void }) {
  const departments = useDepartments();
  const categories = useCategories();
  const save = useSaveRetentionPolicy();
  const [name, setName] = useState(policy?.name ?? '');
  const [departmentId, setDepartmentId] = useState(policy?.departmentId ? String(policy.departmentId) : '');
  const [categoryId, setCategoryId] = useState(policy?.categoryId ? String(policy.categoryId) : '');
  const [retainDays, setRetainDays] = useState(String(policy?.retainDays ?? 2555));
  const [action, setAction] = useState<RetentionAction>(policy?.action ?? 'flag_for_review');
  const [isActive, setIsActive] = useState(policy?.isActive ?? true);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(
      {
        id: policy?.id,
        name: name.trim(),
        departmentId: departmentId ? Number(departmentId) : null,
        categoryId: categoryId ? Number(categoryId) : null,
        retainDays: Number(retainDays),
        action,
        isActive,
      },
      { onSuccess: onClose },
    );
  };
  const days = Number(retainDays);

  return (
    <Dialog
      title={policy ? 'Edit retention policy' : 'New retention policy'}
      description="Documents not changed for the retention period are handled automatically every hour."
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        <SelectField
          label="Department"
          value={departmentId}
          options={[
            { value: '', label: 'Every library' },
            ...(departments.data ?? []).map((d) => ({ value: String(d.id), label: d.name })),
          ]}
          onChange={(e) => setDepartmentId(e.target.value)}
        />
        <SelectField
          label="Category"
          value={categoryId}
          options={[
            { value: '', label: 'Any category' },
            ...(categories.data ?? []).map((c) => ({ value: String(c.id), label: c.name })),
          ]}
          onChange={(e) => setCategoryId(e.target.value)}
        />
        <Field
          label="Keep for (days since last change)"
          type="number"
          required
          min={1}
          max={36500}
          value={retainDays}
          hint={Number.isFinite(days) && days > 0 ? describeDays(days) : undefined}
          onChange={(e) => setRetainDays(e.target.value)}
        />
        <SelectField
          label="Then"
          value={action}
          options={RETENTION_ACTIONS.map((a) => ({ value: a, label: RETENTION_ACTION_LABEL[a] }))}
          onChange={(e) => setAction(e.target.value as RetentionAction)}
        />
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          Active
        </label>
        <p className="text-xs text-slate-500">
          Locked documents, documents under review and documents with a “keep until” date are never moved to
          the Recycle Bin.
        </p>
        {save.isError && <Alert tone="error">{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save policy'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function RetentionPage() {
  const policies = useRetentionPolicies();
  const save = useSaveRetentionPolicy();
  const [editing, setEditing] = useState<RetentionPolicy | 'new' | null>(null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Rules for how long documents are kept. The count shows what each rule would act on right now.
        </p>
        <Button onClick={() => setEditing('new')}>
          <Plus className="size-4" aria-hidden />
          New policy
        </Button>
      </div>
      {policies.isPending && <Skeleton className="h-40 w-full" />}
      {policies.isError && <ErrorState error={policies.error} onRetry={() => void policies.refetch()} />}
      {policies.data?.length === 0 && (
        <EmptyState icon={Timer} title="No retention policies">
          Documents are kept until someone deletes them. Add a policy for records with a legal retention
          period.
        </EmptyState>
      )}
      {policies.data && policies.data.length > 0 && (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Policy</th>
                <th className="px-3 py-2 font-medium">Applies to</th>
                <th className="px-3 py-2 font-medium">Keep for</th>
                <th className="px-3 py-2 font-medium">Then</th>
                <th className="px-3 py-2 text-right font-medium">Due now</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {policies.data.map((p) => (
                <tr key={p.id}>
                  <td className="px-3 py-2 font-medium text-slate-800">{p.name}</td>
                  <td className="px-3 py-2 text-slate-600">
                    {p.department?.name ?? 'Every library'}
                    {p.category && <> · {p.category.name}</>}
                  </td>
                  <td className="px-3 py-2">{describeDays(p.retainDays)}</td>
                  <td className="px-3 py-2">{RETENTION_ACTION_LABEL[p.action]}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{p.matchingDocuments}</td>
                  <td className="px-3 py-2">
                    <Badge tone={p.isActive ? 'success' : 'neutral'}>
                      {p.isActive ? 'Active' : 'Paused'}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <Button variant="ghost" onClick={() => setEditing(p)}>
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={save.isPending}
                      onClick={() => save.mutate({ id: p.id, isActive: !p.isActive })}
                    >
                      {p.isActive ? 'Pause' : 'Resume'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <PolicyDialog policy={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}
