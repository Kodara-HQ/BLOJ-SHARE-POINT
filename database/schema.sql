-- =============================================================================
-- BLOJ SharePoint (DMCS) — Reference schema, MySQL 8.0.16+
-- Phase 0 snapshot (frozen). Since Phase 1 the Knex migrations in
-- apps/api/src/db/migrations are the source of truth; later schema changes land there only.
--
-- Conventions
--   * InnoDB, utf8mb4 / utf8mb4_0900_ai_ci (case-insensitive names)
--   * INT UNSIGNED surrogate keys; BIGINT UNSIGNED for high-volume tables & byte sizes
--   * Public identifiers exposed in URLs are CHAR(36) UUIDs (no id enumeration)
--   * Soft delete via deleted_at for user-facing content (Recycle Bin)
--   * FKs default to RESTRICT; junction tables CASCADE from their owner.
--     Columns referenced by CHECK constraints cannot use CASCADE/SET NULL (MySQL rule),
--     so those FKs stay RESTRICT and the app purges dependants first.
--   * `groups` is a reserved word in MySQL 8 -> tables are named user_groups*.
-- =============================================================================

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- -----------------------------------------------------------------------------
-- Organisation
-- -----------------------------------------------------------------------------
CREATE TABLE departments (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code                VARCHAR(16)  NOT NULL,                -- HR, FIN, ADM, IT, OPS, PRC, MGT (storage folder name, allow-listed)
  name                VARCHAR(120) NOT NULL,
  description         VARCHAR(500) NULL,
  head_user_id        INT UNSIGNED NULL,                    -- FK added after users
  storage_quota_bytes BIGINT UNSIGNED NULL,                 -- NULL = unlimited
  is_active           TINYINT(1)   NOT NULL DEFAULT 1,
  created_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_departments_code (code),
  UNIQUE KEY uq_departments_name (name),
  CONSTRAINT ck_departments_code CHECK (REGEXP_LIKE(code, '^[A-Z0-9_]{2,16}$', 'c'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE users (
  id                    INT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid                  CHAR(36)     NOT NULL,
  email                 VARCHAR(254) NOT NULL,
  password_hash         VARCHAR(255) NOT NULL,              -- argon2id encoded string
  first_name            VARCHAR(80)  NOT NULL,
  last_name             VARCHAR(80)  NOT NULL,
  job_title             VARCHAR(120) NULL,
  phone                 VARCHAR(40)  NULL,
  avatar_path           VARCHAR(255) NULL,
  department_id         INT UNSIGNED NULL,                  -- primary department
  status                ENUM('pending','active','locked','deactivated') NOT NULL DEFAULT 'pending',
  mfa_enabled           TINYINT(1)   NOT NULL DEFAULT 0,
  mfa_secret_enc        VARBINARY(255) NULL,                -- AES-256-GCM encrypted TOTP secret
  failed_login_count    SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until          DATETIME     NULL,
  must_change_password  TINYINT(1)   NOT NULL DEFAULT 1,
  password_changed_at   DATETIME     NULL,
  last_login_at         DATETIME     NULL,
  created_by            INT UNSIGNED NULL,
  created_at            TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deactivated_at        DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_uuid (uuid),
  UNIQUE KEY uq_users_email (email),
  KEY ix_users_department (department_id),
  KEY ix_users_status (status),
  CONSTRAINT fk_users_department FOREIGN KEY (department_id) REFERENCES departments (id),
  CONSTRAINT fk_users_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE departments
  ADD KEY ix_departments_head (head_user_id),
  ADD CONSTRAINT fk_departments_head FOREIGN KEY (head_user_id) REFERENCES users (id) ON DELETE SET NULL;

CREATE TABLE user_groups (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name          VARCHAR(120) NOT NULL,
  description   VARCHAR(500) NULL,
  department_id INT UNSIGNED NULL,                          -- NULL = company-wide group
  created_by    INT UNSIGNED NULL,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_groups_name (name),
  CONSTRAINT fk_user_groups_department FOREIGN KEY (department_id) REFERENCES departments (id),
  CONSTRAINT fk_user_groups_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE user_group_members (
  group_id   INT UNSIGNED NOT NULL,
  user_id    INT UNSIGNED NOT NULL,
  added_by   INT UNSIGNED NULL,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (group_id, user_id),
  KEY ix_ugm_user (user_id),
  CONSTRAINT fk_ugm_group FOREIGN KEY (group_id) REFERENCES user_groups (id) ON DELETE CASCADE,
  CONSTRAINT fk_ugm_user  FOREIGN KEY (user_id)  REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_ugm_added_by FOREIGN KEY (added_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- -----------------------------------------------------------------------------
-- RBAC
-- -----------------------------------------------------------------------------
CREATE TABLE roles (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code        VARCHAR(40)  NOT NULL,                        -- super_admin, company_admin, ...
  name        VARCHAR(80)  NOT NULL,
  description VARCHAR(500) NULL,
  rank_level  SMALLINT UNSIGNED NOT NULL,                   -- higher = more privileged; users may only assign roles below their own
  is_system   TINYINT(1)   NOT NULL DEFAULT 0,              -- system roles cannot be deleted
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_roles_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE permissions (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code        VARCHAR(80)  NOT NULL,                        -- document.view, admin.users.manage, ...
  category    ENUM('document','admin','sharing') NOT NULL,
  name        VARCHAR(120) NOT NULL,
  description VARCHAR(500) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_permissions_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE role_permissions (
  role_id       INT UNSIGNED NOT NULL,
  permission_id INT UNSIGNED NOT NULL,
  scope         ENUM('own','department','company') NOT NULL,  -- where the grant applies (see docs/03)
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (role_id, permission_id),
  KEY ix_role_permissions_permission (permission_id),
  CONSTRAINT fk_rp_role       FOREIGN KEY (role_id)       REFERENCES roles (id) ON DELETE CASCADE,
  CONSTRAINT fk_rp_permission FOREIGN KEY (permission_id) REFERENCES permissions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE user_roles (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id       INT UNSIGNED NOT NULL,
  role_id       INT UNSIGNED NOT NULL,
  department_id INT UNSIGNED NULL,                          -- scope for department-scoped roles; NULL = user's primary dept / global roles
  scope_key     INT UNSIGNED AS (IFNULL(department_id, 0)) VIRTUAL,
  assigned_by   INT UNSIGNED NULL,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_roles (user_id, role_id, scope_key),
  KEY ix_user_roles_role (role_id),
  KEY ix_user_roles_department (department_id),
  CONSTRAINT fk_ur_user        FOREIGN KEY (user_id)       REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_ur_role        FOREIGN KEY (role_id)       REFERENCES roles (id),
  CONSTRAINT fk_ur_department  FOREIGN KEY (department_id) REFERENCES departments (id),
  CONSTRAINT fk_ur_assigned_by FOREIGN KEY (assigned_by)   REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- -----------------------------------------------------------------------------
-- Authentication & sessions
-- -----------------------------------------------------------------------------
CREATE TABLE sessions (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id            INT UNSIGNED NOT NULL,
  family_id          CHAR(36)     NOT NULL,                  -- all rotations of one login share a family
  refresh_token_hash CHAR(64)     NOT NULL,                  -- sha256 of opaque refresh token
  ip_address         VARCHAR(45)  NULL,
  user_agent         VARCHAR(500) NULL,
  mfa_verified       TINYINT(1)   NOT NULL DEFAULT 0,
  created_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at       DATETIME     NULL,
  expires_at         DATETIME     NOT NULL,                  -- absolute lifetime (e.g. 12 h idle / 7 d max)
  revoked_at         DATETIME     NULL,
  revoke_reason      ENUM('logout','rotated','reuse_detected','admin','deactivated','password_change','expired') NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sessions_token (refresh_token_hash),
  KEY ix_sessions_user_active (user_id, revoked_at, expires_at),
  KEY ix_sessions_family (family_id),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE login_history (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id         INT UNSIGNED NULL,                         -- NULL when email unknown
  email_attempted VARCHAR(254) NOT NULL,
  success         TINYINT(1)   NOT NULL,
  failure_reason  ENUM('bad_password','unknown_user','locked','deactivated','mfa_failed','rate_limited') NULL,
  mfa_used        TINYINT(1)   NOT NULL DEFAULT 0,
  ip_address      VARCHAR(45)  NULL,
  user_agent      VARCHAR(500) NULL,
  created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_login_history_user (user_id, created_at),
  KEY ix_login_history_ip (ip_address, created_at),
  KEY ix_login_history_failed (success, created_at),
  CONSTRAINT fk_login_history_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE password_resets (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id      INT UNSIGNED NOT NULL,
  token_hash   CHAR(64)     NOT NULL,
  requested_ip VARCHAR(45)  NULL,
  expires_at   DATETIME     NOT NULL,                        -- 30 minutes
  used_at      DATETIME     NULL,
  created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_password_resets_token (token_hash),
  KEY ix_password_resets_user (user_id),
  CONSTRAINT fk_password_resets_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE mfa_recovery_codes (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id    INT UNSIGNED NOT NULL,
  code_hash  VARCHAR(255) NOT NULL,                          -- argon2id
  used_at    DATETIME     NULL,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_mfa_recovery_user (user_id),
  CONSTRAINT fk_mfa_recovery_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- -----------------------------------------------------------------------------
-- Library: folders, documents, versions
-- -----------------------------------------------------------------------------
CREATE TABLE categories (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(80)  NOT NULL,
  description VARCHAR(500) NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_categories_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE tags (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name       VARCHAR(50)  NOT NULL,
  created_by INT UNSIGNED NULL,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tags_name (name),
  CONSTRAINT fk_tags_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE folders (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid                CHAR(36)     NOT NULL,
  name                VARCHAR(255) NOT NULL,
  parent_id           INT UNSIGNED NULL,                     -- NULL only for library roots
  library_type        ENUM('personal','department','company') NOT NULL,
  department_id       INT UNSIGNED NULL,                     -- set when library_type = 'department'
  owner_id            INT UNSIGNED NOT NULL,
  path                VARCHAR(1024) NOT NULL,                -- materialised ancestor path '/1/7/42/' for fast subtree queries
  depth               TINYINT UNSIGNED NOT NULL DEFAULT 0,
  description         VARCHAR(1000) NULL,
  inherit_permissions TINYINT(1)   NOT NULL DEFAULT 1,
  is_confidential     TINYINT(1)   NOT NULL DEFAULT 0,       -- excluded from company-scope role grants (see docs/03)
  created_by          INT UNSIGNED NULL,
  created_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at          DATETIME     NULL,
  deleted_by          INT UNSIGNED NULL,
  active_name         VARCHAR(255) AS (IF(deleted_at IS NULL, name, NULL)) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_folders_uuid (uuid),
  UNIQUE KEY uq_folders_sibling_name (parent_id, active_name),  -- NULLs (deleted) don't collide
  KEY ix_folders_path (path(255)),
  KEY ix_folders_department (department_id),
  KEY ix_folders_owner (owner_id),
  KEY ix_folders_deleted (deleted_at),
  CONSTRAINT fk_folders_parent     FOREIGN KEY (parent_id)     REFERENCES folders (id),
  CONSTRAINT fk_folders_department FOREIGN KEY (department_id) REFERENCES departments (id),
  CONSTRAINT fk_folders_owner      FOREIGN KEY (owner_id)      REFERENCES users (id),
  CONSTRAINT fk_folders_created_by FOREIGN KEY (created_by)    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_folders_deleted_by FOREIGN KEY (deleted_by)    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT ck_folders_dept_lib CHECK (library_type <> 'department' OR department_id IS NOT NULL),
  CONSTRAINT ck_folders_name CHECK (name NOT REGEXP '[<>:"/\\\\|?*]' AND name NOT IN ('.', '..'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE documents (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid               CHAR(36)     NOT NULL,                  -- also the on-disk folder name
  folder_id          INT UNSIGNED NOT NULL,
  department_id      INT UNSIGNED NULL,                      -- denormalised from library for fast RBAC filtering
  storage_area       VARCHAR(32)  NOT NULL,                  -- HR|FIN|...|COMPANY|PERSONAL/<id>: physical root, fixed at creation
  owner_id           INT UNSIGNED NOT NULL,
  name               VARCHAR(255) NOT NULL,                  -- display filename incl. extension
  extension          VARCHAR(10)  NOT NULL,                  -- lower-case, allow-listed
  mime_type          VARCHAR(127) NOT NULL,
  size_bytes         BIGINT UNSIGNED NOT NULL DEFAULT 0,     -- size of current version
  current_version_id INT UNSIGNED NULL,                      -- FK added after document_versions
  version_count      INT UNSIGNED NOT NULL DEFAULT 0,
  description        TEXT         NULL,
  category_id        INT UNSIGNED NULL,
  status             ENUM('draft','in_review','approved','rejected','archived') NOT NULL DEFAULT 'draft',
  is_locked          TINYINT(1)   NOT NULL DEFAULT 0,        -- e.g. locked while under approval
  lock_reason        VARCHAR(255) NULL,
  edit_key           VARCHAR(128) NULL,                      -- current ONLYOFFICE document.key
  last_modified_by   INT UNSIGNED NULL,
  last_modified_at   DATETIME     NULL,
  retention_until    DATE         NULL,
  created_by         INT UNSIGNED NULL,
  created_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at         DATETIME     NULL,
  deleted_by         INT UNSIGNED NULL,
  purge_after        DATETIME     NULL,                      -- deleted_at + recycle-bin retention
  active_name        VARCHAR(255) AS (IF(deleted_at IS NULL, name, NULL)) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_documents_uuid (uuid),
  UNIQUE KEY uq_documents_folder_name (folder_id, active_name),
  UNIQUE KEY uq_documents_edit_key (edit_key),
  KEY ix_documents_department (department_id, deleted_at),
  KEY ix_documents_owner (owner_id, deleted_at),
  KEY ix_documents_modified (last_modified_at),
  KEY ix_documents_created (created_at),
  KEY ix_documents_extension (extension),
  KEY ix_documents_status (status),
  KEY ix_documents_purge (purge_after),
  FULLTEXT KEY ft_documents_name_desc (name, description),
  CONSTRAINT fk_documents_folder        FOREIGN KEY (folder_id)        REFERENCES folders (id),
  CONSTRAINT fk_documents_department    FOREIGN KEY (department_id)    REFERENCES departments (id),
  CONSTRAINT fk_documents_owner         FOREIGN KEY (owner_id)         REFERENCES users (id),
  CONSTRAINT fk_documents_category      FOREIGN KEY (category_id)      REFERENCES categories (id) ON DELETE SET NULL,
  CONSTRAINT fk_documents_last_modifier FOREIGN KEY (last_modified_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_documents_created_by    FOREIGN KEY (created_by)       REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_documents_deleted_by    FOREIGN KEY (deleted_by)       REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT ck_documents_extension CHECK (REGEXP_LIKE(extension, '^[a-z0-9]{1,10}$', 'c'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE document_versions (
  id                       INT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_id              INT UNSIGNED NOT NULL,
  version_number           INT UNSIGNED NOT NULL,
  storage_path             VARCHAR(400) NOT NULL,           -- relative to STORAGE_ROOT, e.g. Documents/HR/<uuid>/v0003-a1b2c3d4e5f6.docx
  original_filename        VARCHAR(255) NOT NULL,
  size_bytes               BIGINT UNSIGNED NOT NULL,
  sha256                   CHAR(64)     NOT NULL,
  mime_type                VARCHAR(127) NOT NULL,
  source                   ENUM('upload','onlyoffice','restore','copy') NOT NULL,
  restored_from_version_id INT UNSIGNED NULL,
  change_description       VARCHAR(1000) NULL,
  scan_status              ENUM('clean','skipped') NOT NULL DEFAULT 'clean',
  modified_by              INT UNSIGNED NULL,
  created_at               TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_versions_doc_number (document_id, version_number),
  UNIQUE KEY uq_versions_storage_path (storage_path),
  KEY ix_versions_modified_by (modified_by),
  KEY ix_versions_sha256 (sha256),
  CONSTRAINT fk_versions_document      FOREIGN KEY (document_id)              REFERENCES documents (id),
  CONSTRAINT fk_versions_restored_from FOREIGN KEY (restored_from_version_id) REFERENCES document_versions (id),
  CONSTRAINT fk_versions_modified_by   FOREIGN KEY (modified_by)              REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE documents
  ADD KEY ix_documents_current_version (current_version_id),
  ADD CONSTRAINT fk_documents_current_version FOREIGN KEY (current_version_id) REFERENCES document_versions (id);

CREATE TABLE document_version_contributors (
  version_id INT UNSIGNED NOT NULL,
  user_id    INT UNSIGNED NOT NULL,
  PRIMARY KEY (version_id, user_id),
  KEY ix_dvc_user (user_id),
  CONSTRAINT fk_dvc_version FOREIGN KEY (version_id) REFERENCES document_versions (id) ON DELETE CASCADE,
  CONSTRAINT fk_dvc_user    FOREIGN KEY (user_id)    REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE document_tags (
  document_id INT UNSIGNED NOT NULL,
  tag_id      INT UNSIGNED NOT NULL,
  PRIMARY KEY (document_id, tag_id),
  KEY ix_document_tags_tag (tag_id),
  CONSTRAINT fk_document_tags_document FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE CASCADE,
  CONSTRAINT fk_document_tags_tag      FOREIGN KEY (tag_id)      REFERENCES tags (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE favourites (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     INT UNSIGNED NOT NULL,
  document_id INT UNSIGNED NULL,
  folder_id   INT UNSIGNED NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_favourites_doc (user_id, document_id),
  UNIQUE KEY uq_favourites_folder (user_id, folder_id),
  KEY ix_favourites_document (document_id),
  KEY ix_favourites_folder (folder_id),
  CONSTRAINT fk_favourites_user     FOREIGN KEY (user_id)     REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_favourites_document FOREIGN KEY (document_id) REFERENCES documents (id),
  CONSTRAINT fk_favourites_folder   FOREIGN KEY (folder_id)   REFERENCES folders (id),
  CONSTRAINT ck_favourites_target CHECK ((document_id IS NULL) <> (folder_id IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE document_access (                              -- powers "Recent documents"
  user_id          INT UNSIGNED NOT NULL,
  document_id      INT UNSIGNED NOT NULL,
  last_accessed_at DATETIME     NOT NULL,
  access_count     INT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, document_id),
  KEY ix_document_access_recent (user_id, last_accessed_at),
  KEY ix_document_access_document (document_id),
  CONSTRAINT fk_document_access_user     FOREIGN KEY (user_id)     REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_document_access_document FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- -----------------------------------------------------------------------------
-- Access control lists & sharing
-- One target (folder XOR document), one principal (user XOR department XOR group XOR role).
-- -----------------------------------------------------------------------------
CREATE TABLE document_permissions (
  id                      INT UNSIGNED NOT NULL AUTO_INCREMENT,
  folder_id               INT UNSIGNED NULL,
  document_id             INT UNSIGNED NULL,
  principal_user_id       INT UNSIGNED NULL,
  principal_department_id INT UNSIGNED NULL,
  principal_group_id      INT UNSIGNED NULL,
  principal_role_id       INT UNSIGNED NULL,
  can_view                TINYINT(1) NOT NULL DEFAULT 1,
  can_upload              TINYINT(1) NOT NULL DEFAULT 0,
  can_edit                TINYINT(1) NOT NULL DEFAULT 0,
  can_download            TINYINT(1) NOT NULL DEFAULT 0,
  can_delete              TINYINT(1) NOT NULL DEFAULT 0,
  can_rename              TINYINT(1) NOT NULL DEFAULT 0,
  can_move                TINYINT(1) NOT NULL DEFAULT 0,
  can_share               TINYINT(1) NOT NULL DEFAULT 0,
  can_approve             TINYINT(1) NOT NULL DEFAULT 0,
  can_manage_permissions  TINYINT(1) NOT NULL DEFAULT 0,
  can_restore_versions    TINYINT(1) NOT NULL DEFAULT 0,
  granted_by              INT UNSIGNED NULL,
  created_at              TIMESTAMP  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at              TIMESTAMP  NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_dp_folder (folder_id),
  KEY ix_dp_document (document_id),
  KEY ix_dp_user (principal_user_id),
  KEY ix_dp_department (principal_department_id),
  KEY ix_dp_group (principal_group_id),
  KEY ix_dp_role (principal_role_id),
  CONSTRAINT fk_dp_folder     FOREIGN KEY (folder_id)               REFERENCES folders (id),
  CONSTRAINT fk_dp_document   FOREIGN KEY (document_id)             REFERENCES documents (id),
  CONSTRAINT fk_dp_user       FOREIGN KEY (principal_user_id)       REFERENCES users (id),
  CONSTRAINT fk_dp_department FOREIGN KEY (principal_department_id) REFERENCES departments (id),
  CONSTRAINT fk_dp_group      FOREIGN KEY (principal_group_id)      REFERENCES user_groups (id),
  CONSTRAINT fk_dp_role       FOREIGN KEY (principal_role_id)       REFERENCES roles (id),
  CONSTRAINT fk_dp_granted_by FOREIGN KEY (granted_by)              REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT ck_dp_target CHECK ((folder_id IS NULL) <> (document_id IS NULL)),
  CONSTRAINT ck_dp_principal CHECK (
    (principal_user_id IS NOT NULL) + (principal_department_id IS NOT NULL)
    + (principal_group_id IS NOT NULL) + (principal_role_id IS NOT NULL) = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE document_shares (
  id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
  folder_id            INT UNSIGNED NULL,
  document_id          INT UNSIGNED NULL,
  shared_by            INT UNSIGNED NOT NULL,
  target_user_id       INT UNSIGNED NULL,
  target_department_id INT UNSIGNED NULL,
  target_group_id      INT UNSIGNED NULL,
  can_view             TINYINT(1) NOT NULL DEFAULT 1,
  can_edit             TINYINT(1) NOT NULL DEFAULT 0,
  can_download         TINYINT(1) NOT NULL DEFAULT 0,
  message              VARCHAR(500) NULL,
  expires_at           DATETIME   NULL,
  revoked_at           DATETIME   NULL,
  revoked_by           INT UNSIGNED NULL,
  created_at           TIMESTAMP  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           TIMESTAMP  NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_shares_document (document_id, revoked_at),
  KEY ix_shares_folder (folder_id, revoked_at),
  KEY ix_shares_by (shared_by, created_at),
  KEY ix_shares_user (target_user_id, revoked_at, expires_at),
  KEY ix_shares_department (target_department_id, revoked_at, expires_at),
  KEY ix_shares_group (target_group_id, revoked_at, expires_at),
  KEY ix_shares_expiry (expires_at),
  CONSTRAINT fk_shares_folder     FOREIGN KEY (folder_id)            REFERENCES folders (id),
  CONSTRAINT fk_shares_document   FOREIGN KEY (document_id)          REFERENCES documents (id),
  CONSTRAINT fk_shares_by         FOREIGN KEY (shared_by)            REFERENCES users (id),
  CONSTRAINT fk_shares_user       FOREIGN KEY (target_user_id)       REFERENCES users (id),
  CONSTRAINT fk_shares_department FOREIGN KEY (target_department_id) REFERENCES departments (id),
  CONSTRAINT fk_shares_group      FOREIGN KEY (target_group_id)      REFERENCES user_groups (id),
  CONSTRAINT fk_shares_revoked_by FOREIGN KEY (revoked_by)           REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT ck_shares_target CHECK ((folder_id IS NULL) <> (document_id IS NULL)),
  CONSTRAINT ck_shares_principal CHECK (
    (target_user_id IS NOT NULL) + (target_department_id IS NOT NULL) + (target_group_id IS NOT NULL) = 1),
  CONSTRAINT ck_shares_edit_implies_view CHECK (can_edit = 0 OR can_view = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE external_share_links (                         -- only usable when system_settings.external_sharing_enabled = true
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_id    INT UNSIGNED NOT NULL,
  token_hash     CHAR(64)     NOT NULL,
  password_hash  VARCHAR(255) NULL,
  can_download   TINYINT(1)   NOT NULL DEFAULT 0,
  max_downloads  INT UNSIGNED NULL,
  download_count INT UNSIGNED NOT NULL DEFAULT 0,
  expires_at     DATETIME     NOT NULL,                       -- mandatory expiry
  created_by     INT UNSIGNED NOT NULL,
  created_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at     DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_external_links_token (token_hash),
  KEY ix_external_links_document (document_id),
  CONSTRAINT fk_external_links_document FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE CASCADE,
  CONSTRAINT fk_external_links_creator  FOREIGN KEY (created_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- -----------------------------------------------------------------------------
-- ONLYOFFICE collaboration
-- -----------------------------------------------------------------------------
CREATE TABLE document_collaborators (                       -- live presence in an editing session
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_id     INT UNSIGNED NOT NULL,
  user_id         INT UNSIGNED NOT NULL,
  edit_key        VARCHAR(128) NOT NULL,
  mode            ENUM('edit','view') NOT NULL DEFAULT 'edit',
  connected_at    DATETIME     NOT NULL,
  last_seen_at    DATETIME     NOT NULL,
  disconnected_at DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_collaborators_session (document_id, user_id, edit_key),
  KEY ix_collaborators_active (document_id, disconnected_at),
  KEY ix_collaborators_user (user_id, disconnected_at),
  CONSTRAINT fk_collaborators_document FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE CASCADE,
  CONSTRAINT fk_collaborators_user     FOREIGN KEY (user_id)     REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE onlyoffice_callbacks (                         -- idempotency + diagnostics for save callbacks
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_id   INT UNSIGNED NULL,
  doc_key       VARCHAR(128) NOT NULL,
  status        TINYINT UNSIGNED NOT NULL,                    -- 1,2,3,4,6,7
  payload_hash  CHAR(64)     NOT NULL,                        -- sha256(status|url|changesurl)
  outcome       ENUM('processing','ok','ignored','failed') NOT NULL,
  version_id    INT UNSIGNED NULL,
  error_message VARCHAR(1000) NULL,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_oo_callbacks_dedupe (doc_key, status, payload_hash),
  KEY ix_oo_callbacks_document (document_id, created_at),
  CONSTRAINT fk_oo_callbacks_document FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE SET NULL,
  CONSTRAINT fk_oo_callbacks_version  FOREIGN KEY (version_id)  REFERENCES document_versions (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- -----------------------------------------------------------------------------
-- Approval workflows
-- -----------------------------------------------------------------------------
CREATE TABLE approval_workflows (                           -- templates configured by admins
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name          VARCHAR(120) NOT NULL,
  description   VARCHAR(500) NULL,
  department_id INT UNSIGNED NULL,                          -- NULL = available company-wide
  category_id   INT UNSIGNED NULL,                          -- optional: auto-select for this category
  lock_document TINYINT(1)   NOT NULL DEFAULT 1,            -- block edits while in review
  is_active     TINYINT(1)   NOT NULL DEFAULT 1,
  created_by    INT UNSIGNED NULL,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_workflows_name (name),
  KEY ix_workflows_department (department_id),
  CONSTRAINT fk_workflows_department FOREIGN KEY (department_id) REFERENCES departments (id),
  CONSTRAINT fk_workflows_category   FOREIGN KEY (category_id)   REFERENCES categories (id) ON DELETE SET NULL,
  CONSTRAINT fk_workflows_created_by FOREIGN KEY (created_by)    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE approval_workflow_steps (
  id                     INT UNSIGNED NOT NULL AUTO_INCREMENT,
  workflow_id            INT UNSIGNED NOT NULL,
  step_order             TINYINT UNSIGNED NOT NULL,
  name                   VARCHAR(120) NOT NULL,              -- "Department Head review"
  approver_type          ENUM('department_head','role','user','group') NOT NULL,
  approver_role_id       INT UNSIGNED NULL,
  approver_user_id       INT UNSIGNED NULL,
  approver_group_id      INT UNSIGNED NULL,
  approver_department_id INT UNSIGNED NULL,                  -- NULL = the document's department
  due_in_hours           SMALLINT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_workflow_steps_order (workflow_id, step_order),
  CONSTRAINT fk_wfs_workflow   FOREIGN KEY (workflow_id)            REFERENCES approval_workflows (id) ON DELETE CASCADE,
  CONSTRAINT fk_wfs_role       FOREIGN KEY (approver_role_id)       REFERENCES roles (id),
  CONSTRAINT fk_wfs_user       FOREIGN KEY (approver_user_id)       REFERENCES users (id),
  CONSTRAINT fk_wfs_group      FOREIGN KEY (approver_group_id)      REFERENCES user_groups (id),
  CONSTRAINT fk_wfs_department FOREIGN KEY (approver_department_id) REFERENCES departments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE approvals (                                    -- one approval run for one document version
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid               CHAR(36)     NOT NULL,
  document_id        INT UNSIGNED NOT NULL,
  version_id         INT UNSIGNED NOT NULL,                  -- the exact version being approved
  workflow_id        INT UNSIGNED NOT NULL,
  submitted_by       INT UNSIGNED NOT NULL,
  title              VARCHAR(200) NOT NULL,
  note               TEXT         NULL,
  status             ENUM('in_progress','approved','rejected','changes_requested','cancelled') NOT NULL DEFAULT 'in_progress',
  current_step_order TINYINT UNSIGNED NOT NULL DEFAULT 1,
  submitted_at       DATETIME     NOT NULL,
  completed_at       DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_approvals_uuid (uuid),
  KEY ix_approvals_document (document_id, status),
  KEY ix_approvals_submitter (submitted_by, status),
  KEY ix_approvals_status (status, submitted_at),
  CONSTRAINT fk_approvals_document  FOREIGN KEY (document_id)  REFERENCES documents (id),
  CONSTRAINT fk_approvals_version   FOREIGN KEY (version_id)   REFERENCES document_versions (id),
  CONSTRAINT fk_approvals_workflow  FOREIGN KEY (workflow_id)  REFERENCES approval_workflows (id),
  CONSTRAINT fk_approvals_submitter FOREIGN KEY (submitted_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE approval_steps (                               -- snapshot of template steps at submission time
  id                     INT UNSIGNED NOT NULL AUTO_INCREMENT,
  approval_id            INT UNSIGNED NOT NULL,
  step_order             TINYINT UNSIGNED NOT NULL,
  name                   VARCHAR(120) NOT NULL,
  approver_type          ENUM('department_head','role','user','group') NOT NULL,
  approver_role_id       INT UNSIGNED NULL,
  approver_user_id       INT UNSIGNED NULL,                  -- resolved user for department_head/user types
  approver_group_id      INT UNSIGNED NULL,
  approver_department_id INT UNSIGNED NULL,
  status                 ENUM('waiting','pending','approved','rejected','changes_requested','skipped') NOT NULL DEFAULT 'waiting',
  decided_by             INT UNSIGNED NULL,
  decided_at             DATETIME     NULL,
  due_at                 DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_approval_steps_order (approval_id, step_order),
  KEY ix_approval_steps_user_pending (approver_user_id, status),
  KEY ix_approval_steps_role_pending (approver_role_id, approver_department_id, status),
  KEY ix_approval_steps_group_pending (approver_group_id, status),
  CONSTRAINT fk_as_approval   FOREIGN KEY (approval_id)            REFERENCES approvals (id) ON DELETE CASCADE,
  CONSTRAINT fk_as_role       FOREIGN KEY (approver_role_id)       REFERENCES roles (id),
  CONSTRAINT fk_as_user       FOREIGN KEY (approver_user_id)       REFERENCES users (id),
  CONSTRAINT fk_as_group      FOREIGN KEY (approver_group_id)      REFERENCES user_groups (id),
  CONSTRAINT fk_as_department FOREIGN KEY (approver_department_id) REFERENCES departments (id),
  CONSTRAINT fk_as_decided_by FOREIGN KEY (decided_by)             REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE approval_comments (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  approval_id      INT UNSIGNED NOT NULL,
  approval_step_id INT UNSIGNED NULL,
  user_id          INT UNSIGNED NOT NULL,
  action           ENUM('submit','comment','approve','reject','request_changes','cancel','resubmit') NOT NULL,
  comment          TEXT         NULL,
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_approval_comments_approval (approval_id, created_at),
  CONSTRAINT fk_ac_approval FOREIGN KEY (approval_id)      REFERENCES approvals (id) ON DELETE CASCADE,
  CONSTRAINT fk_ac_step     FOREIGN KEY (approval_step_id) REFERENCES approval_steps (id) ON DELETE SET NULL,
  CONSTRAINT fk_ac_user     FOREIGN KEY (user_id)          REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- -----------------------------------------------------------------------------
-- Notifications, audit, settings, operations
-- -----------------------------------------------------------------------------
CREATE TABLE notifications (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     INT UNSIGNED NOT NULL,                          -- recipient
  type        VARCHAR(64)  NOT NULL,                          -- document.shared, approval.requested, ...
  title       VARCHAR(200) NOT NULL,
  body        VARCHAR(1000) NULL,
  entity_type VARCHAR(32)  NULL,                              -- document|folder|approval|share
  entity_uuid CHAR(36)     NULL,
  actor_id    INT UNSIGNED NULL,
  data        JSON         NULL,
  read_at     DATETIME     NULL,
  emailed_at  DATETIME     NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_notifications_inbox (user_id, read_at, created_at),
  CONSTRAINT fk_notifications_user  FOREIGN KEY (user_id)  REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_notifications_actor FOREIGN KEY (actor_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE activity_logs (                                -- append-only: app DB user gets INSERT/SELECT only
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_id      INT UNSIGNED NULL,
  action        VARCHAR(64)  NOT NULL,                        -- document.upload, share.revoke, auth.login_failed, ...
  entity_type   VARCHAR(32)  NULL,
  entity_id     INT UNSIGNED NULL,
  entity_label  VARCHAR(255) NULL,                            -- snapshot of name at the time
  department_id INT UNSIGNED NULL,
  ip_address    VARCHAR(45)  NULL,
  user_agent    VARCHAR(500) NULL,
  details       JSON         NULL,
  created_at    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_activity_actor (actor_id, created_at),
  KEY ix_activity_entity (entity_type, entity_id, created_at),
  KEY ix_activity_department (department_id, created_at),
  KEY ix_activity_action (action, created_at),
  KEY ix_activity_created (created_at)
  -- no FKs on purpose: audit rows must survive deletion of the things they describe
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE system_settings (
  setting_key VARCHAR(100) NOT NULL,
  value       JSON         NOT NULL,
  description VARCHAR(500) NULL,
  updated_by  INT UNSIGNED NULL,
  updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (setting_key),
  CONSTRAINT fk_settings_updated_by FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE retention_policies (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name          VARCHAR(120) NOT NULL,
  department_id INT UNSIGNED NULL,
  category_id   INT UNSIGNED NULL,
  retain_days   INT UNSIGNED NOT NULL,
  action        ENUM('flag_for_review','archive','move_to_recycle_bin') NOT NULL,
  is_active     TINYINT(1)   NOT NULL DEFAULT 1,
  created_by    INT UNSIGNED NULL,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT fk_retention_department FOREIGN KEY (department_id) REFERENCES departments (id),
  CONSTRAINT fk_retention_category   FOREIGN KEY (category_id)   REFERENCES categories (id),
  CONSTRAINT fk_retention_created_by FOREIGN KEY (created_by)    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE backup_runs (                                  -- reported by the PowerShell backup scripts
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  job         ENUM('mysql_dump','files_snapshot','integrity_check','restore_test') NOT NULL,
  target      VARCHAR(64)  NOT NULL,                          -- local|nas|offsite
  status      ENUM('running','success','warning','failed') NOT NULL,
  started_at  DATETIME     NOT NULL,
  finished_at DATETIME     NULL,
  bytes       BIGINT UNSIGNED NULL,
  snapshot_id VARCHAR(100) NULL,
  message     VARCHAR(1000) NULL,
  details     JSON         NULL,
  PRIMARY KEY (id),
  KEY ix_backup_runs_job (job, started_at),
  KEY ix_backup_runs_status (status, started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

SET FOREIGN_KEY_CHECKS = 1;

-- =============================================================================
-- Reference data (becomes the Phase 1 seed)
-- =============================================================================
INSERT INTO roles (code, name, rank_level, is_system, description) VALUES
 ('super_admin',   'Super Administrator',      100, 1, 'Full system control incl. settings, backups and role definitions'),
 ('company_admin', 'Company Administrator',     80, 1, 'Manages users, departments, workflows and all non-confidential content'),
 ('dept_head',     'Department Head',           60, 1, 'Leads a department; full content control and approvals in it'),
 ('dept_admin',    'Department Administrator',  50, 1, 'Manages a department library, members and permissions'),
 ('employee',      'Employee',                  20, 1, 'Contributes to their department library and own documents'),
 ('viewer',        'Viewer',                    10, 1, 'Read-only access');

INSERT INTO permissions (code, category, name) VALUES
 ('document.view',               'document', 'View'),
 ('document.upload',             'document', 'Upload / create'),
 ('document.edit',               'document', 'Edit'),
 ('document.download',           'document', 'Download'),
 ('document.delete',             'document', 'Delete'),
 ('document.rename',             'document', 'Rename'),
 ('document.move',               'document', 'Move / copy'),
 ('document.share',              'document', 'Share'),
 ('document.approve',            'document', 'Approve'),
 ('document.manage_permissions', 'document', 'Manage permissions'),
 ('document.restore_version',    'document', 'Restore previous versions'),
 ('sharing.external',            'sharing',  'Create external share links'),
 ('admin.users.manage',          'admin',    'Create / deactivate users, assign roles'),
 ('admin.department_members.manage','admin', 'Manage members of own department'),
 ('admin.departments.manage',    'admin',    'Create / edit departments, assign heads'),
 ('admin.roles.manage',          'admin',    'Edit role permission sets'),
 ('admin.workflows.manage',      'admin',    'Configure approval workflows'),
 ('admin.retention.manage',      'admin',    'Configure retention policies'),
 ('admin.audit.view',            'admin',    'View activity logs'),
 ('admin.storage.view',          'admin',    'View storage and usage statistics'),
 ('admin.backups.view',          'admin',    'View backup reports'),
 ('admin.backups.manage',        'admin',    'Configure backup schedules'),
 ('admin.settings.manage',       'admin',    'Manage system settings');

-- Role → permission → scope. Must match docs/03-roles-and-permissions.md.
INSERT INTO role_permissions (role_id, permission_id, scope)
SELECT r.id, p.id, m.scope
FROM (
  -- super_admin: everything, company-wide (confidential included — see docs/03)
  SELECT 'super_admin' AS role, code AS perm, 'company' AS scope FROM permissions
  UNION ALL
  -- company_admin
  SELECT 'company_admin', code, 'company' FROM permissions
   WHERE code NOT IN ('admin.roles.manage','admin.backups.manage','admin.settings.manage','sharing.external')
  UNION ALL
  -- dept_head
  SELECT 'dept_head', code, 'department' FROM permissions WHERE category = 'document'
  UNION ALL SELECT 'dept_head', 'admin.department_members.manage', 'department'
  UNION ALL SELECT 'dept_head', 'admin.audit.view', 'department'
  UNION ALL
  -- dept_admin: like head, without approve
  SELECT 'dept_admin', code, 'department' FROM permissions
   WHERE category = 'document' AND code <> 'document.approve'
  UNION ALL SELECT 'dept_admin', 'admin.department_members.manage', 'department'
  UNION ALL
  -- employee
  SELECT 'employee', 'document.view',     'department' UNION ALL
  SELECT 'employee', 'document.upload',   'department' UNION ALL
  SELECT 'employee', 'document.edit',     'department' UNION ALL
  SELECT 'employee', 'document.download', 'department' UNION ALL
  SELECT 'employee', 'document.delete',   'own'        UNION ALL
  SELECT 'employee', 'document.rename',   'own'        UNION ALL
  SELECT 'employee', 'document.move',     'own'        UNION ALL
  SELECT 'employee', 'document.share',    'own'        UNION ALL
  SELECT 'employee', 'document.restore_version', 'own' UNION ALL
  -- viewer
  SELECT 'viewer', 'document.view', 'department'
) AS m
JOIN roles r       ON r.code = m.role
JOIN permissions p ON p.code = m.perm;

INSERT INTO departments (code, name) VALUES
 ('HR',  'Human Resources'),
 ('FIN', 'Finance'),
 ('ADM', 'Administration'),
 ('IT',  'Information Technology'),
 ('OPS', 'Operations'),
 ('PRC', 'Procurement'),
 ('MGT', 'Management');

INSERT INTO system_settings (setting_key, value, description) VALUES
 ('external_sharing_enabled', 'false',  'Allow external share links'),
 ('max_upload_bytes',         '104857600', 'Per-file upload limit (100 MB)'),
 ('allowed_extensions',       '["pdf","doc","docx","xls","xlsx","ppt","pptx","txt","csv","jpg","jpeg","png","gif","odt","ods","odp","rtf","zip"]', 'Upload allow-list'),
 ('recycle_bin_days',         '30',     'Days before trashed items are purged'),
 ('lockout_threshold',        '5',      'Failed logins before lockout'),
 ('lockout_minutes',          '15',     'Initial lockout duration'),
 ('mfa_required_roles',       '["super_admin","company_admin","dept_head","dept_admin"]', 'Roles that must enrol MFA'),
 ('session_idle_minutes',     '720',    'Refresh-token idle timeout'),
 ('session_max_days',         '7',      'Absolute session lifetime'),
 ('onlyoffice_autosave_forcesave', 'true', 'Create a version on each force-save');
