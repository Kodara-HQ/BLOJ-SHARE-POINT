import { describe, expect, it, vi } from 'vitest';
import type * as LibraryApi from '../../api/library';
import type { LibraryItem } from '../../api/library';

const uploadFile = vi.fn();
vi.mock('../../api/library', async (importOriginal) => ({
  ...(await importOriginal<typeof LibraryApi>()),
  uploadFile: (...args: unknown[]) => uploadFile(...args),
}));

const { formatBytes } = await import('../../api/library');
const { availableActions } = await import('./ItemActions');
const { uploadQueue } = await import('../../stores/uploadQueue');

const doc = (permissions: string[], extra: Partial<LibraryItem> = {}) =>
  ({
    kind: 'document',
    uuid: 'd1',
    name: 'a.pdf',
    fileKind: 'pdf',
    isFavourite: false,
    effectivePermissions: permissions,
    ...extra,
  }) as unknown as LibraryItem;

describe('formatBytes', () => {
  it('uses binary units with one decimal below 10', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(50 * 1024 * 1024)).toBe('50 MB');
  });
});

describe('availableActions', () => {
  const actions = (item: LibraryItem) => availableActions(item).map((e) => e.action);

  it('offers only what the effective permissions allow', () => {
    expect(actions(doc(['document.view']))).toEqual(['preview', 'favourite', 'details']);
    expect(
      actions(
        doc(['document.view', 'document.download', 'document.rename', 'document.move', 'document.delete']),
      ),
    ).toEqual(['preview', 'download', 'rename', 'move', 'copy', 'favourite', 'details', 'delete']);
  });

  it('never offers rename, move or delete on a library root', () => {
    const root = {
      kind: 'folder',
      uuid: 'r',
      name: 'My files',
      isRoot: true,
      isFavourite: false,
      effectivePermissions: ['document.view', 'document.rename', 'document.move', 'document.delete'],
    } as unknown as LibraryItem;
    expect(actions(root)).toEqual(['open', 'favourite']);
  });

  it('offers Share and Manage access only with those permissions', () => {
    expect(actions(doc(['document.view', 'document.share']))).toContain('share');
    expect(actions(doc(['document.view', 'document.share']))).not.toContain('access');
    expect(actions(doc(['document.view', 'document.manage_permissions']))).toEqual([
      'preview',
      'access',
      'favourite',
      'details',
    ]);
  });

  it('does not offer preview for office files', () => {
    expect(actions(doc(['document.view'], { fileKind: 'word' } as never))).not.toContain('preview');
  });
});

describe('uploadQueue', () => {
  it('uploads files one at a time and records each result', async () => {
    const finished: string[] = [];
    const off = uploadQueue.onUploaded((f) => finished.push(f));
    uploadFile
      .mockResolvedValueOnce({ status: 'uploaded', document: { name: 'a (1).txt' } })
      .mockResolvedValueOnce({ status: 'rejected', message: 'The file’s contents don’t match its type' });

    uploadQueue.add('folder-1', [new File(['a'], 'a.txt'), new File(['b'], 'b.exe.txt')]);
    await vi.waitFor(() =>
      expect(uploadQueue.snapshot().every((t) => t.state === 'done' || t.state === 'error')).toBe(true),
    );

    const [a, b] = uploadQueue.snapshot();
    expect(a).toMatchObject({ state: 'done', storedName: 'a (1).txt' });
    expect(b).toMatchObject({ state: 'error', message: 'The file’s contents don’t match its type' });
    expect(finished).toEqual(['folder-1']);
    expect(uploadFile).toHaveBeenCalledTimes(2);

    uploadQueue.clearFinished();
    expect(uploadQueue.snapshot()).toEqual([]);
    off();
  });
});
