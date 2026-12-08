// Generated from database/schema.sql (Phase 1). Migrations are now the source of truth:
// never edit an applied migration; add a new one instead.
import type { Knex } from 'knex';
import { runStatements } from '../migrator.js';

/** Access control & collaboration: ACLs, shares, external links, ONLYOFFICE presence and callbacks. */
export const tables = [
  'document_permissions',
  'document_shares',
  'external_share_links',
  'document_collaborators',
  'onlyoffice_callbacks',
] as const;

const upStatements: string[] = [
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
];

const downStatements: string[] = [
  'DROP TABLE IF EXISTS onlyoffice_callbacks',
  'DROP TABLE IF EXISTS document_collaborators',
  'DROP TABLE IF EXISTS external_share_links',
  'DROP TABLE IF EXISTS document_shares',
  'DROP TABLE IF EXISTS document_permissions',
];

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, upStatements);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, downStatements);
}
