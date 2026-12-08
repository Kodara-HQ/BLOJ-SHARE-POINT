#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Adds or revokes one WireGuard peer when the tunnel runs on the DMCS server (docs/07 §4.3).
  (If the edge firewall runs WireGuard, use its own peer screen instead.)

.DESCRIPTION
  Add: generates a key pair and preshared key, picks the next free 10.66.0.x address, appends a
  [Peer] block to the server configuration and writes the person's client file to
  C:\dmcs\config\wireguard\peers\<name>.conf (Administrators only). The private key exists only
  in that file: hand it over by QR code (WireGuard app: "Add tunnel" > "Create from QR code"; show
  the file with any offline QR tool) or an encrypted channel, then delete the file.

  Revoke: removes the person's [Peer] block. Their key stops working when the tunnel reloads.

  -Apply reloads the Windows tunnel service (a few seconds' interruption for everyone).

.EXAMPLE
  .\new-peer.ps1 -Name 'Ama Mensah laptop' -EmployeeId FIN-0042 -ServerPublicKey <key> -Endpoint vpn.companydomain.com:51820 -Apply
  .\new-peer.ps1 -Revoke -Name 'Ama Mensah laptop' -Apply
#>
[CmdletBinding(DefaultParameterSetName = 'Add')]
param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(ParameterSetName = 'Add')][string]$EmployeeId = '',
    [Parameter(ParameterSetName = 'Add', Mandatory)][string]$ServerPublicKey,
    [Parameter(ParameterSetName = 'Add', Mandatory)][string]$Endpoint,
    [Parameter(ParameterSetName = 'Add')][string]$Dns = '10.10.0.10',
    [Parameter(ParameterSetName = 'Add')][string]$AllowedIPs = '10.10.0.10/32',
    [Parameter(ParameterSetName = 'Revoke', Mandatory)][switch]$Revoke,
    [string]$ServerConfig = 'C:\dmcs\config\wireguard\dmcs-wg.conf',
    [string]$PeersDir = 'C:\dmcs\config\wireguard\peers',
    [string]$WireGuardDir = 'C:\Program Files\WireGuard',
    [switch]$Apply
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($Name -notmatch '^[\w .()-]{2,60}$') { throw 'Name: 2-60 letters, digits, spaces, . ( ) - only' }
if (-not (Test-Path -LiteralPath $ServerConfig)) { throw "Server configuration not found: $ServerConfig" }
$wg = Join-Path $WireGuardDir 'wg.exe'
if (-not (Test-Path -LiteralPath $wg)) { throw "wg.exe not found in $WireGuardDir (install WireGuard for Windows)" }

$text = Get-Content -LiteralPath $ServerConfig -Raw
# Split into blocks at each [Interface]/[Peer] header, keeping the header with its block.
$blocks = [regex]::Split($text, '(?m)^(?=\[(?:Interface|Peer)\])')
$marker = "# Peer: $Name"
# Whole-line match, so "Ama laptop" never matches "Ama laptop 2".
$markerPattern = '(?m)^' + [regex]::Escape($marker) + '\s*$'
$fileName = ($Name -replace '[^\w-]+', '-').Trim('-').ToLowerInvariant()

if ($Revoke) {
    $kept = @($blocks | Where-Object { $_ -notmatch $markerPattern })
    if ($kept.Count -eq $blocks.Count) { throw "No peer named '$Name' in $ServerConfig" }
    Set-Content -LiteralPath $ServerConfig -Value ($kept -join '') -Encoding ASCII -NoNewline
    Remove-Item -LiteralPath (Join-Path $PeersDir "$fileName.conf") -ErrorAction SilentlyContinue
    Write-Host "Revoked $Name"
} else {
    if ($text -match $markerPattern) { throw "A peer named '$Name' already exists" }
    $used = @([regex]::Matches($text, '10\.66\.0\.(\d{1,3})') | ForEach-Object { [int]$_.Groups[1].Value })
    $octet = 10..250 | Where-Object { $used -notcontains $_ } | Select-Object -First 1
    if (-not $octet) { throw 'No free address left in 10.66.0.10-250' }
    $address = "10.66.0.$octet"

    $private = (& $wg genkey).Trim()
    $public = ($private | & $wg pubkey).Trim()
    $psk = (& $wg genpsk).Trim()

    $block = @(
        '',
        '[Peer]',
        $marker,
        ('# Employee ID: {0}; added {1}' -f $EmployeeId, (Get-Date).ToString('yyyy-MM-dd')),
        "PublicKey = $public",
        "PresharedKey = $psk",
        "AllowedIPs = $address/32",
        ''
    ) -join "`r`n"
    Add-Content -LiteralPath $ServerConfig -Value $block -Encoding ASCII

    New-Item -ItemType Directory -Path $PeersDir -Force | Out-Null
    & icacls.exe $PeersDir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' /Q | Out-Null
    $client = @(
        '[Interface]',
        "PrivateKey = $private",
        "Address = $address/32",
        "DNS = $Dns",
        '',
        '[Peer]',
        "PublicKey = $ServerPublicKey",
        "PresharedKey = $psk",
        "Endpoint = $Endpoint",
        "AllowedIPs = $AllowedIPs",
        'PersistentKeepalive = 25',
        ''
    ) -join "`r`n"
    $clientFile = Join-Path $PeersDir "$fileName.conf"
    Set-Content -LiteralPath $clientFile -Value $client -Encoding ASCII
    $private = $null
    Write-Host "Added $Name as $address. Client file: $clientFile (hand over securely, then delete it)."
}

if ($Apply) {
    $wireguard = Join-Path $WireGuardDir 'wireguard.exe'
    $tunnel = [IO.Path]::GetFileNameWithoutExtension($ServerConfig)
    & $wireguard /uninstalltunnelservice $tunnel 2>$null
    Start-Sleep -Seconds 2
    & $wireguard /installtunnelservice $ServerConfig
    Write-Host "Tunnel $tunnel reloaded."
} else {
    Write-Host 'Not applied yet: re-run with -Apply, or reload the tunnel in a quiet moment.'
}
