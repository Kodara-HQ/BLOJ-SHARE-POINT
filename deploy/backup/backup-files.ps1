#Requires -Version 5.1
<#
.SYNOPSIS
  Daily restic snapshot of documents, database dumps and configuration to every repository
  in backup.psd1 (NAS and offsite), then applies the retention policy (docs/07 §7).

.DESCRIPTION
  One report per repository, so Administration > Backups shows the NAS and the offsite copy
  separately. restic exit code 3 (snapshot made but some files could not be read) is a warning.
  Repositories must already exist:  restic init  (see docs/runbooks/install.md, step 9).

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File backup-files.ps1 -ConfigPath C:\dmcs\config\backup.psd1
#>
[CmdletBinding()]
param([string]$ConfigPath = 'C:\dmcs\config\backup.psd1')

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'DmcsBackup.psm1') -Force

$config = Get-DmcsBackupConfig -Path $ConfigPath
if (@($config.ResticRepositories).Count -eq 0) { throw 'No ResticRepositories configured in backup.psd1' }
if (@($config.ResticPaths).Count -eq 0) { throw 'No ResticPaths configured in backup.psd1' }

$allOk = $true
foreach ($repo in $config.ResticRepositories) {
    $ok = Invoke-DmcsBackupJob -Config $config -Job 'files_snapshot' -Target $repo.Name -Body {
        $restic = Get-DmcsResticExe -Config $config
        Set-DmcsResticEnvironment -Repository $repo

        $missing = @($config.ResticPaths | Where-Object { -not (Test-Path -LiteralPath $_) })
        if ($missing.Count -gt 0) { throw ("Backup paths not found: {0}" -f ($missing -join ', ')) }

        $arguments = @('backup', '--json', '--tag', 'dmcs', '--host', $config.HostName, '--exclude-caches') + @($config.ResticPaths)
        $run = Invoke-DmcsNative -FilePath $restic -Arguments $arguments -AllowExitCodes @(0, 3)

        $summary = $null
        foreach ($line in $run.Output) {
            if ($line -match '"message_type"\s*:\s*"summary"') { $summary = $line | ConvertFrom-Json }
        }
        if ($null -eq $summary) { throw 'restic did not print a summary' }

        $forget = @('forget', '--tag', 'dmcs', '--host', $config.HostName, '--prune') + @($config.ResticKeep)
        Invoke-DmcsNative -FilePath $restic -Arguments $forget | Out-Null

        $status = 'success'
        $message = "Snapshot $($summary.snapshot_id.Substring(0, 8)): $($summary.files_new) new, $($summary.files_changed) changed files"
        if ($run.ExitCode -eq 3) {
            $status = 'warning'
            $message = "Some files could not be read. $message"
        }
        @{
            Status     = $status
            Bytes      = [int64]$summary.total_bytes_processed
            SnapshotId = [string]$summary.snapshot_id
            Message    = $message
            Details    = @{
                filesNew       = $summary.files_new
                filesChanged   = $summary.files_changed
                filesUnchanged = $summary.files_unmodified
                dataAdded      = $summary.data_added
                unreadable     = @($run.Errors | Select-Object -First 20)
            }
        }
    }
    if (-not $ok) { $allOk = $false }
}

if (-not $allOk) { exit 1 }
