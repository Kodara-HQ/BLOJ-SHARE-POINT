#Requires -Version 5.1
<#
.SYNOPSIS
  Daily MySQL dump (docs/07 §7): mysqldump -> gzip -> <StorageRoot>\Backups\mysql, keep the newest N.

.DESCRIPTION
  - Consistent without locking writers (--single-transaction, InnoDB only).
  - Includes routines, triggers and events; binary columns as hex (MFA secrets are VARBINARY).
  - Records the binary-log position (--source-data=2, as a comment) for point-in-time restore.
  - Refuses an incomplete dump (no "-- Dump completed" trailer).
  - Writes <file>.sha256 next to the dump; verify-backups.ps1 and restore-test.ps1 check it.
  - The credentials come from a MySQL option file (MySqlDefaultsFile), never the command line.
  The dump folder is then picked up by backup-files.ps1 (restic) for the NAS and offsite copies.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File backup-mysql.ps1 -ConfigPath C:\dmcs\config\backup.psd1
#>
[CmdletBinding()]
param([string]$ConfigPath = 'C:\dmcs\config\backup.psd1')

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'DmcsBackup.psm1') -Force

$config = Get-DmcsBackupConfig -Path $ConfigPath

$ok = Invoke-DmcsBackupJob -Config $config -Job 'mysql_dump' -Target 'local' -Body {
    if (-not $config.ContainsKey('MySqlDefaultsFile') -or -not (Test-Path -LiteralPath $config.MySqlDefaultsFile)) {
        throw 'MySqlDefaultsFile (MySQL option file with the backup account) is missing'
    }
    $mysqldump = Get-DmcsMySqlTool -Config $config -Name 'mysqldump'
    $stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
    $sqlFile = Join-Path $config.DumpDir "dmcs-$stamp.sql"
    $gzFile = "$sqlFile.gz"

    try {
        $arguments = @(
            "--defaults-extra-file=$($config.MySqlDefaultsFile)",   # must be the first option
            '--single-transaction',
            '--quick',
            '--routines',
            '--triggers',
            '--events',
            '--hex-blob',
            '--no-tablespaces',
            '--default-character-set=utf8mb4',
            '--set-gtid-purged=OFF',
            "--result-file=$sqlFile"
        )
        if (-not ($config.ContainsKey('SkipBinlogPosition') -and $config.SkipBinlogPosition)) {
            $arguments += '--source-data=2'
        }
        $arguments += $config.DatabaseName
        Invoke-DmcsNative -FilePath $mysqldump -Arguments $arguments | Out-Null

        # A dump cut short (disk full, killed) has no trailer. Never keep it as a "good" backup.
        $tail = Get-Content -LiteralPath $sqlFile -Tail 3 -Encoding UTF8
        if (-not ($tail -match '^-- Dump completed')) { throw 'The dump is incomplete (no "-- Dump completed" trailer)' }

        $in = [IO.File]::OpenRead($sqlFile)
        try {
            $out = [IO.File]::Create($gzFile)
            try {
                $gzip = New-Object IO.Compression.GZipStream($out, [IO.Compression.CompressionLevel]::Optimal)
                try { $in.CopyTo($gzip) } finally { $gzip.Dispose() }
            } finally { $out.Dispose() }
        } finally { $in.Dispose() }
    } finally {
        if (Test-Path -LiteralPath $sqlFile) { Remove-Item -LiteralPath $sqlFile -Force }
    }

    $hash = Get-DmcsSha256 -Path $gzFile
    Set-Content -LiteralPath "$gzFile.sha256" -Value ("{0}  {1}" -f $hash, (Split-Path $gzFile -Leaf)) -Encoding ASCII

    # Keep the newest N dumps locally (restic keeps the long history).
    $all = @(Get-ChildItem -LiteralPath $config.DumpDir -Filter 'dmcs-*.sql.gz' -File | Sort-Object LastWriteTimeUtc -Descending)
    $removed = 0
    foreach ($old in ($all | Select-Object -Skip ([int]$config.DumpRetentionCount))) {
        Remove-Item -LiteralPath $old.FullName -Force
        if (Test-Path -LiteralPath "$($old.FullName).sha256") { Remove-Item -LiteralPath "$($old.FullName).sha256" -Force }
        $removed++
    }

    $size = (Get-Item -LiteralPath $gzFile).Length
    @{
        Status  = 'success'
        Bytes   = $size
        Message = (Split-Path $gzFile -Leaf)
        Details = @{ file = (Split-Path $gzFile -Leaf); sha256 = $hash; keptLocally = [Math]::Min($all.Count, [int]$config.DumpRetentionCount); removed = $removed }
    }
}

if (-not $ok) { exit 1 }
