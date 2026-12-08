/**
 * Phase 10: the backup scripts report each run to POST /internal/backups/report. Only a caller on
 * this machine with the shared token gets through; the run shows on Administration → Backups,
 * and failures notify the people who may view backup reports.
 */
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { AppContext } from '../../src/context.js';
import type { Knex } from '../../src/db/knex.js';
import { adminRouter } from '../../src/modules/admin/admin.routes.js';
import { backupReportRouter, tokenMatches } from '../../src/modules/admin/backupReport.routes.js';
import { createTestUser, hasTestDb, openTestDb, resetData, testContext } from '../helpers/testDb.js';

const TOKEN = 'backup-report-token-'.padEnd(48, 'k');
const PATH = '/api/v1/internal/backups/report';

const report = (over: Record<string, unknown> = {}) => ({
  job: 'mysql_dump',
  target: 'local',
  status: 'success',
  startedAt: '2026-12-08T01:00:00+00:00',
  finishedAt: '2026-12-08T01:02:30+00:00',
  bytes: 123456,
  message: 'dmcs-20261208-0100.sql.gz',
  details: { file: 'dmcs-20261208-0100.sql.gz', sha256: 'ab'.repeat(32) },
  ...over,
});

describe('backup report token check', () => {
  it('accepts only the exact token', () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(`${TOKEN}x`, TOKEN)).toBe(false);
    expect(tokenMatches('', TOKEN)).toBe(false);
    expect(tokenMatches(undefined, TOKEN)).toBe(false);
  });
});

describe.skipIf(!hasTestDb)('backup run reports (HTTP + MySQL)', () => {
  let db: Knex;
  let ctx: AppContext;

  const build = (token: string | undefined) => {
    ctx = testContext(db);
    ctx.env = { ...ctx.env, BACKUP_REPORT_TOKEN: token };
    return createApp({
      env: ctx.env,
      logger: pino({ level: 'silent' }),
      version: 'test',
      readinessChecks: {},
      routers: [adminRouter(ctx), backupReportRouter(ctx)],
    });
  };

  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.destroy();
  });
  beforeEach(async () => {
    await resetData(db);
  });

  it('does not exist until a token is configured', async () => {
    const app = build(undefined);
    const res = await request(app).post(PATH).set('Authorization', `Bearer ${TOKEN}`).send(report());
    expect(res.status).toBe(404);
    expect(await db('backup_runs').count({ n: '*' })).toEqual([{ n: 0 }]);
  });

  it('refuses a wrong token, proxied requests and bad bodies', async () => {
    const app = build(TOKEN);
    expect((await request(app).post(PATH).send(report())).status).toBe(401);
    expect((await request(app).post(PATH).set('Authorization', 'Bearer nope').send(report())).status).toBe(
      401,
    );
    // Through Caddy the request carries X-Forwarded-For: treated as if the route did not exist.
    const proxied = await request(app)
      .post(PATH)
      .set('Authorization', `Bearer ${TOKEN}`)
      .set('X-Forwarded-For', '10.66.0.5')
      .send(report());
    expect(proxied.status).toBe(404);
    const bad = await request(app)
      .post(PATH)
      .set('Authorization', `Bearer ${TOKEN}`)
      .send(report({ job: 'everything', target: '../../etc' }));
    expect(bad.status).toBe(400);
    expect(await db('backup_runs').count({ n: '*' })).toEqual([{ n: 0 }]);
  });

  it('stores the run, shows it to backup viewers, and alerts them when a run fails', async () => {
    const app = build(TOKEN);
    const admin = await createTestUser(db, { roles: [{ code: 'super_admin' }] });
    const employee = await createTestUser(db, { roles: [{ code: 'employee' }] });

    const ok = await request(app).post(PATH).set('Authorization', `Bearer ${TOKEN}`).send(report());
    expect(ok.status).toBe(201);
    const failed = await request(app)
      .post(PATH)
      .set('Authorization', `Bearer ${TOKEN}`)
      .send(
        report({
          job: 'files_snapshot',
          target: 'offsite',
          status: 'failed',
          bytes: null,
          message: 'restic: repository is locked',
          details: undefined,
        }),
      );
    expect(failed.status).toBe(201);

    const row = await db('backup_runs').where({ id: ok.body.id }).first();
    expect(row).toMatchObject({ job: 'mysql_dump', target: 'local', status: 'success', bytes: 123456 });
    expect(new Date(row.started_at).toISOString()).toBe('2026-12-08T01:00:00.000Z');

    const notes = await db('notifications').select('user_id', 'type', 'title', 'body');
    expect(notes).toEqual([
      {
        user_id: admin.id,
        type: 'backup.failed',
        title: 'Document snapshot failed (offsite)',
        body: 'restic: repository is locked',
      },
    ]);
    expect(notes.some((n) => n.user_id === employee.id)).toBe(false);
  });
});
