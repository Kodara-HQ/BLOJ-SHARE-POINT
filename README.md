# BLOJ SharePoint — Enterprise Document Management & Collaboration System

A company-owned digital workspace, similar to SharePoint/OneDrive. It offers departmental document libraries, secure internal sharing, version history, approval workflows and **real-time co-editing of Word, Excel and PowerPoint files through ONLYOFFICE Docs**. It is hosted on the company's own Windows Server and reachable from the office LAN, branches and home over WireGuard VPN.

**Stack:** React + TypeScript + Tailwind + Lucide · Node.js + Express + Socket.IO · MySQL 8 · ONLYOFFICE Docs Community · Caddy (HTTPS) · WireGuard · ClamAV · restic backups

## Status

| Phase                     | State                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 — Design                | ✅ Done                                                                                                                                                                                                                                                                                                                                                                    |
| 1 — Foundation            | ✅ Done (CI green on MySQL 8.4)                                                                                                                                                                                                                                                                                                                                            |
| 2 — Authentication        | ✅ Built and tested: sign-in, MFA (TOTP + recovery codes), sessions, password reset, account security pages                                                                                                                                                                                                                                                                |
| 3 — Org & RBAC            | ✅ Built and tested: users, departments, groups, role matrix, policy engine (462-cell RBAC test)                                                                                                                                                                                                                                                                           |
| 4 — Library               | ✅ Built and tested: folders, streaming upload with ClamAV scan, versions, preview, Recycle Bin, search                                                                                                                                                                                                                                                                    |
| 5 — Sharing & ACL         | ✅ Built and tested: shares with expiry/revoke, ACL editor with inheritance, Shared with/by me, external links (off by default)                                                                                                                                                                                                                                            |
| 6 — ONLYOFFICE & versions | ✅ Built and tested against a simulated Document Server: editor, save callbacks, presence, force-save, new blank files. Real co-editing check pending on the server                                                                                                                                                                                                        |
| 7 — Approvals             | ✅ Built and tested: workflow builder, multi-step approvals with locking, reject, request changes and resubmit, cancel, comments                                                                                                                                                                                                                                           |
| 8 — Notifications & audit | ✅ Built and tested: inbox + bell, email digests, live push (Socket.IO), item activity, append-only audit grants                                                                                                                                                                                                                                                           |
| 9 — Dashboard & admin     | ✅ Built and tested: dashboard widgets, admin overview and storage, activity log with CSV export, login history, settings, retention and purge jobs                                                                                                                                                                                                                        |
| 10 — Deployment & DR      | ✅ Built: install, release (with rollback), firewall, Caddy, WireGuard and ONLYOFFICE VM scripts; backup, verify and restore-drill jobs reporting to Administration → Backups; runbooks, admin guide, API reference. Backup jobs, restore drill and a 30-user load test pass locally; the server acceptance tests in docs/runbooks/install.md §10 run on the real hardware |

## Getting started (development)

Requirements: Node.js 22 LTS or newer, and MySQL 8.0/8.4 (MariaDB is **not** compatible).

```powershell
npm install
Copy-Item apps/api/.env.example apps/api/.env   # then set DATABASE_URL, STORAGE_ROOT, JWT_ACCESS_SECRET, MFA_ENCRYPTION_KEY
npm run db:migrate
npm run db:seed
npm run user:create-admin -w @dmcs/api -- EMP0001 you@company.com First Last   # Employee ID first; prints a one-time password
npm run dev                                     # API on :4000, web on http://localhost:5173
```

| Command                                                       | Purpose                                                                                                         |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `npm test`                                                    | Unit tests. Set `TEST_DATABASE_URL` (a database name ending in `_test`) to also run the MySQL integration suite |
| `npm run lint` / `npm run typecheck` / `npm run format:check` | Static checks (all run in CI)                                                                                   |
| `npm run build`                                               | Production build of shared → api → web                                                                          |
| `npm run db:status` / `db:rollback`                           | Migration status / roll back the last batch                                                                     |

Sign in with your **Employee ID** and password. Production install: [docs/runbooks/install.md](docs/runbooks/install.md) and [deploy/](deploy/README.md).

Layout: `packages/shared` (roles, permissions and file types shared by both apps), `apps/api` (Express API, Knex migrations and seeds), `apps/web` (React app). See [docs/05](docs/05-folder-structure.md).

## Design package

| #   | Document                                                                                                               | Contents                                                                             |
| --- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 01  | [System architecture](docs/01-system-architecture.md)                                                                  | Components, ADRs, request paths, ONLYOFFICE lifecycle, security architecture         |
| 02  | [Database design](docs/02-database-design.md) · [schema.sql](database/schema.sql)                                      | ER diagrams, table catalogue, full MySQL DDL + seed                                  |
| 03  | [Roles & permissions](docs/03-roles-and-permissions.md)                                                                | Role matrix, scopes, effective-permission algorithm, test matrix                     |
| 04  | [API architecture](docs/04-api-architecture.md)                                                                        | Conventions, middleware, endpoint catalogue, Socket.IO events                        |
| 05  | [Folder structure](docs/05-folder-structure.md)                                                                        | Monorepo layout, scripts, `.env.example` keys                                        |
| 06  | [UI/UX design plan](docs/06-ui-ux-design-plan.md)                                                                      | Tokens, shell, screens, states, responsive, accessibility                            |
| 07  | [Server & deployment plan](docs/07-server-deployment-plan.md)                                                          | Windows Server layout, network/split DNS, Caddy, ONLYOFFICE VM, firewall, backups/DR |
| 08  | [Implementation roadmap](docs/08-implementation-roadmap.md)                                                            | Phases, gates, open business questions                                               |
| —   | [Runbooks](docs/runbooks/install.md) · [restore](docs/runbooks/restore.md) · [operations](docs/runbooks/operations.md) | Install, release, backup/restore, daily operations                                   |
| —   | [Administrator guide](docs/admin-guide.md) · [API reference](docs/api-reference.md)                                    | Using the admin screens; integrating with the API                                    |
