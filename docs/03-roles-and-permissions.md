# 03 — Roles & Permission Matrix

Access is decided **only on the backend** by one policy engine (`apps/api/src/modules/rbac/policy.ts`). The frontend receives each item's computed `effectivePermissions` and uses them only to show or hide controls.

## 1. Scopes

Each role grant has a **scope** (`role_permissions.scope`):

| Scope | Applies to |
|---|---|
| `own` | Items the user **owns** (`owner_id = user`) |
| `department` | Items in the department library the role is assigned for (`user_roles.department_id`, or the user's primary department when that is NULL). Also covers company-library items for `view`/`download`/`upload`/`edit` granted at this scope (see §4) |
| `company` | All department and company libraries, **except confidential folders** (only Super Admin and members of the owning department get role-based access to those) |

**Personal libraries ("My Documents")** are never reachable through role scopes, only through ownership, explicit ACLs or shares. When someone leaves, a Super Admin uses the audited *Transfer ownership* action.

## 2. Document permission matrix (defaults, editable by Super Admin)

Legend: **C** = company-wide · **D** = own department · **O** = own items only · — = none (can still come from an explicit ACL or share)

| Permission | Super Admin | Company Admin | Dept Head | Dept Admin | Employee | Viewer |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| View | C⁺ | D | D | D | D | D |
| Upload / create | C⁺ | D | D | D | D | — |
| Edit (ONLYOFFICE) | C⁺ | D | D | D | D | — |
| Download | C⁺ | D | D | D | D | — |
| Delete (to Recycle Bin) | C⁺ | D | D | D | O | — |
| Rename | C⁺ | D | D | D | O | — |
| Move / copy | C⁺ | D | D | D | O | — |
| Share (internal) | C⁺ | D | D | D | O | — |
| Approve | C⁺ | D | D | — | — | — |
| Manage permissions | C⁺ | D | D | D | — | — |
| Restore previous versions | C⁺ | D | D | D | O | — |
| External share links* | C⁺ | — | — | — | — | — |

⁺ includes confidential folders. \* Only when `external_sharing_enabled = true`. Super Admin can grant `sharing.external` to other roles.

**Departmental access.** Documents are departmental: people see their own department's library, the shared company library, their own My Documents, and anything shared with them or assigned to them for approval. **Only the Super Admin sees every department.** A Company Administrator manages users, departments and workflows company-wide, but their document access is limited to their own department like everyone else (migration `0012_department_scoped_admin`). The Libraries list shows only department libraries the person can open.

**Owner rule:** the owner of an item has View, Edit, Download, Rename, Move, Delete, Share and Restore on it, unless their role is Viewer. This is what makes "My Documents" work.

**Approve** in the matrix means *eligible to be an approver*. A person actually decides a step only when that step is assigned to them (`approval_steps` resolves to them by user, role+department, group or department head).

## 3. Administrative permissions

| Permission | Super Admin | Company Admin | Dept Head | Dept Admin | Employee | Viewer |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Create/deactivate users, assign any role below own rank | ✅ | ✅ | — | — | — | — |
| Manage members of own department (add/remove, assign Employee/Viewer) | ✅ | ✅ | ✅ | ✅ | — | — |
| Create departments, assign heads | ✅ | ✅ | — | — | — | — |
| Edit role permission sets | ✅ | — | — | — | — | — |
| Configure approval workflows | ✅ | ✅ | — | — | — | — |
| Retention policies | ✅ | ✅ | — | — | — | — |
| View audit log | ✅ all | ✅ all | own dept | — | — | — |
| Storage & usage stats | ✅ | ✅ | — | — | — | — |
| Backup reports (view) | ✅ | ✅ | — | — | — | — |
| Backup schedule / system settings | ✅ | — | — | — | — | — |

Guard rails:
- **Rank rule:** you can only assign roles with a lower `rank_level` than your own highest role. The last active Super Admin can't be demoted or deactivated.
- MFA is mandatory for every role in `mfa_required_roles` (default: all admin and head roles).
- Every admin action writes an `activity_logs` row with before/after details.

## 4. Effective-permission algorithm

```
effective(user, item) -> Set<Action>

0. if user.status != 'active'                   -> ∅
1. if item is in Recycle Bin:
     return {view, restore} if user is owner or has delete on the item's parent scope, else ∅
2. P = ∅
3. Role grants: for each (role, deptScope) in user_roles,
                for each (perm, scope) in role_permissions[role]:
     company    -> add if item.library != personal and (not confidential(item) or role == super_admin
                                                       or user ∈ item.department)
     department -> add if item.library == department and item.department_id == (deptScope ?? user.department_id)
                   or (item.library == company and perm ∈ {view, download, upload, edit})
     own        -> add if item.owner_id == user.id
4. Owner rule: if item.owner_id == user.id and role != viewer -> add owner set
5. ACL: walk item → parent folders up to root (stop above a folder with inherit_permissions = 0);
     for each document_permissions row whose principal matches
       (user | user.department | user's groups | user's roles) -> add its true flags
6. Shares: for each document_shares row on item or ancestor folders,
     not revoked, (expires_at is null or > now), target matches -> add view / edit / download
6b. Approvers: if the user is assigned to any step of an open approval on the document,
     or decided a step of any approval on it -> add view / download
7. Locks: if item.is_locked (e.g. under approval with lock) -> remove {edit, rename, move, delete}
           unless user is super_admin/company_admin
8. Dependencies: edit ⇒ view; download ⇒ view; anything ⇒ view (no action without visibility)
9. return P
```

- **Single-item checks** (`authorize(req, 'document.edit', doc)`) run this in code with a per-request cache of the user's roles, groups and folder ancestry.
- **List and search queries** use an equivalent SQL visibility predicate (`visibleDocumentsQuery(user)`) so pagination and counts stay correct. Unit tests assert both paths return identical results on a fixture tree.
- A denied request returns **404** for items the user can't view (no existence leak) and **403** for visible items where the action isn't allowed.

## 5. Test matrix (Phase 3 deliverable)

An automated test is generated for every `(role × permission × scope-relationship)` cell:
- `own item` / `same department item` / `other department item` / `company library item` / `confidential folder item` / `personal library of another user`
- plus overrides: explicit ACL grant, expired share, revoked share, locked document, deactivated user.

This gives about 6 roles × 11 permissions × 6 relationships ≈ 400 assertions, all run against a real MySQL test database.

## 6. Implementation decisions (Phase 3)

Points the algorithm above leaves open, settled in `apps/api/src/modules/rbac/` and pinned by `test/integration/rbac-matrix.test.ts`:

- **Department membership** = the user's primary department ∪ every department they hold a department-scoped role in. Used for the confidential check (step 3) and for matching `department` principals in ACLs and shares.
- **Company library, department scope:** only `view`, `download`, `upload`, `edit` are granted, and never on confidential company-library items.
- **Owner rule** applies when the user holds any role other than `viewer`; a viewer-only owner gets nothing extra. It includes `document.upload` (Phase 4), so owners can always add files to their own folders.
- **Recycle Bin:** `{view, restore}` for the owner or anyone with `delete` on the item; nothing else.
- **Locks** remove `edit`, `rename`, `move`, `delete`; Super and Company Administrators are exempt.
- **ACL inheritance:** the walk includes the first folder with `inherit_permissions = 0` and stops above it. **Shares** apply from every ancestor regardless of inheritance (a share is an explicit, time-bound grant).
- **Folder paths** are materialised including the folder's own id (`/1/7/42/`), so ancestry checks are `child.path LIKE CONCAT(ancestor.path, '%')`.
- **SQL ≡ code:** the matrix test checks that `visibleDocumentsQuery` / `visibleFoldersQuery` return exactly the items for which `effectivePermissions` includes `view`, for every role and relationship (462 cells plus overrides).

### Administration guards

- Rank rule: a Super Administrator may assign any role; everyone else only roles strictly below their own highest rank. Department managers may only hand out `employee` and `viewer` within departments they manage.
- Nobody manages their own account through the admin API (use the account pages).
- The last active Super Administrator can't be deactivated or lose the role.
- The `super_admin` permission set is locked; a role can't be saved with an empty permission set.
- Department codes `COMPANY` and `PERSONAL` are reserved; groups still referenced by permissions or shares can't be deleted.

## 7. Implementation decisions (Phase 4 — library)

Settled in `apps/api/src/modules/library/` and pinned by `test/integration/library.test.ts`:

- **Library roots** are created on demand: one "My files" root per user, one company root, one root per active department. The `root_key` generated column has a unique index, so concurrent first requests can't create duplicates. Shared roots are owned by the oldest active Super Administrator.
- **Preview** needs `view`; **download** needs `download`. Both go through 60-second signed links (`/api/v1/files/:token`). Download links work once; preview links can be reused until they expire. Permissions are checked again when a link is redeemed.
- **Inline content** is never trusted. Images and text are served with a CSP `sandbox`. PDFs are served with `default-src 'none'; object-src 'self'` so the browser's PDF viewer works but no script runs in our origin.
- **Move and copy** both need `move` on the item (the matrix treats them as one permission) and `upload` on the target folder. A folder can't be moved into itself or below itself, and copies are capped at 500 items.
- **Uploads** go through an extension allow-list, a magic-byte check, then a ClamAV scan that fails closed (a 503 if the scanner is down). Only then is the file written, write-once, under `Documents/<area>/<uuid>/`. A department's quota is checked before the commit.
- **New versions** need `edit` and the same extension. Restoring a version creates vN+1. Locked documents return 423. Approved documents go back to draft when they change.
- **Recycle Bin:** restore returns an item to its original folder, or to its library root if that folder is gone. Names are numbered on a conflict. Permanent delete is limited to Super and Company Administrators, and is refused while approval records exist.
- **Search and lists** reuse the SQL visibility predicate. Per-item permissions come from `PermissionResolver`. The RBAC matrix test checks that it agrees with the single-item engine.

## 8. Implementation decisions (Phase 5 — sharing and ACL)

Settled in `apps/api/src/modules/sharing/` and pinned by `test/integration/sharing.test.ts`:

- **No escalation.** Nobody can hand out access they don't hold on the item. ACL entries can only include flags the granter has. Shares can only include edit and download if the sharer has them. Super and Company Administrators are exempt. When an entry is changed, only newly added flags are checked.
- **Who manages what.** ACL entries need `manage_permissions` on the item; shares need `share`. Any grant implies `view`. Each principal has at most one entry per item (409 `PERMISSION_EXISTS`; change the existing one instead). Inherited entries can only be changed on the folder where they are set.
- **Personal libraries** stay reachable only through ownership, ACLs and shares (section 1). Even a Super Administrator gets no "Manage access" there; owners use shares.
- **Stopping inheritance** on a folder (`PUT /folders/:uuid/inheritance`) copies the inherited entries onto the folder by default, merged per principal, so nobody loses access by surprise. Turning inheritance back on keeps the folder's own entries. Library roots have nothing to inherit from.
- **Shares** apply from every ancestor, even across an inheritance break. Sharing again with the same recipient updates your earlier share instead of adding another one. Expiry is optional and capped at 365 days. Expired and revoked shares stop working immediately: the policy engine and the SQL predicate both check `revoked_at` and `expires_at` on every request. Only the sharer, or someone with `manage_permissions`, can change or revoke a share.
- **Shared with me** lists items with an active share aimed at the user, their departments or their groups, excluding items they own. **Shared by me** lists the user's unrevoked shares, grouped by item.
- **External links** fail with 403 `EXTERNAL_SHARING_DISABLED` unless `external_sharing_enabled` is on. Turning the setting off immediately disables every existing link. Creating a link needs `sharing.external` and `share` on the document (plus `download` for a download link). Expiry is mandatory, at most 30 days. The token (32 random bytes) is shown once; only its SHA-256 is stored. There is an optional Argon2id password and an optional download cap, enforced atomically. Links are refused, and existing ones stop working, for documents in confidential folders. Public requests are rate-limited per IP and audited. Unknown, revoked, expired and used-up links all return the same 404.
- **Not yet:** notifying recipients is Phase 8; bulk share from multi-select is a follow-up to the Phase 4 multi-select work.

## 9. Implementation decisions (Phase 7 — approvals)

Settled in `apps/api/src/modules/approvals/` and pinned by `test/integration/approvals.test.ts`:

- **Workflows** are templates with 1–10 ordered steps. Each step is decided by a Department Head, anyone holding a role, anyone in a group, or one named person. Viewers can't be approvers (`ROLE_CANNOT_APPROVE`). Company-wide workflows need company scope of `admin.workflows.manage`; a department workflow can also be managed by that department's administrators. A department workflow is only offered for documents in that department.
- **Snapshots.** Submitting copies the steps into the approval, and resolves "the document's department" and Department Heads to concrete people at that moment. Later template edits, deactivation or role changes never alter a running approval.
- **Who submits.** Anyone with `document.edit` on an unlocked document that has no open approval (`in_progress` or `changes_requested`). Submission fails with 422 `NO_APPROVER` if any step would have nobody eligible except the submitter.
- **Who decides.** Only the current step's eligible approvers, never the submitter (`SELF_APPROVAL`). For a role step with a department, the role must be held in that department (Super and Company Administrators qualify everywhere). One approval per step moves it on. Reject and Request changes need a comment.
- **Locking.** If the workflow says so, the document is locked with the reason "Under approval: <title>", and only that lock is released when the run ends. Approving sets `documents.status = approved` unless the document changed in the meantime. Any later version drops it back to `draft`; the version list keeps an "Approved" mark on the version that was approved.
- **Resubmit** (submitter only, after Request changes) binds the newest version and starts again from step 1. **Cancel**: the submitter or a workflow administrator.
- **Visibility.** An approval is visible to anyone who can view its document, plus the submitter. Approvers can read (view and download) the document while the approval is open, even outside their department, and keep that read access for approvals in which they decided a step (§4 rule 6b). Company-wide workflow administrators see every approval record and the `all` box, but the document itself only if they can open it.
- **Notifications** are written to the `notifications` table on every transition (the actor is never notified). Delivering them (bell, email, live updates) is Phase 8, as are reminders and escalation for overdue steps.

## 10. Implementation decisions (Phase 8 — notifications and audit)

Settled in `apps/api/src/modules/notifications/`, `modules/realtime/` and `src/db/grants.ts`, pinned by `test/integration/notifications.test.ts`:

- **Who hears about what.** People follow an item by owning it or adding it to their favourites.
  - *New upload*: the folder's owner (not for library roots) and the folder's followers.
  - *New version* (upload, online edit, restore): the document's owner and followers.
  - *Moved to the Recycle Bin*: the owner and followers, told before their favourite is cleared.
  - *Shared*: every person the share reaches (department and group members are expanded).
  - *ACL entry added, changed or removed*: the people it covers (users, department or group members; role-wide entries notify nobody individually) and the item's owner.
  - *Approvals*: as in section 9, plus one overdue reminder per step whose due time has passed.
- **Never leak, never echo.** The actor is never notified. Only active accounts receive anything. Followers who can no longer view the item are skipped, and a "removed your access" notification carries no link.
- **Email** is per category (approvals, sharing, access changes: on by default; document activity: off). A job sends each person at most one digest per minute, after a one-minute grace period. Anything read in the app by then isn't emailed. Undeliverable mail is retried for a day.
- **Live push** (Socket.IO) authenticates with the access token and the same live-session check as REST. Only the site's own origin may connect. The socket closes when the token expires unless it is renewed with `auth:refresh` for the same session. Revoking sessions, deactivating a user or resetting MFA closes their sockets at once (`session:revoked`). Document rooms (`doc:join`) need view access. Pushes are hints; the browser refetches over REST.
- **Item activity** (`GET /activity`) shows a document's or folder's audit trail to anyone who can view it. Share, permission, external-link, download and editor-open entries only appear for people with `manage_permissions` on the item. IP addresses and user agents are never returned.
- **Audit immutability.** `npm run db:grants -w @dmcs/api -- <runtime user> [host]` (run as the migration user after every migration) grants the runtime account `SELECT, INSERT, UPDATE, DELETE` table by table, but only `SELECT, INSERT` on `activity_logs` and nothing on the migration tables. The test connects as such an account and proves UPDATE, DELETE, TRUNCATE and DROP on `activity_logs` are refused.

## 11. Implementation decisions (Phase 9 — dashboard and administration)

Settled in `apps/api/src/modules/dashboard/`, `modules/admin/` and `modules/jobs/maintenance.ts`, pinned by `test/integration/admin-ops.test.ts` (every figure is checked against independent SQL):

- **Dashboard figures** use the same SQL visibility predicate as browsing and search, so a person never sees a count that includes something they can't open. Storage is the current version of each visible document; the quota bar uses the department quota's own measure (every version, Recycle Bin included).
- **Who sees which admin page.** Overview: `admin.storage.view`. Activity log and login history: `admin.audit.view` (a Department Head sees only rows about their departments). Retention: `admin.retention.manage`. Backups: `admin.backups.view`. Settings: `admin.settings.manage` at company scope, so Super Administrators only. The API rejects everyone else with 403; the menu only hides tabs.
- **Settings** are validated per key and audited with old and new values. Super Administrators can never be removed from the roles that must use MFA. Changes reach every request within the 30-second settings cache.
- **Retention** runs hourly. A policy matches live documents not changed for `retain_days` (optionally one department and one category). Locked documents and documents under review are skipped; `retention_until` ("keep until") blocks the Recycle Bin action. *Flag for review* tells the owner once per version, *Archive* sets the status, *Move to the Recycle Bin* deletes softly so the item can still be restored. Each action is audited with the policy, actor "System". At most 500 documents per policy per run.
- **Recycle Bin purge** runs hourly: documents after `purge_after`, folders `recycle_bin_days` after deletion (with everything inside). Items with approval history are kept for the record. **Temporary cleanup** removes files untouched for 24 hours.
- **Library roots** (company and department) are owned by the first active Super Administrator. They are never created with the requesting user as owner, which would have given that person owner rights over every department library.

## 12. Sign-in with Employee ID

People sign in with their **Employee ID and password**; the email address is no longer a sign-in name. Employee IDs are 1–32 characters (letters, digits, `.`, `_`, `-`), stored upper-case and unique, so `fin-0042` and `FIN-0042` are the same account. Administrators set the ID when they add someone and may correct it later; it appears on the person's Profile page and in the admin user list, but not in the company directory. Forgot-password still asks for the email address (that is where the link goes), and the reply never says whether the account exists. Login history records exactly what was typed, so administrators can spot guessing against IDs. Existing accounts were given `EMP0001`-style IDs by migration `0011_employee_id`; change them to real staff numbers in Administration → Users.

## 13. Administrator-created accounts

Administrators (`admin.users.manage`) **create accounts directly; no invitation email is sent.** *Add employee* takes the Employee ID, email, name, department, role and a **starting password** (typed or generated, checked against the password policy). The account is `active` at once. By default *Ask them to choose their own password the first time they sign in* is ticked, which sets `must_change_password`, so their first sign-in leads straight to choosing a new password. The administrator hands the Employee ID and password over in person. *Set password* on a person's page does the same for an existing account: it replaces the password, activates an account that was still waiting for an invitation, clears a lockout, makes unused reset or invitation links useless and signs the person out everywhere. The password itself is never written to the audit log (`user.created` / `user.password_set` record only whether a change is required). Forgot-password by email still works for people who have an email address on file.

## 14. Deleting users

Only a **Super Admin** can delete an account (`DELETE /users/:uuid` with `transferToUuid`), and only after it has been **deactivated**. Nobody can delete their own account. On the person's page the Super Admin chooses who receives their documents and types the Employee ID to confirm.

- **Documents are never lost.** My Documents moves into the receiver's library as a "From <name>" folder (the same as *Transfer ownership*). Everything else they own, in department and company libraries and in the Recycle Bin, changes owner to the receiver. Their empty personal library root is removed.
- **Access to them is removed:** permission entries and shares addressed to the person are deleted.
- **History stays.** Activity log entries, approval runs and comments, shares and external links they created keep their rows. The link to the account is cleared (migration `0013_deletable_users` made those columns nullable with `ON DELETE SET NULL`), so the app shows no name there. A `user.deleted` log entry records their name, Employee ID, email and the receiver.
- **Refused** (`409 HAS_APPROVAL_WORK`) while they have an approval in progress that they submitted or must still decide, or while an approval workflow names them as an approver. Finish or cancel the approval, or change the workflow, first.
- Sign-in history, sessions, notifications, roles and group memberships go with the account.

