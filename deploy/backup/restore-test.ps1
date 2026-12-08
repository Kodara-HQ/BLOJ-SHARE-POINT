#Requires -Version 5.1
<#
.SYNOPSIS
  Monthly restore drill (docs/07 §7): proves the latest backup can actually be restored.

.DESCRIPTION
  1. Takes the newest database dump and checks it against its .sha256.
  2. Restores it into a scratch database (RestoreTestDatabase, default dmcs_restore_test),
     using the restore account in RestoreDefaultsFile (it may only touch that database).
  3. Checks the restored schema: migrations recorded, users and documents present.
  4. Picks RestoreSampleSize random document versions from the RESTORED database and checks
     each file's SHA-256 against the checksum stored with it:
       - from the latest restic snapshot of the first repository (restored into a temporary
         folder), which is the real test; or
       - with -LiveFiles (or no restic repository configured), from the live storage folder.
  5. Drops the scratch database (unless -KeepDatabase) and writes a JSON report to
     <StorageRoot>\Logs\backup\restore-test-<date>.json, as well as reporting to the API.

.EXAMPLE
  restore-test.ps1
  restore-test.ps1 -LiveFiles -SampleSize 50 -KeepDatabase
#>
[CmdletBinding()]
param(
    [string]$ConfigPath = 'C:\dmcs\config\backup.psd1',
    [int]$SampleSize = 0,
    [switch]$LiveFiles,
    [switch]$KeepDatabase
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'DmcsBackup.psm1') -Force

$config = Get-DmcsBackupConfig -Path $ConfigPath
if ($SampleSize -le 0) { $SampleSize = [int]$config.RestoreSampleSize }
$scratchDb = [string]$config.RestoreTestDatabase
if ($scratchDb -notmatch '^[A-Za-z0-9_]+$' -or $scratchDb -eq $config.DatabaseName) {
    throw "RestoreTestDatabase must be a plain name different from the live database (got '$scratchDb')"
}

function Invoke-RestoreSql {
    param([string]$Sql, [string]$Database = '')
    $mysql = Get-DmcsMySqlTool -Config $config -Name 'mysql'
    $arguments = @("--defaults-extra-file=$($config.RestoreDefaultsFile)", '--batch', '--skip-column-names', '--default-character-set=utf8mb4')
    if ($Database) { $arguments += "--database=$Database" }
    $arguments += @('--execute', $Sql)
    return (Invoke-DmcsNative -FilePath $mysql -Arguments $arguments).Output
}

$reportFile = Join-Path $config.LogDir ('restore-test-{0}.json' -f (Get-Date).ToString('yyyyMMdd-HHmmss'))
$work = Join-Path ([IO.Path]::GetTempPath()) ('dmcs-restore-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null

$ok = Invoke-DmcsBackupJob -Config $config -Job 'restore_test' -Target 'scratch' -Body {
    if (-not $config.ContainsKey('RestoreDefaultsFile') -or -not (Test-Path -LiteralPath $config.RestoreDefaultsFile)) {
        throw 'RestoreDefaultsFile (MySQL option file with the restore-drill account) is missing'
    }
    $findings = New-Object System.Collections.Generic.List[string]

    # 1. The dump
    $dump = Get-DmcsLatestDump -Config $config
    if ($null -eq $dump) { throw "No database dump found in $($config.DumpDir)" }
    if (-not (Test-DmcsDumpChecksum -Dump $dump)) { throw "$($dump.Name) does not match its .sha256 checksum" }

    # 2. Restore into the scratch database
    $sqlFile = Join-Path $work 'restore.sql'
    $in = [IO.File]::OpenRead($dump.FullName)
    try {
        $gzip = New-Object IO.Compression.GZipStream($in, [IO.Compression.CompressionMode]::Decompress)
        try {
            $out = [IO.File]::Create($sqlFile)
            try { $gzip.CopyTo($out) } finally { $out.Dispose() }
        } finally { $gzip.Dispose() }
    } finally { $in.Dispose() }

    Invoke-RestoreSql -Sql "DROP DATABASE IF EXISTS ``$scratchDb``; CREATE DATABASE ``$scratchDb`` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;" | Out-Null
    $restoreStarted = Get-Date
    Invoke-RestoreSql -Database $scratchDb -Sql ("source " + ($sqlFile -replace '\\', '/')) | Out-Null
    $restoreSeconds = [Math]::Round(((Get-Date) - $restoreStarted).TotalSeconds, 1)

    # 3. Schema and data sanity
    $counts = @{}
    foreach ($table in @('knex_migrations', 'users', 'departments', 'folders', 'documents', 'document_versions', 'activity_logs')) {
        $counts[$table] = [int64]((Invoke-RestoreSql -Database $scratchDb -Sql "SELECT COUNT(*) FROM ``$table``") | Select-Object -First 1)
    }
    foreach ($table in @('knex_migrations', 'users', 'departments')) {
        if ($counts[$table] -eq 0) { $findings.Add("Restored table $table is empty") }
    }

    # 4. Random sample of document files, checked against the restored checksums
    $rows = @(Invoke-RestoreSql -Database $scratchDb -Sql "SELECT storage_path, sha256 FROM document_versions ORDER BY RAND() LIMIT $SampleSize")
    $sample = @($rows | Where-Object { $_ } | ForEach-Object {
            $parts = $_ -split "`t"
            [pscustomobject]@{ StoragePath = $parts[0]; Sha256 = $parts[1].ToLowerInvariant() }
        })

    $source = 'live storage'
    $fileRoot = $config.StorageRoot
    $useRestic = (-not $LiveFiles) -and (@($config.ResticRepositories).Count -gt 0)
    if ($useRestic -and $sample.Count -gt 0) {
        $restic = Get-DmcsResticExe -Config $config
        $repo = @($config.ResticRepositories)[0]
        Set-DmcsResticEnvironment -Repository $repo
        $target = Join-Path $work 'files'
        $arguments = @('restore', 'latest', '--tag', 'dmcs', '--host', $config.HostName, '--target', $target)
        foreach ($item in $sample) {
            $arguments += @('--include', (Join-Path $config.StorageRoot ($item.StoragePath -replace '/', '\')))
        }
        Invoke-DmcsNative -FilePath $restic -Arguments $arguments | Out-Null
        # restic restores D:\CompanyWorkspace\... under <target>\D\CompanyWorkspace\...
        $fileRoot = Join-Path $target ($config.StorageRoot -replace '^([A-Za-z]):', '$1')
        $source = "restic snapshot in $($repo.Name)"
    }

    $verified = 0
    foreach ($item in $sample) {
        $relative = $item.StoragePath -replace '/', '\'
        if ($relative -match '(^|\\)\.\.(\\|$)' -or [IO.Path]::IsPathRooted($relative)) {
            $findings.Add("Unsafe storage path in the database: $($item.StoragePath)")
            continue
        }
        $file = Join-Path $fileRoot $relative
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            $findings.Add("Missing: $($item.StoragePath)")
        } elseif ((Get-DmcsSha256 -Path $file) -ne $item.Sha256) {
            $findings.Add("Checksum mismatch: $($item.StoragePath)")
        } else {
            $verified++
        }
    }

    $status = 'success'
    if ($findings.Count -gt 0) { $status = 'failed' }
    elseif ($sample.Count -eq 0) { $status = 'warning'; $findings.Add('No document versions to sample') }
    elseif ($source -eq 'live storage') { $status = 'warning'; $findings.Add('Files were checked on live storage, not restored from a snapshot') }

    $details = @{
        dump           = $dump.Name
        restoreSeconds = $restoreSeconds
        rowCounts      = $counts
        filesChecked   = $sample.Count
        filesVerified  = $verified
        fileSource     = $source
        findings       = @($findings | Select-Object -First 50)
    }
    $details | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $reportFile -Encoding UTF8

    $message = "Restored $($dump.Name) in $restoreSeconds s; $verified of $($sample.Count) files verified ($source)"
    if ($findings.Count -gt 0) { $message = "$message. " + (($findings | Select-Object -First 3) -join '; ') }
    @{ Status = $status; Bytes = $dump.Length; Message = $message; Details = $details }
}

try {
    if (-not $KeepDatabase) {
        try { Invoke-RestoreSql -Sql "DROP DATABASE IF EXISTS ``$scratchDb``" | Out-Null } catch {
            Write-DmcsLog -Config $config -Job 'restore_test' -Level WARN -Message "Could not drop $scratchDb : $($_.Exception.Message)"
        }
    }
} finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

if (-not $ok) { exit 1 }
