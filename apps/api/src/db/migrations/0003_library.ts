// Generated from database/schema.sql (Phase 1). Migrations are now the source of truth:
// never edit an applied migration; add a new one instead.
import type { Knex } from 'knex';
import { runStatements } from '../migrator.js';

/** Library: categories, tags, folders, documents, immutable versions, favourites, recents. */
export const tables = [
  'categories',
  'tags',
  'folders',
  'documents',
  'document_versions',
  'document_version_contributors',
  'document_tags',
  'favourites',
  'document_access',
] as const;

const upStatements: string[] = [
  String.raw`
CREATE TABLE categories (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(80)  NOT NULL,
  description VARCHAR(500) NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_categories_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
CREATE TABLE tags (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name       VARCHAR(50)  NOT NULL,
  created_by INT UNSIGNED NULL,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tags_name (name),
  CONSTRAINT fk_tags_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
ALTER TABLE documents
  ADD KEY ix_documents_current_version (current_version_id),
  ADD CONSTRAINT fk_documents_current_version FOREIGN KEY (current_version_id) REFERENCES document_versions (id)`,
  String.raw`
CREATE TABLE document_version_contributors (
  version_id INT UNSIGNED NOT NULL,
  user_id    INT UNSIGNED NOT NULL,
  PRIMARY KEY (version_id, user_id),
  KEY ix_dvc_user (user_id),
  CONSTRAINT fk_dvc_version FOREIGN KEY (version_id) REFERENCES document_versions (id) ON DELETE CASCADE,
  CONSTRAINT fk_dvc_user    FOREIGN KEY (user_id)    REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
CREATE TABLE document_tags (
  document_id INT UNSIGNED NOT NULL,
  tag_id      INT UNSIGNED NOT NULL,
  PRIMARY KEY (document_id, tag_id),
  KEY ix_document_tags_tag (tag_id),
  CONSTRAINT fk_document_tags_document FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE CASCADE,
  CONSTRAINT fk_document_tags_tag      FOREIGN KEY (tag_id)      REFERENCES tags (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
];

const downStatements: string[] = [
  'ALTER TABLE documents DROP FOREIGN KEY fk_documents_current_version',
  'DROP TABLE IF EXISTS document_access',
  'DROP TABLE IF EXISTS favourites',
  'DROP TABLE IF EXISTS document_tags',
  'DROP TABLE IF EXISTS document_version_contributors',
  'DROP TABLE IF EXISTS document_versions',
  'DROP TABLE IF EXISTS documents',
  'DROP TABLE IF EXISTS folders',
  'DROP TABLE IF EXISTS tags',
  'DROP TABLE IF EXISTS categories',
];

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, upStatements);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, downStatements);
}
