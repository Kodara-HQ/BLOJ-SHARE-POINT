import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPatch, apiPost } from './client';
import { libraryKeys, type DocumentItem } from './library';

export type ApprovalStatus = 'in_progress' | 'approved' | 'rejected' | 'changes_requested' | 'cancelled';
export type StepStatus = 'waiting' | 'pending' | 'approved' | 'rejected' | 'changes_requested' | 'skipped';
export type ApproverType = 'department_head' | 'role' | 'user' | 'group';
export type Decision = 'approve' | 'reject' | 'request_changes';
export type Box = 'to-review' | 'mine' | 'all';

interface UserRef {
  uuid: string;
  displayName: string;
}

export interface Approver {
  type: ApproverType;
  role: { code: string; name: string } | null;
  user: UserRef | null;
  group: { id: number; name: string } | null;
  department: { id: number; name: string; code: string } | null;
  label: string;
}

export interface Workflow {
  id: number;
  name: string;
  description: string | null;
  department: { id: number; name: string; code: string } | null;
  lockDocument: boolean;
  isActive: boolean;
  activeApprovals: number;
  steps: { order: number; name: string; approver: Approver; dueInHours: number | null }[];
}

export interface StepInput {
  name: string;
  approverType: ApproverType;
  roleCode?: string | null;
  userUuid?: string | null;
  groupId?: number | null;
  departmentId?: number | null;
  dueInHours?: number | null;
}

export interface WorkflowInput {
  name: string;
  description: string | null;
  departmentId: number | null;
  lockDocument: boolean;
  isActive: boolean;
  steps: StepInput[];
}

export interface ApprovalSummary {
  uuid: string;
  title: string;
  status: ApprovalStatus;
  document: { uuid: string; name: string; extension: string } | null;
  workflow: { id: number; name: string };
  submittedBy: UserRef | null;
  submittedAt: string;
  completedAt: string | null;
  versionNumber: number;
  stepCount: number;
  currentStep: { order: number; name: string; approver: string; dueAt: string | null } | null;
}

export interface ApprovalDetail extends ApprovalSummary {
  note: string | null;
  steps: {
    id: number;
    order: number;
    name: string;
    status: StepStatus;
    approver: Approver;
    decidedBy: UserRef | null;
    decidedAt: string | null;
    dueAt: string | null;
  }[];
  comments: {
    id: number;
    action: 'submit' | 'comment' | 'approve' | 'reject' | 'request_changes' | 'cancel' | 'resubmit';
    comment: string | null;
    user: UserRef | null;
    stepName: string | null;
    createdAt: string;
  }[];
  documentDetail: DocumentItem | null;
  isCurrentVersion: boolean;
  lockDocument: boolean;
  canDecide: boolean;
  canCancel: boolean;
  canResubmit: boolean;
}

export const approvalKeys = {
  all: ['approvals'] as const,
  list: (box: Box) => ['approvals', 'list', box] as const,
  count: ['approvals', 'count'] as const,
  detail: (uuid: string) => ['approvals', 'detail', uuid] as const,
  forDocument: (uuid: string) => ['approvals', 'document', uuid] as const,
  workflows: ['approvals', 'workflows'] as const,
  usable: (docUuid: string) => ['approvals', 'workflows', 'usable', docUuid] as const,
};

export const STATUS_LABEL: Record<ApprovalStatus, string> = {
  in_progress: 'In review',
  approved: 'Approved',
  rejected: 'Rejected',
  changes_requested: 'Changes requested',
  cancelled: 'Cancelled',
};
export const STATUS_TONE = {
  in_progress: 'brand',
  approved: 'success',
  rejected: 'danger',
  changes_requested: 'warning',
  cancelled: 'neutral',
} as const satisfies Record<ApprovalStatus, string>;

export const useApprovals = (box: Box) =>
  useQuery({
    queryKey: approvalKeys.list(box),
    queryFn: () => apiGet<ApprovalSummary[]>(`/approvals?box=${box}`),
  });
export const useApprovalCount = () =>
  useQuery({
    queryKey: approvalKeys.count,
    queryFn: () => apiGet<{ toReview: number }>('/approvals/count'),
    refetchInterval: 60_000,
    select: (r) => r.toReview,
  });
export const useApproval = (uuid: string) =>
  useQuery({
    queryKey: approvalKeys.detail(uuid),
    queryFn: () => apiGet<ApprovalDetail>(`/approvals/${uuid}`),
  });
export const useDocumentApprovals = (docUuid: string) =>
  useQuery({
    queryKey: approvalKeys.forDocument(docUuid),
    queryFn: () => apiGet<ApprovalSummary[]>(`/documents/${docUuid}/approvals`),
  });
export const useWorkflows = () =>
  useQuery({ queryKey: approvalKeys.workflows, queryFn: () => apiGet<Workflow[]>('/approval-workflows') });
export const useUsableWorkflows = (docUuid: string) =>
  useQuery({
    queryKey: approvalKeys.usable(docUuid),
    queryFn: () => apiGet<Workflow[]>(`/approval-workflows?documentUuid=${docUuid}`),
  });

/** Approval changes also change documents (status, lock), so both caches refresh. */
export function useApprovalMutation<TVars, TResult = unknown>(fn: (vars: TVars) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: approvalKeys.all });
      await queryClient.invalidateQueries({ queryKey: libraryKeys.all });
    },
  });
}

export const approvalsApi = {
  submit: (docUuid: string, body: { workflowId: number; title: string; note: string | null }) =>
    apiPost<ApprovalDetail>(`/documents/${docUuid}/approvals`, body),
  decide: (uuid: string, action: Decision, comment: string | null) =>
    apiPost<ApprovalDetail>(`/approvals/${uuid}/decision`, { action, comment }),
  comment: (uuid: string, comment: string) =>
    apiPost<ApprovalDetail>(`/approvals/${uuid}/comments`, { comment }),
  cancel: (uuid: string, comment: string | null) =>
    apiPost<ApprovalDetail>(`/approvals/${uuid}/cancel`, { comment }),
  resubmit: (uuid: string, comment: string | null) =>
    apiPost<ApprovalDetail>(`/approvals/${uuid}/resubmit`, { comment }),
  createWorkflow: (body: WorkflowInput) => apiPost<Workflow>('/approval-workflows', body),
  updateWorkflow: (id: number, body: Partial<WorkflowInput>) =>
    apiPatch<Workflow>(`/approval-workflows/${id}`, body),
};
