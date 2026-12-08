import { ApprovalsService } from '../approvals/approvals.service.js';
import { LibraryBase } from '../library/library.base.js';
import {
  DOCUMENT_COLUMNS,
  type DocumentDto,
  type DocumentRow,
  type FolderDto,
} from '../library/library.repo.js';
import { SENSITIVE_ACTIONS } from '../notifications/activity.service.js';
import type { Principal } from '../rbac/principal.js';
import { visibleDocumentsQuery, visibleFoldersQuery } from '../rbac/visibility.js';
import { SharingService } from '../sharing/sharing.service.js';

interface PersonRef {
  uuid: string;
  displayName: string;
}

export interface DashboardDto {
  totals: { documents: number; folders: number; storageBytes: number; pendingApprovals: number };
  /** The primary department's quota (null when the user has none, or it is unlimited). */
  quota: { department: string; usedBytes: number; quotaBytes: number } | null;
  recentUploads: DocumentDto[];
  recentlyModified: DocumentDto[];
  sharedWithMe: { folders: FolderDto[]; documents: DocumentDto[] };
  myDepartment: {
    id: number;
    code: string;
    name: string;
    memberCount: number;
    members: (PersonRef & { jobTitle: string | null })[];
    latestDocuments: DocumentDto[];
  } | null;
  recentActivity: {
    id: number;
    action: string;
    actor: PersonRef | null;
    document: { uuid: string; name: string };
    createdAt: string;
  }[];
  activeCollaborators: { document: { uuid: string; name: string }; users: PersonRef[] }[];
}

/** How recent a presence heartbeat must be to count as "editing now". */
export const PRESENCE_WINDOW_MS = 5 * 60_000;
const ACTIVITY_DAYS = 30;
const LIST = 6;

const person = (uuid: string, first: string, last: string): PersonRef => ({
  uuid,
  displayName: `${first} ${last}`,
});

/**
 * GET /dashboard (docs/04 §3.9). Every figure is limited to what the caller can see: the same SQL
 * visibility predicate as browsing and search, so the totals match the library exactly.
 */
export class DashboardService extends LibraryBase {
  private readonly sharing = new SharingService(this.ctx);
  private readonly approvals = new ApprovalsService(this.ctx);

  async forUser(p: Principal, now = new Date()): Promise<DashboardDto> {
    const visibleIds = () => visibleDocumentsQuery(this.db, p, now).select('d.id');
    const presenter = this.presenter(this.resolver(p));

    const [docTotals, folderTotals, uploads, modified, shared, toReview, myDepartment, activity, presence] =
      await Promise.all([
        visibleDocumentsQuery(this.db, p, now)
          .count({ n: 'd.id' })
          .sum({ bytes: 'd.size_bytes' }) as unknown as Promise<{ n: number; bytes: string | null }[]>,
        visibleFoldersQuery(this.db, p, now)
          .whereNotNull('f.parent_id') // library roots aren't folders anyone made
          .count<{ n: number }[]>({ n: 'f.id' }),
        visibleDocumentsQuery(this.db, p, now)
          .orderBy('d.created_at', 'desc')
          .orderBy('d.id', 'desc')
          .limit(LIST)
          .select<DocumentRow[]>(...DOCUMENT_COLUMNS),
        visibleDocumentsQuery(this.db, p, now)
          .whereNotNull('d.last_modified_at')
          .orderBy('d.last_modified_at', 'desc')
          .orderBy('d.id', 'desc')
          .limit(LIST)
          .select<DocumentRow[]>(...DOCUMENT_COLUMNS),
        this.sharing.sharedWithMe(p, LIST),
        this.approvals.toReviewCount(p),
        this.department(p, now),
        this.db('activity_logs as l')
          .join('documents as doc', 'doc.id', 'l.entity_id')
          .leftJoin('users as u', 'u.id', 'l.actor_id')
          .where('l.entity_type', 'document')
          .where('l.created_at', '>=', new Date(now.getTime() - ACTIVITY_DAYS * 86_400_000))
          .whereIn('l.entity_id', visibleIds())
          .orderBy('l.id', 'desc')
          .limit(40)
          .select<
            {
              id: number;
              action: string;
              created_at: Date;
              doc_uuid: string;
              doc_name: string;
              u_uuid: string | null;
              first_name: string | null;
              last_name: string | null;
            }[]
          >(
            'l.id',
            'l.action',
            'l.created_at',
            'doc.uuid as doc_uuid',
            'doc.name as doc_name',
            'u.uuid as u_uuid',
            'u.first_name',
            'u.last_name',
          ),
        this.db('document_collaborators as c')
          .join('documents as doc', 'doc.id', 'c.document_id')
          .join('users as u', 'u.id', 'c.user_id')
          .whereNull('c.disconnected_at')
          .where('c.last_seen_at', '>=', new Date(now.getTime() - PRESENCE_WINDOW_MS))
          .whereIn('c.document_id', visibleIds())
          .orderBy('c.last_seen_at', 'desc')
          .limit(100)
          .select<
            { doc_uuid: string; doc_name: string; uuid: string; first_name: string; last_name: string }[]
          >('doc.uuid as doc_uuid', 'doc.name as doc_name', 'u.uuid', 'u.first_name', 'u.last_name'),
      ]);

    const collaborators = new Map<string, DashboardDto['activeCollaborators'][number]>();
    for (const r of presence) {
      const entry = collaborators.get(r.doc_uuid) ?? {
        document: { uuid: r.doc_uuid, name: r.doc_name },
        users: [],
      };
      if (!entry.users.some((u) => u.uuid === r.uuid))
        entry.users.push(person(r.uuid, r.first_name, r.last_name));
      collaborators.set(r.doc_uuid, entry);
    }

    return {
      totals: {
        documents: Number(docTotals[0]?.n ?? 0),
        folders: Number(folderTotals[0]?.n ?? 0),
        storageBytes: Number(docTotals[0]?.bytes ?? 0),
        pendingApprovals: toReview,
      },
      quota: myDepartment?.quota ?? null,
      recentUploads: await presenter.documents(uploads),
      recentlyModified: await presenter.documents(modified),
      sharedWithMe: { folders: shared.folders, documents: shared.documents },
      myDepartment: myDepartment?.dto ?? null,
      recentActivity: activity
        .filter((r) => !SENSITIVE_ACTIONS.some((re) => re.test(r.action)))
        .slice(0, 10)
        .map((r) => ({
          id: Number(r.id),
          action: r.action,
          actor: r.u_uuid ? person(r.u_uuid, r.first_name ?? '', r.last_name ?? '') : null,
          document: { uuid: r.doc_uuid, name: r.doc_name },
          createdAt: new Date(r.created_at).toISOString(),
        })),
      activeCollaborators: [...collaborators.values()],
    };
  }

  private async department(p: Principal, now: Date) {
    if (p.primaryDepartmentId === null) return null;
    const id = p.primaryDepartmentId;
    const dept = await this.db('departments')
      .where({ id })
      .first<{ id: number; code: string; name: string; storage_quota_bytes: number | string | null }>(
        'id',
        'code',
        'name',
        'storage_quota_bytes',
      );
    if (!dept) return null;
    const members = () => this.db('users').where({ department_id: id, status: 'active' });
    const [count, people, docs, used] = await Promise.all([
      members().count<{ n: number }[]>({ n: 'id' }),
      members()
        .orderBy(['first_name', 'last_name'])
        .limit(8)
        .select<{ uuid: string; first_name: string; last_name: string; job_title: string | null }[]>(
          'uuid',
          'first_name',
          'last_name',
          'job_title',
        ),
      visibleDocumentsQuery(this.db, p, now)
        .where('d.department_id', id)
        .orderBy('d.updated_at', 'desc')
        .orderBy('d.id', 'desc')
        .limit(5)
        .select<DocumentRow[]>(...DOCUMENT_COLUMNS),
      dept.storage_quota_bytes
        ? // Same measure the upload quota check uses: every version of every document, bin included.
          this.db('document_versions as v')
            .join('documents as d', 'd.id', 'v.document_id')
            .where('d.department_id', id)
            .sum<{ total: string | null }[]>({ total: 'v.size_bytes' })
        : Promise.resolve(null),
    ]);
    return {
      quota:
        used && dept.storage_quota_bytes
          ? {
              department: dept.name,
              usedBytes: Number(used[0]?.total ?? 0),
              quotaBytes: Number(dept.storage_quota_bytes),
            }
          : null,
      dto: {
        id: dept.id,
        code: dept.code,
        name: dept.name,
        memberCount: Number(count[0]?.n ?? 0),
        members: people.map((u) => ({
          ...person(u.uuid, u.first_name, u.last_name),
          jobTitle: u.job_title,
        })),
        latestDocuments: await this.presenter(this.resolver(p)).documents(docs),
      },
    };
  }
}
