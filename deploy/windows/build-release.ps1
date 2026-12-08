#Requires -Version 5.1
<#
.SYNOPSIS
  Builds a release archive on a workstation or CI machine (docs/07 §9 step 1).

.DESCRIPTION
  npm ci -> build -> tests (unless -SkipTests) -> dmcs-<version>-<commit>.zip with:
    package.json, package-lock.json, packages/shared, apps/api, apps/web (built output only),
    deploy/ (scripts used on the server) and RELEASE.json.
  Dependencies are installed on the server by release.ps1 (npm ci --omit=dev), so native
  modules (argon2) match the server.
  Tests need TEST_DATABASE_URL (a MySQL database whose name ends in _test).

.EXAMPLE
  .\deploy\windows\build-release.ps1 -OutputDir C:\builds
#>
[CmdletBinding()]
param(
    [string]$OutputDir = (Join-Path (Get-Location) 'release-out'),
    [switch]$SkipTests
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path

function Invoke-Step([string]$Title, [scriptblock]$Command) {
    Write-Host "==> $Title" -ForegroundColor Cyan
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$Title failed (exit $LASTEXITCODE)" }
}

Push-Location $root
try {
    $version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
    $commit = (& git rev-parse --short=10 HEAD).Trim()
    $dirty = (& git status --porcelain)
    if ($dirty) { Write-Warning 'The working tree has uncommitted changes; the release records the commit only.' }

    Invoke-Step 'npm ci' { npm ci --no-audit --no-fund }
    Invoke-Step 'Build' { npm run build }
    Invoke-Step 'Lint' { npm run lint }
    if (-not $SkipTests) { Invoke-Step 'Tests' { npm test } } else { Write-Warning 'Tests skipped' }

    $name = "dmcs-$version-$commit"
    $stage = Join-Path ([IO.Path]::GetTempPath()) $name
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
    New-Item -ItemType Directory -Path $stage | Out-Null

    $copy = @(
        'package.json', 'package-lock.json',
        'packages\shared\package.json', 'packages\shared\dist',
        'apps\api\package.json', 'apps\api\dist', 'apps\api\.env.example',
        'apps\web\package.json', 'apps\web\dist',
        'deploy'
    )
    foreach ($item in $copy) {
        $source = Join-Path $root $item
        if (-not (Test-Path -LiteralPath $source)) { throw "Missing build output: $item" }
        $dest = Join-Path $stage $item
        New-Item -ItemType Directory -Path (Split-Path $dest -Parent) -Force | Out-Null
        Copy-Item -LiteralPath $source -Destination $dest -Recurse -Force
    }
    # Source maps stay out of the browser bundle that Caddy serves.
    Get-ChildItem -LiteralPath (Join-Path $stage 'apps\web\dist') -Recurse -Filter '*.map' | Remove-Item -Force

    @{
        version = $version
        commit  = $commit
        builtAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        node    = (& node --version).Trim()
        tested  = (-not $SkipTests)
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $stage 'RELEASE.json') -Encoding UTF8

    New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
    $zip = Join-Path $OutputDir "$name.zip"
    if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal
    $hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath "$zip.sha256" -Value "$hash  $name.zip" -Encoding ASCII
    Remove-Item -LiteralPath $stage -Recurse -Force

    Write-Host "Release archive: $zip"
    Write-Host "SHA-256:         $hash"
} finally {
    Pop-Location
}
