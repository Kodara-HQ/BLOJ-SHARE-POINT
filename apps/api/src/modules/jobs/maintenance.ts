import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppContext } from '../../context.js';
import { ViewsService } from '../library/views.service.js';
import { STORAGE_DIRS } from '../storage/paths.js';

const BATCH = 200;
/** docs/07 §8: orphaned Temporary files older than a day are removed. */
export const TEMP_MAX_AGE_MS = 24 * 60 * 60_000;

/**
 * Permanently deletes Recycle Bin items whose retention is over (docs/03 "Recycle Bin").
 * Documents carry their own purge_after; folders use deleted_at + recycle_bin_days. Items with
 * approval history are kept (the purge refuses them) and logged once per run.
 */
export async function purgeRecycleBin(ctx: AppContext, now = new Date()): Promise<number> {
  const views = new ViewsService(ctx);
  const days = await ctx.settings.get('recycle_bin_days');
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  let purged = 0;
  const kept: string[] = [];

  // Top-most deleted folders first: purging one removes everything under it.
  const folders = await ctx
    .db('folders as f')
    .whereNotNull('f.deleted_at')
    .where('f.deleted_at', '<=', cutoff)
    .orderBy('f.depth')
    .limit(BATCH)
    .select<{ uuid: string }[]>('f.uuid');
  const documents = await ctx
    .db('documents')
    .whereNotNull('deleted_at')
    .where((w) =>
      w
        .where('purge_after', '<=', now)
        .orWhere((o) => o.whereNull('purge_after').where('deleted_at', '<=', cutoff)),
    )
    .orderBy('id')
    .limit(BATCH)
    .select<{ uuid: string }[]>('uuid');

  const run = async (kind: 'document' | 'folder', uuid: string) => {
    try {
      await views.purgeItem(kind, uuid, { actorId: null, reason: 'recycle_bin_expired' });
      purged++;
    } catch (err) {
      const code = (err as { code?: string }).code;
      // Already gone with its parent folder: nothing to do.
      if (code === 'DOCUMENT_NOT_FOUND' || code === 'FOLDER_NOT_FOUND') return;
      if (code === 'HAS_APPROVAL_HISTORY') kept.push(uuid);
      else throw err;
    }
  };
  for (const f of folders) await run('folder', f.uuid);
  for (const d of documents) await run('document', d.uuid);

  if (purged) ctx.logger.info({ purged }, 'Recycle Bin: expired items purged');
  if (kept.length)
    ctx.logger.warn({ kept: kept.length }, 'Recycle Bin: items with approval history are kept');
  return purged;
}

/** Deletes files under Temporary/ untouched for a day (interrupted uploads, editor downloads). */
export async function cleanTemporaryFiles(ctx: AppContext, now = new Date()): Promise<number> {
  const root = path.resolve(ctx.env.STORAGE_ROOT);
  const dirs = [STORAGE_DIRS.uploads, STORAGE_DIRS.quarantine, STORAGE_DIRS.onlyoffice];
  let removed = 0;
  for (const dir of dirs) {
    const full = path.join(root, dir);
    let entries: string[];
    try {
      entries = await fs.readdir(full);
    } catch {
      continue; // not created yet
    }
    for (const name of entries) {
      const file = path.join(full, name);
      try {
        const st = await fs.lstat(file);
        if (!st.isFile() || now.getTime() - st.mtimeMs < TEMP_MAX_AGE_MS) continue;
        await fs.unlink(file);
        removed++;
      } catch (err) {
        ctx.logger.warn({ err, file }, 'Temporary cleanup: could not remove file');
      }
    }
  }
  if (removed) ctx.logger.info({ removed }, 'Temporary files cleaned');
  return removed;
}
