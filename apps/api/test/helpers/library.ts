import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';

export interface TestFolder {
  id: number;
  path: string;
  library: 'personal' | 'department' | 'company';
  departmentId: number | null;
  storageArea: string;
}

export async function departmentId(db: Knex, code: string): Promise<number> {
  return (await db('departments').where({ code }).first<{ id: number }>('id')).id;
}

/** Inserts a folder with a correct materialised path ('/root/…/self/'). */
export async function createFolder(
  db: Knex,
  opts: {
    name: string;
    ownerId: number;
    parent?: TestFolder;
    library?: TestFolder['library'];
    departmentCode?: string;
    confidential?: boolean;
    inherit?: boolean;
    deleted?: boolean;
  },
): Promise<TestFolder> {
  const library = opts.parent?.library ?? opts.library ?? 'company';
  const deptId = opts.parent
    ? opts.parent.departmentId
    : opts.departmentCode
      ? await departmentId(db, opts.departmentCode)
      : null;
  const storageArea = opts.parent
    ? opts.parent.storageArea
    : library === 'company'
      ? 'COMPANY'
      : library === 'personal'
        ? `PERSONAL/${opts.ownerId}`
        : opts.departmentCode!;
  const [id] = await db('folders').insert({
    uuid: randomUUID(),
    name: opts.name,
    parent_id: opts.parent?.id ?? null,
    library_type: library,
    department_id: deptId,
    owner_id: opts.ownerId,
    path: '/pending/',
    depth: opts.parent ? opts.parent.path.split('/').filter(Boolean).length : 0,
    is_confidential: opts.confidential ? 1 : 0,
    inherit_permissions: opts.inherit === false ? 0 : 1,
    deleted_at: opts.deleted ? new Date() : null,
  });
  const path = `${opts.parent?.path ?? '/'}${id}/`;
  await db('folders').where({ id }).update({ path });
  return { id: id!, path, library, departmentId: deptId, storageArea };
}

export async function createDocument(
  db: Knex,
  opts: { folder: TestFolder; ownerId: number; name?: string; locked?: boolean; deleted?: boolean },
): Promise<number> {
  const [id] = await db('documents').insert({
    uuid: randomUUID(),
    folder_id: opts.folder.id,
    department_id: opts.folder.departmentId,
    storage_area: opts.folder.storageArea,
    owner_id: opts.ownerId,
    name: opts.name ?? `${randomUUID().slice(0, 8)}.docx`,
    extension: 'docx',
    mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    is_locked: opts.locked ? 1 : 0,
    deleted_at: opts.deleted ? new Date() : null,
  });
  return id!;
}
