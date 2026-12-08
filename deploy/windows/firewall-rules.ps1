#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Windows Firewall rules for the DMCS server (docs/07 §4.4). Safe to re-run: every rule this
  script owns is in the "DMCS" group and is replaced on each run.

  Allowed in:
    TCP 443, 80   from the office LAN, branch LANs and the WireGuard network
    TCP 4000      from the ONLYOFFICE VM only (the API's internal listener on the LAN address)
    UDP 51820     from anywhere, only with -WireGuardOnServer
    TCP 3389      from the IT admin networks only
  Blocked in (explicit, wins over any allow rule):
    TCP 3306, 33060 (MySQL; it also listens on loopback only)

  The inbound default must be "Block" on every profile; the script sets it.

.EXAMPLE
  .\firewall-rules.ps1 -ClientNetworks 10.10.0.0/24,10.20.0.0/24,10.66.0.0/24 -OnlyofficeVm 10.10.0.11 -AdminNetworks 10.10.0.0/28,10.66.0.0/29
#>
[CmdletBinding()]
param(
    [string[]]$ClientNetworks = @('10.10.0.0/24', '10.20.0.0/24', '10.66.0.0/24'),
    [string]$OnlyofficeVm = '10.10.0.11',
    [int]$InternalApiPort = 4000,
    [Parameter(Mandatory)][string[]]$AdminNetworks,
    [switch]$WireGuardOnServer,
    [int]$WireGuardPort = 51820
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$group = 'DMCS'

Get-NetFirewallRule -Group $group -ErrorAction SilentlyContinue | Remove-NetFirewallRule

function Add-Rule {
    param([string]$Name, [string]$Protocol, [string[]]$Ports, [string[]]$From, [ValidateSet('Allow', 'Block')][string]$Action = 'Allow')
    New-NetFirewallRule -Group $group -DisplayName "DMCS - $Name" -Direction Inbound -Action $Action `
        -Protocol $Protocol -LocalPort $Ports -RemoteAddress $From -Profile Any -Enabled True | Out-Null
    Write-Host ("  {0,-5} {1,-34} {2}/{3} from {4}" -f $Action, $Name, $Protocol, ($Ports -join ','), ($From -join ', '))
}

Write-Host 'DMCS firewall rules:'
Add-Rule -Name 'HTTPS' -Protocol TCP -Ports '443' -From $ClientNetworks
Add-Rule -Name 'HTTP (redirect to HTTPS)' -Protocol TCP -Ports '80' -From $ClientNetworks
Add-Rule -Name 'ONLYOFFICE to API (internal)' -Protocol TCP -Ports "$InternalApiPort" -From @($OnlyofficeVm)
Add-Rule -Name 'Remote Desktop (IT only)' -Protocol TCP -Ports '3389' -From $AdminNetworks
if ($WireGuardOnServer) { Add-Rule -Name 'WireGuard' -Protocol UDP -Ports "$WireGuardPort" -From @('Any') }
Add-Rule -Name 'MySQL (never from the network)' -Protocol TCP -Ports @('3306', '33060') -From @('Any') -Action Block

# Windows' own "Remote Desktop" rules allow 3389 from anywhere; ours replaces them.
Get-NetFirewallRule -DisplayGroup 'Remote Desktop' -ErrorAction SilentlyContinue | Disable-NetFirewallRule
Set-NetFirewallProfile -Profile Domain, Private, Public -Enabled True -DefaultInboundAction Block -DefaultOutboundAction Allow

$share = Get-SmbShare -Special $false -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*CompanyWorkspace*' }
if ($share) { Write-Warning "SMB share(s) expose document storage and must be removed: $($share.Name -join ', ')" }

Write-Host ''
Write-Host 'Check from a PC outside the VPN that nothing answers:  Test-NetConnection <public IP> -Port 443 / 3306 / 3389'
