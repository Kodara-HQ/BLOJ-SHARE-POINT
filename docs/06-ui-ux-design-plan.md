# 06 — UI/UX Design Plan

Inspiration: SharePoint / OneDrive for Business for structure, Google Drive for simplicity. The UI is a calm, neutral workspace: content first, with colour reserved for file types, status and primary actions.

## 1. Design tokens

| Token | Value | Use |
|---|---|---|
| Font | Inter (self-hosted, no CDN), 14 px base, 1.5 line-height | All UI |
| Primary (brand) | Deep teal `#005C5C` (brand-600), hover `#004A4A` | Primary buttons, page headings, links, focus ring, sidebar background (`#004A4A`) |
| Accent | Orange `#FA860A` (accent-500) | Highlights, active-nav marker, check icons, count badges and the avatar (always with dark teal text, never white, for contrast) |
| Neutrals | slate-50 … slate-900 | Surfaces, borders, text |
| Surface | `#FFFFFF` cards on `#F7FAF9` with a faint teal dot grid (`bg-dots`); dark mode: slate-900 / slate-950 | |
| Success / Warning / Danger | emerald-600 / amber-500 / red-600 | Status badges, destructive actions |
| Radius | 10 px controls, 20 px cards, 24 px dialogs | |
| Spacing | 4 px grid (Tailwind default) | |
| Elevation | soft teal `shadow-card` (0 8 24 / 7 %) on cards, `shadow-card-hover` on hover; `shadow-lg` menus/dialogs | |
| File-type colours | Word `#2B579A` · Excel `#217346` · PowerPoint `#D24726` · PDF `#D93025` · Image `#8B5CF6` · Text/CSV `#64748B` · Archive `#CA8A04` | `FileIcon` badge tint |

**File icons** (Lucide): `FileText` (Word/TXT), `FileSpreadsheet` (Excel/CSV), `Presentation` (PowerPoint), `FileType2` (PDF), `FileImage` (images), `FileArchive` (zip), `File` (other), `Folder`/`FolderOpen`, `FolderLock` (confidential). Each icon has a small coloured extension label so it reads without relying on colour alone.

## 2. App shell

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ ☰  ◧ BLOJ Documents      [ 🔍 Search documents, people, folders…   ⌘K ]  ?  🔔³  (AB)▾ │  ← Header (56 px)
├───────────────┬──────────────────────────────────────────────────────────────────────┤
│ ⌂ Dashboard   │  Finance  ›  Budgets  ›  2027                       [+ New ▾] [⇪ Upload]│
│ 👤 My Documents│  ───────────────────────────────────────────────────────────────────── │
│ 🏢 Company Docs│  Filter: [Type ▾] [Modified ▾] [Owner ▾] [Tags ▾]   Sort: Modified ▾  ▦ ☰ │
│ ▾ Departments │  ┌───────────────────────────────────────────────────────────────────┐ │
│    HR         │  │ ☐ Name ↓              Owner       Dept   Size    Modified   Sharing │ │
│    Finance ●  │  │ ☐ 📁 Q1 reports        A. Boateng  FIN    —       2 h ago    👥      │ │
│    IT  …      │  │ ☐ 🟦 Budget 2027.xlsx  K. Mensah   FIN    48 KB   5 min ago  🔗 2     │ │
│ ⇄ Shared w/ me│  │ ☐ 🟥 Policy.pdf ✓      J. Owusu    FIN    1.2 MB  Yesterday  —       │ │
│ ↗ Shared by me│  └───────────────────────────────────────────────────────────────────┘ │
│ 🕘 Recent      │                                                    1–50 of 124  ‹ ›  │
│ ★ Favourites  │                                                                        │
│ ✓ Approvals ² │  ┌ Details pane (toggle ⓘ) ───────────┐                                │
│ 🔔 Notifications│ │ preview thumb · info · activity ·  │                                │
│ 🗑 Recycle Bin │  │ versions · sharing · approval       │                                │
│ ─────────     │  └────────────────────────────────────┘                                │
│ ⚙ Administration (admins)                                                               │
│ Finance · Dept Head   (user's department/role chip at the bottom of the sidebar)        │
└───────────────┴──────────────────────────────────────────────────────────────────────┘
```

- **Sidebar** (240 px, collapsible to a 64 px icon rail). Items follow the brief's order. The Administration item appears only for users with any `admin.*` permission. Badges show unread notifications and pending approvals.
- **Header**: global search with `Ctrl/⌘+K` (a command palette with instant results grouped Documents / Folders / People), Help (opens docs/shortcuts), notification bell (dropdown with the latest 10 + "View all"), and an avatar menu (Profile, Security & MFA, Sessions, Theme, Sign out). The user's department is shown as a chip.

## 3. Key screens

| Screen | Content & behaviour |
|---|---|
| **Login** | Email + password → MFA code step (6-digit input, "use recovery code" link) → forced password change if `must_change_password`. Generic error messages. Lockout message shows the remaining minutes |
| **Dashboard** | KPI cards (Total documents · Folders · Storage used/quota with progress bar · Pending approvals), a Quick upload dropzone card, Recent uploads, Recently modified, Shared with me, My department (members + latest docs), Recent activity feed, Active collaborators (avatars of who is editing what, live via socket) |
| **Library** (My Documents, Company, Department workspace, Folder) | Breadcrumbs, toolbar, filters, grid/list toggle (persisted per user), multi-select with bulk actions (download as zip, move, copy, delete, share), drag-and-drop upload onto the list or onto a folder row, right-click context menu = the ⋯ menu, keyboard navigation (↑↓, Enter opens, F2 rename, Del delete, Space select) |
| **Grid view** | Cards with a large file-type icon (or image thumbnail), name (2-line clamp), owner avatar, modified date, favourite star, sharing/approval badges |
| **List view** | Columns: icon, Name, Owner, Department, Size, Last modified (+ modified-by avatar), Sharing status, Actions (⋯). Sortable headers, sticky header |
| **Upload** | Dropzone overlay on drag. A bottom-right upload queue panel shows each file with progress, scanning state ("Scanning for malware…"), success, or an error with the reason (type not allowed / too large / threat detected) and a retry option |
| **Document editor** | Full-height page: slim top bar (← back, document name, status badge, presence avatars, Share, Version history, Submit for approval), and the ONLYOFFICE frame filling the rest. Read-only banner when the user can't edit. "Saving to library…" toast when a callback version lands |
| **Preview** | PDF and images in an in-app viewer modal (PDF.js / `<img>`). Office files open in ONLYOFFICE `view` mode. Others show metadata + Download |
| **Details pane** | Tabs: Info (description, tags, category, location, owner, created/modified), Activity, Versions (list with restore/download/compare-by-opening), Sharing, Approval |
| **Share dialog** | People/department/group picker with avatars → permission select (Can view / Can edit) + "Allow download" toggle + optional expiry date + message. "People with access" list below with inherited entries greyed and labelled ("via Finance department"), revoke ✕. External link section hidden unless enabled |
| **Version history drawer** | Timeline: vN · who (+ co-editors) · when · size · source icon (upload/edit/restore) · change note. Actions: Open read-only, Download, Restore (confirm dialog: "creates v{n+1} from v{k}") |
| **Approvals** | Tabs: To review · Submitted by me · All (admins). Rows show document, workflow, current step, due date and status. The detail page has a horizontal stepper (Submitted → Dept Head → Management → Approved), a document preview, and a comment thread with decision buttons (Approve / Request changes / Reject, with a required comment for the last two) |
| **Notifications** | Grouped by Today / This week / Earlier, filter by type, mark all read, each item deep-links |
| **Recycle Bin** | Name, original location, deleted by, deleted on, "purges in N days". Restore / Delete permanently (admins). Bulk select |
| **Administration** | Left sub-nav: Overview · Users · Departments · Groups · Roles & permissions (matrix editor with scope dropdown per cell) · Approval workflows (step builder with drag to reorder) · Retention · Activity log · Login history · Storage · Backups · Settings |

## 4. States (every data view)

| State | Pattern |
|---|---|
| Loading | Skeleton rows/cards matching the final layout (no spinners for full pages) |
| Empty | Illustration-free icon + a one-line explanation + primary action ("This folder is empty. Drag files here or **Upload**") |
| Error | Inline `ErrorState` with the message, `requestId` (copyable) and Retry. A toast for failed mutations |
| No permission | "You don't have access to this item" (shown for 404/403 alike) + link back |
| Offline / socket lost | Slim top banner "Reconnecting…". Editing continues in ONLYOFFICE (it has its own connection) |

## 5. Responsive behaviour

| Breakpoint | Layout |
|---|---|
| ≥ 1280 px | Sidebar + content + optional details pane side by side |
| 768–1279 px | Sidebar collapses to an icon rail. The details pane becomes an overlay drawer |
| < 768 px | Sidebar becomes an off-canvas drawer (☰). List view drops the Department/Size columns, and the grid has 2 columns. A bottom action sheet replaces context menus. Upload via a file picker. ONLYOFFICE uses its mobile layout (`type: "mobile"` in the config) |

## 6. Accessibility (WCAG 2.2 AA target)

- Semantic landmarks (`header`, `nav`, `main`, `aside`), a skip-to-content link, and logical heading order.
- All interactive elements are keyboard reachable with a visible 2 px focus ring. Dialogs trap focus and close on Esc (Radix UI / Headless UI primitives).
- Colour contrast ≥ 4.5:1 for text. Status is never shown by colour alone (icon + label).
- `aria-live="polite"` region for upload progress, toasts and new notifications.
- Data tables use proper `<table>` semantics with `aria-sort` on sortable headers.
- Respects `prefers-reduced-motion` and `prefers-color-scheme`.

## 7. Frontend architecture notes

- **TanStack Query** keys: `['folder', uuid, filters]`, `['document', uuid]`, `['versions', uuid]`, … Socket events invalidate the matching keys, so lists update live without polling.
- **Auth**: the access token is held in memory (React context). A silent refresh runs on boot and on 401 (single-flight). Logout clears the query cache.
- **Permission gating** helper: `<Can action="document.share" item={doc}>…</Can>` reads `item.effectivePermissions`. It is a UX aid only.
- **ONLYOFFICE component** loads `/office/web-apps/apps/api/documents/api.js` once, mounts `new DocsAPI.DocEditor(id, config)` with the server-signed config, and calls `destroyEditor()` on unmount. Its `onRequestHistory` / `onRequestRestore` hooks link to our version history.
