import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Download, History, Lock, RotateCcw, Upload, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { STATUS_LABEL, STATUS_TONE, useDocumentApprovals } from '../../api/approvals';
import { errorMessage } from '../../api/client';
import {
  can,
  downloadDocument,
  formatBytes,
  formatDate,
  formatDateTime,
  libraryApi,
  libraryKeys,
  uploadNewVersion,
  useCategories,
  useDocument,
  useLibraryMutation,
  useVersions,
  type DocumentItem,
  type Version,
} from '../../api/library';
import { FormError } from '../auth/PasswordErrors';
import { Alert } from '../ui/Alert';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { ErrorState } from '../ui/ErrorState';
import { SelectField } from '../ui/SelectField';
import { Skeleton } from '../ui/Skeleton';
import { FileIcon } from './FileIcon';
import { useActivity, type ActivityEntry } from '../../api/notifications';
import { useDocumentLive } from '../../realtime/useDocumentLive';

const TAB_LABEL = {
  info: 'Info',
  versions: 'Versions',
  approvals: 'Approvals',
  activity: 'Activity',
} as const;

const SOURCE_LABEL: Record<Version['source'], string> = {
  upload: 'Uploaded',
  onlyoffice: 'Edited online',
  restore: 'Restored',
  copy: 'Copied',
};

const DOC_STATUS: Record<
  DocumentItem['status'],
  { label: string; tone: 'neutral' | 'brand' | 'success' | 'danger' }
> = {
  draft: { label: 'Draft', tone: 'neutral' },
  in_review: { label: 'In review', tone: 'brand' },
  approved: { label: 'Approved', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'danger' },
  archived: { label: 'Archived', tone: 'neutral' },
};

function InfoTab({ doc }: { doc: DocumentItem }) {
  const categories = useCategories();
  const editable = can(doc, 'document.edit');
  const [description, setDescription] = useState(doc.description ?? '');
  const [tags, setTags] = useState(doc.tags.join(', '));
  const [categoryId, setCategoryId] = useState(doc.category ? String(doc.category.id) : '');
  const [saved, setSaved] = useState(false);
  const save = useLibraryMutation(() =>
    libraryApi.updateDocument(doc.uuid, {
      description: description.trim() || null,
      tags: tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      categoryId: categoryId ? Number(categoryId) : null,
    }),
  );
  const descriptionId = useId();
  const tagsId = useId();

  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 text-sm">
        <dt className="text-slate-500">Type</dt>
        <dd>
          {doc.extension.toUpperCase()} · {formatBytes(doc.sizeBytes)}
        </dd>
        <dt className="text-slate-500">Owner</dt>
        <dd>{doc.owner?.displayName ?? '—'}</dd>
        <dt className="text-slate-500">Location</dt>
        <dd>
          {doc.department
            ? doc.department.name
            : doc.library === 'company'
              ? 'Company documents'
              : 'Personal'}
        </dd>
        <dt className="text-slate-500">Modified</dt>
        <dd>
          {formatDateTime(doc.lastModifiedAt)}
          {doc.lastModifiedBy && ` by ${doc.lastModifiedBy.displayName}`}
        </dd>
        <dt className="text-slate-500">Created</dt>
        <dd>{formatDateTime(doc.createdAt)}</dd>
        <dt className="text-slate-500">Version</dt>
        <dd>
          v{doc.currentVersion ?? 1} of {doc.versionCount}
        </dd>
        <dt className="text-slate-500">Status</dt>
        <dd>
          <Badge tone={DOC_STATUS[doc.status].tone}>{DOC_STATUS[doc.status].label}</Badge>
        </dd>
      </dl>

      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setSaved(false);
          save.mutate(undefined, { onSuccess: () => setSaved(true) });
        }}
      >
        <FormError error={save.error} />
        {saved && <Alert tone="success">Details saved.</Alert>}
        <div className="space-y-1">
          <label htmlFor={descriptionId} className="block text-sm font-medium text-slate-700">
            Description
          </label>
          <textarea
            id={descriptionId}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={!editable}
            rows={3}
            maxLength={5000}
            className="w-full rounded-[var(--radius-control)] border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none disabled:bg-slate-50"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={tagsId} className="block text-sm font-medium text-slate-700">
            Tags
          </label>
          <input
            id={tagsId}
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            disabled={!editable}
            placeholder="e.g. budget, 2026"
            aria-describedby={`${tagsId}-hint`}
            className="h-10 w-full rounded-[var(--radius-control)] border border-slate-300 px-3 text-sm focus:border-brand-500 focus:outline-none disabled:bg-slate-50"
          />
          <p id={`${tagsId}-hint`} className="text-xs text-slate-500">
            Separate tags with commas.
          </p>
        </div>
        <SelectField
          label="Category"
          value={categoryId}
          disabled={!editable}
          onChange={(e) => setCategoryId(e.target.value)}
          options={[
            { value: '', label: 'None' },
            ...(categories.data ?? []).map((c) => ({ value: String(c.id), label: c.name })),
          ]}
        />
        {editable && (
          <Button type="submit" disabled={save.isPending}>
            Save details
          </Button>
        )}
      </form>
    </div>
  );
}

function NewVersionDialog({ doc, onClose }: { doc: DocumentItem; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileId = useId();

  async function submit() {
    if (!file) return;
    setError(null);
    setProgress(0);
    try {
      await uploadNewVersion(doc.uuid, file, note.trim(), setProgress);
      await queryClient.invalidateQueries({ queryKey: libraryKeys.all });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setProgress(null);
    }
  }

  return (
    <Dialog
      title="Upload a new version"
      description={`The new file must also be a .${doc.extension} file. Earlier versions are kept.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!file || progress !== null} onClick={() => void submit()}>
            {progress === null
              ? 'Upload'
              : progress >= 1
                ? 'Scanning…'
                : `Uploading ${Math.round(progress * 100)}%`}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {error && <Alert tone="error">{error}</Alert>}
        <div className="space-y-1">
          <label htmlFor={fileId} className="block text-sm font-medium text-slate-700">
            File
          </label>
          <input
            id={fileId}
            type="file"
            accept={`.${doc.extension}`}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block w-full text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${fileId}-note`} className="block text-sm font-medium text-slate-700">
            What changed? (optional)
          </label>
          <input
            id={`${fileId}-note`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={1000}
            className="h-10 w-full rounded-[var(--radius-control)] border border-slate-300 px-3 text-sm focus:border-brand-500 focus:outline-none"
          />
        </div>
      </div>
    </Dialog>
  );
}

function VersionsTab({ doc }: { doc: DocumentItem }) {
  const versions = useVersions(doc.uuid);
  const [uploading, setUploading] = useState(false);
  const [restoring, setRestoring] = useState<Version | null>(null);
  const restore = useLibraryMutation((v: Version) => libraryApi.restoreVersion(doc.uuid, v.id));
  const [error, setError] = useState<string | null>(null);
  const canAddVersion = can(doc, 'document.edit');
  const canRestore = can(doc, 'document.restore_version') && !doc.isLocked;

  if (versions.isPending) return <Skeleton className="h-48 w-full" />;
  if (versions.isError) return <ErrorState error={versions.error} onRetry={() => void versions.refetch()} />;
  return (
    <div className="space-y-3">
      {error && <Alert tone="error">{error}</Alert>}
      {canAddVersion && (
        <Button variant="secondary" onClick={() => setUploading(true)}>
          <Upload className="size-4" aria-hidden /> Upload new version
        </Button>
      )}
      <ol className="space-y-2">
        {versions.data.map((v) => (
          <li key={v.id} className="rounded-[var(--radius-control)] border border-slate-200 p-3 text-sm">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-slate-900">v{v.versionNumber}</span>
              {v.isCurrent && <Badge tone="brand">Current</Badge>}
              {v.approved && <Badge tone="success">Approved</Badge>}
              <span className="text-slate-500">
                {SOURCE_LABEL[v.source]}
                {v.restoredFromVersion ? ` from v${v.restoredFromVersion}` : ''}
              </span>
              <span className="ml-auto text-xs text-slate-500">{formatBytes(v.sizeBytes)}</span>
            </div>
            <p className="mt-1 text-slate-600">
              {v.modifiedBy?.displayName ?? 'Unknown'} · {formatDateTime(v.createdAt)}
            </p>
            {v.changeDescription && <p className="mt-1 text-slate-700">{v.changeDescription}</p>}
            <div className="mt-2 flex gap-2">
              {can(doc, 'document.download') && (
                <Button
                  variant="ghost"
                  className="h-7 px-2"
                  onClick={() =>
                    downloadDocument(doc.uuid, v.id).catch((err: unknown) => setError(errorMessage(err)))
                  }
                >
                  <Download className="size-3.5" aria-hidden /> Download
                </Button>
              )}
              {canRestore && !v.isCurrent && (
                <Button variant="ghost" className="h-7 px-2" onClick={() => setRestoring(v)}>
                  <RotateCcw className="size-3.5" aria-hidden /> Restore
                </Button>
              )}
            </div>
          </li>
        ))}
      </ol>
      {uploading && <NewVersionDialog doc={doc} onClose={() => setUploading(false)} />}
      {restoring && (
        <Dialog
          title={`Restore version ${restoring.versionNumber}?`}
          description={`This creates v${(versions.data[0]?.versionNumber ?? 0) + 1} with the contents of v${restoring.versionNumber}. Nothing is deleted.`}
          onClose={() => setRestoring(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setRestoring(null)}>
                Cancel
              </Button>
              <Button
                disabled={restore.isPending}
                onClick={() => restore.mutate(restoring, { onSuccess: () => setRestoring(null) })}
              >
                Restore
              </Button>
            </>
          }
        >
          <FormError error={restore.error} />
        </Dialog>
      )}
    </div>
  );
}

function ApprovalsTab({ doc }: { doc: DocumentItem }) {
  const approvals = useDocumentApprovals(doc.uuid);
  if (approvals.isPending) return <Skeleton className="h-24 w-full" />;
  if (approvals.isError)
    return <ErrorState error={approvals.error} onRetry={() => void approvals.refetch()} />;
  if (!approvals.data.length) {
    return <p className="text-sm text-slate-500">This document hasn’t been submitted for approval.</p>;
  }
  return (
    <ul className="space-y-2">
      {approvals.data.map((a) => (
        <li key={a.uuid}>
          <Link
            to={`/approvals/${a.uuid}`}
            className="block rounded-[var(--radius-control)] border border-slate-200 p-3 hover:bg-slate-50"
          >
            <span className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{a.title}</span>
              <Badge tone={STATUS_TONE[a.status]}>{STATUS_LABEL[a.status]}</Badge>
            </span>
            <span className="mt-1 block text-xs text-slate-500">
              v{a.versionNumber} · {a.workflow.name} · {formatDate(a.submittedAt)}
              {a.currentStep ? ` · step ${a.currentStep.order}/${a.stepCount}: ${a.currentStep.name}` : ''}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Plain-language line for one audit entry. */
function describeActivity(e: ActivityEntry): string {
  const d = e.details ?? {};
  const v = typeof d.versionNumber === 'number' ? ` (v${d.versionNumber})` : '';
  const who = (x: unknown) =>
    x && typeof x === 'object' && 'name' in x ? String((x as { name: unknown }).name) : 'someone';
  switch (e.action) {
    case 'document.uploaded':
      return 'uploaded the document';
    case 'document.created':
      return 'created the document';
    case 'document.version_uploaded':
      return `uploaded a new version${v}`;
    case 'document.edited_online':
      return `saved changes in the editor${v}`;
    case 'document.version_restored':
      return `restored an earlier version${v}`;
    case 'document.renamed':
      return 'renamed it';
    case 'document.updated':
      return 'updated its details';
    case 'document.moved':
      return 'moved it';
    case 'document.copied':
      return 'made a copy';
    case 'document.deleted':
      return 'moved it to the Recycle Bin';
    case 'document.restored':
      return 'restored it from the Recycle Bin';
    case 'document.downloaded':
      return `downloaded it${v}`;
    case 'document.editor_opened':
      return 'opened it in the editor';
    case 'share.created':
      return `shared it with ${who(d.recipient)}`;
    case 'share.changed':
      return 'changed a share';
    case 'share.revoked':
      return 'stopped a share';
    case 'permission.granted':
      return `gave ${who(d.principal)} access`;
    case 'permission.changed':
      return 'changed someone’s access';
    case 'permission.revoked':
      return 'removed someone’s access';
    case 'external_link.created':
      return 'created an external link';
    case 'external_link.revoked':
      return 'revoked an external link';
    case 'external_link.viewed':
    case 'external_link.downloaded':
      return 'was opened through an external link';
    default:
      return e.action.replace(/^[a-z]+./, '').replace(/_/g, ' ');
  }
}

function ActivityTab({ doc }: { doc: DocumentItem }) {
  const activity = useActivity('document', doc.uuid);
  if (activity.isPending) return <Skeleton className="h-24 w-full" />;
  if (activity.isError) return <ErrorState error={activity.error} onRetry={() => void activity.refetch()} />;
  if (!activity.data.length) return <p className="text-sm text-slate-500">No activity recorded yet.</p>;
  return (
    <ol className="space-y-3">
      {activity.data.map((e) => (
        <li key={e.id} className="text-sm">
          <span className="font-medium text-slate-900">{e.actor?.displayName ?? 'System'}</span>{' '}
          <span className="text-slate-700">{describeActivity(e)}</span>
          <span className="block text-xs text-slate-500">
            <time dateTime={e.createdAt}>{formatDateTime(e.createdAt)}</time>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Right-hand drawer with a document's details and version history (docs/06 "Details pane"). */
export function DetailsPanel({ uuid, onClose }: { uuid: string; onClose: () => void }) {
  const doc = useDocument(uuid);
  const [tab, setTab] = useState<'info' | 'versions' | 'approvals' | 'activity'>('info');
  useDocumentLive(doc.data ? uuid : null);
  const panel = useRef<HTMLElement>(null);
  const titleId = useId();

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) =>
      e.key === 'Escape' && !document.querySelector('[role="dialog"][aria-modal="true"]') && onClose();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/20" onClick={onClose}>
      <aside
        ref={panel}
        tabIndex={-1}
        aria-labelledby={titleId}
        className="flex h-full w-full max-w-md flex-col bg-white shadow-xl focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start gap-3 border-b border-slate-200 p-4">
          {doc.data && <FileIcon filename={doc.data.name} size="lg" />}
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-base font-semibold break-words text-slate-900">
              {doc.data?.name ?? 'Document'}
            </h2>
            {doc.data?.isLocked && (
              <p className="mt-1 inline-flex items-center gap-1 text-xs text-amber-800">
                <Lock className="size-3" aria-hidden /> Locked
                {doc.data.lockReason ? `: ${doc.data.lockReason}` : ''}
              </p>
            )}
          </div>
          <button
            type="button"
            className="rounded p-1 text-slate-500 hover:bg-slate-100"
            onClick={onClose}
            aria-label="Close details"
          >
            <X className="size-4" aria-hidden />
          </button>
        </header>
        <div
          role="tablist"
          aria-label="Document details"
          className="flex gap-1 border-b border-slate-200 px-4"
        >
          {(['info', 'versions', 'approvals', 'activity'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className={clsx(
                'flex items-center gap-1 border-b-2 px-2 py-2 text-sm',
                tab === t
                  ? 'border-brand-600 font-medium text-brand-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900',
              )}
              onClick={() => setTab(t)}
            >
              {t === 'versions' && <History className="size-4" aria-hidden />}
              {TAB_LABEL[t]}
            </button>
          ))}
        </div>
        <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto p-4">
          {doc.isPending ? (
            <Skeleton className="h-64 w-full" />
          ) : doc.isError ? (
            <ErrorState error={doc.error} onRetry={() => void doc.refetch()} />
          ) : tab === 'info' ? (
            <InfoTab key={doc.data.uuid + doc.data.currentVersion} doc={doc.data} />
          ) : tab === 'versions' ? (
            <VersionsTab doc={doc.data} />
          ) : tab === 'approvals' ? (
            <ApprovalsTab doc={doc.data} />
          ) : (
            <ActivityTab doc={doc.data} />
          )}
        </div>
      </aside>
    </div>
  );
}
