#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Installs a release archive on the server, with automatic rollback (docs/07 §9).

.DESCRIPTION
  1. Checks the archive against its .sha256 (if present) and unpacks it to
     C:\dmcs\releases\<version>-<commit>.
  2. npm ci --omit=dev in the new release (production dependencies, native modules built here).
  3. Stops DMCS-API.
  4. Runs the migrations as the migration account, then re-applies the runtime account's table
     grants (db grants dmcs_app localhost: activity_logs stays append-only).
  5. Points the C:\dmcs\current junction at the new release and starts DMCS-API.
  6. Waits for /api/v1/health/ready. If it does not become ready, points the junction back at
     the previous release, starts it, and exits 1. Migrations are forward-only and backward
     compatible (expand/contract), so the previous release runs on the new schema.
  7. Keeps the newest -KeepReleases releases.

  Configuration comes from C:\dmcs\config\api.env (DMCS_ENV_FILE); nothing secret is copied
  into the release folder.

.EXAMPLE
  .\release.ps1 -Archive D:\Install\dmcs-0.2.0-1a2b3c4d5e.zip
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Archive,
    [string]$InstallRoot = 'C:\dmcs',
    [string]$ServiceName = 'DMCS-API',
    [string]$HealthUrl = 'http://127.0.0.1:4000/api/v1/health/ready',
    [int]$HealthTimeoutSeconds = 120,
    [string]$RuntimeDbUser = 'dmcs_app',
    [string]$RuntimeDbHost = 'localhost',
    [int]$KeepReleases = 5
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$current = Join-Path $InstallRoot 'current'
$releases = Join-Path $InstallRoot 'releases'
$envFile = Join-Path $InstallRoot 'config\api.env'
$log = Join-Path $InstallRoot ('releases\release-{0}.log' -f (Get-Date).ToString('yyyyMMdd-HHmmss'))

function Write-Step([string]$Text) {
    $line = '{0} {1}' -f (Get-Date).ToString('HH:mm:ss'), $Text
    Write-Host "==> $line" -ForegroundColor Cyan
    Add-Content -LiteralPath $log -Value $line
}
function Invoke-Checked([string]$Title, [string]$Exe, [string[]]$Arguments, [string]$WorkingDirectory) {
    Write-Step $Title
    Push-Location $WorkingDirectory
    try {
        $previous = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        & $Exe @Arguments 2>&1 | Tee-Object -FilePath $log -Append | Out-Host
        $code = $LASTEXITCODE
        $ErrorActionPreference = $previous
        if ($code -ne 0) { throw "$Title failed (exit $code). See $log" }
    } finally { Pop-Location }
}
function Get-JunctionTarget([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $target = (Get-Item -LiteralPath $Path).Target
    if ($target -is [array]) { $target = $target[0] }
    return $target
}
function Set-Junction([string]$Path, [string]$Target) {
    # rmdir removes only the link, never the release it points to.
    if (Test-Path -LiteralPath $Path) { & cmd.exe /c rmdir "$Path" | Out-Null }
    New-Item -ItemType Junction -Path $Path -Target $Target | Out-Null
}
function Wait-Healthy {
    $deadline = (Get-Date).AddSeconds($HealthTimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $r = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 5
            if ($r.StatusCode -eq 200) { return $true }
        } catch { }
        Start-Sleep -Seconds 3
    }
    return $false
}

if (-not (Test-Path -LiteralPath $envFile)) { throw "Missing $envFile (copy apps\api\.env.example and fill it in)" }
if (-not (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue)) { throw "Service $ServiceName not found: run install-services.ps1 first" }
$node = (Get-Command node.exe).Source
$npm = (Get-Command npm.cmd).Source
New-Item -ItemType Directory -Path $releases -Force | Out-Null

# 1. Verify and unpack ----------------------------------------------------------------------
$Archive = (Resolve-Path -LiteralPath $Archive).Path
if (Test-Path -LiteralPath "$Archive.sha256") {
    $expected = ((Get-Content -LiteralPath "$Archive.sha256" -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
    $actual = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($expected -ne $actual) { throw 'The archive does not match its .sha256 file: do not install it' }
    Write-Step 'Archive checksum verified'
} else {
    Write-Warning 'No .sha256 next to the archive: integrity not verified'
}
$staging = Join-Path $releases ('_incoming-' + [guid]::NewGuid().ToString('N'))
Expand-Archive -LiteralPath $Archive -DestinationPath $staging
$info = Get-Content -LiteralPath (Join-Path $staging 'RELEASE.json') -Raw | ConvertFrom-Json
$name = "$($info.version)-$($info.commit)"
$target = Join-Path $releases $name
if (Test-Path -LiteralPath $target) {
    if ((Get-JunctionTarget $current) -eq $target) { Remove-Item -LiteralPath $staging -Recurse -Force; throw "$name is already the current release" }
    Remove-Item -LiteralPath $target -Recurse -Force
}
Move-Item -LiteralPath $staging -Destination $target
Write-Step "Unpacked $name (built $($info.builtAt), tested: $($info.tested))"

# 2. Production dependencies ----------------------------------------------------------------
Invoke-Checked 'npm ci --omit=dev' $npm @('ci', '--omit=dev', '--no-audit', '--no-fund') $target

# 3-4. Stop, migrate, grants ----------------------------------------------------------------
$previous = Get-JunctionTarget $current
$env:DMCS_ENV_FILE = $envFile
$env:NODE_ENV = 'production'
$cli = Join-Path $target 'apps\api\dist\db\cli.js'

Write-Step "Stopping $ServiceName"
Stop-Service -Name $ServiceName -Force
try {
    Invoke-Checked 'Migrations' $node @($cli, 'latest') (Join-Path $target 'apps\api')
    Invoke-Checked "Grants for $RuntimeDbUser" $node @($cli, 'grants', $RuntimeDbUser, $RuntimeDbHost) (Join-Path $target 'apps\api')
} catch {
    Write-Step "Migration step failed: $($_.Exception.Message). Restarting the previous release."
    if ($previous) { Start-Service -Name $ServiceName }
    throw
}

# 5-6. Switch and check ---------------------------------------------------------------------
Set-Junction -Path $current -Target $target
Write-Step "Starting $ServiceName on $name"
Start-Service -Name $ServiceName
if (Wait-Healthy) {
    Write-Step "$name is healthy"
} else {
    Write-Step "$name did not become ready within $HealthTimeoutSeconds s"
    Stop-Service -Name $ServiceName -Force
    if ($previous) {
        Set-Junction -Path $current -Target $previous
        Start-Service -Name $ServiceName
        if (Wait-Healthy) { Write-Step "Rolled back to $(Split-Path $previous -Leaf)" }
        else { Write-Step 'Rollback did not become ready either: check the API log and MySQL' }
    }
    throw "Release $name failed its health check. See $log and <StorageRoot>\Logs\api\service.log"
}

# 7. Housekeeping ---------------------------------------------------------------------------
$keep = @($target, $previous) | Where-Object { $_ }
Get-ChildItem -LiteralPath $releases -Directory | Where-Object { $_.Name -notlike '_incoming-*' } |
    Sort-Object CreationTime -Descending | Select-Object -Skip $KeepReleases |
    Where-Object { $keep -notcontains $_.FullName } |
    ForEach-Object { Write-Step "Removing old release $($_.Name)"; Remove-Item -LiteralPath $_.FullName -Recurse -Force }

Write-Step "Release $name installed. Reload Caddy if the Caddyfile changed:  Restart-Service DMCS-Caddy"
