# Runbook — Day-to-day operations

For the IT administrator who looks after the DMCS server. Install: [install.md](install.md).
Restores: [restore.md](restore.md). Using the application's admin screens: [admin guide](../admin-guide.md).

## Daily (2 minutes)

Open **Administration → Overview**:

- Every service shows **Operational** (database, storage, malware scanner, Document Server).
- **Backups**: last database dump, document snapshot and integrity check are all **Succeeded** and from last night. A failed or warning run also appears in the notification bell of everyone allowed to view backups.
- **Storage**: no department close to its quota.

Weekly, look at **Login history** with "Failed attempts only": repeated failures for one Employee
ID or from one address deserve a call to the person or a look at that machine.

## Services

| Service | What it is | Logs |
|---|---|---|
| `MySQL84` | Database | MySQL data directory `*.err` |
| `clamd`, `freshclam` | Malware scanning of uploads | ClamAV log folder |
| `DMCS-API` | The application (Node.js) | `D:\CompanyWorkspace\Logs\api\service.log` (JSON lines, rotated at 50 MB) |
| `DMCS-Caddy` | HTTPS front end | `D:\CompanyWorkspace\Logs\caddy\` |
| ONLYOFFICE VM | Online editing | `docker compose logs documentserver` on the VM |

All start automatically after a reboot (Delayed Start, in dependency order). If something is
down: `Get-Service MySQL84, clamd, DMCS-API, DMCS-Caddy`, then read that service's log before
restarting it. The API reports **degraded** on `/api/v1/health/ready` until every dependency is
back; while ClamAV is down, uploads are refused but reading and editing continue.

## Planned restart (Windows updates)

1. Announce a 15-minute window. Editing sessions save automatically; ask people to close documents.
2. Restart. Nothing else is needed: services and the VM come back on their own.
3. Check `Invoke-WebRequest http://127.0.0.1:4000/api/v1/health/ready -UseBasicParsing` returns 200, and open the site.

## Installing a new release

1. On the build machine: `.\deploy\windows\build-release.ps1` (runs the tests; needs `TEST_DATABASE_URL`). Copy the `.zip` and `.sha256` to the server.
2. Read the release notes for configuration changes (new keys in `apps/api/.env.example`): add them to `C:\dmcs\config\api.env` first.
3. On the server, outside working hours: `.\deploy\windows\release.ps1 -Archive D:\Install\dmcs-<version>.zip`
   - It stops the API (about a minute of downtime), migrates, re-applies database grants, switches `C:\dmcs\current`, starts the API and waits for it to be ready.
   - If the new release does not become ready, it switches back to the previous one automatically and exits with an error. Migrations are written to be compatible with the previous release, so the rollback runs on the migrated database.
4. If the Caddyfile changed: `Restart-Service DMCS-Caddy`.

Manual rollback (e.g. a problem found the next day): point the junction at the previous release
and restart: `cmd /c rmdir C:\dmcs\current; New-Item -ItemType Junction C:\dmcs\current -Target C:\dmcs\releases\<previous>; Restart-Service DMCS-API`.

## Remote access (WireGuard)

- New person or device: `.\deploy\wireguard\new-peer.ps1 -Name '<Name> laptop' -EmployeeId <ID> -ServerPublicKey <key> -Endpoint vpn.companydomain.com:51820 -Apply`, hand the client file over in person (QR code) and delete it. (On the edge firewall: its own peer screen.)
- Someone leaves or loses a device: revoke the peer (`-Revoke -Name ... -Apply`) **and** deactivate the account in Administration → Users. Either alone is not enough: the VPN controls who can reach the server, the account controls what they can open.

## ONLYOFFICE upgrades

1. Hyper-V: checkpoint (or export) the VM.
2. On the VM: set the new `DS_VERSION` in `/opt/onlyoffice/.env`, then `docker compose pull && docker compose up -d`.
3. Check `/healthcheck`, then open and edit a test document. If anything is wrong, apply the checkpoint.
Documents never live on the VM; an editing session interrupted by the upgrade is saved as a new version when it closes.

## Certificates

Caddy renews the certificate itself about 30 days before expiry, using the DNS API token. If the
padlock warns: check `D:\CompanyWorkspace\Logs\caddy\` for ACME errors, usually an expired or
revoked `CF_API_TOKEN` (update `C:\dmcs\config\caddy.env`, re-run `install-services.ps1`, restart Caddy).

## Secrets rotation

| Secret | Where | Rotate by |
|---|---|---|
| `JWT_ACCESS_SECRET` | `api.env` | Replace and restart the API. Everyone's 15-minute access token expires; sessions continue after a silent refresh |
| `MFA_ENCRYPTION_KEY` | `api.env` | **Do not rotate casually**: every enrolled authenticator becomes unreadable. Only with a planned MFA reset for everyone |
| `ONLYOFFICE_JWT_SECRET` | `api.env` and the VM's `.env` | Change both, restart the API and `docker compose up -d` |
| `BACKUP_REPORT_TOKEN` | `api.env` and `backup-report.token` | Change both, restart the API |
| MySQL passwords | MySQL + `api.env` / `*.my.cnf` | `ALTER USER`, update the file, restart the API |
| restic password | restic + password file | `restic key add`, update the file, `restic key remove <old>` |

## Monthly

- [ ] The restore drill (scheduled every 4 weeks) shows **Succeeded** on Administration → Backups. Read its report in `D:\CompanyWorkspace\Logs\backup\restore-test-*.json`.
- [ ] Windows, MySQL, Node.js LTS and ClamAV updates applied.
- [ ] Review Administration → Users for people who have left (deactivate) and the WireGuard peer list.
- [ ] Spot-check the offsite repository: `restic snapshots` against it shows last night's snapshot.
