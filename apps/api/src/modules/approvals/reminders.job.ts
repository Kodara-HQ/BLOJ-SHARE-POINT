import type { AppContext } from '../../context.js';
import { ApprovalsService } from './approvals.service.js';
import type { ApproverColumns } from './workflows.service.js';

/**
 * Overdue approval steps (a due time set in the workflow has passed): their approvers get one
 * `approval.overdue` reminder. Returns the number of steps reminded.
 */
export async function remindOverdueApprovals(ctx: AppContext, now = new Date()): Promise<number> {
  const steps = await ctx
    .db('approval_steps as s')
    .join('approvals as a', 'a.id', 's.approval_id')
    .where({ 's.status': 'pending', 'a.status': 'in_progress' })
    .whereNull('s.reminded_at')
    .where('s.due_at', '<=', now)
    .limit(200)
    .select<
      (ApproverColumns & {
        id: number;
        name: string;
        approval_uuid: string;
        title: string;
        submitted_by: number;
      })[]
    >(
      's.id',
      's.name',
      's.approver_type',
      's.approver_role_id',
      's.approver_user_id',
      's.approver_group_id',
      's.approver_department_id',
      'a.uuid as approval_uuid',
      'a.title',
      'a.submitted_by',
    );
  const service = new ApprovalsService(ctx);
  let reminded = 0;
  for (const step of steps) {
    // Claim first, so two overlapping runs never remind twice.
    const claimed = await ctx
      .db('approval_steps')
      .where({ id: step.id })
      .whereNull('reminded_at')
      .update({ reminded_at: now });
    if (!claimed) continue;
    const to = (await service.assignees(step)).filter((id) => id !== step.submitted_by);
    await ctx.notifications.notify(to, {
      type: 'approval.overdue',
      title: `Overdue: “${step.title}” is waiting for your review`,
      body: `Step “${step.name}” is past its due time.`,
      entityType: 'approval',
      entityUuid: step.approval_uuid,
    });
    reminded++;
  }
  return reminded;
}
