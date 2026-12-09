import { ArrowDown, ArrowUp, GitBranch, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useDepartments, useGroups, useRoles } from '../../api/admin';
import {
  approvalsApi,
  useApprovalMutation,
  useWorkflows,
  type ApproverType,
  type StepInput,
  type Workflow,
} from '../../api/approvals';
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

interface StepDraft extends StepInput {
  key: number;
  /** Display name of the chosen user (user steps). */
  userName?: string;
}

const TYPE_OPTIONS: { value: ApproverType; label: string }[] = [
  { value: 'department_head', label: 'Department Head' },
  { value: 'role', label: 'Anyone with a role' },
  { value: 'group', label: 'Anyone in a group' },
  { value: 'user', label: 'A specific person' },
];

let nextKey = 1;
const blankStep = (): StepDraft => ({
  key: nextKey++,
  name: 'Department Head review',
  approverType: 'department_head',
  departmentId: null,
  dueInHours: 48,
});

function toDrafts(w: Workflow): StepDraft[] {
  return w.steps.map((s) => ({
    key: nextKey++,
    name: s.name,
    approverType: s.approver.type,
    roleCode: s.approver.role?.code ?? null,
    userUuid: s.approver.user?.uuid ?? null,
    userName: s.approver.user?.displayName,
    groupId: s.approver.group?.id ?? null,
    // Department heads resolved per document are stored without a department.
    departmentId:
      s.approver.type === 'department_head' || s.approver.type === 'role'
        ? (s.approver.department?.id ?? null)
        : null,
    dueInHours: s.dueInHours,
  }));
}

function StepEditor({
  step,
  index,
  count,
  onChange,
  onMove,
  onRemove,
}: {
  step: StepDraft;
  index: number;
  count: number;
  onChange: (s: StepDraft) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  const roles = useRoles();
  const groups = useGroups();
  const departments = useDepartments();
  const deptOptions = [
    { value: '', label: 'The document’s department' },
    ...(departments.data ?? []).map((d) => ({ value: String(d.id), label: d.name })),
  ];
  return (
    <li className="space-y-3 rounded-[var(--radius-control)] border border-slate-200 p-3">
      <div className="flex items-center gap-2">
        <span className="flex size-6 items-center justify-center rounded-full bg-brand-50 text-xs font-semibold text-brand-700">
          {index + 1}
        </span>
        <Field
          label={`Step ${index + 1} name`}
          className="flex-1"
          value={step.name}
          maxLength={120}
          onChange={(e) => onChange({ ...step, name: e.target.value })}
        />
        <div className="flex gap-1 self-end pb-0.5">
          <Button variant="ghost" aria-label="Move step up" disabled={index === 0} onClick={() => onMove(-1)}>
            <ArrowUp className="size-4" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            aria-label="Move step down"
            disabled={index === count - 1}
            onClick={() => onMove(1)}
          >
            <ArrowDown className="size-4" aria-hidden />
          </Button>
          <Button variant="ghost" aria-label="Remove step" disabled={count === 1} onClick={onRemove}>
            <Trash2 className="size-4" aria-hidden />
          </Button>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label="Who approves"
          value={step.approverType}
          options={TYPE_OPTIONS}
          onChange={(e) =>
            onChange({
              ...step,
              approverType: e.target.value as ApproverType,
              roleCode: null,
              userUuid: null,
              userName: undefined,
              groupId: null,
              departmentId: null,
            })
          }
        />
        {step.approverType === 'role' && (
          <SelectField
            label="Role"
            value={step.roleCode ?? ''}
            onChange={(e) => onChange({ ...step, roleCode: e.target.value || null })}
            options={[
              { value: '', label: 'Choose a role…' },
              ...(roles.data ?? [])
                .filter((r) => r.code !== 'viewer')
                .map((r) => ({ value: r.code, label: r.name })),
            ]}
          />
        )}
        {step.approverType === 'group' && (
          <SelectField
            label="Group"
            value={String(step.groupId ?? '')}
            onChange={(e) => onChange({ ...step, groupId: e.target.value ? Number(e.target.value) : null })}
            options={[
              { value: '', label: 'Choose a group…' },
              ...(groups.data ?? []).map((g) => ({ value: String(g.id), label: g.name })),
            ]}
          />
        )}
        {(step.approverType === 'department_head' || step.approverType === 'role') && (
          <SelectField
            label="Department"
            value={String(step.departmentId ?? '')}
            onChange={(e) =>
              onChange({ ...step, departmentId: e.target.value ? Number(e.target.value) : null })
            }
            options={deptOptions}
          />
        )}
        {step.approverType === 'user' && (
          <div className="space-y-1">
            <UserPicker
              label="Person"
              onSelect={(u) => onChange({ ...step, userUuid: u.uuid, userName: u.displayName })}
            />
            {step.userName && <p className="text-xs text-slate-600">Selected: {step.userName}</p>}
          </div>
        )}
        <Field
          label="Due within (hours)"
          type="number"
          min={1}
          max={2160}
          placeholder="No deadline"
          value={step.dueInHours ?? ''}
          onChange={(e) => onChange({ ...step, dueInHours: e.target.value ? Number(e.target.value) : null })}
        />
      </div>
    </li>
  );
}

function WorkflowDialog({ workflow, onClose }: { workflow: Workflow | null; onClose: () => void }) {
  const departments = useDepartments();
  const [name, setName] = useState(workflow?.name ?? '');
  const [description, setDescription] = useState(workflow?.description ?? '');
  const [departmentId, setDepartmentId] = useState(String(workflow?.department?.id ?? ''));
  const [lockDocument, setLockDocument] = useState(workflow?.lockDocument ?? true);
  const [isActive, setIsActive] = useState(workflow?.isActive ?? true);
  const [steps, setSteps] = useState<StepDraft[]>(() => (workflow ? toDrafts(workflow) : [blankStep()]));
  const save = useApprovalMutation(() => {
    const body = {
      name: name.trim(),
      description: description.trim() || null,
      departmentId: departmentId ? Number(departmentId) : null,
      lockDocument,
      isActive,
      steps: steps.map(({ key: _key, userName: _name, ...s }) => ({ ...s, name: s.name.trim() })),
    };
    return workflow ? approvalsApi.updateWorkflow(workflow.id, body) : approvalsApi.createWorkflow(body);
  });
  const move = (i: number, delta: -1 | 1) =>
    setSteps((list) => {
      const next = [...list];
      [next[i], next[i + delta]] = [next[i + delta]!, next[i]!];
      return next;
    });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: onClose });
  };

  return (
    <Dialog title={workflow ? `Edit “${workflow.name}”` : 'New approval workflow'} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError error={save.error} />
        {workflow && workflow.activeApprovals > 0 && (
          <p className="rounded-[var(--radius-control)] bg-slate-50 p-2 text-xs text-slate-600">
            {workflow.activeApprovals} approval(s) in progress keep the steps they were submitted with.
          </p>
        )}
        <Field label="Name" value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} />
        <Field
          label="Description"
          value={description}
          maxLength={500}
          onChange={(e) => setDescription(e.target.value)}
        />
        <SelectField
          label="Available for"
          value={departmentId}
          onChange={(e) => setDepartmentId(e.target.value)}
          options={[
            { value: '', label: 'All departments' },
            ...(departments.data ?? []).map((d) => ({ value: String(d.id), label: `${d.name} only` })),
          ]}
        />
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={lockDocument} onChange={(e) => setLockDocument(e.target.checked)} />
          Lock the document while it is in review
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          Active (can be used for new submissions)
        </label>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-700">Steps, in order</legend>
          <ol className="space-y-2">
            {steps.map((s, i) => (
              <StepEditor
                key={s.key}
                step={s}
                index={i}
                count={steps.length}
                onChange={(next) => setSteps((list) => list.map((x) => (x.key === s.key ? next : x)))}
                onMove={(d) => move(i, d)}
                onRemove={() => setSteps((list) => list.filter((x) => x.key !== s.key))}
              />
            ))}
          </ol>
          {steps.length < 10 && (
            <Button
              variant="secondary"
              onClick={() => setSteps((list) => [...list, { ...blankStep(), name: '' }])}
            >
              <Plus className="size-4" aria-hidden /> Add step
            </Button>
          )}
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={save.isPending || !name.trim()}>
            {save.isPending ? 'Saving…' : 'Save workflow'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Administration › Approval workflows. */
export function WorkflowsPage() {
  const workflows = useWorkflows();
  const [editing, setEditing] = useState<Workflow | 'new' | null>(null);
  return (
    <>
      <div className="mb-4 flex items-center gap-3">
        <p className="flex-1 text-sm text-slate-600">
          Templates people choose from when they submit a document. Each step is decided by its approvers in
          order.
        </p>
        <Button onClick={() => setEditing('new')}>
          <Plus className="size-4" aria-hidden /> New workflow
        </Button>
      </div>
      {workflows.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : workflows.isError ? (
        <ErrorState error={workflows.error} onRetry={() => void workflows.refetch()} />
      ) : workflows.data.length === 0 ? (
        <EmptyState icon={GitBranch} title="No approval workflows yet">
          Create one so people can submit documents for approval.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {workflows.data.map((w) => (
            <li
              key={w.id}
              className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-4 shadow-card"
            >
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold text-slate-900">{w.name}</h2>
                <Badge>{w.department ? w.department.name : 'All departments'}</Badge>
                {!w.isActive && <Badge tone="warning">Inactive</Badge>}
                {w.lockDocument && <Badge>Locks document</Badge>}
                {w.activeApprovals > 0 && <Badge tone="brand">{w.activeApprovals} in progress</Badge>}
                <Button variant="secondary" className="ml-auto" onClick={() => setEditing(w)}>
                  Edit
                </Button>
              </div>
              {w.description && <p className="mt-1 text-sm text-slate-600">{w.description}</p>}
              <ol className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                {w.steps.map((s, i) => (
                  <li key={s.order} className="flex items-center gap-2">
                    {i > 0 && <span className="text-slate-400">→</span>}
                    <span className="rounded-[var(--radius-control)] bg-slate-50 px-2 py-1">
                      <span className="font-medium text-slate-800">{s.name}</span>
                      <span className="text-slate-500"> · {s.approver.label}</span>
                      {s.dueInHours ? <span className="text-slate-500"> · {s.dueInHours} h</span> : null}
                    </span>
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <WorkflowDialog workflow={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      )}
    </>
  );
}
