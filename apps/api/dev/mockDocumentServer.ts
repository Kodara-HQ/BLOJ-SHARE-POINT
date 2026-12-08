/**
 * A simulated ONLYOFFICE Document Server for development and tests (no Docker needed).
 *
 * It speaks the parts of the real protocol the DMCS uses:
 *   - GET  /web-apps/apps/api/documents/api.js   → window.DocsAPI.DocEditor (a tiny text editor)
 *   - JWT-checked editor configs, file download from document.url with the AuthorizationJwt header
 *   - save callbacks: status 1 (presence), 2 (all closed with changes), 4 (closed, no changes),
 *     6 (force-save), signed like the real server ({token} in the body)
 *   - POST /coauthoring/CommandService.ashx {c: "forcesave"}
 *   - GET  /cache/files/... (edited files the API downloads)
 *
 * Word documents round-trip their paragraphs, so edits show up in the next version. Other
 * formats are saved back unchanged (still a real new version). The real co-editing gate runs
 * against ONLYOFFICE Docs on the deployment server (docs/09).
 *
 * Run: npm run dev:docserver --workspace @dmcs/api   (reads ONLYOFFICE_* from apps/api/.env)
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { jwtVerify, SignJWT } from 'jose';
import { blankDocx } from '../src/modules/onlyoffice/blankFiles.js';
import { unzipStored } from '../src/modules/onlyoffice/zip.js';

interface EditorConfig {
  documentType: string;
  document: { fileType: string; key: string; title: string; url: string; permissions: { edit: boolean } };
  editorConfig: { mode: 'edit' | 'view'; callbackUrl?: string; user: { id: string; name: string } };
}

interface Session {
  id: string;
  key: string;
  fileType: string;
  title: string;
  callbackUrl: string | null;
  original: Buffer;
  paragraphs: string[];
  users: Map<string, string>;
  /** Users who changed the document since the last save. */
  changedBy: string[];
  lastEditor: string | null;
  saves: number;
}

export interface MockDocumentServer {
  url: string;
  port: number;
  close(): Promise<void>;
  /** Serves `bytes` under /cache/files; the first `truncateTimes` responses are cut short. */
  hostFile(bytes: Buffer, opts?: { truncateTimes?: number }): string;
  /** Signs a callback body the way the real server does. */
  sign(payload: Record<string, unknown>): Promise<string>;
  commands: { c: string; key: string }[];
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

async function readBody(req: IncomingMessage, limit = 1_000_000): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error('body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function docxParagraphs(bytes: Buffer): string[] {
  try {
    const xml = unzipStored(bytes).get('word/document.xml')?.toString('utf8') ?? '';
    return [...xml.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)].map((m) =>
      [...(m[1] ?? '').matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)]
        .map((t) => t[1]!)
        .join('')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&'),
    );
  } catch {
    return []; // compressed (real Word) files: shown empty, saved back unchanged unless edited
  }
}

export async function startMockDocumentServer(opts: {
  secret: string;
  header?: string;
  port?: number;
  host?: string;
}): Promise<MockDocumentServer> {
  const key = new TextEncoder().encode(opts.secret);
  const header = (opts.header ?? 'AuthorizationJwt').toLowerCase();
  const sessions = new Map<string, Session>(); // by document key
  const files = new Map<string, { bytes: Buffer; truncateTimes: number }>();
  const commands: { c: string; key: string }[] = [];
  let base = '';

  const sign = (payload: Record<string, unknown>) =>
    new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().sign(key);
  const verify = async (token: unknown) => {
    if (typeof token !== 'string') return null;
    try {
      return (await jwtVerify(token, key, { algorithms: ['HS256'] })).payload;
    } catch {
      return null;
    }
  };
  const hostFile = (bytes: Buffer, o: { truncateTimes?: number } = {}) => {
    const id = randomUUID();
    files.set(id, { bytes, truncateTimes: o.truncateTimes ?? 0 });
    return `${base}/cache/files/${id}/output`;
  };

  /** Posts a signed callback, retrying like the real server while the API answers {error:1}. */
  async function callback(s: Session, body: Record<string, unknown>, attempts = 3): Promise<number> {
    if (!s.callbackUrl) return 0;
    const payload = { key: s.key, ...body };
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await fetch(s.callbackUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: await sign(payload) }),
        });
        const out = (await res.json()) as { error?: number };
        if (out.error === 0) return 0;
      } catch {
        /* retry */
      }
      await new Promise((r) => setTimeout(r, 200 * (i + 1)));
    }
    return 1;
  }

  function output(s: Session): Buffer {
    return s.fileType === 'docx' ? blankDocx(s.paragraphs) : s.original;
  }

  async function save(s: Session, status: 2 | 6): Promise<number> {
    const url = hostFile(output(s));
    s.saves += 1;
    const users = s.lastEditor ? [s.lastEditor] : [...s.users.keys()];
    const result = await callback(s, {
      status,
      url,
      changesurl: `${base}/cache/files/${s.id}/changes-${s.saves}.zip`,
      users,
      history: { changes: s.changedBy.map((id) => ({ user: { id, name: s.users.get(id) ?? id } })) },
      ...(status === 6 ? { forcesavetype: 0 } : {}),
    });
    if (result === 0) {
      s.original = output(s);
      s.changedBy = [];
    }
    return result;
  }

  const API_JS = String.raw`(function () {
  var base = (document.currentScript && document.currentScript.src || '').replace(/\/web-apps\/.*$/, '');
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (text) e.textContent = text;
    return e;
  }
  function DocEditor(placeholderId, config) {
    var host = document.getElementById(placeholderId);
    var self = this;
    var session = null;
    var userId = config.editorConfig.user.id;
    host.innerHTML = '';
    var wrap = el('div', { style: 'display:flex;flex-direction:column;height:100%;font:14px system-ui,sans-serif;background:#f1f5f9' });
    var bar = el('div', { style: 'padding:8px 12px;background:#446995;color:#fff;display:flex;gap:12px;align-items:center' });
    var title = el('strong', {}, config.document.title);
    var badge = el('span', { 'data-testid': 'sim-mode', style: 'font-size:12px;opacity:.85' }, 'Simulated ONLYOFFICE · ' + config.editorConfig.mode);
    var status = el('span', { 'data-testid': 'sim-status', style: 'margin-left:auto;font-size:12px' }, 'Connecting…');
    bar.append(title, badge, status);
    var area = el('textarea', { 'aria-label': 'Document text', 'data-testid': 'sim-text', style: 'flex:1;margin:16px auto;width:min(800px,90%);padding:24px;border:1px solid #cbd5e1;background:#fff;font:15px Georgia,serif;resize:none' });
    area.disabled = true;
    wrap.append(bar, area);
    host.append(wrap);
    var timer = null;
    area.addEventListener('input', function () {
      clearTimeout(timer);
      status.textContent = 'Editing…';
      timer = setTimeout(function () {
        fetch(base + '/sim/sessions/' + session.id + '/edit', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: userId, text: area.value })
        }).then(function () { status.textContent = 'All changes kept'; });
      }, 300);
    });
    fetch(base + '/sim/sessions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config)
    }).then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b }; }); })
      .then(function (r) {
        if (!r.ok) { status.textContent = 'Error: ' + (r.body.error || 'cannot open'); return; }
        session = r.body;
        area.value = session.paragraphs.join('\n');
        area.disabled = config.editorConfig.mode !== 'edit' || session.fileType !== 'docx';
        status.textContent = area.disabled ? 'Read-only' : 'Ready';
        if (config.events && config.events.onDocumentReady) config.events.onDocumentReady();
      });
    function leave() {
      if (!session) return;
      var s = session; session = null;
      navigator.sendBeacon(base + '/sim/sessions/' + s.id + '/leave', new Blob([JSON.stringify({ userId: userId })], { type: 'application/json' }));
    }
    window.addEventListener('pagehide', leave);
    self.destroyEditor = function () { window.removeEventListener('pagehide', leave); leave(); host.innerHTML = ''; };
  }
  window.DocsAPI = { DocEditor: DocEditor };
})();`;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname.replace(/^\/office(?=\/)/, ''); // works behind a /office/ proxy too
    if (req.method === 'GET' && path === '/web-apps/apps/api/documents/api.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end(API_JS);
      return;
    }
    if (req.method === 'GET' && path === '/healthcheck') {
      res.end('true');
      return;
    }
    const file = path.match(/^\/cache\/files\/([0-9a-f-]+)\/output$/);
    if (req.method === 'GET' && file) {
      const f = files.get(file[1]!);
      if (!f) return json(res, 404, { error: 'gone' });
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(f.bytes.length),
      });
      if (f.truncateTimes > 0) {
        f.truncateTimes -= 1;
        // Half the promised bytes, then the connection dies.
        res.write(f.bytes.subarray(0, Math.floor(f.bytes.length / 2)));
        setTimeout(() => res.socket?.destroy(), 20);
        return;
      }
      res.end(f.bytes);
      return;
    }
    if (req.method === 'POST' && path === '/coauthoring/CommandService.ashx') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}') as { token?: string };
      const cmd = (await verify(body.token)) as { c?: string; key?: string } | null;
      if (!cmd?.c || !cmd.key) return json(res, 200, { error: 6 }); // invalid token
      commands.push({ c: cmd.c, key: cmd.key });
      const s = sessions.get(cmd.key);
      if (cmd.c !== 'forcesave') return json(res, 200, { error: 5 });
      if (!s) return json(res, 200, { error: 1, key: cmd.key });
      if (!s.changedBy.length) return json(res, 200, { error: 4, key: cmd.key });
      void save(s, 6);
      return json(res, 200, { error: 0, key: cmd.key });
    }
    if (req.method === 'POST' && path === '/sim/sessions') {
      const body = JSON.parse((await readBody(req)).toString('utf8')) as EditorConfig & { token?: string };
      const signed = (await verify(body.token)) as unknown as EditorConfig | null;
      if (!signed) return json(res, 403, { error: 'The editor config is not signed with the shared secret' });
      const k = signed.document.key;
      let s = sessions.get(k);
      if (!s) {
        const fileUrl = signed.document.url;
        const token = await sign({ payload: { url: fileUrl } });
        const download = await fetch(fileUrl, { headers: { [header]: `Bearer ${token}` } });
        if (!download.ok) return json(res, 502, { error: `Download failed (${download.status})` });
        const original = Buffer.from(await download.arrayBuffer());
        s = {
          id: randomUUID(),
          key: k,
          fileType: signed.document.fileType,
          title: signed.document.title,
          callbackUrl: signed.editorConfig.callbackUrl ?? null,
          original,
          paragraphs: signed.document.fileType === 'docx' ? docxParagraphs(original) : [],
          users: new Map(),
          changedBy: [],
          lastEditor: null,
          saves: 0,
        };
        sessions.set(k, s);
      }
      if (signed.editorConfig.mode === 'edit') {
        if (!s.callbackUrl) s.callbackUrl = signed.editorConfig.callbackUrl ?? null;
        s.users.set(signed.editorConfig.user.id, signed.editorConfig.user.name);
        await callback(s, {
          status: 1,
          users: [...s.users.keys()],
          actions: [{ type: 1, userid: signed.editorConfig.user.id }],
        });
      }
      return json(res, 200, { id: s.id, fileType: s.fileType, paragraphs: s.paragraphs });
    }
    const action = path.match(/^\/sim\/sessions\/([0-9a-f-]+)\/(edit|leave)$/);
    if (req.method === 'POST' && action) {
      const s = [...sessions.values()].find((x) => x.id === action[1]);
      if (!s) return json(res, 404, { error: 'no session' });
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}') as {
        userId?: string;
        text?: string;
      };
      const userId = body.userId ?? '';
      if (action[2] === 'edit') {
        if (!s.users.has(userId)) return json(res, 403, { error: 'not editing' });
        s.paragraphs = (body.text ?? '').split('\n');
        if (!s.changedBy.includes(userId)) s.changedBy.push(userId);
        s.lastEditor = userId;
        return json(res, 200, { ok: true });
      }
      s.users.delete(userId);
      if (s.users.size > 0) {
        await callback(s, { status: 1, users: [...s.users.keys()], actions: [{ type: 0, userid: userId }] });
      } else {
        // Everyone left: like the real server, save (status 2) after a short delay, or report "closed".
        setTimeout(() => {
          void (async () => {
            if (s.changedBy.length) await save(s, 2);
            else await callback(s, { status: 4, users: [], actions: [{ type: 0, userid: userId }] });
            sessions.delete(s.key);
          })();
        }, 500);
      }
      return json(res, 200, { ok: true });
    }
    json(res, 404, { error: 'not found' });
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (!res.headersSent) json(res, 500, { error: (err as Error).message });
    });
  });
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  base = `http://${opts.host ?? '127.0.0.1'}:${port}`;
  return {
    url: base,
    port,
    hostFile,
    sign,
    commands,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// Run directly: `tsx dev/mockDocumentServer.ts`
if (process.argv[1] && /mockDocumentServer\.[tj]s$/.test(process.argv[1])) {
  const { loadDotEnv } = await import('../src/config/loadDotEnv.js');
  loadDotEnv();
  const secret = process.env.ONLYOFFICE_JWT_SECRET;
  if (!secret) throw new Error('Set ONLYOFFICE_JWT_SECRET in apps/api/.env');
  const internal = new URL(process.env.ONLYOFFICE_INTERNAL_URL ?? 'http://127.0.0.1:8085');
  const ds = await startMockDocumentServer({
    secret,
    header: process.env.ONLYOFFICE_JWT_HEADER,
    host: internal.hostname,
    port: Number(internal.port || 80),
  });
  process.stdout.write(`Simulated ONLYOFFICE Document Server on ${ds.url}\n`);
}
