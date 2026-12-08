#Requires -Version 5.1
<#
.SYNOPSIS
  Backup integrity check (docs/07 §7).

.DESCRIPTION
  - The newest local database dump still matches the checksum written when it was made,
    and it is less than 26 hours old.
  - Each restic repository passes  restic check --read-data-subset=<ResticCheckSubset>  (daily),
    or a full  restic check --read-data  with -Full (weekly).
  One report per target: "local" for the dumps, then one per repository.

.EXAMPLE
  verify-backups.ps1                 # daily
  verify-backups.ps1 -Full           # weekly
#>
[CmdletBinding()]
param(
    [string]$ConfigPath = 'C:\dmcs\config\backup.psd1',
    [switch]$Full
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'DmcsBackup.psm1') -Force

$config = Get-DmcsBackupConfig -Path $ConfigPath
$allOk = $true

$ok = Invoke-DmcsBackupJob -Config $config -Job 'integrity_check' -Target 'local' -Body {
    $dump = Get-DmcsLatestDump -Config $config
    if ($null -eq $dump) { throw "No database dump found in $($config.DumpDir)" }
    if (-not (Test-DmcsDumpChecksum -Dump $dump)) { throw "$($dump.Name) does not match its .sha256 checksum" }
    $ageHours = ((Get-Date).ToUniversalTime() - $dump.LastWriteTimeUtc).TotalHours
    $status = 'success'
    $message = "$($dump.Name) checksum verified"
    if ($ageHours -gt 26) {
        $status = 'warning'
        $message = "Newest dump is {0:n0} hours old: is the 01:00 task running? ($($dump.Name))" -f $ageHours
    }
    @{ Status = $status; Bytes = $dump.Length; Message = $message; Details = @{ file = $dump.Name; ageHours = [Math]::Round($ageHours, 1) } }
}
if (-not $ok) { $allOk = $false }

foreach ($repo in $config.ResticRepositories) {
    $ok = Invoke-DmcsBackupJob -Config $config -Job 'integrity_check' -Target $repo.Name -Body {
        $restic = Get-DmcsResticExe -Config $config
        Set-DmcsResticEnvironment -Repository $repo
        if ($Full) {
            $arguments = @('check', '--read-data')
            $what = 'full check (all data read)'
        } else {
            $arguments = @('check', "--read-data-subset=$($config.ResticCheckSubset)")
            $what = "check with $($config.ResticCheckSubset) of the data read"
        }
        Invoke-DmcsNative -FilePath $restic -Arguments $arguments | Out-Null

        $snapshots = (Invoke-DmcsNative -FilePath $restic -Arguments @('snapshots', '--json', '--tag', 'dmcs', '--latest', '1')).Output -join "`n" | ConvertFrom-Json
        $latest = @($snapshots) | Sort-Object { [datetime]$_.time } -Descending | Select-Object -First 1
        $status = 'success'
        $message = "Repository OK: $what"
        if ($null -eq $latest) {
            $status = 'warning'
            $message = 'Repository OK but it has no DMCS snapshot yet'
        } elseif (((Get-Date) - [datetime]$latest.time).TotalHours -gt 26) {
            $status = 'warning'
            $message = "Repository OK but the newest snapshot is from $([datetime]$latest.time)"
        }
        $snapshotId = $null
        if ($null -ne $latest) { $snapshotId = [string]$latest.id }
        @{ Status = $status; SnapshotId = $snapshotId; Message = $message; Details = @{ full = [bool]$Full } }
    }
    if (-not $ok) { $allOk = $false }
}

if (-not $allOk) { exit 1 }
