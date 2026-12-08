import { useSyncExternalStore } from 'react';
import { errorMessage } from '../api/client';
import { uploadFile, type UploadResult } from '../api/library';

export type UploadState = 'queued' | 'uploading' | 'scanning' | 'done' | 'error';

export interface UploadTask {
  id: number;
  file: File;
  folderUuid: string;
  state: UploadState;
  progress: number;
  /** Final name (may differ when a same-named file already existed). */
  storedName?: string;
  message?: string;
}

type Listener = () => void;

/**
 * Upload queue shared by every page (docs/06 "Upload"): files upload one at a time, each with
 * progress, a scanning state while the server checks it, and a per-file result.
 */
class UploadQueue {
  private tasks: UploadTask[] = [];
  private listeners = new Set<Listener>();
  private running = false;
  private nextId = 1;
  private onFinished = new Set<(folderUuid: string) => void>();

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  snapshot = () => this.tasks;

  /** Called once per finished upload (used to refresh folder listings). */
  onUploaded(fn: (folderUuid: string) => void) {
    this.onFinished.add(fn);
    return () => {
      this.onFinished.delete(fn);
    };
  }

  add(folderUuid: string, files: Iterable<File>) {
    for (const file of files) {
      this.tasks = [...this.tasks, { id: this.nextId++, file, folderUuid, state: 'queued', progress: 0 }];
    }
    this.emit();
    void this.run();
  }

  retry(id: number) {
    this.update(id, { state: 'queued', progress: 0, message: undefined });
    void this.run();
  }

  dismiss(id: number) {
    this.tasks = this.tasks.filter((t) => t.id !== id);
    this.emit();
  }

  clearFinished() {
    this.tasks = this.tasks.filter((t) => t.state !== 'done' && t.state !== 'error');
    this.emit();
  }

  private update(id: number, patch: Partial<UploadTask>) {
    this.tasks = this.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t));
    this.emit();
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    try {
      for (let task = this.next(); task; task = this.next()) {
        const id = task.id;
        this.update(id, { state: 'uploading', progress: 0 });
        try {
          const result: UploadResult = await uploadFile(task.folderUuid, task.file, (fraction) =>
            this.update(id, fraction >= 1 ? { state: 'scanning', progress: 1 } : { progress: fraction }),
          );
          if (result.status === 'rejected') {
            this.update(id, { state: 'error', message: result.message ?? 'The file was rejected' });
          } else {
            this.update(id, { state: 'done', storedName: result.document?.name });
            for (const fn of this.onFinished) fn(task.folderUuid);
          }
        } catch (err) {
          this.update(id, { state: 'error', message: errorMessage(err) });
        }
      }
    } finally {
      this.running = false;
    }
  }

  private next() {
    return this.tasks.find((t) => t.state === 'queued');
  }
}

export const uploadQueue = new UploadQueue();

export function useUploadTasks(): UploadTask[] {
  return useSyncExternalStore(uploadQueue.subscribe, uploadQueue.snapshot);
}
