# BLOJ SharePoint — Enterprise Document Management & Collaboration System

A company-owned digital workspace, similar to SharePoint/OneDrive. It offers departmental document libraries, secure internal sharing, version history, approval workflows and **real-time co-editing of Word, Excel and PowerPoint files through ONLYOFFICE Docs**. It is hosted on the company's own Windows Server and reachable from the office LAN, branches and home over WireGuard VPN.

**Stack:** React + TypeScript + Tailwind + Lucide · Node.js + Express + Socket.IO · MySQL 8 · ONLYOFFICE Docs Community · Caddy (HTTPS) · WireGuard · ClamAV · restic backups

## Status

**Phase 0: Design.** No application code yet. Implementation follows the phased roadmap, and each phase is tested and reviewed before the next starts.

## Design package

| # | Document | Contents |
|---|---|---|
| 01 | [System architecture](docs/01-system-architecture.md) | Components, ADRs, request paths, ONLYOFFICE lifecycle, security architecture |
| 02 | [Database design](docs/02-database-design.md) · [schema.sql](database/schema.sql) | ER diagrams, table catalogue, full MySQL DDL + seed |
| 03 | [Roles & permissions](docs/03-roles-and-permissions.md) | Role matrix, scopes, effective-permission algorithm, test matrix |
| 04 | [API architecture](docs/04-api-architecture.md) | Conventions, middleware, endpoint catalogue, Socket.IO events |
| 05 | [Folder structure](docs/05-folder-structure.md) | Monorepo layout, scripts, `.env.example` keys |
| 06 | [UI/UX design plan](docs/06-ui-ux-design-plan.md) | Tokens, shell, screens, states, responsive, accessibility |
| 07 | [Server & deployment plan](docs/07-server-deployment-plan.md) | Windows Server layout, network/split DNS, Caddy, ONLYOFFICE VM, firewall, backups/DR |
| 08 | [Implementation roadmap](docs/08-implementation-roadmap.md) | Phases, gates, open business questions |
