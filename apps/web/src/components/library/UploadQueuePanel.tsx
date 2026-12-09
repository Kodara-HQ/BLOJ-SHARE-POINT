import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  RotateCw,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatBytes, libraryKeys } from '../../api/library';
import { uploadQueue, useUploadTasks, type UploadTask } from '../../stores/uploadQueue';
import { FileIcon } from './FileIcon';

function StatusLine({ task }: { task: UploadTask }) {
  switch (task.state) {
    case 'queued':
      return <span className="text-slate-500">Waiting…</span>;
    case 'uploading':
      return <span className="text-slate-600">Uploading {Math.round(task.progress * 100)}%</span>;
    case 'scanning':
      return (
        <span className="inline-flex items-center gap-1 text-slate-600">
          <ShieldCheck className="size-3.5" aria-hidden /> Scanning for malware…
        </span>
      );
    case 'done':
      return (
        <span className="text-emerald-700">
          Uploaded{task.storedName && task.storedName !== task.file.name ? ` as “${task.storedName}”` : ''}
        </span>
      );
    case 'error':
      return <span className="text-red-700">{task.message}</span>;
  }
}

/** Bottom-right upload panel (docs/06 "Upload"). Progress is announced politely to screen readers. */
export function UploadQueuePanel() {
  const tasks = useUploadTasks();
  const queryClient = useQueryClient();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(
    () =>
      uploadQueue.onUploaded((folderUuid) => {
        void queryClient.invalidateQueries({ queryKey: libraryKeys.children(folderUuid) });
        void queryClient.invalidateQueries({ queryKey: libraryKeys.myDocuments });
      }),
    [queryClient],
  );

  if (!tasks.length) return null;
  const active = tasks.filter(
    (t) => t.state === 'queued' || t.state === 'uploading' || t.state === 'scanning',
  ).length;
  const failed = tasks.filter((t) => t.state === 'error').length;
  const title = active
    ? `Uploading ${active} file${active === 1 ? '' : 's'}`
    : failed
      ? `${failed} upload${failed === 1 ? '' : 's'} failed`
      : 'Uploads complete';

  return (
    <section
      aria-label="Uploads"
      className="fixed right-4 bottom-4 z-40 w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-[var(--radius-card)] border border-slate-200/70 bg-white shadow-card shadow-xl"
    >
      <header className="flex items-center gap-2 border-b border-slate-100 bg-slate-50 px-3 py-2">
        <h2 className="flex-1 text-sm font-semibold text-slate-800" aria-live="polite">
          {title}
        </h2>
        <button
          type="button"
          className="rounded p-1 text-slate-500 hover:bg-slate-200"
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? 'Expand uploads' : 'Collapse uploads'}
        >
          {collapsed ? (
            <ChevronUp className="size-4" aria-hidden />
          ) : (
            <ChevronDown className="size-4" aria-hidden />
          )}
        </button>
        {!active && (
          <button
            type="button"
            className="rounded p-1 text-slate-500 hover:bg-slate-200"
            onClick={() => uploadQueue.clearFinished()}
            aria-label="Close uploads"
          >
            <X className="size-4" aria-hidden />
          </button>
        )}
      </header>
      {!collapsed && (
        <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
          {tasks.map((task) => (
            <li key={task.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <FileIcon filename={task.file.name} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-slate-800" title={task.file.name}>
                  {task.file.name}
                </p>
                <p className="truncate text-xs">
                  <span className="text-slate-400">{formatBytes(task.file.size)} · </span>
                  <StatusLine task={task} />
                </p>
                {task.state === 'uploading' && (
                  <div className="mt-1 h-1 overflow-hidden rounded bg-slate-100" aria-hidden>
                    <div
                      className="h-full bg-brand-500 transition-all"
                      style={{ width: `${task.progress * 100}%` }}
                    />
                  </div>
                )}
              </div>
              {task.state === 'done' && (
                <CheckCircle2 className="size-4 text-emerald-600" aria-label="Done" />
              )}
              {(task.state === 'uploading' || task.state === 'scanning') && (
                <Loader2 className="size-4 animate-spin text-slate-400" aria-hidden />
              )}
              {task.state === 'error' && (
                <>
                  <XCircle className="size-4 text-red-600" aria-hidden />
                  <button
                    type="button"
                    className={clsx('rounded p-1 text-slate-500 hover:bg-slate-100')}
                    onClick={() => uploadQueue.retry(task.id)}
                    aria-label={`Retry ${task.file.name}`}
                  >
                    <RotateCw className="size-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="rounded p-1 text-slate-500 hover:bg-slate-100"
                    onClick={() => uploadQueue.dismiss(task.id)}
                    aria-label={`Dismiss ${task.file.name}`}
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
