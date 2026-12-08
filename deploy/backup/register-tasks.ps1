#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Registers the backup schedule in Windows Task Scheduler (docs/07 §7).

    DMCS Backup - MySQL dump        daily   01:00
    DMCS Backup - Files (restic)    daily   02:00
    DMCS Backup - Verify            daily   04:00  (5% of repository data read)
    DMCS Backup - Verify (full)     Sundays 05:00  (all repository data read)
    DMCS Backup - Restore drill     every 4 weeks, Sunday 07:00

  Tasks run under a dedicated backup account (not an administrator). Give it:
    - Modify on <StorageRoot>\Backups and <StorageRoot>\Logs\backup, Read on <StorageRoot>\Documents
    - Read on C:\dmcs\config\backup.psd1, *.my.cnf, restic password/env files, backup-report.token
    - "Log on as a batch job"
  Use a group Managed Service Account (-GroupManagedServiceAccount 'CORP\gmsa-dmcsbk$') where there
  is a domain; otherwise a local account whose password is entered once here (-Credential).

.EXAMPLE
  .\register-tasks.ps1 -Credential (Get-Credential .\svc-dmcs-backup)
  .\register-tasks.ps1 -GroupManagedServiceAccount 'CORP\gmsa-dmcsbk$'
#>
[CmdletBinding(DefaultParameterSetName = 'Credential')]
param(
    [Parameter(ParameterSetName = 'Credential', Mandatory)][pscredential]$Credential,
    [Parameter(ParameterSetName = 'Gmsa', Mandatory)][string]$GroupManagedServiceAccount,
    [string]$ScriptDir = 'C:\dmcs\current\deploy\backup',
    [string]$ConfigPath = 'C:\dmcs\config\backup.psd1'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

foreach ($f in @('backup-mysql.ps1', 'backup-files.ps1', 'verify-backups.ps1', 'restore-test.ps1', 'DmcsBackup.psm1')) {
    if (-not (Test-Path -LiteralPath (Join-Path $ScriptDir $f))) { throw "$f not found in $ScriptDir" }
}
if (-not (Test-Path -LiteralPath $ConfigPath)) { throw "Configuration not found: $ConfigPath" }

$folder = '\DMCS\'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Hours 8) -MultipleInstances IgnoreNew -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 15)

function New-DmcsAction([string]$Script, [string]$Extra = '') {
    $arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$(Join-Path $ScriptDir $Script)`" -ConfigPath `"$ConfigPath`" $Extra"
    return New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments.Trim() -WorkingDirectory $ScriptDir
}

$tasks = @(
    @{ Name = 'DMCS Backup - MySQL dump'; Action = (New-DmcsAction 'backup-mysql.ps1'); Trigger = (New-ScheduledTaskTrigger -Daily -At '01:00') }
    @{ Name = 'DMCS Backup - Files (restic)'; Action = (New-DmcsAction 'backup-files.ps1'); Trigger = (New-ScheduledTaskTrigger -Daily -At '02:00') }
    @{ Name = 'DMCS Backup - Verify'; Action = (New-DmcsAction 'verify-backups.ps1'); Trigger = (New-ScheduledTaskTrigger -Daily -At '04:00') }
    @{ Name = 'DMCS Backup - Verify (full)'; Action = (New-DmcsAction 'verify-backups.ps1' '-Full'); Trigger = (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '05:00') }
    @{ Name = 'DMCS Backup - Restore drill'; Action = (New-DmcsAction 'restore-test.ps1'); Trigger = (New-ScheduledTaskTrigger -Weekly -WeeksInterval 4 -DaysOfWeek Sunday -At '07:00') }
)

foreach ($t in $tasks) {
    if (Get-ScheduledTask -TaskPath $folder -TaskName $t.Name -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskPath $folder -TaskName $t.Name -Confirm:$false
    }
    if ($PSCmdlet.ParameterSetName -eq 'Gmsa') {
        $principal = New-ScheduledTaskPrincipal -UserId $GroupManagedServiceAccount -LogonType Password -RunLevel Limited
        Register-ScheduledTask -TaskPath $folder -TaskName $t.Name -Action $t.Action -Trigger $t.Trigger `
            -Settings $settings -Principal $principal | Out-Null
    } else {
        Register-ScheduledTask -TaskPath $folder -TaskName $t.Name -Action $t.Action -Trigger $t.Trigger `
            -Settings $settings -User $Credential.UserName -Password $Credential.GetNetworkCredential().Password `
            -RunLevel Limited | Out-Null
    }
    Write-Host "Registered $folder$($t.Name)"
}
Write-Host 'Run the first backup now with:  Start-ScheduledTask -TaskPath \DMCS\ -TaskName "DMCS Backup - MySQL dump"'
