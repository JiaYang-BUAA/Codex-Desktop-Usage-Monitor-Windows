[CmdletBinding()]
param([Parameter(Mandatory = $true)][ValidateRange(1024, 65535)][int]$Port)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'monitor-utils.ps1')
Resolve-CodexUsageDesktopQueueCliPath -Port $Port
