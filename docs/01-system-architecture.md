# 01 — System Architecture

**Project:** BLOJ SharePoint — Enterprise Document Management & Collaboration System (DMCS)
**Phase:** 0 (Design) · **Status:** Draft for review

---

## 1. Goals and constraints

| Item | Decision |
|---|---|
| Users | 10–30 employees at launch; design target 150 without re-architecture |
| Hosting | Company-owned Windows Server with a static public IP |
| Access | Office LAN, branches, home/remote over **WireGuard VPN** |
| Editing | ONLYOFFICE Docs Community Edition (DOCX/XLSX/PPTX co-editing) |
| Data ownership | All files on company disk (`D:\CompanyWorkspace`), metadata in MySQL 8 |
| Security posture | Zero public exposure except the VPN port; HTTPS everywhere; backend-enforced RBAC |

### Key architectural decisions (ADR summary)

| # | Decision | Why | Alternative rejected |
|---|---|---|---|
| ADR-1 | **VPN-only access.** The web app isn't published to the internet; only UDP 51820 (WireGuard) is open on the edge firewall. | Removes the whole internet attack surface (credential stuffing, 0-days in the stack). 30 users can install a VPN client. | Public 443 + WAF: more exposure, more upkeep. |
| ADR-2 | **One hostname everywhere:** `documents.companydomain.com` with **split DNS**. It resolves to the server's LAN IP on the office DNS and through the VPN-pushed DNS. | The same URL works from the LAN, branches and home. ONLYOFFICE URLs and cookies stay the same in every location. | Separate internal/external URLs break ONLYOFFICE callbacks and cookies. |
| ADR-3 | **Caddy** on Windows as the reverse proxy. TLS from Let's Encrypt via the **DNS-01** challenge. | A real, trusted certificate even though nothing is public. Auto-renewal. Native Windows binary. Simpler than IIS + ARR + win-acme. | IIS: workable but needs ARR, URL Rewrite, WebSocket and a separate ACME client. |
| ADR-4 | **ONLYOFFICE Docs runs in Docker on an Ubuntu 24.04 Hyper-V VM** on the same server. | Linux/Docker is ONLYOFFICE's primary, best-tested target. The Windows build exists but lags and is harder to upgrade. The VM is isolated and easy to snapshot. | Native Windows install: supported, but upgrades and troubleshooting are harder. |
| ADR-5 | **Node.js API, MySQL 8 and ClamAV run natively on Windows** as Windows services. | Simple operations on the existing server; the backup tooling is all on one host. | Everything in Docker Desktop: not supported on Windows Server for production. |
| ADR-6 | **Monorepo, TypeScript end-to-end** (`apps/api`, `apps/web`, `packages/shared`). | Shared permission codes, DTO types and Zod schemas mean the frontend and backend can't drift. | Plain JS: fewer guarantees on a security-heavy codebase. |
| ADR-7 | **Immutable, write-once version blobs.** Saving never overwrites a file. Each version gets a new file, and the DB row points to it. | Crash-safe (no move/rename of live files), trivially restorable, incremental backups. | Overwrite current + copy old to `Versions\`: a race/crash window can lose data. |
| ADR-8 | **Short-lived JWT access token (15 min) in memory + rotating refresh token in an httpOnly cookie**, tracked in `sessions`. | Sessions can be revoked (logout everywhere, deactivation) while the API stays stateless per request. | Long-lived JWT in localStorage: XSS-stealable and can't be revoked. |

---

## 2. Logical architecture

```mermaid
flowchart LR
  subgraph Clients
    LAN[Office PCs<br/>LAN]
    BR[Branch PCs<br/>site-to-site WG]
    REM[Remote / home<br/>WireGuard client]
  end

  subgraph WinServer["Windows Server (static LAN IP e.g. 10.10.0.10)"]
    CADDY[Caddy :443<br/>TLS termination]
    WEB[React SPA<br/>static files]
    API[Node.js API :4000<br/>Express + Socket.IO]
    MYSQL[(MySQL 8 :3306<br/>127.0.0.1 only)]
    CLAM[ClamAV clamd :3310<br/>127.0.0.1 only]
    FS[(D:\\CompanyWorkspace)]
    WG[WireGuard :51820/udp]
    subgraph HV["Hyper-V VM (Ubuntu 24.04, 10.10.0.11)"]
      OO[ONLYOFFICE Docs<br/>Docker :80]
    end
  end

  BAK[(Offsite backup<br/>NAS + cloud/rotated disk)]

  LAN -- HTTPS --> CADDY
  BR -- WG tunnel --> WG --> CADDY
  REM -- WG tunnel --> WG
  CADDY -- / --> WEB
  CADDY -- /api, /socket.io --> API
  CADDY -- /office/* --> OO
  API --> MYSQL
  API --> CLAM
  API --> FS
  OO -- "download file + save callback<br/>(internal HTTP, JWT-signed)" --> API
  FS -. restic nightly .-> BAK
  MYSQL -. mysqldump nightly .-> BAK
```

### Request paths

| Path | Route | Notes |
|---|---|---|
| `https://documents.companydomain.com/` | Caddy → static SPA build | `index.html` no-cache; hashed assets cached 1 year |
| `/api/v1/*` | Caddy → `127.0.0.1:4000` | REST, JSON |
| `/socket.io/*` | Caddy → `127.0.0.1:4000` | WebSocket upgrade, JWT on handshake |
| `/office/*` | Caddy → `10.10.0.11:80` (strip prefix) | ONLYOFFICE `api.js`, editor frames, co-editing websockets. `X-Forwarded-Host/Proto/Prefix` headers are set so ONLYOFFICE builds correct public URLs |
| `http://10.10.0.10:4000/internal/onlyoffice/*` | ONLYOFFICE VM → API directly | File download and save callback. Bound to the Hyper-V internal interface and firewalled to the VM's IP only. Every request is JWT-verified |

---

## 3. Component responsibilities

### 3.1 Frontend (`apps/web`)
- React 18 + TypeScript + Vite, Tailwind CSS, Lucide icons.
- React Router (routes), TanStack Query (server state, caching, retries), Zustand (small UI state such as view mode and selection).
- `react-dropzone` for uploads, with chunk-free multipart upload and per-file progress via XHR.
- Socket.IO client for live notifications, presence and "document updated" refreshes.
- ONLYOFFICE embedded via `/office/web-apps/apps/api/documents/api.js` → `new DocsAPI.DocEditor(...)`. The config always comes **signed from the API**, never built on the client.
- The frontend hides buttons based on the `effectivePermissions` returned per item, **for UX only**. Every action is re-checked server-side.

### 3.2 Backend (`apps/api`)
Layered Express app:

```
route → validate (zod) → authenticate → authorize (policy) → controller → service → repository (Knex) → MySQL
                                                             ↘ storage service → filesystem
                                                             ↘ audit + notification service → Socket.IO
```

| Module | Responsibility |
|---|---|
| `auth` | Login, refresh, logout, MFA (TOTP + recovery codes), password reset, lockout, login history |
| `users` | Profile, admin CRUD, activation/deactivation, role assignment |
| `departments` / `groups` | Department workspaces, membership, heads/admins, ad-hoc groups |
| `rbac` | Role → permission catalogue and the **policy engine** (`can(user, action, resource)`) |
| `folders` / `documents` | Library tree, metadata, tags, favourites, trash/restore, search |
| `storage` | Safe path generation, streaming read/write, temp/quarantine, checksums |
| `scanning` | ClamAV `INSTREAM` via clamd TCP. Files are rejected if infected or if the scanner is unavailable (fail closed) |
| `versions` | Version history, restore-as-new-version |
| `sharing` | Shares to user, department or group with an expiry; optional external links (disabled by default) |
| `onlyoffice` | Editor config + JWT, document keys, file endpoint for the Document Server, save callback, force-save |
| `approvals` | Workflow templates, instances, steps, decisions, comments |
| `notifications` | DB persistence + Socket.IO push + optional email |
| `audit` | Append-only activity log |
| `admin` | Settings, storage/usage stats, retention, backup report ingestion |
| `jobs` | In-process scheduler (`node-cron`): share expiry, trash purge, retention, session cleanup |

Key libraries: `express`, `helmet`, `cors` (locked to own origin), `express-rate-limit`, `zod`, `knex` + `mysql2`, `argon2`, `jsonwebtoken`, `otplib`, `multer` (disk storage into `Temporary\`), `socket.io`, `pino`, `node-cron`, `nodemailer`, `file-type` (magic-byte sniffing), `clamscan` or a raw clamd socket.

### 3.3 Database
MySQL 8.0 (InnoDB, `utf8mb4_0900_ai_ci`). Bound to `127.0.0.1`. The app user has DML-only rights; a separate migration user has DDL rights. See [02-database-design.md](02-database-design.md).

### 3.4 ONLYOFFICE Docs
- Docker image `onlyoffice/documentserver` (pin an exact version tag).
- Env: `JWT_ENABLED=true`, `JWT_SECRET=<64+ random chars, shared with API>`, `JWT_HEADER=AuthorizationJwt`, `ALLOW_PRIVATE_IP_ADDRESS=true` (newer versions otherwise refuse to download from private IPs such as our API).
- Its data volume is on the VM disk; the source of truth for files is **always** our API storage.

---

## 4. ONLYOFFICE editing lifecycle (critical path)

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as API
  participant D as ONLYOFFICE DS
  participant S as Storage / MySQL

  B->>A: GET /api/v1/documents/:id/editor-config
  A->>A: policy check (view / edit)
  A->>S: load document + current version
  A-->>B: config {document.key, url, callbackUrl, permissions, user} + token (JWT HS256)
  B->>D: DocsAPI.DocEditor(config) via /office/
  D->>D: verify config JWT
  D->>A: GET /internal/onlyoffice/files/:versionId (header AuthorizationJwt)
  A->>A: verify JWT, check version exists
  A-->>D: stream file
  Note over B,D: Co-editing in real time (other users with same key join same session)
  D->>A: POST callback status=1 (users connected/disconnected)
  A->>S: upsert document_collaborators, emit presence
  D->>A: POST callback status=2 (all closed) or 6 (force-save)
  A->>A: verify body JWT, check key matches current editing session
  A->>D: GET result url (download edited file)
  A->>A: write to Temporary, checksum, size check
  A->>S: TX: insert document_versions(n+1), update documents.current_version_id, new edit key
  A-->>D: {"error":0}
  A->>B: socket "document:versionCreated"
```

### Rules
1. **Document key** = `sha256(documentId + ":" + currentVersionId + ":" + editSessionSalt)`, truncated to 20 chars (ONLYOFFICE allows max 128 characters from `0-9a-zA-Z.-_`). Every user who opens the same version gets the same key, so they join the same co-editing session. After a status-2 save the key changes. After a **status-6 force-save** the key does **not** change (the session continues).
2. **Callback statuses handled**:

   | Status | Meaning | Action |
   |---|---|---|
   | 1 | Editing, user connect/disconnect | Update `document_collaborators`, broadcast presence |
   | 2 | Ready to save (all editors closed) | Download → new version → rotate key → `{"error":0}` |
   | 3 | Save error | Log, notify the last editors, keep current version |
   | 4 | Closed, no changes | Clear collaborators |
   | 6 | Force-save (Save button / autosave interval) | Download → new version, key unchanged |
   | 7 | Force-save error | Log + notify |

3. **Integrity**: a version is committed only after the full download succeeds. The size must be > 0 and ≤ the configured limit, the magic bytes must match the extension, and the SHA-256 is recorded. The DB insert and the pointer update happen in one transaction. If anything fails, we respond `{"error":1}` so the Document Server retries and keeps the changes.
4. **Idempotency**: the callback dedupes on `(document_key, status, sha256(changesurl or url))`, so retried callbacks don't create duplicate versions.
5. **Last-modified-by** comes from `users[]` / `actions[]` in the callback payload. A version touched by several co-editors is attributed to all of them (`document_versions.modified_by` = the user who triggered the save; the full list goes in `document_version_contributors`).
6. **Read-only mode**: `editorConfig.mode = "view"` and `permissions.edit = false` when the user lacks `edit` or the document is locked (approved/under approval with lock policy).
7. **Download/print/copy** flags in the editor config mirror the user's `download` permission.

### Implementation decisions (Phase 6)

Settled in `apps/api/src/modules/onlyoffice/` and pinned by `test/integration/onlyoffice.test.ts`, which runs against a simulated Document Server (`apps/api/dev/mockDocumentServer.ts`):

- **Key lifetime.** The key is created when someone first opens the current version and is stored in `documents.edit_key`. Any new version clears it (save, upload, restore), except a force-save, which keeps the session going. ONLYOFFICE user ids are our user UUIDs, never internal ids.
- **Trust.** The editor config, the file download (`AuthorizationJwt` header, payload must name that exact version URL) and every callback (signed body `token`, or the header's `payload`) are verified with `ONLYOFFICE_JWT_SECRET`. Only the signed copy of a callback is used. Invalid tokens get 401 `{"error":1}` and change nothing.
- **Saving.** Status 2 and 6 download the file from `ONLYOFFICE_INTERNAL_URL` only (no redirects, 120 s timeout), then run the same checks as an upload: size limit, non-empty, magic bytes match the document's extension, malware scan, and the Content-Length must match. Anything failing answers `{"error":1}` so the Document Server keeps the changes and retries; nothing is left in `Temporary/`. Storage quotas aren't applied to saves, so edits are never lost to a full quota.
- **Attribution.** `modified_by` is `users[0]` (the last editor); everyone in `users` and `history.changes` goes into `document_version_contributors`. The audit action is `document.edited_online`.
- **Idempotency.** `onlyoffice_callbacks` is unique on (key, status, sha256(status|url|changesurl)). A repeat of a handled callback answers 0 without a new version; a failed one may be retried; one still processing answers 1 (retry later) until it is 10 minutes old.
- **Stale sessions.** If someone uploads or restores a version while others are editing, the editors' later save is still kept, as the next version (logged as a stale session). Edit rights are checked when the editor opens; a save from a session that started with edit rights is accepted. Phase 7 should end open sessions (Command Service `drop`) when a document is locked for approval.
- **Presence.** Status 1 upserts `document_collaborators` for the session key; users missing from `users` are marked disconnected; status 4 and status 2 clear the session. `GET /collaborators` lists the current session's editors seen in the last 12 hours; the editor page polls it every 10 s (Socket.IO broadcast comes with Phase 8 notifications).
- **Formats.** docx, xlsx, pptx, odt, ods and odp open for editing. doc, xls, ppt, rtf, csv and txt open read-only in the editor; PDFs keep the built-in preview. Images aren't sent to the editor (415).
- **Development.** `npm run dev:docserver -w @dmcs/api` starts the simulated Document Server on :8085, and Vite proxies `/office/`. It implements the parts of the protocol above with a plain-text editor for .docx. **The real co-editing gate (two browsers, DOCX/XLSX/PPTX) still has to run against ONLYOFFICE Docs on the server.**

---

## 5. Security architecture (summary)

| Threat | Control |
|---|---|
| Internet attack surface | VPN-only (ADR-1). The edge firewall forwards only UDP 51820. RDP, MySQL, SMB and 443 are never forwarded |
| Credential attacks | Argon2id hashes, per-IP + per-account rate limit, lockout after 5 failures (15 min, escalating), TOTP MFA (mandatory for admins), login history |
| Session theft | 15-min access JWT in memory. Refresh token in `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth` cookie, rotated on use with reuse detection (reuse = revoke whole session family) |
| CSRF | Access token sent as a Bearer header (not ambient). The refresh endpoint also requires the `X-CSRF-Token` double-submit header |
| XSS | React escaping, no `dangerouslySetInnerHTML`, strict CSP via Helmet. The preview of HTML/SVG uploads is served as `attachment` with `Content-Security-Policy: sandbox` |
| Broken access control | A central policy engine; **every** resource route calls `authorize()`. Tests cover each role × action × scope |
| Path traversal | Storage paths are built only from server-generated UUIDs + an allow-listed extension. The user-supplied filename is stored only as metadata. A `path.resolve` containment check runs before each FS op |
| Malicious uploads | Extension allow-list + magic-byte check + size limit + ClamAV scan in quarantine before commit. Fail closed |
| SQL injection | Knex parameterised queries only; raw SQL is lint-banned except in migrations |
| ONLYOFFICE spoofing | JWT is required on config, on file download and on callbacks. Internal endpoints are firewalled to the VM IP |
| Insider misuse | Append-only audit log (no UPDATE/DELETE grant on `activity_logs` for the app DB user) |
| Data loss | Immutable versions, recycle bin, nightly encrypted offsite backups, monthly restore test |

---

## 6. Scalability path

| Growth trigger | Change |
|---|---|
| > 20 simultaneous editor connections | The ONLYOFFICE Community Edition is capped at **20 simultaneous connections** (verify the current licence terms). Move to ONLYOFFICE Docs Enterprise, or schedule editing. **Flag for the business owner before go-live.** |
| > 150 users or multiple API instances | Socket.IO Redis adapter; move rate-limit state to Redis |
| Storage > single disk | `storage` service is an interface → swap in an SMB/NAS or S3-compatible (MinIO) driver |
| Full-text search inside files | Add a text-extraction job + MySQL FULLTEXT on extracted text, or Meilisearch |
