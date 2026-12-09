# 04 — API Architecture

Base URL: `https://documents.companydomain.com/api/v1`. REST + JSON. The OpenAPI 3.1 spec is generated from the Zod schemas (`zod-to-openapi`) and served at `/api/v1/docs` to authenticated admins.

## 1. Conventions

| Topic | Convention |
|---|---|
| Auth | `Authorization: Bearer <access JWT>` (15 min, HS256, claims `sub`=user uuid, `sid`=session id, `mfa`=bool, `ver`=token version) |
| IDs in URLs | UUIDs only |
| Validation | Zod on `params`, `query` and `body`. Unknown keys are stripped. 400 on failure |
| Pagination | `?page=1&pageSize=50` (max 200) → `{ data: [...], meta: { page, pageSize, total } }` |
| Sorting / filtering | `?sort=name\|modifiedAt\|size\|owner&order=asc\|desc&type=docx,pdf&tag=…&q=…` |
| Errors | `{ error: { code: "DOCUMENT_NOT_FOUND", message: "…", details?: [...] , requestId } }` with correct HTTP status. No stack traces in production |
| Rate limits | Global 300 req/min per client address (`API_RATE_LIMIT_PER_MINUTE`; VPN and branch traffic must not be NATed). Auth endpoints 10/min/IP + per-account lockout. Uploads 60/min/user |
| Idempotency | `Idempotency-Key` header accepted on uploads and share creation |
| Request ID | `X-Request-Id` is generated or propagated and included in logs and error bodies |
| Item payloads | Every document/folder response includes `effectivePermissions: string[]` for UI gating |

## 2. Middleware pipeline

```
requestId → pino-http logger → helmet(CSP) → cors(own origin only) → rateLimit
→ json/urlencoded (1 MB limit) → cookieParser → router
   └─ per-route: validate(schema) → authenticate → requireMfaIfEnrolled → authorize(action, loader) → controller
→ notFound → errorHandler (maps AppError / ZodError / MySQL errors to codes)
```

`authorize(action, loader)` loads the target resource (via UUID), computes effective permissions (see doc 03), attaches `req.resource` and throws 404/403 as appropriate. **No controller touches a resource that didn't pass through `authorize`.** A lint rule and a route-table test enforce this: every route must declare `auth: 'public' | 'user' | 'internal'` and a policy.

## 3. Endpoint catalogue

### 3.1 Auth — `/auth`
| Method | Path | Notes |
|---|---|---|
| POST | `/auth/login` | `{employeeId, password}` (Employee ID is trimmed and matched case-insensitively) → `{accessToken, user}` + refresh cookie, **or** `{mfaRequired: true, mfaToken}` (5-min challenge token) |
| POST | `/auth/mfa/verify` | `{mfaToken, code \| recoveryCode}` → tokens |
| POST | `/auth/refresh` | Cookie + `X-CSRF-Token` → rotated refresh cookie + new access token. Reuse of an old token revokes the family |
| POST | `/auth/logout` | Revokes the current session |
| POST | `/auth/logout-all` | Revokes all of the user's sessions |
| POST | `/auth/password/forgot` | Always 202 (no user enumeration). Emails a reset link |
| POST | `/auth/password/reset` | `{token, newPassword}`. Revokes all sessions |
| POST | `/auth/password/change` | Authenticated. Needs the current password |
| POST | `/auth/mfa/setup` | → `{otpauthUrl, qrSvg}` (pending until confirmed) |
| POST | `/auth/mfa/confirm` | `{code}` → `{recoveryCodes[10]}` (shown once) |
| DELETE | `/auth/mfa` | Needs password + code. Blocked for roles where MFA is mandatory |
| GET | `/auth/sessions` | My active sessions (device, IP, last used) |
| DELETE | `/auth/sessions/:id` | Revoke one session |

### 3.2 Me & users
| Method | Path | Notes |
|---|---|---|
| GET/PATCH | `/me` | Profile (name, phone, job title, avatar) |
| GET | `/me/login-history` | |
| GET | `/users?q=&departmentId=&status=` | Directory for share pickers (minimal fields). Admin gets full fields |
| POST | `/users` | Admin: create with a unique `employeeId` and a starting `password` (`mustChangePassword`, default true). The account is `active` at once; no email is sent. `400 WEAK_PASSWORD`, `409 EMPLOYEE_ID_TAKEN` / `EMAIL_TAKEN` |
| POST | `/users/:uuid/password` | Admin: set `{password, mustChangePassword}` directly. Activates a `pending` account, clears lockout, voids unused reset links, revokes sessions |
| GET/PATCH | `/users/:uuid` | Admin. `employeeId` is shown to administrators only (not in the directory) and can be changed |
| POST | `/users/:uuid/activate` · `/deactivate` · `/unlock` · `/reset-password` · `/reset-mfa` | Admin. Deactivation revokes sessions |
| PUT | `/users/:uuid/roles` | `[{roleCode, departmentId?}]`, enforcing the rank rule |
| POST | `/users/:uuid/transfer-ownership` | Super Admin: move personal docs to another user |
| DELETE | `/users/:uuid` | Super Admin: delete a deactivated account, body `{transferToUuid}`. Everything they own goes to that user first (docs/03 §14). `409 USER_ACTIVE` / `CANNOT_DELETE_SELF` / `SAME_USER` / `HAS_APPROVAL_WORK` |

### 3.3 Departments, groups, roles
| Method | Path | Notes |
|---|---|---|
| GET/POST | `/departments` | List (all users) / create (admin) |
| GET/PATCH | `/departments/:id` | Set head, quota, active |
| GET/POST/DELETE | `/departments/:id/members` | Dept Head/Admin of that dept, or Company Admin |
| GET/POST | `/groups` · GET/PATCH/DELETE `/groups/:id` · POST/DELETE `/groups/:id/members` | |
| GET | `/roles` | With permissions + scopes |
| PUT | `/roles/:code/permissions` | Super Admin |

### 3.4 Library
| Method | Path | Notes |
|---|---|---|
| GET | `/libraries` | Libraries visible to me: personal, company, departments |
| GET | `/folders/:uuid` | Folder + breadcrumb + `effectivePermissions` |
| GET | `/folders/:uuid/children?sort&order&type&page` | Folders first, then documents |
| POST | `/folders` | `{parentUuid, name, description?}` |
| PATCH | `/folders/:uuid` | Rename / description / confidential / inherit |
| POST | `/folders/:uuid/move` · `/copy` | `{targetFolderUuid}`. Checks permission on both source and target |
| DELETE | `/folders/:uuid` | Soft delete, recursive |
| POST | `/documents/upload` | `multipart/form-data`: `folderUuid`, `files[]` (≤ N per request), optional `description`, `tags[]`. Pipeline: stream to `Temporary/uploads` → size check → extension allow-list → magic-byte check → ClamAV → move to final path → DB tx. Returns per-file results (partial success allowed) |
| POST | `/documents/:uuid/versions` | Upload a new version of an existing file (multipart) |
| POST | `/documents` | Create blank DOCX/XLSX/PPTX from a template → returns doc (then open the editor) |
| GET/PATCH | `/documents/:uuid` | Metadata: name, description, category, tags |
| POST | `/documents/:uuid/move` · `/copy` | |
| DELETE | `/documents/:uuid` | Soft delete |
| GET | `/documents/:uuid/download?versionId=` | Streams the file with `Content-Disposition: attachment; filename*=UTF-8''…` |
| GET | `/documents/:uuid/preview` | Inline for PDF and images (`Content-Security-Policy: sandbox`). Office types → ONLYOFFICE in `view` mode |
| GET | `/documents/:uuid/download-link` | Returns a 60-second single-use signed URL for `<a href>` downloads without a Bearer header |
| GET | `/search?q=&type=&departmentId=&tag=&owner=&modifiedFrom=&modifiedTo=` | FULLTEXT on name/description + filters, always RBAC-filtered |
| POST/DELETE | `/favourites/:type/:uuid` | `type` = document \| folder |
| GET | `/views/recent` · `/views/favourites` · `/views/shared-with-me` · `/views/shared-by-me` · `/views/my-documents` | Sidebar views |
| GET | `/recycle-bin` | Items I deleted (admins: their scope) |
| POST | `/recycle-bin/:type/:uuid/restore` | Restores to the original folder, or to the library root if that folder is gone |
| DELETE | `/recycle-bin/:type/:uuid` | Permanent purge (admins only; blob files deleted after DB commit) |
| GET/POST | `/tags` · GET `/categories` | |

### 3.5 Versions
| Method | Path | Notes |
|---|---|---|
| GET | `/documents/:uuid/versions` | Number, size, modified by, contributors, change description, source |
| GET | `/documents/:uuid/versions/:versionId/download` | |
| POST | `/documents/:uuid/versions/:versionId/restore` | `{changeDescription?}` → creates a new version (copy). Never deletes |
| PATCH | `/documents/:uuid/versions/:versionId` | Edit change description only |

### 3.6 Permissions & sharing
| Method | Path | Notes |
|---|---|---|
| GET | `/{folders\|documents}/:uuid/permissions` | Effective + explicit + inherited entries (with source) |
| POST/PATCH/DELETE | `/{folders\|documents}/:uuid/permissions[/:id]` | Needs `manage_permissions` |
| GET | `/{folders\|documents}/:uuid/shares` | |
| POST | `/shares` | `{targetType, targetUuid, recipients:[{type:user\|department\|group, id}], canEdit, canDownload, expiresAt?, message?}`. Notifies recipients |
| PATCH | `/shares/:id` | Change permissions/expiry |
| DELETE | `/shares/:id` | Revoke |
| POST | `/external-links` · DELETE `/external-links/:id` | 403 `EXTERNAL_SHARING_DISABLED` unless enabled |
| GET | `/public/links/:token` | Public route, used only if external sharing is enabled. Rate-limited, optional password |
| POST | `/public/links/:token/file` | Public. `{password?, inline?}` → the file. The password goes in the body, never in the URL. Downloads count against `maxDownloads` |
| PUT | `/folders/:uuid/inheritance` | `{inherit, copyInherited = true}`. Needs `manage_permissions`; not on library roots |
| GET | `/documents/:uuid/external-links` | Active links (tokens are never returned again) |
| GET | `/sharing/settings` | `{externalSharingEnabled, canCreateExternalLinks}` for the UI |
| GET | `/views/shared-with-me` · `/views/shared-by-me` | Items shared with me (not my own), and my unrevoked shares grouped by item |

Principals are written as `{type: 'user', uuid}`, `{type: 'department' \| 'group', id}` or, for ACL entries only, `{type: 'role', code}`. Recipient notifications (marked above) arrive in Phase 8.

### 3.7 ONLYOFFICE
| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/documents/:uuid/editor-config?mode=edit\|view` | user | Returns `{ documentServerUrl: "/office/", config, token }`. `mode=edit` needs `edit`, otherwise it falls back to view |
| POST | `/documents/:uuid/force-save` | user (edit) | Calls the DS Command Service `forcesave` |
| GET | `/documents/:uuid/collaborators` | user (view) | Active editors |
| GET | `/editor/settings` | user | `{ enabled }`: whether online editing is configured |
| POST | `/documents/new` | user (upload on folder) | `{folderUuid, name, type: docx|xlsx|pptx}`. Creates a blank file (version 1) through the upload checks; same-name files get " (1)" |
| GET | `/internal/onlyoffice/files/:versionId` | **DS JWT** | File stream for the Document Server. Internal listener only. The URL is embedded in the signed editor config, and the JWT's payload must name the same version |
| POST | `/internal/onlyoffice/callback/:documentUuid` | **DS JWT** | Save callback (status handling in doc 01 §4). Always answers `{"error":0\|1}` |
| GET | `/internal/onlyoffice/health` | internal | |

The internal routes are mounted on a **separate Express listener** (`10.10.0.10:4000`, firewalled to the DS VM). They aren't proxied by Caddy.

### 3.8 Approvals
| Method | Path | Notes |
|---|---|---|
| GET/POST/PATCH | `/approval-workflows[/:id]` | Admin: templates + ordered steps |
| POST | `/documents/:uuid/approvals` | `{workflowId, title, note}`. Binds the current version, optionally locks the doc, notifies step 1 approvers |
| GET | `/approvals?box=mine\|to-review\|all&status=` | "Pending approvals" |
| GET | `/approvals/:uuid` | Steps, comments, timeline |
| POST | `/approvals/:uuid/decision` | `{action: approve\|reject\|request_changes, comment}`. Only the current step's eligible approver |
| POST | `/approvals/:uuid/comments` | |
| POST | `/approvals/:uuid/cancel` · `/resubmit` | Submitter. Resubmit binds the newest version |

State machine: `in_progress → (all steps approved) approved` · `→ rejected` · `→ changes_requested → resubmit → in_progress` · `→ cancelled`. On `approved`, `documents.status = approved` and the version is marked approved in the version list. Any later edit creates a new version, and the status drops back to `draft` with an "approved version: vN" badge kept in place.

### 3.9 Dashboard, notifications, activity
| Method | Path | Notes |
|---|---|---|
| GET | `/dashboard` | Totals (docs, folders other than library roots, current-version storage) over exactly what the caller can see, the primary department's quota use, recent uploads/modified, shared with me, my department (members, latest documents), approvals waiting for me, recent document activity (30 days, sensitive actions hidden), people editing right now (presence seen in the last 5 minutes) |
| GET | `/notifications?unread=&category=&before=&limit=` | Newest first, 30 per page; `nextCursor` for the next page. Categories: approvals, sharing, permissions, documents |
| GET | `/notifications/count` | `{unread}` |
| POST | `/notifications/read` `{ids}` or `{all: true}` | Only the caller's own notifications |
| GET/PUT | `/me/notification-preferences` | `{email: {approvals, sharing, permissions, documents}}` |
| GET | `/activity?entityType=&entityUuid=` | Item activity (needs view) |

### 3.10 Admin — `/admin`
| Method | Path | Notes |
|---|---|---|
| GET | `/admin/overview` | `admin.storage.view`. Users by status, storage per library (live documents, Recycle Bin, current and all-version bytes, quota), uploads per day (14 days, UTC), signed-in sessions, failed sign-ins (24 h), DS and ClamAV health, latest run of each backup job (needs `admin.backups.view`) |
| GET | `/admin/audit?actor=&action=&entityType=&from=&to=&department=&before=&limit=` | `admin.audit.view`. `action` is a prefix (`document.`). Department-scoped holders see only rows of their departments; asking for another department is 403 |
| GET | `/admin/audit/export?…same filters` | CSV (UTF-8 with BOM, up to 10 000 rows). Cells that start like a formula are prefixed with `'`. The export itself is audited (`audit.exported`) |
| GET | `/admin/login-history?failed=&account=&from=&to=&before=&limit=` | `admin.audit.view`. Includes `summary.failed24h` and the top 5 source addresses. Department scope: only users of those departments (`account` matches the typed sign-in name or the user's email; attempts for unknown IDs are company-wide only) |
| GET/PUT | `/admin/settings` | `admin.settings.manage` (Super Admin). PUT takes only the keys to change; each is range-checked, `mfa_required_roles` must keep `super_admin`. Changes are audited with before/after. Server configuration is reported as on/off only; secrets are never returned |
| GET/POST | `/admin/retention-policies` | `admin.retention.manage`. Each policy reports `matchingDocuments`, what it would act on now |
| PATCH | `/admin/retention-policies/:id` | Partial update, including `isActive` |
| GET | `/admin/backups?job=&status=&before=&limit=` | `admin.backups.view`. `backup_runs` history plus the latest run of each job |
| GET | `/health` | Public liveness (`ok`). `/health/ready` (internal) checks DB, storage, ClamAV, DS |
| POST | `/internal/backups/report` | Backup scripts only (Phase 10). `Authorization: Bearer <BACKUP_REPORT_TOKEN>`; from 127.0.0.1 and not via the proxy (no `X-Forwarded-For`), otherwise 404; Caddy also answers 404 for `/api/v1/internal/*`. Body `{job, target, status, startedAt, finishedAt?, bytes?, snapshotId?, message?, details?}` → `backup_runs`. `failed`/`warning` notify everyone with company-wide `admin.backups.view` (`backup.failed` / `backup.warning`) |

## 4. Real-time (Socket.IO)

Handshake: `auth: { token: <access JWT> }`, checked like REST (live session, active user); a foreign `Origin` is refused. It's verified on connect and the socket is disconnected when the token expires unless the client sends `auth:refresh`. Rooms are `user:<uuid>`, `doc:<uuid>` (joined only after a `view` check) and `dept:<id>`.

| Event (server → client) | Payload | Room |
|---|---|---|
| `notification:new` | notification | `user:` |
| `document:updated` | `{uuid, versionNumber, modifiedBy}` | `doc:`, folder watchers |
| `document:versionCreated` | version summary | `doc:` |
| `document:presence` | `{uuid, collaborators:[…]}` | `doc:` |
| `approval:updated` | `{uuid, status, step}` | submitter + approvers |
| `session:revoked` | `{reason}` | `user:` → client logs out |

## 5. Upload & storage service contract

```ts
interface StorageService {
  createVersionBlob(args: { area: StorageArea; documentUuid: string; versionNumber: number; ext: AllowedExt; source: Readable })
    : Promise<{ relativePath: string; sizeBytes: number; sha256: string }>;
  openRead(relativePath: string): Promise<Readable>;          // containment-checked against STORAGE_ROOT
  deleteBlob(relativePath: string): Promise<void>;            // purge only
}
```

Every path is built as `path.join(STORAGE_ROOT, 'Documents', area, documentUuid, \`v${pad4(n)}-${randomHex(6)}.${ext}\`)`. Before any FS op, `path.resolve(p).startsWith(path.resolve(STORAGE_ROOT) + path.sep)` must hold, otherwise the request fails with `STORAGE_PATH_VIOLATION` and an audit event is written. Writes go to `Temporary\` first, then `fs.rename` (atomic on the same NTFS volume) into place.
