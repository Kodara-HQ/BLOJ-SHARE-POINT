// Generated from database/schema.sql (Phase 1). Migrations are now the source of truth:
// never edit an applied migration; add a new one instead.
import type { Knex } from 'knex';
import { runStatements } from '../migrator.js';

/** Operations: notifications, audit log, settings, retention policies, backup reports. */
export const tables = [
  'notifications',
  'activity_logs',
  'system_settings',
  'retention_policies',
  'backup_runs',
] as const;

const upStatements: string[] = [
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
CREATE TABLE system_settings (
  setting_key VARCHAR(100) NOT NULL,
  value       JSON         NOT NULL,
  description VARCHAR(500) NULL,
  updated_by  INT UNSIGNED NULL,
  updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (setting_key),
  CONSTRAINT fk_settings_updated_by FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
];

const downStatements: string[] = [
  'DROP TABLE IF EXISTS backup_runs',
  'DROP TABLE IF EXISTS retention_policies',
  'DROP TABLE IF EXISTS system_settings',
  'DROP TABLE IF EXISTS activity_logs',
  'DROP TABLE IF EXISTS notifications',
];

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, upStatements);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, downStatements);
}
