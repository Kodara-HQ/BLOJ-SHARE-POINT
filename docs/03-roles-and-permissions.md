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
| View | C⁺ | C | D | D | D | D |
| Upload / create | C⁺ | C | D | D | D | — |
| Edit (ONLYOFFICE) | C⁺ | C | D | D | D | — |
| Download | C⁺ | C | D | D | D | — |
| Delete (to Recycle Bin) | C⁺ | C | D | D | O | — |
| Rename | C⁺ | C | D | D | O | — |
| Move / copy | C⁺ | C | D | D | O | — |
| Share (internal) | C⁺ | C | D | D | O | — |
| Approve | C⁺ | C | D | — | — | — |
| Manage permissions | C⁺ | C | D | D | — | — |
| Restore previous versions | C⁺ | C | D | D | O | — |
| External share links* | C⁺ | — | — | — | — | — |

⁺ includes confidential folders. \* Only when `external_sharing_enabled = true`. Super Admin can grant `sharing.external` to other roles.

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
