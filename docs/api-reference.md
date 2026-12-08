# API reference

The DMCS web app is built entirely on this HTTP API, so anything the app does, an integration can
do with the same rights as the person whose account it uses. The full endpoint catalogue (every
route, its parameters and the permission it needs) is [docs/04 §3](04-api-architecture.md#3-endpoint-catalogue);
this page is the practical guide.

- **Base URL:** `https://documents.companydomain.com/api/v1` (reachable on the office network and the VPN only).
- **Format:** JSON in and out (UTF-8). File uploads are `multipart/form-data`.
- **IDs:** documents, folders, users and approvals are addressed by UUID.
- **Times:** ISO 8601, UTC.

## Signing in

```bash
# 1. Employee ID + password
curl -s -c jar.txt -X POST $BASE/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"employeeId":"FIN-0042","password":"…"}'
# → {"accessToken":"eyJ…","user":{…}}
#   or, with two-step verification: {"mfaRequired":true,"mfaToken":"…"}

# 2. Only when mfaRequired: the 6-digit code (or a recovery code) within 5 minutes
curl -s -c jar.txt -X POST $BASE/auth/mfa/verify \
  -H 'Content-Type: application/json' \
  -d '{"mfaToken":"…","code":"123456"}'

# 3. Every other call
curl -s $BASE/dashboard -H "Authorization: Bearer $ACCESS_TOKEN"
```

- The access token lasts **15 minutes**. Renew it with `POST /auth/refresh`, which needs the
  refresh cookie from sign-in (`-b jar.txt`) and the `X-CSRF-Token` header (the value of the
  `dmcs_csrf` cookie). Each refresh replaces the refresh cookie; using an old one signs every
  session of that person out (theft protection).
- `user.restrictions` lists anything the person must do in the web app first
  (`password_change`, `mfa_setup`); until then other calls answer 403.
- Sign out with `POST /auth/logout`.

Use a dedicated account for integrations, with only the roles it needs, and treat its password
like any other secret.

## Errors

```json
{ "error": { "code": "DOCUMENT_NOT_FOUND", "message": "Document not found", "requestId": "4f1c…" } }
```

| Status | Typical codes | Meaning |
|---|---|---|
| 400 | `VALIDATION_FAILED` (with `details`), `INVALID_CREDENTIALS` | The request is wrong; fix it before retrying |
| 401 | `UNAUTHENTICATED`, `INVALID_CREDENTIALS`, `TOKEN_EXPIRED` | Sign in or refresh the access token |
| 403 | `FORBIDDEN`, `ACTION_REQUIRED` | Not allowed, or the person must first finish a step in the web app |
| 404 | `*_NOT_FOUND`, `ROUTE_NOT_FOUND` | Doesn't exist **or you can't see it**: the API never reveals whether a hidden item exists |
| 409 | `NAME_CONFLICT`, `EMAIL_TAKEN`, `EMPLOYEE_ID_TAKEN` | Conflicts with the current state |
| 413 | `FILE_TOO_LARGE` | Over the maximum upload size (Administration → Settings) |
| 423 | `DOCUMENT_LOCKED`, `ACCOUNT_LOCKED` | Locked (e.g. under approval), or the account is locked after failed sign-ins (`details.retryAfterSeconds`) |
| 429 | `RATE_LIMITED` | Too many requests: wait (`RateLimit-Reset` header) and retry |
| 503 | `SCANNER_UNAVAILABLE` | Uploads are paused while malware scanning is down |

Quote the `requestId` when reporting a problem: it finds the request in the server log.

## Limits

| What | Limit |
|---|---|
| Requests | 300 per minute per client address (`API_RATE_LIMIT_PER_MINUTE` on the server) |
| Sign-in and password-reset requests | 10 per minute per address, plus account lockout after repeated failures |
| JSON body | 1 MB |
| Upload | The `max_upload_bytes` setting (100 MB by default) |
| Lists | Paged; `limit` up to 200 (500 for folder contents) |

## Common tasks

| Task | Call |
|---|---|
| Libraries I can open | `GET /libraries` → each has a `root` folder |
| Folder contents | `GET /folders/{uuid}/children?sort=modifiedAt&order=desc` |
| Search | `GET /search?q=budget&type=xlsx,pdf` |
| Document details | `GET /documents/{uuid}` (includes `effectivePermissions`) |
| Download | `GET /documents/{uuid}/download` (current version) or `?versionId=` |
| Upload documents | `POST /documents/upload` (multipart: `folderUuid`, then the file parts) |
| Upload a new version | `POST /documents/{uuid}/versions` (multipart, one file) |
| Versions | `GET /documents/{uuid}/versions` |
| Notifications | `GET /notifications` |

Everything an integration does is recorded in the Activity log under its account, like a person's
actions.

## Live updates

The web app receives notifications and document changes over Socket.IO at `/socket.io`
(authenticated with the access token). See [docs/04 §4](04-api-architecture.md#4-real-time-socketio).

## Server-only endpoints

Two groups of routes are not for integrations and are not reachable through the HTTPS front end:
the ONLYOFFICE Document Server's file and callback routes (internal listener, signed with the
Document Server's secret) and `POST /internal/backups/report`, which the backup scripts on the
server itself call with `BACKUP_REPORT_TOKEN`.
