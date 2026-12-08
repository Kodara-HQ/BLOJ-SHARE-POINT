// Generated from database/schema.sql (Phase 1). Migrations are now the source of truth:
// never edit an applied migration; add a new one instead.
import type { Knex } from 'knex';
import { runStatements } from '../migrator.js';

/** Approval workflows: templates, steps, runs, step snapshots, comments. */
export const tables = [
  'approval_workflows',
  'approval_workflow_steps',
  'approvals',
  'approval_steps',
  'approval_comments',
] as const;

const upStatements: string[] = [
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
];

const downStatements: string[] = [
  'DROP TABLE IF EXISTS approval_comments',
  'DROP TABLE IF EXISTS approval_steps',
  'DROP TABLE IF EXISTS approvals',
  'DROP TABLE IF EXISTS approval_workflow_steps',
  'DROP TABLE IF EXISTS approval_workflows',
];

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, upStatements);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, downStatements);
}
