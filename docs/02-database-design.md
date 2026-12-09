# 02 — Database Design (MySQL 8)

The full DDL and reference seed are in [`database/schema.sql`](../database/schema.sql). Phase 1 converts them into ordered Knex migrations.

## 1. ER diagram

### 1.1 Identity, organisation & RBAC

```mermaid
erDiagram
  departments ||--o{ users : "primary dept"
  users |o--o| departments : "heads"
  users ||--o{ user_roles : has
  roles ||--o{ user_roles : granted
  departments |o--o{ user_roles : "scoped to"
  roles ||--o{ role_permissions : includes
  permissions ||--o{ role_permissions : "in"
  user_groups ||--o{ user_group_members : contains
  users ||--o{ user_group_members : "member of"
  departments |o--o{ user_groups : owns
  users ||--o{ sessions : "logged in"
  users |o--o{ login_history : attempts
  users ||--o{ password_resets : requests
  users ||--o{ mfa_recovery_codes : holds

  users {
    int id PK
    char uuid UK
    varchar employee_id UK
    varchar email UK
    varchar password_hash
    int department_id FK
    enum status
    bool mfa_enabled
    smallint failed_login_count
    datetime locked_until
  }
  departments {
    int id PK
    varchar code UK
    varchar name UK
    int head_user_id FK
  }
  roles {
    int id PK
    varchar code UK
    smallint rank_level
  }
  permissions {
    int id PK
    varchar code UK
    enum category
  }
  role_permissions {
    int role_id PK
    int permission_id PK
    enum scope "own|department|company"
  }
  user_roles {
    int id PK
    int user_id FK
    int role_id FK
    int department_id FK "nullable scope"
  }
  sessions {
    int id PK
    int user_id FK
    char family_id
    char refresh_token_hash UK
    datetime expires_at
    datetime revoked_at
  }
```

### 1.2 Library, versions, sharing & collaboration

```mermaid
erDiagram
  folders ||--o{ folders : "parent of"
  departments |o--o{ folders : "library of"
  folders ||--o{ documents : contains
  documents ||--|{ document_versions : "has versions"
  documents |o--|| document_versions : "current_version"
  document_versions ||--o{ document_version_contributors : "edited by"
  documents ||--o{ document_tags : tagged
  tags ||--o{ document_tags : ""
  categories |o--o{ documents : classifies
  users ||--o{ favourites : stars
  documents |o--o{ favourites : ""
  folders |o--o{ favourites : ""
  users ||--o{ document_access : "recently opened"
  documents ||--o{ document_permissions : "ACL"
  folders ||--o{ document_permissions : "ACL (inherited)"
  documents ||--o{ document_shares : "shared"
  folders ||--o{ document_shares : "shared"
  documents ||--o{ external_share_links : "external link"
  documents ||--o{ document_collaborators : "live editors"
  documents ||--o{ onlyoffice_callbacks : "save events"

  folders {
    int id PK
    char uuid UK
    int parent_id FK
    enum library_type "personal|department|company"
    int department_id FK
    int owner_id FK
    varchar path "materialised /1/7/42/"
    bool inherit_permissions
    bool is_confidential
    datetime deleted_at
  }
  documents {
    int id PK
    char uuid UK
    int folder_id FK
    int department_id FK
    int owner_id FK
    varchar name
    varchar extension
    int current_version_id FK
    enum status
    bool is_locked
    varchar edit_key UK "ONLYOFFICE key"
    int last_modified_by FK
    datetime deleted_at
  }
  document_versions {
    int id PK
    int document_id FK
    int version_number "UK with document_id"
    varchar storage_path UK
    bigint size_bytes
    char sha256
    enum source "upload|onlyoffice|restore|copy"
    int modified_by FK
    varchar change_description
  }
  document_permissions {
    int id PK
    int folder_id "XOR document_id"
    int document_id
    int principal_user_id "exactly one principal"
    int principal_department_id
    int principal_group_id
    int principal_role_id
    bool can_view_etc "11 action flags"
  }
  document_shares {
    int id PK
    int document_id "XOR folder_id"
    int shared_by FK
    int target_user_id "exactly one target"
    int target_department_id
    int target_group_id
    bool can_view
    bool can_edit
    bool can_download
    datetime expires_at
    datetime revoked_at
  }
```

### 1.3 Approvals, notifications, audit & operations

```mermaid
erDiagram
  approval_workflows ||--|{ approval_workflow_steps : defines
  approval_workflows ||--o{ approvals : "instantiated as"
  documents ||--o{ approvals : "submitted"
  document_versions ||--o{ approvals : "exact version"
  approvals ||--|{ approval_steps : "snapshot steps"
  approvals ||--o{ approval_comments : history
  approval_steps |o--o{ approval_comments : ""
  users ||--o{ notifications : receives
  users |o--o{ activity_logs : performs

  approvals {
    int id PK
    char uuid UK
    int document_id FK
    int version_id FK
    int workflow_id FK
    int submitted_by FK
    enum status
    tinyint current_step_order
  }
  approval_steps {
    int id PK
    int approval_id FK
    tinyint step_order
    enum approver_type "department_head|role|user|group"
    enum status "waiting|pending|approved|rejected|changes_requested|skipped"
    int decided_by FK
  }
  notifications {
    bigint id PK
    int user_id FK
    varchar type
    char entity_uuid
    datetime read_at
  }
  activity_logs {
    bigint id PK
    int actor_id
    varchar action
    varchar entity_type
    int entity_id
    json details
  }
  system_settings {
    varchar setting_key PK
    json value
  }
  retention_policies {
    int id PK
    int retain_days
    enum action
  }
  backup_runs {
    int id PK
    enum job
    enum status
  }
```

## 2. Table catalogue

| Area | Table | Purpose |
|---|---|---|
| Org | `departments` | Workspaces. `code` doubles as the allow-listed storage folder name |
| | `users` | Accounts. People sign in with `employee_id` (unique, stored upper-case); `email` is for password resets and notifications. Administrators create accounts as `active` with a starting password; `pending` only remains for older invited accounts until an administrator sets a password. Status lifecycle `pending → active ↔ locked → deactivated`. A Super Admin may delete a deactivated account after transferring what it owns (docs/03 §14); history rows keep their entries with the user link cleared |
| | `user_groups`, `user_group_members` | Ad-hoc groups for sharing and approvals (`groups` is a reserved word in MySQL 8) |
| RBAC | `roles`, `permissions`, `role_permissions` | Role catalogue. `role_permissions.scope` says *where* a grant applies |
| | `user_roles` | Role assignment, optionally scoped to a department (e.g. Dept Head **of Finance**) |
| Auth | `sessions` | Refresh-token sessions, rotation families, revocation |
| | `login_history` | Every attempt, success or failure (failed-login monitoring). `identifier_attempted` keeps what was typed as the sign-in name |
| | `password_resets`, `mfa_recovery_codes` | Hashed one-time tokens |
| Library | `folders` | Tree per library. Materialised `path` gives fast subtree and ancestor ACL lookups |
| | `documents` | Metadata + pointer to the current version. Soft-deleted into the Recycle Bin |
| | `document_versions` | Immutable version rows → write-once files. Never updated or overwritten |
| | `document_version_contributors` | All co-editors who contributed to an ONLYOFFICE-saved version |
| | `categories`, `tags`, `document_tags` | Classification |
| | `favourites`, `document_access` | Per-user stars and "recent" |
| Access | `document_permissions` | Admin-managed ACL entries on folders/documents (inherited down the tree) |
| | `document_shares` | User-initiated shares with expiry/revocation ("Shared with me / by me") |
| | `external_share_links` | Disabled by default. Tokenised, expiring, optional password |
| Editing | `document_collaborators` | Live presence per ONLYOFFICE session |
| | `onlyoffice_callbacks` | Callback idempotency + diagnostics |
| Workflow | `approval_workflows`, `approval_workflow_steps` | Configurable templates |
| | `approvals`, `approval_steps`, `approval_comments` | Runtime instance, bound to an exact version; step snapshot; full history |
| Ops | `notifications` | In-app inbox (also pushed over Socket.IO) |
| | `activity_logs` | Append-only audit trail (no FKs, so rows survive deletions) |
| | `system_settings`, `retention_policies`, `backup_runs` | Admin configuration & backup reporting |

The tables in the brief are all present. The added tables are `user_groups`, `user_group_members`, `login_history`, `password_resets`, `mfa_recovery_codes`, `categories`, `tags`, `document_tags`, `document_version_contributors`, `document_access`, `external_share_links`, `onlyoffice_callbacks`, `approval_workflows`, `approval_workflow_steps`, `retention_policies` and `backup_runs`. Each one supports a requirement in the brief (groups, login history, password reset, MFA, tags/categories, recents, external sharing, configurable workflows, retention and backup reports).

## 3. Design notes

1. **Integer PKs internally, UUIDs externally.** All URLs use `uuid`, so nobody can enumerate `/documents/1,2,3…`.
2. **Immutable versions.** A save inserts `document_versions (n+1)` and moves `documents.current_version_id` in one transaction. A restore copies the old blob into a **new** version (`source='restore'`, `restored_from_version_id`), so history is never rewritten.
3. **Uniqueness that respects the Recycle Bin.** `active_name` is a stored generated column that is `NULL` once a row is soft-deleted. That allows `UNIQUE(folder_id, active_name)` to block duplicate names only among live items.
4. **Polymorphism without losing FKs.** ACLs and shares use one nullable FK column per target/principal type plus `CHECK` constraints that enforce "exactly one". This replaces a `principal_type/principal_id` pair that couldn't be FK-checked.
5. **Denormalised `documents.department_id`** lets list queries filter by department without walking the folder tree. Moving a document updates it. `storage_area` stays fixed (the blob path doesn't move).
6. **Audit log integrity.** The runtime DB user gets `INSERT, SELECT` on `activity_logs` only. Retention/archiving of old audit rows is a separate privileged job.
7. **Search.** Phase 4 ships `FULLTEXT(name, description)` + tag and metadata filters. Content search (text inside files) is a later enhancement (see architecture §6).
8. **Time.** All `DATETIME`/`TIMESTAMP` values are stored in UTC (the connection sets `time_zone = '+00:00'`). The UI renders local time.

## 4. Database accounts

| Account | Host | Grants |
|---|---|---|
| `dmcs_migrator` | `localhost` | ALL on `dmcs.*` with GRANT OPTION (used only by the release script, which also hands out the runtime grants) |
| `dmcs_app` | `localhost` | SELECT, INSERT, UPDATE, DELETE granted **per table** (a generated script run after each migration), except `activity_logs` → SELECT, INSERT only. MySQL can't REVOKE a table privilege out of a database-wide grant, so a `dmcs.*` grant would silently allow audit edits |
| `dmcs_backup` | `localhost` | SELECT, LOCK TABLES, SHOW VIEW, EVENT, TRIGGER on `dmcs.*`; RELOAD, REPLICATION CLIENT (for `mysqldump --single-transaction --source-data=2`, which records the binary-log position for point-in-time restore) |
| `dmcs_restore` | `localhost` | ALL on `dmcs_restore_test.*` only (the monthly restore drill) |

All accounts `REQUIRE SSL`. Script: [`deploy/windows/mysql-accounts.sql`](../deploy/windows/mysql-accounts.sql).

The API connects to MySQL over **TLS, verified against MySQL's own CA** (`DB_SSL_CA` → `ca.pem` in the MySQL data directory, required in production). This is necessary, not optional: MySQL 8.4's default `caching_sha2_password` authentication needs either TLS or a trusted server key, and its login cache is emptied on every MySQL restart, so a plain-TCP connection that works today would start failing after the next restart.
