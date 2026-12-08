// Generated from database/schema.sql (Phase 1). Migrations are now the source of truth:
// never edit an applied migration; add a new one instead.
import type { Knex } from 'knex';
import { runStatements } from '../migrator.js';

/** Organisation & RBAC: departments, users, groups, roles, permissions, role assignments. */
export const tables = [
  'departments',
  'users',
  'user_groups',
  'user_group_members',
  'roles',
  'permissions',
  'role_permissions',
  'user_roles',
] as const;

const upStatements: string[] = [
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
ALTER TABLE departments
  ADD KEY ix_departments_head (head_user_id),
  ADD CONSTRAINT fk_departments_head FOREIGN KEY (head_user_id) REFERENCES users (id) ON DELETE SET NULL`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
CREATE TABLE permissions (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code        VARCHAR(80)  NOT NULL,                        -- document.view, admin.users.manage, ...
  category    ENUM('document','admin','sharing') NOT NULL,
  name        VARCHAR(120) NOT NULL,
  description VARCHAR(500) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_permissions_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
CREATE TABLE role_permissions (
  role_id       INT UNSIGNED NOT NULL,
  permission_id INT UNSIGNED NOT NULL,
  scope         ENUM('own','department','company') NOT NULL,  -- where the grant applies (see docs/03)
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (role_id, permission_id),
  KEY ix_role_permissions_permission (permission_id),
  CONSTRAINT fk_rp_role       FOREIGN KEY (role_id)       REFERENCES roles (id) ON DELETE CASCADE,
  CONSTRAINT fk_rp_permission FOREIGN KEY (permission_id) REFERENCES permissions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  String.raw`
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
];

const downStatements: string[] = [
  'ALTER TABLE departments DROP FOREIGN KEY fk_departments_head',
  'DROP TABLE IF EXISTS user_roles',
  'DROP TABLE IF EXISTS role_permissions',
  'DROP TABLE IF EXISTS permissions',
  'DROP TABLE IF EXISTS roles',
  'DROP TABLE IF EXISTS user_group_members',
  'DROP TABLE IF EXISTS user_groups',
  'DROP TABLE IF EXISTS users',
  'DROP TABLE IF EXISTS departments',
];

export async function up(knex: Knex): Promise<void> {
  await runStatements(knex, upStatements);
}

export async function down(knex: Knex): Promise<void> {
  await runStatements(knex, downStatements);
}
