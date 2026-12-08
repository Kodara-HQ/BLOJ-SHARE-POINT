# deploy/

Everything needed to run DMCS on the company server (Phase 10). Start with the
[install runbook](../docs/runbooks/install.md); day-to-day tasks are in the
[operations runbook](../docs/runbooks/operations.md) and recovery in the
[restore runbook](../docs/runbooks/restore.md). Design: [docs/07](../docs/07-server-deployment-plan.md).

PowerShell scripts target **Windows PowerShell 5.1** (built into Windows Server) and run elevated
unless noted.

| Path                           | What it does                                                                                | When                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `windows/install-services.ps1` | Service account, folders and permissions, NSSM services for the API and Caddy               | Once (safe to re-run)                             |
| `windows/mysql-accounts.sql`   | MySQL accounts: migrator, runtime, backup, restore drill                                    | Once                                              |
| `windows/firewall-rules.ps1`   | Windows Firewall rules (docs/07 §4.4)                                                       | Once, and after network changes                   |
| `windows/build-release.ps1`    | Build, lint, test and package a release archive (+ `.sha256`)                               | Each release, on the build machine (not elevated) |
| `windows/release.ps1`          | Install a release: migrate, grants, switch, health check, automatic rollback                | Each release                                      |
| `caddy/Caddyfile`              | HTTPS front end: DNS-01 certificate, security headers, CSP, routing                         | Once                                              |
| `onlyoffice/`                  | Document Server `docker-compose.yml`, `.env.example`, `setup-vm.sh` (Docker, ufw)           | Once, on the VM                                   |
| `wireguard/`                   | Server and client configuration examples, `new-peer.ps1` (add/revoke a person)              | Per person                                        |
| `backup/backup-mysql.ps1`      | Nightly database dump, checksum, keep newest 14                                             | Scheduled 01:00                                   |
| `backup/backup-files.ps1`      | restic snapshot to each repository + retention                                              | Scheduled 02:00                                   |
| `backup/verify-backups.ps1`    | Dump checksum + `restic check` (`-Full` weekly)                                             | Scheduled 04:00 / Sunday 05:00                    |
| `backup/restore-test.ps1`      | Restore drill: dump into a scratch database, sample files from the snapshot, verify SHA-256 | Scheduled every 4 weeks                           |
| `backup/register-tasks.ps1`    | Registers the schedule above in Task Scheduler                                              | Once                                              |
| `backup/backup.psd1.example`   | Backup configuration (copy to `C:\dmcs\config\backup.psd1`)                                 | Once                                              |
| `tools/load-test.mjs`          | Read-only concurrency test (30 users)                                                       | Acceptance, after big changes                     |

Every backup job reports its result to the API (`POST /api/v1/internal/backups/report` on
127.0.0.1, with `BACKUP_REPORT_TOKEN`), which feeds Administration → Backups and notifies
administrators of failures and warnings. A job also exits 1 on failure so Task Scheduler shows it.

Secrets never live in this folder or in a release: they are in `C:\dmcs\config` (readable by
Administrators, and by the service account where it needs them) and in the password vault.
