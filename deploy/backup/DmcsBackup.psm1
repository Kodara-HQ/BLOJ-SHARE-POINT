#Requires -Version 5.1
<#
  Shared helpers for the DMCS backup scripts (docs/07 §7).

  Every job:
    - reads C:\dmcs\config\backup.psd1 (see backup.psd1.example),
    - logs to <StorageRoot>\Logs\backup\<job>-<yyyyMMdd>.log,
    - reports its result to the API (Administration > Backups) and never hides a failure:
      the script exits 1 when the job failed, so Task Scheduler shows it too.
#>

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:RequiredKeys = @('StorageRoot', 'MySqlBin', 'DatabaseName', 'ReportUrl', 'ReportTokenFile')

function Get-DmcsBackupConfig {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Backup configuration not found: $Path (copy deploy\backup\backup.psd1.example)"
    }
    $config = Import-PowerShellDataFile -LiteralPath $Path
    foreach ($key in $script:RequiredKeys) {
        if (-not $config.ContainsKey($key) -or [string]::IsNullOrWhiteSpace([string]$config[$key])) {
            throw "Backup configuration is missing '$key' ($Path)"
        }
    }
    $defaults = @{
        DumpRetentionCount  = 14
        RestoreSampleSize   = 25
        RestoreTestDatabase = 'dmcs_restore_test'
        ResticRepositories  = @()
        ResticPaths         = @()
        ResticKeep          = @('--keep-daily', '14', '--keep-weekly', '8', '--keep-monthly', '12', '--keep-yearly', '3')
        ResticCheckSubset   = '5%'
        HostName            = $env:COMPUTERNAME
    }
    foreach ($key in $defaults.Keys) {
        if (-not $config.ContainsKey($key)) { $config[$key] = $defaults[$key] }
    }
    $config.LogDir = Join-Path $config.StorageRoot 'Logs\backup'
    $config.DumpDir = Join-Path $config.StorageRoot 'Backups\mysql'
    foreach ($dir in @($config.LogDir, $config.DumpDir)) {
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    }
    return $config
}

function Write-DmcsLog {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][hashtable]$Config,
        [Parameter(Mandatory)][string]$Job,
        [Parameter(Mandatory)][string]$Message,
        [ValidateSet('INFO', 'WARN', 'ERROR')][string]$Level = 'INFO'
    )
    $line = '{0} [{1}] {2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $Level, $Message
    $file = Join-Path $Config.LogDir ('{0}-{1}.log' -f $Job, (Get-Date).ToString('yyyyMMdd'))
    Add-Content -LiteralPath $file -Value $line -Encoding UTF8
    Write-Host $line
}

function ConvertTo-IsoUtc {
    param([Parameter(Mandatory)][datetime]$Time)
    return $Time.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
}

function Send-DmcsBackupReport {
    <# Posts one run to the API. A reporting failure is logged but never masks the job's own result. #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][hashtable]$Config,
        [Parameter(Mandatory)][hashtable]$Report
    )
    try {
        $token = (Get-Content -LiteralPath $Config.ReportTokenFile -Raw).Trim()
        $body = $Report | ConvertTo-Json -Depth 8 -Compress
        $bytes = [Text.Encoding]::UTF8.GetBytes($body)
        $response = Invoke-RestMethod -Method Post -Uri $Config.ReportUrl -Body $bytes `
            -ContentType 'application/json; charset=utf-8' `
            -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 30 -UseBasicParsing
        Write-DmcsLog -Config $Config -Job $Report.job -Message ("Reported to the API (run {0})" -f $response.id)
    } catch {
        Write-DmcsLog -Config $Config -Job $Report.job -Level WARN -Message ("Could not report to the API: {0}" -f $_.Exception.Message)
    }
}

function Invoke-DmcsNative {
    <#
      Runs a native tool and throws when it exits non-zero. Returns stdout lines.
      -AllowExitCodes lets a caller treat e.g. restic's 3 (some files unreadable) as a warning.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$FilePath,
        [string[]]$Arguments = @(),
        [int[]]$AllowExitCodes = @(0)
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'   # native stderr must not become a terminating error
    try {
        $output = & $FilePath @Arguments 2>&1
    } finally {
        $ErrorActionPreference = $previous
    }
    $code = $LASTEXITCODE
    $stdout = @($output | Where-Object { $_ -isnot [Management.Automation.ErrorRecord] } | ForEach-Object { [string]$_ })
    $stderr = @($output | Where-Object { $_ -is [Management.Automation.ErrorRecord] } | ForEach-Object { $_.ToString() })
    if ($AllowExitCodes -notcontains $code) {
        $detail = ($stderr + $stdout | Select-Object -Last 8) -join ' | '
        throw ("{0} exited with code {1}: {2}" -f (Split-Path $FilePath -Leaf), $code, $detail)
    }
    return [pscustomobject]@{ ExitCode = $code; Output = $stdout; Errors = $stderr }
}

function Invoke-DmcsBackupJob {
    <#
      Runs one job body and reports it. The body returns a hashtable with any of:
        Status (success|warning|failed), Bytes, SnapshotId, Message, Details
      A thrown error is reported as failed. Returns $true when the job did not fail.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][hashtable]$Config,
        [Parameter(Mandatory)][ValidateSet('mysql_dump', 'files_snapshot', 'integrity_check', 'restore_test')][string]$Job,
        [Parameter(Mandatory)][string]$Target,
        [Parameter(Mandatory)][scriptblock]$Body
    )
    $started = Get-Date
    Write-DmcsLog -Config $Config -Job $Job -Message "Starting $Job ($Target)"
    $result = @{}
    try {
        $returned = & $Body
        if ($returned -is [hashtable]) { $result = $returned }
        if (-not $result.ContainsKey('Status')) { $result.Status = 'success' }
    } catch {
        $result = @{ Status = 'failed'; Message = $_.Exception.Message }
    }
    $finished = Get-Date

    $message = $null
    if ($result.ContainsKey('Message') -and $result.Message) {
        $message = [string]$result.Message
        if ($message.Length -gt 1000) { $message = $message.Substring(0, 1000) }
    }
    $report = @{
        job        = $Job
        target     = $Target
        status     = $result.Status
        startedAt  = ConvertTo-IsoUtc $started
        finishedAt = ConvertTo-IsoUtc $finished
    }
    if ($result.ContainsKey('Bytes') -and $null -ne $result.Bytes) { $report.bytes = [int64]$result.Bytes }
    if ($result.ContainsKey('SnapshotId') -and $result.SnapshotId) { $report.snapshotId = [string]$result.SnapshotId }
    if ($message) { $report.message = $message }
    if ($result.ContainsKey('Details') -and $result.Details) { $report.details = $result.Details }

    $level = 'INFO'
    if ($result.Status -eq 'warning') { $level = 'WARN' }
    if ($result.Status -eq 'failed') { $level = 'ERROR' }
    Write-DmcsLog -Config $Config -Job $Job -Level $level -Message ("Finished {0} ({1}): {2} in {3:n0} s. {4}" -f `
            $Job, $Target, $result.Status, ($finished - $started).TotalSeconds, $message)
    Send-DmcsBackupReport -Config $Config -Report $report
    return ($result.Status -ne 'failed')
}

function Get-DmcsSha256 {
    param([Parameter(Mandatory)][string]$Path)
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Get-DmcsLatestDump {
    <# Newest dmcs-*.sql.gz in the dump folder, or $null. #>
    param([Parameter(Mandatory)][hashtable]$Config)
    return Get-ChildItem -LiteralPath $Config.DumpDir -Filter 'dmcs-*.sql.gz' -File |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
}

function Test-DmcsDumpChecksum {
    <# Compares a dump with the .sha256 written next to it at backup time. #>
    param([Parameter(Mandatory)][IO.FileInfo]$Dump)
    $sidecar = "$($Dump.FullName).sha256"
    if (-not (Test-Path -LiteralPath $sidecar)) { return $false }
    $expected = ((Get-Content -LiteralPath $sidecar -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
    return ($expected -eq (Get-DmcsSha256 -Path $Dump.FullName))
}

function Set-DmcsResticEnvironment {
    <#
      Points restic at one repository. Secrets come from files, never the command line:
      PasswordFile (the repository password) and an optional EnvFile with KEY=VALUE lines
      (e.g. AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY or B2_ACCOUNT_ID / B2_ACCOUNT_KEY).
    #>
    param([Parameter(Mandatory)][hashtable]$Repository)
    $env:RESTIC_REPOSITORY = $Repository.Repository
    $env:RESTIC_PASSWORD_FILE = $Repository.PasswordFile
    if ($Repository.ContainsKey('EnvFile') -and $Repository.EnvFile) {
        foreach ($line in Get-Content -LiteralPath $Repository.EnvFile) {
            if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
                [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2].Trim().Trim('"'), 'Process')
            }
        }
    }
}

function Get-DmcsResticExe {
    param([Parameter(Mandatory)][hashtable]$Config)
    if (-not $Config.ContainsKey('ResticExe') -or -not (Test-Path -LiteralPath $Config.ResticExe)) {
        throw 'restic is not installed or ResticExe is wrong in backup.psd1'
    }
    return $Config.ResticExe
}

function Get-DmcsMySqlTool {
    param([Parameter(Mandatory)][hashtable]$Config, [Parameter(Mandatory)][string]$Name)
    $exe = Join-Path $Config.MySqlBin "$Name.exe"
    if (-not (Test-Path -LiteralPath $exe)) { throw "$Name.exe not found in $($Config.MySqlBin)" }
    return $exe
}

Export-ModuleMember -Function Get-DmcsBackupConfig, Write-DmcsLog, ConvertTo-IsoUtc, Send-DmcsBackupReport, `
    Invoke-DmcsNative, Invoke-DmcsBackupJob, Get-DmcsSha256, Get-DmcsLatestDump, Test-DmcsDumpChecksum, `
    Set-DmcsResticEnvironment, Get-DmcsResticExe, Get-DmcsMySqlTool
