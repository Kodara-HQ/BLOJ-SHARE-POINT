# Runbook — Fresh server install

From an empty Windows Server to people signing in. Allow a day, plus time for the DNS and VPN
changes to settle. The design is in [docs/07](../07-server-deployment-plan.md); the scripts are in
[`deploy/`](../../deploy/README.md). Run every PowerShell step in an **elevated** Windows PowerShell 5.1
window (the version Windows Server ships with).

Placeholders used below: server `10.10.0.10`, ONLYOFFICE VM `10.10.0.11`, WireGuard network
`10.66.0.0/24`, site `documents.companydomain.com`. Use your own values everywhere.

## 0. Before you start

- [ ] The pre-production checklist in docs/07 §10 is complete (licence, domain + DNS API token, static IP, SMTP relay, offsite backup target).
- [ ] A password vault entry exists for each secret created below. Never put secrets in email, tickets or this repository.
- [ ] A release archive built with `deploy\windows\build-release.ps1` (tests passed) and its `.sha256`.

## 1. Windows Server baseline

1. Windows Server 2022/2025, fully patched. Static address `10.10.0.10` (or a DHCP reservation).
2. Data volume `D:` (RAID 1/10, NTFS). Backup target reachable (NAS share and/or offsite).
3. Roles: Hyper-V (for the ONLYOFFICE VM). Windows Defender on, real-time protection on.
4. Install:
   - **Node.js 22 LTS** (MSI, "Add to PATH"). Check: `node --version`.
   - **MySQL 8.4 LTS** (MSI, "Server only", Windows service `MySQL84`, data directory `D:\MySQL\data`, binary logs `D:\MySQL\binlog`).
   - **ClamAV** for Windows (clamd + freshclam as services, clamd on `127.0.0.1:3310`).
   - **NSSM**, **Caddy** (built with your DNS provider's plugin), **restic** → `C:\dmcs\tools\`.
   - **WireGuard for Windows** only if the tunnel ends on this server (the edge firewall is preferred).

## 2. MySQL

1. In `my.ini` (`[mysqld]`):
   ```ini
   bind-address = 127.0.0.1
   mysqlx-bind-address = 127.0.0.1
   log-bin = D:/MySQL/binlog/binlog
   binlog_expire_logs_seconds = 1209600   # 14 days, matches the local dump history
   require_secure_transport = ON
   ```
   Restart the `MySQL84` service.
2. Edit a copy of [`deploy/windows/mysql-accounts.sql`](../../deploy/windows/mysql-accounts.sql): a different long random password for each account. Run it as root, then delete the edited copy:
   ```powershell
   & 'C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe' -u root -p < .\mysql-accounts.edited.sql
   ```
3. Create the option files the backup jobs use (`[client]` with `user`, `password`, `host=127.0.0.1`, `ssl-ca=<MySQL data dir>\ca.pem`, `ssl-mode=VERIFY_CA`):
   `C:\dmcs\config\backup.my.cnf` (dmcs_backup) and `C:\dmcs\config\restore.my.cnf` (dmcs_restore).

## 3. Server preparation (service account, folders, services)

```powershell
.\deploy\windows\install-services.ps1 -NssmPath C:\dmcs\tools\nssm.exe -CaddyPath C:\dmcs\tools\caddy.exe -MySqlServiceName MySQL84
```

It creates the `svc-dmcs` account (no interactive or RDP logon), the folder layout, the
permissions and the `DMCS-API` and `DMCS-Caddy` services (Automatic, Delayed Start, restart on
failure). It asks for the service account's password; store it in the vault.

The API gets **Modify** on `D:\CompanyWorkspace` (read, write, delete files) rather than Full
control, so it can never change permissions or take ownership there.

## 4. Configuration

1. `C:\dmcs\config\api.env` from [`apps/api/.env.example`](../../apps/api/.env.example):
   - `NODE_ENV=production`, `HOST=127.0.0.1`, `PORT=4000`, `PUBLIC_BASE_URL=https://documents.companydomain.com`
   - `DATABASE_URL` (dmcs_app), `MIGRATION_DATABASE_URL` (dmcs_migrator), `DB_SSL_CA`
   - `STORAGE_ROOT=D:\CompanyWorkspace`
   - `JWT_ACCESS_SECRET`, `MFA_ENCRYPTION_KEY`: generate as the file says. **Keep a copy of `MFA_ENCRYPTION_KEY` in the vault**: without it, nobody's two-step verification can be read after a restore.
   - SMTP settings, `CLAMAV_ENABLED=true`
   - ONLYOFFICE: `ONLYOFFICE_ENABLED=true`, `ONLYOFFICE_JWT_SECRET`, `ONLYOFFICE_INTERNAL_URL=http://10.10.0.11`, `INTERNAL_HOST=10.10.0.10`, `INTERNAL_PORT=4000`, `API_INTERNAL_URL_FOR_ONLYOFFICE=http://10.10.0.10:4000`
   - `BACKUP_REPORT_TOKEN`: 48 random characters. Put the same value alone in `C:\dmcs\config\backup-report.token`.
2. `C:\dmcs\config\caddy.env`: `CF_API_TOKEN=<DNS API token, zone DNS edit only>`. Re-run step 3 so the service picks it up.
3. `C:\dmcs\caddy\Caddyfile` from [`deploy/caddy/Caddyfile`](../../deploy/caddy/Caddyfile), with your names and addresses. Check it: `C:\dmcs\tools\caddy.exe validate --config C:\dmcs\caddy\Caddyfile --adapter caddyfile`.

## 5. Firewall

```powershell
.\deploy\windows\firewall-rules.ps1 -ClientNetworks 10.10.0.0/24,10.20.0.0/24,10.66.0.0/24 -OnlyofficeVm 10.10.0.11 -AdminNetworks 10.10.0.0/28
```
Add `-WireGuardOnServer` if the tunnel ends on this server.

## 6. ONLYOFFICE VM

1. Hyper-V VM: Ubuntu 24.04, 4 vCPU, 8 GB RAM, 60 GB disk, static `10.10.0.11`, "Always start automatically".
2. Copy `deploy/onlyoffice/` to `/opt/onlyoffice`, create `.env` from `.env.example` (pinned `DS_VERSION`, the same JWT secret as `api.env`).
3. From the VM console (the script resets the firewall):
   ```bash
   sudo APP_SERVER=10.10.0.10 ADMIN_NET=10.10.0.0/28 /opt/onlyoffice/setup-vm.sh
   ```
4. From the Windows server: `Invoke-WebRequest http://10.10.0.11/healthcheck -UseBasicParsing` returns `true`.

## 7. First release and first administrator

```powershell
.\deploy\windows\release.ps1 -Archive D:\Install\dmcs-0.1.0-<commit>.zip
$env:DMCS_ENV_FILE = 'C:\dmcs\config\api.env'
node C:\dmcs\current\apps\api\dist\db\cli.js seed
node C:\dmcs\current\apps\api\dist\db\cli.js create-admin ADM-0001 it.admin@companydomain.com First Last
Start-Service DMCS-Caddy
```
`create-admin` prints a one-time password once. The administrator signs in with the **Employee ID**
(`ADM-0001`), then must choose a new password and set up two-step verification.

The company and department libraries are created when that first Super Administrator exists.

## 8. DNS and VPN

1. Internal DNS: `documents.companydomain.com` → `10.10.0.10`. Public DNS: **no A record**.
2. WireGuard: server/edge configuration from [`deploy/wireguard/server.conf.example`](../../deploy/wireguard/server.conf.example); one peer per person with [`new-peer.ps1`](../../deploy/wireguard/new-peer.ps1) (or the firewall's own screen).
3. **VPN and branch traffic must reach the server with the person's own address (routed, not NATed).** The API limits requests per address (`API_RATE_LIMIT_PER_MINUTE`, 300 by default) and sign-ins to 10 per minute per address. If everyone arrives from one NAT address, those limits are shared and people get "Too many requests". If NAT can't be avoided, raise `API_RATE_LIMIT_PER_MINUTE` accordingly.

## 9. Backups

1. Create the restic repositories once (each with its own password file in `C:\dmcs\config`):
   ```powershell
   $env:RESTIC_PASSWORD_FILE = 'C:\dmcs\config\restic-nas.pass'
   C:\dmcs\tools\restic.exe -r \\nas01\dmcs-backup init
   ```
   Keep every repository password in the vault **and** on paper in the safe: without it the backup cannot be read.
2. `C:\dmcs\config\backup.psd1` from [`deploy/backup/backup.psd1.example`](../../deploy/backup/backup.psd1.example).
3. Backup account (e.g. `svc-dmcs-backup` or a gMSA) with the rights listed in `register-tasks.ps1`, then:
   ```powershell
   .\deploy\backup\register-tasks.ps1 -Credential (Get-Credential .\svc-dmcs-backup)
   ```
4. Run each task once by hand (Task Scheduler → `\DMCS\`) and check **Administration → Backups** shows a green run for each.

## 10. Acceptance (the Phase 10 gate)

Record results in the release log. Every item must pass before go-live.

| Test | How | Pass when |
|---|---|---|
| Health | `Invoke-WebRequest http://127.0.0.1:4000/api/v1/health/ready` | `"status":"ok"` with every check ok |
| Office LAN | From an office PC: open the site, sign in, upload, preview, edit a .docx online, download | All work; padlock shows a valid certificate |
| VPN | From a laptop on a home network with WireGuard on | Same as LAN. With WireGuard **off**: the name does not resolve or nothing answers |
| Branch | From a PC in the branch office | Same as LAN |
| Exposure | From outside the VPN: `Test-NetConnection <public IP> -Port 443`, `3306`, `3389` | All fail. Only UDP 51820 is forwarded |
| Co-editing | Two people edit the same .docx at once | Both see each other's changes; one new version after closing |
| Reboot recovery | Restart the server during working hours (announced) | Services come back in order MySQL → ClamAV → API → Caddy and the VM; site works without manual steps; `/health/ready` ok |
| Concurrency | `node deploy\tools\load-test.mjs --base https://documents.companydomain.com --accounts users.csv --users 30 --duration 300`, run from several PCs (each address has its own rate limit) | `PASS`: no errors, every p95 under 1 s |
| Restore drill | `deploy\backup\restore-test.ps1` | Administration → Backups shows the restore drill **Succeeded** (files restored from the snapshot, all checksums match) |
| Monitoring | Stop the `clamd` service for a minute | Overview shows the malware scanner down; uploads are refused with a clear message; start it again |
