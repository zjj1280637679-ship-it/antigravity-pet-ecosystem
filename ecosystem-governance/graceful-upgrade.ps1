<#
.SYNOPSIS
  Thin PowerShell wrapper for Antigravity Ecosystem Governance graceful-upgrade.mjs (MM-03 / PYF-09 / SC-07 / M-23).
.DESCRIPTION
  Forwards arguments cleanly to Node.js >= 20 ESM CLI `graceful-upgrade.mjs` in the same directory.
.EXAMPLE
  .\graceful-upgrade.ps1 -DryRun
  .\graceful-upgrade.ps1
#>
[CmdletBinding()]
param(
  [switch]$DryRun,
  [switch]$Json,
  [string]$PluginsDir,
  [string]$Workspace,
  [string]$AppDataDir,
  [string]$BackupDir
)

$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'graceful-upgrade.mjs'
if (-not (Test-Path $scriptPath)) {
  throw "Missing $scriptPath"
}

$nodeArgs = @($scriptPath)
if ($DryRun) { $nodeArgs += '--dry-run' }
if ($Json) { $nodeArgs += '--json' }
if ($PluginsDir) { $nodeArgs += @('--plugins-dir', $PluginsDir) }
if ($Workspace) { $nodeArgs += @('--workspace', $Workspace) }
if ($AppDataDir) { $nodeArgs += @('--appdata-dir', $AppDataDir) }
if ($BackupDir) { $nodeArgs += @('--backup-dir', $BackupDir) }

& node @nodeArgs
exit $LASTEXITCODE
