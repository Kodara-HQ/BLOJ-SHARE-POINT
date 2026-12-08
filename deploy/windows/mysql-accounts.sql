-- DMCS MySQL accounts (docs/02 §4, docs/07 §2). Run once as root with the mysql client:
--   mysql --defaults-extra-file=C:\dmcs\config\root.my.cnf < mysql-accounts.sql
-- Replace every CHANGE_ME first (each a different long random password), then delete the edited copy.
-- All accounts are loopback-only and must use TLS.
--
-- Table grants for the runtime account are NOT here: they are applied per table after every
-- migration by  node apps\api\dist\db\cli.js grants dmcs_app localhost  (release.ps1 does this),
-- which keeps activity_logs append-only (SELECT, INSERT).

CREATE DATABASE IF NOT EXISTS dmcs CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

-- Migrations (DDL). Used only by release.ps1 / "db latest".
CREATE USER IF NOT EXISTS 'dmcs_migrator'@'localhost' IDENTIFIED BY 'CHANGE_ME' REQUIRE SSL;
GRANT ALL PRIVILEGES ON dmcs.* TO 'dmcs_migrator'@'localhost';
-- "db grants" hands table privileges to the runtime account.
GRANT GRANT OPTION ON dmcs.* TO 'dmcs_migrator'@'localhost';

-- The API at run time (DML only; table grants come from "db grants").
CREATE USER IF NOT EXISTS 'dmcs_app'@'localhost' IDENTIFIED BY 'CHANGE_ME' REQUIRE SSL;

-- Nightly mysqldump (backup-mysql.ps1). Read-only, plus what --single-transaction --routines
-- --triggers --events --source-data=2 need.
CREATE USER IF NOT EXISTS 'dmcs_backup'@'localhost' IDENTIFIED BY 'CHANGE_ME' REQUIRE SSL;
GRANT SELECT, SHOW VIEW, TRIGGER, EVENT, LOCK TABLES ON dmcs.* TO 'dmcs_backup'@'localhost';
GRANT RELOAD, REPLICATION CLIENT ON *.* TO 'dmcs_backup'@'localhost';

-- Monthly restore drill (restore-test.ps1). May only create and use the scratch database.
CREATE USER IF NOT EXISTS 'dmcs_restore'@'localhost' IDENTIFIED BY 'CHANGE_ME' REQUIRE SSL;
GRANT ALL PRIVILEGES ON dmcs_restore_test.* TO 'dmcs_restore'@'localhost';

FLUSH PRIVILEGES;
