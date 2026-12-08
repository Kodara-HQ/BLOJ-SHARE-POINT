# 08 — Implementation Roadmap

Each phase ends with a **gate**: its tests pass against a real MySQL database, a security review checklist is complete, and the integration with earlier phases is verified. We don't start the next phase until the gate passes.

| Phase | Scope | Gate (must pass) |
|---|---|---|
| **0 — Design** *(this package)* | Architecture, ER/DDL, permission matrix, API, folder structure, UI/UX, deployment plan | Stakeholder sign-off on the open questions below |
| **1 — Foundation** | Monorepo, TS/ESLint/Prettier, env validation, Knex migrations from `schema.sql`, seeds, pino logging, error handling, `/health`, CI with a MySQL service, React shell with routing + Tailwind tokens | `migrate:latest` + `rollback` clean on MySQL 8; CI green; app shell renders |
| **2 — Authentication** | Login/logout, Argon2id, refresh rotation + reuse detection, lockout, rate limits, login history, TOTP MFA + recovery codes, password reset (SMTP), forced change, sessions UI | Auth test suite (incl. brute-force, token reuse, deactivated user, CSRF on refresh) |
| **3 — Org & RBAC** | Departments, users admin, groups, role assignment with rank rule, the policy engine + SQL visibility predicate | ~400-case RBAC matrix suite green; code and SQL paths agree |
| **4 — Library & storage** | Folders, upload pipeline (allow-list, magic bytes, size, ClamAV, quarantine), download/preview, rename/move/copy, Recycle Bin, tags/categories, favourites, recent, search, grid/list UI | Path-traversal + malicious-upload tests; EICAR test file is rejected; UI states covered |
| **5 — Sharing & ACL** | Shares (user/dept/group, expiry, revoke), ACL editor with inheritance, Shared with/by me, external links behind the setting | Expired/revoked shares deny access; inheritance break works |
| **6 — ONLYOFFICE & versions** | DS VM, editor config + JWT, file + callback endpoints, keys, statuses 1/2/3/4/6/7, idempotency, presence, version history + restore, blank-file creation | Two browsers co-edit one DOCX/XLSX/PPTX; save creates exactly one version; killed-mid-save leaves no partial version; read-only mode enforced |
| **7 — Approvals** | Workflow templates, submit/approve/reject/request changes, locking, history, notifications | Full multi-step scenario + unauthorised-approver tests |
| **8 — Notifications & audit** | Socket.IO rooms/events, notification inbox + email, audit coverage of all sensitive actions | Every action in the brief's notification list emits; audit rows are immutable for the app user |
| **9 — Dashboard & admin** | Dashboard widgets, admin overview, storage/usage, audit & login-history views, settings, retention jobs | Admin-only routes reject non-admins; stats match the DB |
| **10 — Deployment & DR** | Install scripts, Caddy, WireGuard configs, firewall script, backup/verify/restore scripts, runbooks, API docs, admin guide | Fresh-server install from docs; restore drill; LAN + VPN + branch tests from separate networks; reboot recovery; 30-user concurrency test |

## Open questions for the business (please answer before Phase 1)

1. **ONLYOFFICE licence.** The Community Edition is AGPL v3 and limited to **20 simultaneous connections**. With 30 staff, are 20 concurrent open editors enough? If not, budget for ONLYOFFICE Docs Enterprise.
2. **VPN-only access (ADR-1).** Is it acceptable that remote staff must connect WireGuard before opening the site? (The alternative is a public HTTPS endpoint, which needs extra hardening.)
3. **DNS provider** for `companydomain.com` (needed for the Let's Encrypt DNS-01 challenge), and the real domain name.
4. **Confidential folders.** Should the Company Administrator see HR/Finance confidential folders? The current design says **no** (Super Admin + the department only).
5. **Employee edit scope.** By default, employees can edit any document in their own department library. Should edit be limited to their own documents plus explicitly shared ones?
6. **Default approval chain.** Is Employee → Department Head → Management the only workflow, or are there per-department variations (e.g. Finance → CFO)?
7. **Offsite backup target**: cloud bucket (B2/S3/Azure) or a rotated external disk?
8. **Email**: SMTP relay details for password reset and notification emails (Microsoft 365, Google Workspace or a local relay).
9. **Server spec**: confirm RAM/CPU, that Hyper-V is available (or that a separate Linux host can be used for ONLYOFFICE), and the `D:` volume size.
10. **Retention rules**: any legal retention periods per department (e.g. Finance 7 years)?
