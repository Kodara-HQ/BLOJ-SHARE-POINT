# Runbook — Restore

Four situations, from the smallest to the largest. Work through them calmly and write down what
you did and when: the audit log records what the application did, this runbook covers what you did.

What the backups contain (docs/07 §7):

| Copy | Where | Contains | History |
|---|---|---|---|
| Database dumps | `D:\CompanyWorkspace\Backups\mysql\dmcs-<date>.sql.gz` (+ `.sha256`) | The whole database, consistent, with the binary-log position | Newest 14 |
| restic snapshots | NAS and offsite repositories | Documents, the dumps, `C:\dmcs\config`, the Caddyfile, closed binary logs | 14 daily, 8 weekly, 12 monthly, 3 yearly |
| Hyper-V export | Backup target | The ONLYOFFICE VM | Last 2 (taken before upgrades) |

You need from the vault: the restic repository password(s) and, for a rebuild, the contents of
`C:\dmcs\config` if the restic copy of it is not readable.

Useful restic commands (set the repository first):
```powershell
$env:RESTIC_REPOSITORY = '\\nas01\dmcs-backup'; $env:RESTIC_PASSWORD_FILE = 'C:\dmcs\config\restic-nas.pass'
C:\dmcs\tools\restic.exe snapshots --tag dmcs
C:\dmcs\tools\restic.exe find --tag dmcs '*v0003-*'
```

## 1. One document or one version

Most "restores" are not needed: deleted items stay in the **Recycle Bin** (30 days by default, see
Administration → Settings) and every earlier version is in the document's **Versions** tab, where
it can be restored as a new version. Use backups only when those are gone.

1. Find the file in the database dump or the live database. `storage_path` is relative to `D:\CompanyWorkspace`:
   ```sql
   SELECT d.uuid, v.version_number, v.storage_path, v.sha256
   FROM documents d JOIN document_versions v ON v.document_id = d.id
   WHERE d.name = 'Budget 2027.xlsx';
   ```
2. Restore just that file to a temporary folder, then check it:
   ```powershell
   C:\dmcs\tools\restic.exe restore latest --tag dmcs --target D:\Restore --include 'D:\CompanyWorkspace\Documents\FIN\<doc-uuid>\v0003-<rand>.xlsx'
   (Get-FileHash D:\Restore\D\CompanyWorkspace\Documents\FIN\<doc-uuid>\v0003-<rand>.xlsx -Algorithm SHA256).Hash.ToLower()   # must equal v.sha256
   ```
3. If the database row still exists, copy the file back to its exact `storage_path` (the API
   serves it again at once). If the document itself was purged, upload the restored file again
   into the right folder as a new document and note the original UUID in its description.

## 2. The database only (bad change, corruption)

Stop the API first so nothing writes while you restore:

```powershell
Stop-Service DMCS-Caddy, DMCS-API
$bin = 'C:\Program Files\MySQL\MySQL Server 8.4\bin'
$dump = 'D:\CompanyWorkspace\Backups\mysql\dmcs-20261208-010000.sql.gz'
# 1. Check the dump against its checksum
(Get-FileHash $dump -Algorithm SHA256).Hash.ToLower(); Get-Content "$dump.sha256"
# 2. Keep the damaged database for investigation
New-Item -ItemType Directory D:\Restore -Force | Out-Null
& "$bin\mysqldump.exe" -u root -p --single-transaction --routines --triggers --events --hex-blob dmcs --result-file=D:\Restore\dmcs-damaged.sql
# 3. Decompress the dump (built-in .NET, no extra tools) and restore it
$sql = 'D:\Restore\dmcs-restore.sql'
$in = [IO.File]::OpenRead($dump); $gz = New-Object IO.Compression.GZipStream($in, [IO.Compression.CompressionMode]::Decompress)
$out = [IO.File]::Create($sql); $gz.CopyTo($out); $out.Dispose(); $gz.Dispose(); $in.Dispose()
& "$bin\mysql.exe" -u root -p -e "DROP DATABASE dmcs; CREATE DATABASE dmcs CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
& "$bin\mysql.exe" -u root -p dmcs -e "source D:/Restore/dmcs-restore.sql"
# 4. Grants for the runtime account, then start
$env:DMCS_ENV_FILE = 'C:\dmcs\config\api.env'; node C:\dmcs\current\apps\api\dist\db\cli.js grants dmcs_app localhost
Start-Service DMCS-API, DMCS-Caddy
```

Files uploaded after the dump exist on disk but not in the database. They are harmless (never
served). Step 4 below brings the database forward to just before the problem instead.

## 3. Point in time (undo a mistake made at a known time)

The dump records where the binary log stood when it was taken. Restore the dump (section 2,
steps 1–3, without starting the API), then replay the binary logs from that position up to just
before the mistake:

```powershell
# Position recorded in the dump (near the top of the decompressed file from section 2):
Select-String -Path $sql -Pattern 'CHANGE REPLICATION SOURCE TO' | Select-Object -First 1
#   -- CHANGE REPLICATION SOURCE TO SOURCE_LOG_FILE='binlog.000042', SOURCE_LOG_POS=1337;
# Binary logs: D:\MySQL\binlog (live) or restored from restic if the server was lost.
& "$bin\mysqlbinlog.exe" --start-position=1337 --stop-datetime='2026-12-08 14:29:00' `
    D:\MySQL\binlog\binlog.000042 D:\MySQL\binlog\binlog.000043 > D:\Restore\replay.sql
& "$bin\mysql.exe" -u root -p dmcs -e "source D:/Restore/replay.sql"
```
`--stop-datetime` is in the server's local time. Review `replay.sql` around the stop time first if
you are unsure. Then re-apply grants and start the services (section 2, step 4).

## 4. The whole server (lost, stolen, destroyed)

1. Build the replacement with the [install runbook](install.md) steps 1–6 **but do not create a
   new administrator** and do not run `seed`.
2. Restore the configuration and the newest snapshot of everything:
   ```powershell
   C:\dmcs\tools\restic.exe restore latest --tag dmcs --target D:\Restore
   Copy-Item D:\Restore\C\dmcs\config\* C:\dmcs\config\ -Recurse
   robocopy D:\Restore\D\CompanyWorkspace\Documents D:\CompanyWorkspace\Documents /E /COPY:DAT
   robocopy D:\Restore\D\CompanyWorkspace\Backups D:\CompanyWorkspace\Backups /E /COPY:DAT
   ```
   Re-run `install-services.ps1` afterwards so the folder permissions are reset.
3. Restore the newest dump (section 2) and, if the binary logs were in the snapshot, replay them
   (section 3) to get as close to the loss as possible.
4. Install the same release that was running (`C:\dmcs\releases` is not backed up; use the
   archive from the build share): `release.ps1 -Archive ...`.
5. ONLYOFFICE: import the last Hyper-V export, or build a new VM (install step 6). Documents
   are not stored there, so nothing is lost with it.
6. Run the acceptance tests in install step 10, then tell people the service is back. Changes
   made after the last backup are lost: tell people what time to check their work from.

## 5. After any restore

- [ ] `deploy\backup\verify-backups.ps1` and a fresh `backup-mysql.ps1` run pass.
- [ ] Administration → Overview shows every service operational.
- [ ] Record what happened, when, the data window lost, and the time to restore.
