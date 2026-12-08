// Generated from database/schema.sql (Phase 1). Migrations are now the source of truth:
// never edit an applied migration; add a new one instead.
import type { Knex } from 'knex';
import { runStatements } from '../migrator.js';

/** Authentication: sessions, login history, password resets, MFA recovery codes. */
export const tables = ['sessions', 'login_history', 'password_resets', 'mfa_recovery_codes'] as const;

const upStatements: string[] = [
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
CREATE TABLE mfa_recovery_codes (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id    INT UNSIGNED NOT NULL,
  code_hash  VARCHAR(255) NOT NULL,                          -- argon2id
  used_at    DATETIME     NULL,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_mfa_recovery_user (user_id),
  CONSTRAINT fk_mfa_recovery_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
];

const downStatements: string[] = [
  'DROP TABLE IF EXISTS mfa_recovery_codes',
  'DROP TABLE IF EXISTS password_resets',
  'DROP TABLE IF EXISTS login_history',
  'DROP TABLE IF EXISTS sessions',
];

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, upStatements);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, downStatements);
}
