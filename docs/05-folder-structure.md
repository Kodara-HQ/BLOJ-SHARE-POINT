# 05 — Application Folder Structure

An npm-workspaces monorepo. Application source code never lives in the document storage root (`D:\CompanyWorkspace`).

```
BLOJ-SHARE-POINT/
├── apps/
│   ├── api/                              # Node.js + Express + TypeScript
│   │   ├── src/
│   │   │   ├── app.ts                    # express app (public listener)
│   │   │   ├── internal-app.ts           # express app for ONLYOFFICE/backup internal routes
│   │   │   ├── server.ts                 # boots both listeners + Socket.IO + jobs
│   │   │   ├── config/
│   │   │   │   ├── env.ts                # zod-validated process.env (fails fast on boot)
│   │   │   │   └── constants.ts
│   │   │   ├── db/
│   │   │   │   ├── knex.ts
│   │   │   │   ├── migrations/           # 0001_org_rbac.ts, 0002_auth.ts, 0003_library.ts …
│   │   │   │   └── seeds/                # roles, permissions, departments, first super admin (from env)
│   │   │   ├── middleware/
│   │   │   │   ├── authenticate.ts  authorize.ts  validate.ts
│   │   │   │   ├── rateLimit.ts  requestId.ts  errorHandler.ts  notFound.ts
│   │   │   ├── lib/
│   │   │   │   ├── errors.ts  logger.ts  crypto.ts  jwt.ts  pagination.ts
│   │   │   ├── modules/                  # one folder per domain; each has routes/controller/service/repo/schemas/tests
│   │   │   │   ├── auth/  users/  departments/  groups/  rbac/
│   │   │   │   ├── folders/  documents/  versions/  search/  favourites/  recycle-bin/
│   │   │   │   ├── storage/  scanning/  sharing/  onlyoffice/  approvals/
│   │   │   │   ├── notifications/  audit/  dashboard/  admin/  backups/
│   │   │   ├── realtime/                 # socket.io setup, auth, rooms, emitters
│   │   │   └── jobs/                     # share expiry, trash purge, retention, session cleanup, temp cleanup
│   │   ├── test/
│   │   │   ├── setup.ts                  # creates test DB, runs migrations, temp storage root
│   │   │   ├── factories/                # users, departments, folders, documents
│   │   │   └── integration/              # supertest suites, RBAC matrix suite
│   │   ├── templates/                    # blank.docx, blank.xlsx, blank.pptx
│   │   ├── .env.example
│   │   ├── knexfile.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   └── web/                              # React + Vite + TypeScript + Tailwind
│       ├── src/
│       │   ├── main.tsx  App.tsx  router.tsx
│       │   ├── api/                      # typed fetch client, auth refresh interceptor, query keys
│       │   ├── auth/                     # AuthProvider, RequireAuth, RequirePermission, login/MFA screens
│       │   ├── components/
│       │   │   ├── ui/                   # Button, Input, Select, Dialog, Drawer, Dropdown, Tabs, Badge, Avatar,
│       │   │   │                         # Tooltip, Toast, Table, Pagination, Skeleton, EmptyState, ErrorState
│       │   │   ├── layout/               # AppShell, Sidebar, Header, GlobalSearch, UserMenu, NotificationBell
│       │   │   ├── library/              # FileGrid, FileList, FileIcon, Breadcrumbs, Toolbar, UploadDropzone,
│       │   │   │                         # UploadQueue, ItemContextMenu, DetailsPane, MoveCopyDialog, RenameDialog
│       │   │   ├── sharing/              # ShareDialog, PeoplePicker, PermissionsPanel
│       │   │   ├── versions/             # VersionHistoryDrawer
│       │   │   ├── approvals/            # SubmitForApprovalDialog, ApprovalTimeline, DecisionPanel
│       │   │   └── editor/               # OnlyOfficeEditor (loads api.js, mounts DocEditor), PresenceBar
│       │   ├── pages/
│       │   │   ├── Dashboard/  MyDocuments/  CompanyDocuments/  Departments/  DepartmentWorkspace/
│       │   │   ├── SharedWithMe/  SharedByMe/  Recent/  Favourites/  Approvals/  ApprovalDetail/
│       │   │   ├── Notifications/  RecycleBin/  Search/  DocumentEditor/  Profile/  Security/
│       │   │   └── admin/                # Overview, Users, Departments, Groups, Roles, Workflows,
│       │   │                             # Retention, Audit, LoginHistory, Storage, Backups, Settings
│       │   ├── hooks/                    # useSocket, usePermissions, useUpload, useDebounce …
│       │   ├── stores/                   # zustand: view mode, selection, upload queue
│       │   ├── styles/index.css          # tailwind layers + CSS variables (tokens)
│       │   └── utils/                    # formatBytes, formatDate, fileTypes
│       ├── public/
│       ├── index.html
│       ├── tailwind.config.ts
│       └── package.json
│
├── packages/
│   └── shared/                           # imported by both apps
│       └── src/
│           ├── permissions.ts            # permission codes, role codes, scopes (single source of truth)
│           ├── fileTypes.ts              # allowed extensions, MIME, editor type (word/cell/slide/pdf)
│           ├── schemas/                  # zod DTO schemas → API validation + frontend forms + OpenAPI
│           └── types/                    # API response types
│
├── database/
│   └── schema.sql                        # Phase 0 reference DDL (migrations are authoritative from Phase 1)
│
├── deploy/                               # Phase 10, see deploy/README.md
│   ├── windows/
│   │   ├── install-services.ps1          # service account, folder ACLs, NSSM services for API, Caddy
│   │   ├── build-release.ps1             # build + lint + test + zip (+ .sha256), on a workstation
│   │   ├── release.ps1                   # migrate + grants + switch junction + health check + rollback
│   │   ├── firewall-rules.ps1
│   │   └── mysql-accounts.sql            # migrator, runtime, backup, restore-drill accounts
│   ├── caddy/Caddyfile
│   ├── onlyoffice/docker-compose.yml  .env.example  setup-vm.sh
│   ├── wireguard/server.conf.example  client.conf.example  new-peer.ps1
│   ├── backup/
│   │   ├── DmcsBackup.psm1               # shared: config, logging, reporting to the API
│   │   ├── backup-mysql.ps1  backup-files.ps1  verify-backups.ps1  restore-test.ps1
│   │   └── register-tasks.ps1  backup.psd1.example
│   └── tools/load-test.mjs               # 30-user concurrency test
│
├── docs/                                 # this design package + later API docs, runbooks, admin guide
├── .github/workflows/ci.yml              # lint, typecheck, unit + integration tests (MySQL service)
├── .editorconfig  .gitignore  .nvmrc  .prettierrc  eslint.config.js
├── package.json                          # workspaces + root scripts
└── README.md
```

## Root scripts (planned)

| Script | Does |
|---|---|
| `npm run dev` | API (tsx watch) + web (Vite) concurrently |
| `npm run build` | shared → api → web |
| `npm run test` | Unit + integration (needs `TEST_DATABASE_URL`) |
| `npm run lint` / `typecheck` | ESLint, `tsc --noEmit` across workspaces |
| `npm run db:migrate` / `db:rollback` / `db:seed` | Knex |

## `apps/api/.env.example` (planned keys)

```
NODE_ENV=production
PUBLIC_BASE_URL=https://documents.companydomain.com
PORT=4000
INTERNAL_HOST=10.10.0.10
INTERNAL_PORT=4000

DATABASE_URL=mysql://dmcs_app:CHANGE_ME@127.0.0.1:3306/dmcs
MIGRATION_DATABASE_URL=mysql://dmcs_migrator:CHANGE_ME@127.0.0.1:3306/dmcs

JWT_ACCESS_SECRET=CHANGE_ME_64_RANDOM_BYTES
JWT_ACCESS_TTL=15m
REFRESH_TOKEN_TTL_DAYS=7
MFA_ENCRYPTION_KEY=CHANGE_ME_32_BYTES_BASE64

STORAGE_ROOT=D:\CompanyWorkspace
MAX_UPLOAD_BYTES=104857600

CLAMAV_HOST=127.0.0.1
CLAMAV_PORT=3310

ONLYOFFICE_PUBLIC_PATH=/office/
ONLYOFFICE_INTERNAL_URL=http://10.10.0.11
ONLYOFFICE_JWT_SECRET=CHANGE_ME_SHARED_WITH_DOCUMENT_SERVER
ONLYOFFICE_JWT_HEADER=AuthorizationJwt
API_INTERNAL_URL_FOR_ONLYOFFICE=http://10.10.0.10:4000

SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
MAIL_FROM="Company Documents <no-reply@companydomain.com>"

BOOTSTRAP_SUPERADMIN_EMAIL=
```
