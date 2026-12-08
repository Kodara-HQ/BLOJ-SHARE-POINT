#!/usr/bin/env node
/**
 * DMCS concurrency test (Phase 10 gate: 30 people working at once).
 *
 * Each virtual user signs in, then for --duration seconds repeatedly does what people do most:
 * opens the dashboard, lists the libraries, opens a folder, searches, opens a document's details
 * and downloads it, with a short think time between steps. Read-only: nothing is changed.
 *
 *   node deploy/tools/load-test.mjs --base https://documents.companydomain.com --accounts users.csv --users 30 --duration 300
 *
 * users.csv: one "employeeId,password" per line, ordinary accounts that do not need two-step
 * verification (create test accounts and deactivate them afterwards). With fewer accounts than
 * --users, virtual users share accounts. Sign-in is limited to 10 per minute per address, so the
 * tool signs accounts in one by one and waits when told to.
 * Alternatively: --employee-id LOAD-0001 with the password in DMCS_LOADTEST_PASSWORD.
 *
 * Passes (exit 0) when nothing failed: no server or network errors, no rate limiting (429:
 * run from several machines, as real users have their own addresses, or raise
 * API_RATE_LIMIT_PER_MINUTE for the test), under 1% other client errors, and the 95th-percentile
 * response time of every step under --p95 milliseconds (default 1000).
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://127.0.0.1:4000' },
    accounts: { type: 'string' },
    'employee-id': { type: 'string' },
    users: { type: 'string', default: '30' },
    duration: { type: 'string', default: '120' },
    think: { type: 'string', default: '1000' },
    p95: { type: 'string', default: '1000' },
    insecure: { type: 'boolean', default: false },
  },
});

const base = opt.base.replace(/\/$/, '');
const api = `${base}/api/v1`;
const users = Number(opt.users);
const durationMs = Number(opt.duration) * 1000;
const thinkMs = Number(opt.think);
const p95Limit = Number(opt.p95);
if (opt.insecure) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

function loadAccounts() {
  if (opt.accounts) {
    return readFileSync(opt.accounts, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => {
        const i = l.indexOf(',');
        return { employeeId: l.slice(0, i).trim(), password: l.slice(i + 1) };
      });
  }
  if (opt['employee-id'] && process.env.DMCS_LOADTEST_PASSWORD) {
    return [{ employeeId: opt['employee-id'], password: process.env.DMCS_LOADTEST_PASSWORD }];
  }
  console.error('Give --accounts <csv>, or --employee-id with DMCS_LOADTEST_PASSWORD set.');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = new Map(); // step -> { times, errors, limited, serverErrors }
const record = (step, ms, status) => {
  let s = stats.get(step);
  if (!s) stats.set(step, (s = { times: [], errors: 0, limited: 0, serverErrors: 0 }));
  s.times.push(ms);
  if (status === 0 || status >= 500) s.serverErrors++;
  else if (status === 429) s.limited++;
  else if (status >= 400) s.errors++;
};

async function call(step, token, path, { asText = false } = {}) {
  const started = performance.now();
  let status = 0;
  try {
    const res = await fetch(`${api}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    status = res.status;
    const body = asText ? await res.arrayBuffer() : await res.json().catch(() => null);
    return res.ok ? body : null;
  } catch {
    return null;
  } finally {
    record(step, performance.now() - started, status);
  }
}

async function signIn({ employeeId, password }) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const res = await fetch(`${api}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId, password }),
    });
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after') ?? 10);
      process.stdout.write(`  sign-in rate limit: waiting ${wait}s\n`);
      await sleep(wait * 1000 + 250);
      continue;
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${employeeId}: sign-in failed (${res.status} ${body?.error?.code ?? ''})`);
    if (body.mfaRequired)
      throw new Error(`${employeeId}: needs two-step verification; use accounts without it`);
    if (body.user?.restrictions?.length)
      throw new Error(`${employeeId}: must first ${body.user.restrictions.join(' and ')} in the web app`);
    return body.accessToken;
  }
  throw new Error(`${employeeId}: still rate limited after 20 attempts`);
}

/** Every {kind, uuid} object anywhere in a response. */
function itemsIn(value, out = []) {
  if (Array.isArray(value)) value.forEach((v) => itemsIn(v, out));
  else if (value && typeof value === 'object') {
    if ((value.kind === 'folder' || value.kind === 'document') && typeof value.uuid === 'string')
      out.push(value);
    Object.values(value).forEach((v) => itemsIn(v, out));
  }
  return out;
}
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const WORDS = ['report', 'budget', 'policy', 'minutes', 'invoice', 'plan', 'contract', '2026'];

async function virtualUser(token, deadline) {
  while (Date.now() < deadline) {
    await call('dashboard', token, '/dashboard');
    const libraries = (await call('libraries', token, '/libraries')) ?? [];
    const roots = itemsIn(libraries).filter((i) => i.kind === 'folder');
    if (roots.length) {
      const children = await call('folder', token, `/folders/${pick(roots).uuid}/children`);
      const docs = itemsIn(children).filter((i) => i.kind === 'document');
      const sub = itemsIn(children).filter((i) => i.kind === 'folder');
      if (sub.length) await call('folder', token, `/folders/${pick(sub).uuid}/children`);
      await sleep(thinkMs * Math.random());
      const found = await call('search', token, `/search?q=${encodeURIComponent(pick(WORDS))}`);
      const all = [...docs, ...itemsIn(found).filter((i) => i.kind === 'document')];
      if (all.length) {
        const doc = pick(all);
        await call('document', token, `/documents/${doc.uuid}`);
        await call('download', token, `/documents/${doc.uuid}/download`, { asText: true });
      }
    }
    await sleep(thinkMs * (0.5 + Math.random()));
  }
}

const pct = (sorted, p) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0;

async function main() {
  const accounts = loadAccounts();
  console.log(`DMCS load test: ${users} users for ${durationMs / 1000}s against ${base}`);
  const tokens = [];
  for (const a of accounts.slice(0, users)) {
    tokens.push(await signIn(a));
    process.stdout.write(`  signed in ${a.employeeId}\n`);
  }
  const deadline = Date.now() + durationMs;
  const started = Date.now();
  await Promise.all(
    Array.from({ length: users }, (_, i) =>
      sleep(Math.random() * 2000).then(() => virtualUser(tokens[i % tokens.length], deadline)),
    ),
  );
  const seconds = (Date.now() - started) / 1000;

  const problems = [];
  let total = 0;
  console.log('\nstep        requests   p50 ms   p95 ms   p99 ms   4xx   429   5xx/net');
  for (const [step, s] of stats) {
    const sorted = [...s.times].sort((a, b) => a - b);
    const p95 = pct(sorted, 95);
    total += sorted.length;
    if (s.serverErrors > 0) problems.push(`${step}: ${s.serverErrors} server/network errors`);
    if (s.limited > 0) problems.push(`${step}: ${s.limited} rate-limited`);
    if (s.errors > sorted.length / 100) problems.push(`${step}: ${s.errors} client errors`);
    if (p95 > p95Limit) problems.push(`${step}: p95 ${p95.toFixed(0)} ms`);
    console.log(
      `${step.padEnd(10)} ${String(sorted.length).padStart(9)} ${pct(sorted, 50).toFixed(0).padStart(8)} ${p95.toFixed(0).padStart(8)} ${pct(sorted, 99).toFixed(0).padStart(8)} ${String(s.errors).padStart(5)} ${String(s.limited).padStart(5)} ${String(s.serverErrors).padStart(9)}`,
    );
  }
  console.log(`\n${total} requests in ${seconds.toFixed(0)}s (${(total / seconds).toFixed(1)}/s).`);
  const failed = problems.length > 0;
  console.log(failed ? `FAIL: ${problems.join('; ')}` : `PASS: no errors, every p95 under ${p95Limit} ms.`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(2);
});
