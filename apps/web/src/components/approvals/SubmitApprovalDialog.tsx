import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { approvalsApi, useApprovalMutation, useUsableWorkflows } from '../../api/approvals';
import type { DocumentItem } from '../../api/library';
import { FormError } from '../auth/PasswordErrors';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { SelectField } from '../ui/SelectField';
import { Skeleton } from '../ui/Skeleton';

/** "Submit for approval": pick a workflow, give it a title, start step 1. */
export function SubmitApprovalDialog({ item, onClose }: { item: DocumentItem; onClose: () => void }) {
  const navigate = useNavigate();
  const workflows = useUsableWorkflows(item.uuid);
  const [workflowId, setWorkflowId] = useState('');
  const [title, setTitle] = useState(item.name.replace(/\.[^.]+$/, ''));
  const [note, setNote] = useState('');
  const list = workflows.data ?? [];
  const chosen = list.find((w) => String(w.id) === workflowId) ?? list[0];
  const submit = useApprovalMutation(() =>
    approvalsApi.submit(item.uuid, {
      workflowId: Number(chosen?.id),
      title: title.trim(),
      note: note.trim() || null,
    }),
  );

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit.mutate(undefined, { onSuccess: (a) => navigate(`/approvals/${a.uuid}`) });
  };

  return (
    <Dialog
      title="Submit for approval"
      description={`${item.name} · version ${item.currentVersion ?? 1}`}
      onClose={onClose}
    >
      {workflows.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : list.length === 0 ? (
        <Alert tone="info">
          No approval workflow is set up for this document’s library yet. Ask an administrator to create one.
        </Alert>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormError error={submit.error} />
          <SelectField
            label="Workflow"
            value={String(chosen?.id ?? '')}
            onChange={(e) => setWorkflowId(e.target.value)}
            options={list.map((w) => ({ value: String(w.id), label: w.name }))}
          />
          {chosen && (
            <ol className="space-y-1 rounded-[var(--radius-control)] bg-slate-50 p-3 text-sm text-slate-700">
              {chosen.steps.map((s) => (
                <li key={s.order}>
                  <span className="font-medium">
                    {s.order}. {s.name}
                  </span>{' '}
                  <span className="text-slate-500">— {s.approver.label}</span>
                </li>
              ))}
              {chosen.lockDocument && (
                <li className="pt-1 text-xs text-slate-500">The document is locked while it is in review.</li>
              )}
            </ol>
          )}
          <Field
            label="Title"
            value={title}
            maxLength={200}
            required
            onChange={(e) => setTitle(e.target.value)}
          />
          <div className="space-y-1">
            <label htmlFor="approval-note" className="block text-sm font-medium text-slate-700">
              Note for the approvers <span className="font-normal text-slate-500">(optional)</span>
            </label>
            <textarea
              id="approval-note"
              rows={3}
              maxLength={5000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full rounded-[var(--radius-control)] border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={submit.isPending || !title.trim()}>
              {submit.isPending ? 'Submitting…' : 'Submit'}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
