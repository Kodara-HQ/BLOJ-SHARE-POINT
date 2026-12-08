#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
  One-time server preparation for DMCS (docs/07 §1-3, §8). Safe to re-run.

.DESCRIPTION
  1. Creates the low-privilege service account (default .\svc-dmcs): no interactive or RDP
     logon, "Log on as a service" only.
  2. Creates the folder layout and locks it down:
       C:\dmcs\{releases,config,caddy,tools}   D:\CompanyWorkspace\{Documents,Temporary,Backups,Logs}
     D:\CompanyWorkspace: SYSTEM + Administrators full control, svc-dmcs Modify, nothing inherited,
     no "Users". C:\dmcs\config: SYSTEM + Administrators full control, svc-dmcs Read.
  3. Installs two Windows services with NSSM, both Automatic (Delayed Start), restart on failure:
       DMCS-API    node C:\dmcs\current\apps\api\dist\server.js  as svc-dmcs,
                   DMCS_ENV_FILE=C:\dmcs\config\api.env, depends on MySQL (and ClamAV)
       DMCS-Caddy  caddy run --config C:\dmcs\caddy\Caddyfile     as NT AUTHORITY\LocalService,
                   depends on DMCS-API
  It does not start the services: run release.ps1 for the first release, then start Caddy.

.EXAMPLE
  .\install-services.ps1 -NssmPath C:\dmcs\tools\nssm.exe -CaddyPath C:\dmcs\tools\caddy.exe -MySqlServiceName MySQL84
#>
[CmdletBinding()]
param(
    [string]$InstallRoot = 'C:\dmcs',
    [string]$StorageRoot = 'D:\CompanyWorkspace',
    [Parameter(Mandatory)][string]$NssmPath,
    [Parameter(Mandatory)][string]$CaddyPath,
    [string]$NodePath = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),
    [string]$ServiceAccount = 'svc-dmcs',
    [securestring]$ServiceAccountPassword,
    [string]$MySqlServiceName = 'MySQL84',
    [string]$ClamAvServiceName = 'clamd',
    [string[]]$DepartmentCodes = @('HR', 'FIN', 'ADM', 'IT', 'OPS', 'PRC', 'MGT')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }

foreach ($tool in @(@{ Name = 'NSSM'; Path = $NssmPath }, @{ Name = 'Caddy'; Path = $CaddyPath }, @{ Name = 'Node.js'; Path = $NodePath })) {
    if (-not $tool.Path -or -not (Test-Path -LiteralPath $tool.Path)) { throw "$($tool.Name) not found ($($tool.Path))" }
}
$nodeVersion = (& $NodePath --version).TrimStart('v')
if ([version]$nodeVersion -lt [version]'22.0.0') { throw "Node.js 22 LTS or newer is required (found $nodeVersion)" }
if (-not (Get-Service -Name $MySqlServiceName -ErrorAction SilentlyContinue)) { throw "MySQL service '$MySqlServiceName' not found" }

# --- 1. Service account ------------------------------------------------------------------
Write-Step "Service account .\$ServiceAccount"
$existing = Get-LocalUser -Name $ServiceAccount -ErrorAction SilentlyContinue
if (-not $existing) {
    if (-not $ServiceAccountPassword) {
        $ServiceAccountPassword = Read-Host -AsSecureString "Password for the new local account $ServiceAccount (long, random; store it in the password vault)"
    }
    New-LocalUser -Name $ServiceAccount -Password $ServiceAccountPassword -PasswordNeverExpires -UserMayNotChangePassword `
        -AccountNeverExpires -Description 'DMCS API service account (no interactive logon)' | Out-Null
} elseif (-not $ServiceAccountPassword) {
    $ServiceAccountPassword = Read-Host -AsSecureString "Password of the existing account $ServiceAccount"
}
foreach ($group in @('Users', 'Remote Desktop Users')) {
    try { Remove-LocalGroupMember -Group $group -Member $ServiceAccount -ErrorAction Stop } catch { }
}

function Grant-UserRight {
    <# Adds an account to a local security policy right (secedit), keeping existing holders. #>
    param([string]$Right, [string]$Account)
    $sid = (New-Object Security.Principal.NTAccount($Account)).Translate([Security.Principal.SecurityIdentifier]).Value
    $tmp = Join-Path $env:TEMP ('dmcs-secpol-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    try {
        secedit.exe /export /cfg "$tmp\current.inf" /areas USER_RIGHTS | Out-Null
        $line = Select-String -LiteralPath "$tmp\current.inf" -Pattern "^$Right\s*=" | Select-Object -First 1
        $holders = @()
        if ($line) { $holders = ($line.Line -split '=', 2)[1].Trim() -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ } }
        if ($holders -contains "*$sid") { return }
        $holders += "*$sid"
        @('[Unicode]', 'Unicode=yes', '[Version]', 'signature="$CHICAGO$"', 'Revision=1', '[Privilege Rights]', "$Right = $($holders -join ',')") |
            Set-Content -LiteralPath "$tmp\new.inf" -Encoding Unicode
        secedit.exe /configure /db "$tmp\secedit.sdb" /cfg "$tmp\new.inf" /areas USER_RIGHTS | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "secedit failed to grant $Right" }
    } finally {
        Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}
Grant-UserRight -Right 'SeServiceLogonRight' -Account $ServiceAccount
Grant-UserRight -Right 'SeDenyInteractiveLogonRight' -Account $ServiceAccount
Grant-UserRight -Right 'SeDenyRemoteInteractiveLogonRight' -Account $ServiceAccount

# --- 2. Folders and permissions ----------------------------------------------------------
Write-Step 'Folders and permissions'
$dirs = @(
    "$InstallRoot\releases", "$InstallRoot\config", "$InstallRoot\caddy\data", "$InstallRoot\caddy\config", "$InstallRoot\tools",
    "$StorageRoot\Documents\COMPANY", "$StorageRoot\Documents\PERSONAL",
    "$StorageRoot\Temporary\uploads", "$StorageRoot\Temporary\quarantine", "$StorageRoot\Temporary\onlyoffice",
    "$StorageRoot\Backups\mysql", "$StorageRoot\Logs\api", "$StorageRoot\Logs\caddy", "$StorageRoot\Logs\backup"
) + ($DepartmentCodes | ForEach-Object { "$StorageRoot\Documents\$_" })
foreach ($d in $dirs) { if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null } }

function Set-StrictAcl {
    param([string]$Path, [string[]]$Grants)
    & icacls.exe $Path /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' @Grants /T /C /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls failed on $Path" }
}
# Documents: the API may read and write files but not change permissions or take ownership.
Set-StrictAcl -Path $StorageRoot -Grants @("${ServiceAccount}:(OI)(CI)M")
# Caddy writes its access log here.
& icacls.exe "$StorageRoot\Logs\caddy" /grant 'NT AUTHORITY\LocalService:(OI)(CI)M' /Q | Out-Null
# Secrets: read-only for the API, nothing for anyone else.
Set-StrictAcl -Path "$InstallRoot\config" -Grants @("${ServiceAccount}:(OI)(CI)RX")
# Releases: read and execute only. The API never writes to its own code.
Set-StrictAcl -Path "$InstallRoot\releases" -Grants @("${ServiceAccount}:(OI)(CI)RX", 'NT AUTHORITY\LocalService:(OI)(CI)RX')
# Caddy: certificates and its own state.
Set-StrictAcl -Path "$InstallRoot\caddy" -Grants @('NT AUTHORITY\LocalService:(OI)(CI)M')

$share = Get-SmbShare -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($StorageRoot, [StringComparison]::OrdinalIgnoreCase) }
if ($share) { Write-Warning "These SMB shares expose document storage and must be removed: $($share.Name -join ', ')" }

# --- 3. Services ------------------------------------------------------------------------
function Invoke-Nssm { param([Parameter(ValueFromRemainingArguments)][string[]]$NssmArgs)
    & $NssmPath @NssmArgs | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "nssm $($NssmArgs -join ' ') failed" }
}
function Install-DmcsService {
    param([string]$Name, [string]$Program, [string]$Arguments, [string]$Directory, [string]$LogName, [string]$Description)
    if (Get-Service -Name $Name -ErrorAction SilentlyContinue) {
        Write-Host "    $Name exists: updating its settings"
        Invoke-Nssm set $Name Application $Program
    } else {
        Invoke-Nssm install $Name $Program
    }
    Invoke-Nssm set $Name AppParameters $Arguments
    Invoke-Nssm set $Name AppDirectory $Directory
    Invoke-Nssm set $Name Description $Description
    Invoke-Nssm set $Name Start SERVICE_DELAYED_AUTO_START
    Invoke-Nssm set $Name AppExit Default Restart
    Invoke-Nssm set $Name AppRestartDelay 5000
    Invoke-Nssm set $Name AppStopMethodConsole 15000
    Invoke-Nssm set $Name AppStdout "$StorageRoot\Logs\$LogName\service.log"
    Invoke-Nssm set $Name AppStderr "$StorageRoot\Logs\$LogName\service.log"
    Invoke-Nssm set $Name AppRotateFiles 1
    Invoke-Nssm set $Name AppRotateOnline 1
    Invoke-Nssm set $Name AppRotateBytes 52428800
}

Write-Step 'Service DMCS-API'
$apiDir = "$InstallRoot\current\apps\api"
Install-DmcsService -Name 'DMCS-API' -Program $NodePath -Arguments "`"$apiDir\dist\server.js`"" -Directory $apiDir `
    -LogName 'api' -Description 'DMCS document management API (Node.js)'
Invoke-Nssm set DMCS-API AppEnvironmentExtra "DMCS_ENV_FILE=$InstallRoot\config\api.env" 'NODE_ENV=production'
$plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($ServiceAccountPassword))
try { Invoke-Nssm set DMCS-API ObjectName ".\$ServiceAccount" $plain } finally { $plain = $null }
$dependencies = @($MySqlServiceName)
if (Get-Service -Name $ClamAvServiceName -ErrorAction SilentlyContinue) { $dependencies += $ClamAvServiceName }
else { Write-Warning "ClamAV service '$ClamAvServiceName' not found: uploads will be refused until clamd runs" }
Invoke-Nssm set DMCS-API DependOnService @dependencies

Write-Step 'Service DMCS-Caddy'
Install-DmcsService -Name 'DMCS-Caddy' -Program $CaddyPath -Arguments "run --config `"$InstallRoot\caddy\Caddyfile`" --adapter caddyfile" `
    -Directory "$InstallRoot\caddy" -LogName 'caddy' -Description 'DMCS HTTPS front end (Caddy)'
Invoke-Nssm set DMCS-Caddy ObjectName 'NT AUTHORITY\LocalService'
Invoke-Nssm set DMCS-Caddy DependOnService DMCS-API
$caddyEnv = @("XDG_DATA_HOME=$InstallRoot\caddy\data", "XDG_CONFIG_HOME=$InstallRoot\caddy\config")
$tokenFile = "$InstallRoot\config\caddy.env"
if (Test-Path -LiteralPath $tokenFile) {
    # DNS provider token for the DNS-01 challenge, e.g. CF_API_TOKEN=...
    $caddyEnv += @(Get-Content -LiteralPath $tokenFile | Where-Object { $_ -match '^[A-Za-z_][A-Za-z0-9_]*=' })
} else {
    Write-Warning "$tokenFile not found: create it with CF_API_TOKEN=... and re-run, or Caddy cannot get a certificate"
}
Invoke-Nssm set DMCS-Caddy AppEnvironmentExtra @caddyEnv

foreach ($svc in @($MySqlServiceName) + @($dependencies | Select-Object -Skip 1)) {
    & sc.exe config $svc start= delayed-auto | Out-Null
}

Write-Step 'Done'
Write-Host @"
Next:
  1. Put api.env in $InstallRoot\config (from apps\api\.env.example; NODE_ENV=production, DB_SSL_CA, secrets).
  2. Put the Caddyfile in $InstallRoot\caddy (deploy\caddy\Caddyfile, with your domain).
  3. Run deploy\windows\firewall-rules.ps1.
  4. Install the first release:  deploy\windows\release.ps1 -Archive <dmcs-x.y.z.zip>
  5. Start-Service DMCS-Caddy, then follow docs\runbooks\install.md from step 8.
"@
