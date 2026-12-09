import clsx from 'clsx';
import {
  ArrowLeft,
  Check,
  CheckSquare,
  Circle,
  CircleDot,
  FilePen,
  MessageSquare,
  RotateCcw,
  Undo2,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import {
  approvalsApi,
  STATUS_LABEL,
  STATUS_TONE,
  useApproval,
  useApprovalMutation,
  useApprovals,
  type ApprovalDetail,
  type ApprovalSummary,
  type Box,
  type Decision,
  type StepStatus,
} from '../../api/approvals';
import { opensInEditor, useEditorEnabled } from '../../api/editor';
import { downloadDocument, formatDate, formatDateTime } from '../../api/library';
import { useMe } from '../../auth/context';
import { can } from '../../auth/permissions';
import { FormError } from '../../components/auth/PasswordErrors';
import { FileIcon } from '../../components/library/FileIcon';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { Skeleton } from '../../components/ui/Skeleton';

const isOverdue = (iso: string | null) => Boolean(iso && new Date(iso).getTime() < Date.now());

function StatusBadge({ status }: { status: ApprovalSummary['status'] }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

const TABS: { box: Box; label: string }[] = [
  { box: 'to-review', label: 'To review' },
  { box: 'mine', label: 'Submitted by me' },
  { box: 'all', label: 'All' },
];

/** /approvals — To review · Submitted by me · All (workflow administrators). */
export function ApprovalsPage() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const tabs = TABS.filter((t) => t.box !== 'all' || can(me, 'admin.workflows.manage'));
  const box = (tabs.find((t) => t.box === params.get('box'))?.box ?? 'to-review') as Box;
  const list = useApprovals(box);

  return (
    <>
      <h1 className="mb-4 text-2xl font-bold tracking-tight text-brand-700">Approvals</h1>
      <div role="tablist" className="mb-4 flex gap-1 border-b border-slate-200">
        {tabs.map((t) => (
          <button
            key={t.box}
            type="button"
            role="tab"
            aria-selected={box === t.box}
            onClick={() => setParams({ box: t.box })}
            className={clsx(
              '-mb-px border-b-2 px-3 py-2 text-sm font-medium',
              box === t.box
                ? 'border-brand-600 text-brand-700'
                : 'border-transparent text-slate-600 hover:text-slate-900',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      {list.isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <EmptyState
          icon={CheckSquare}
          title={box === 'to-review' ? 'Nothing waiting for you' : 'No approvals yet'}
        >
          {box === 'to-review'
            ? 'When a document needs your decision, it shows up here.'
            : 'Submit a document for approval from its ⋯ menu.'}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-2">Document</th>
                <th className="px-4 py-2">Workflow</th>
                <th className="px-4 py-2">Current step</th>
                <th className="px-4 py-2">{box === 'mine' ? 'Submitted' : 'Submitted by'}</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.map((a) => (
                <tr key={a.uuid} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5">
                    <Link
                      to={`/approvals/${a.uuid}`}
                      className="flex items-center gap-2 font-medium text-slate-900 hover:underline"
                    >
                      <FileIcon filename={a.document?.name ?? 'file'} size="sm" />
                      <span className="min-w-0">
                        <span className="block truncate">{a.title}</span>
                        <span className="block truncate text-xs font-normal text-slate-500">
                          {a.document?.name ?? 'Deleted document'} · v{a.versionNumber}
                        </span>
                      </span>
                    </Link>
                  </td>
                  <td className="px-4 py-2.5 text-slate-700">{a.workflow.name}</td>
                  <td className="px-4 py-2.5 text-slate-700">
                    {a.currentStep ? (
                      <>
                        <span className="block">
                          {a.currentStep.order}/{a.stepCount} · {a.currentStep.name}
                        </span>
                        {a.currentStep.dueAt && (
                          <span
                            className={clsx(
                              'block text-xs',
                              isOverdue(a.currentStep.dueAt) ? 'font-medium text-red-700' : 'text-slate-500',
                            )}
                          >
                            {isOverdue(a.currentStep.dueAt) ? 'Overdue since' : 'Due'}{' '}
                            {formatDateTime(a.currentStep.dueAt)}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-slate-700">
                    {box !== 'mine' && <span className="block">{a.submittedBy?.displayName ?? '—'}</span>}
                    <span className={box === 'mine' ? '' : 'text-xs text-slate-500'}>
                      {formatDate(a.submittedAt)}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={a.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

const STEP_ICON: Record<StepStatus, { icon: typeof Check; className: string; label: string }> = {
  waiting: { icon: Circle, className: 'border-slate-300 text-slate-400 bg-white', label: 'Waiting' },
  pending: {
    icon: CircleDot,
    className: 'border-brand-600 text-brand-700 bg-brand-50',
    label: 'Waiting for decision',
  },
  approved: { icon: Check, className: 'border-emerald-600 bg-emerald-600 text-white', label: 'Approved' },
  rejected: { icon: X, className: 'border-red-600 bg-red-600 text-white', label: 'Rejected' },
  changes_requested: {
    icon: Undo2,
    className: 'border-amber-500 bg-amber-500 text-white',
    label: 'Changes requested',
  },
  skipped: { icon: Circle, className: 'border-slate-200 text-slate-300 bg-white', label: 'Skipped' },
};

function Stepper({ approval }: { approval: ApprovalDetail }) {
  return (
    <ol className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-0">
      {approval.steps.map((s, i) => {
        const st = STEP_ICON[s.status];
        const Icon = st.icon;
        return (
          <li key={s.id} className="flex flex-1 items-start gap-3 sm:flex-col sm:items-center sm:text-center">
            <div className="flex w-full items-center sm:justify-center">
              <span
                className={clsx('hidden h-0.5 flex-1 sm:block', i === 0 ? 'invisible' : 'bg-slate-200')}
              />
              <span
                className={clsx(
                  'flex size-8 shrink-0 items-center justify-center rounded-full border-2',
                  st.className,
                )}
                title={st.label}
              >
                <Icon className="size-4" aria-hidden />
                <span className="sr-only">{st.label}</span>
              </span>
              <span
                className={clsx(
                  'hidden h-0.5 flex-1 sm:block',
                  i === approval.steps.length - 1 ? 'invisible' : 'bg-slate-200',
                )}
              />
            </div>
            <div className="min-w-0 sm:mt-2 sm:px-2">
              <p className="text-sm font-medium text-slate-900">{s.name}</p>
              <p className="text-xs text-slate-500">{s.approver.label}</p>
              {s.decidedBy && (
                <p className="text-xs text-slate-500">
                  {st.label} by {s.decidedBy.displayName}, {formatDateTime(s.decidedAt)}
                </p>
              )}
              {s.status === 'pending' && s.dueAt && (
                <p
                  className={clsx(
                    'text-xs',
                    isOverdue(s.dueAt) ? 'font-medium text-red-700' : 'text-slate-500',
                  )}
                >
                  Due {formatDateTime(s.dueAt)}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const ACTION_TEXT: Record<ApprovalDetail['comments'][number]['action'], string> = {
  submit: 'submitted for approval',
  comment: 'commented',
  approve: 'approved',
  reject: 'rejected',
  request_changes: 'requested changes',
  cancel: 'cancelled the approval',
  resubmit: 'resubmitted',
};

function DecisionDialog({
  approval,
  action,
  onClose,
}: {
  approval: ApprovalDetail;
  action: Decision;
  onClose: () => void;
}) {
  const [comment, setComment] = useState('');
  const decide = useApprovalMutation(() =>
    approvalsApi.decide(approval.uuid, action, comment.trim() || null),
  );
  const needsComment = action !== 'approve';
  const label = { approve: 'Approve', reject: 'Reject', request_changes: 'Request changes' }[action];
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    decide.mutate(undefined, { onSuccess: onClose });
  };
  return (
    <Dialog title={`${label}: ${approval.title}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError error={decide.error} />
        <div className="space-y-1">
          <label htmlFor="decision-comment" className="block text-sm font-medium text-slate-700">
            Comment{' '}
            {needsComment ? (
              <span className="font-normal text-slate-500">(required)</span>
            ) : (
              <span className="font-normal text-slate-500">(optional)</span>
            )}
          </label>
          <textarea
            id="decision-comment"
            rows={4}
            maxLength={5000}
            value={comment}
            required={needsComment}
            onChange={(e) => setComment(e.target.value)}
            className="w-full rounded-[var(--radius-control)] border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
          />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant={action === 'reject' ? 'danger' : 'primary'}
            disabled={decide.isPending || (needsComment && !comment.trim())}
          >
            {label}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** /approvals/:uuid — stepper, document, decision buttons and the comment thread. */
export function ApprovalDetailPage() {
  const { uuid = '' } = useParams();
  const approval = useApproval(uuid);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [comment, setComment] = useState('');
  const addComment = useApprovalMutation(() => approvalsApi.comment(uuid, comment.trim()));
  const cancel = useApprovalMutation(() => approvalsApi.cancel(uuid, null));
  const resubmit = useApprovalMutation(() => approvalsApi.resubmit(uuid, null));
  const [confirmCancel, setConfirmCancel] = useState(false);
  const editor = useEditorEnabled();

  if (approval.isPending) return <Skeleton className="h-64 w-full" />;
  if (approval.isError) return <ErrorState error={approval.error} onRetry={() => void approval.refetch()} />;
  const a = approval.data;
  const doc = a.documentDetail;

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Link
        to="/approvals"
        className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> Approvals
      </Link>
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-brand-700">{a.title}</h1>
            <StatusBadge status={a.status} />
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {a.workflow.name} · submitted by {a.submittedBy?.displayName ?? 'someone'} on{' '}
            {formatDateTime(a.submittedAt)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {a.canDecide && (
            <>
              <Button onClick={() => setDecision('approve')}>
                <Check className="size-4" aria-hidden /> Approve
              </Button>
              <Button variant="secondary" onClick={() => setDecision('request_changes')}>
                <Undo2 className="size-4" aria-hidden /> Request changes
              </Button>
              <Button variant="secondary" onClick={() => setDecision('reject')}>
                <X className="size-4" aria-hidden /> Reject
              </Button>
            </>
          )}
          {a.canResubmit && (
            <Button onClick={() => resubmit.mutate(undefined)} disabled={resubmit.isPending}>
              <RotateCcw className="size-4" aria-hidden /> Resubmit latest version
            </Button>
          )}
          {a.canCancel && (
            <Button variant="ghost" onClick={() => setConfirmCancel(true)}>
              Cancel approval
            </Button>
          )}
        </div>
      </header>
      <FormError error={resubmit.error ?? cancel.error} />
      {a.status === 'changes_requested' && a.canResubmit && (
        <Alert tone="warning">
          Changes were requested. Update the document (it is unlocked), then resubmit: the newest version goes
          back to step 1.
        </Alert>
      )}

      <section className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-5 shadow-card">
        <Stepper approval={a} />
      </section>

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <section className="rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card">
          <h2 className="flex items-center gap-2 border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-900">
            <MessageSquare className="size-4" aria-hidden /> Activity
          </h2>
          <ol className="divide-y divide-slate-100">
            {a.comments.map((c) => (
              <li key={c.id} className="px-4 py-3">
                <p className="text-sm text-slate-700">
                  <span className="font-medium text-slate-900">{c.user?.displayName ?? 'Someone'}</span>{' '}
                  {ACTION_TEXT[c.action]}
                  {c.stepName && c.action !== 'comment' ? ` (${c.stepName})` : ''}
                  <span className="text-xs text-slate-500"> · {formatDateTime(c.createdAt)}</span>
                </p>
                {c.comment && <p className="mt-1 text-sm whitespace-pre-wrap text-slate-800">{c.comment}</p>}
              </li>
            ))}
          </ol>
          <form
            className="space-y-2 border-t border-slate-200 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              addComment.mutate(undefined, { onSuccess: () => setComment('') });
            }}
          >
            <FormError error={addComment.error} />
            <label htmlFor="approval-comment" className="sr-only">
              Add a comment
            </label>
            <textarea
              id="approval-comment"
              rows={2}
              maxLength={5000}
              placeholder="Add a comment…"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              className="w-full rounded-[var(--radius-control)] border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
            />
            <div className="flex justify-end">
              <Button type="submit" variant="secondary" disabled={!comment.trim() || addComment.isPending}>
                Comment
              </Button>
            </div>
          </form>
        </section>

        <aside className="space-y-3 rounded-[var(--radius-card)] border border-slate-200/70 bg-white p-4 text-sm shadow-card">
          <h2 className="font-semibold text-slate-900">Document</h2>
          {doc ? (
            <>
              <div className="flex items-center gap-2">
                <FileIcon filename={doc.name} size="sm" />
                <span className="min-w-0 truncate font-medium text-slate-900" title={doc.name}>
                  {doc.name}
                </span>
              </div>
              <p className="text-slate-600">
                Version under review: <span className="font-medium">v{a.versionNumber}</span>
                {!a.isCurrentVersion && (
                  <span className="block text-xs text-amber-700">
                    The document has changed since (now v{doc.currentVersion}).
                  </span>
                )}
              </p>
              {a.lockDocument && a.status === 'in_progress' && (
                <p className="text-xs text-slate-500">Locked for editing while in review.</p>
              )}
              <div className="flex flex-wrap gap-2 pt-1">
                {editor && opensInEditor(doc) && (
                  <Link
                    to={`/documents/${doc.uuid}/edit?mode=view`}
                    className="inline-flex h-9 items-center gap-2 rounded-[var(--radius-control)] border border-slate-300 px-3 font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <FilePen className="size-4" aria-hidden /> Open
                  </Link>
                )}
                {doc.effectivePermissions.includes('document.download') && (
                  <Button variant="secondary" onClick={() => void downloadDocument(doc.uuid)}>
                    Download
                  </Button>
                )}
                <Link
                  to={`/folders/${doc.folderUuid}`}
                  className="inline-flex h-9 items-center rounded-[var(--radius-control)] px-3 font-medium text-slate-600 hover:bg-slate-50"
                >
                  Show in folder
                </Link>
              </div>
            </>
          ) : (
            <p className="text-slate-500">This document was deleted or you no longer have access to it.</p>
          )}
          {a.note && (
            <>
              <h3 className="pt-2 font-semibold text-slate-900">Submitter’s note</h3>
              <p className="whitespace-pre-wrap text-slate-700">{a.note}</p>
            </>
          )}
        </aside>
      </div>

      {decision && <DecisionDialog approval={a} action={decision} onClose={() => setDecision(null)} />}
      {confirmCancel && (
        <Dialog title="Cancel this approval?" onClose={() => setConfirmCancel(false)}>
          <p className="text-sm text-slate-600">
            The approval stops here and the document is unlocked. You can submit it again later.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirmCancel(false)}>
              Keep it
            </Button>
            <Button
              variant="danger"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate(undefined, { onSuccess: () => setConfirmCancel(false) })}
            >
              Cancel approval
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
