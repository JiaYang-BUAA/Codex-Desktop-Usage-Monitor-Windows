[CmdletBinding()]
param(
  [ValidateRange(1024, 65535)]
  [int]$Port = 9335,
  [switch]$SelfTest
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'monitor-utils.ps1')

function Get-CodexMonitorLaunchPlan([bool]$DebugReady, [bool]$CodexRunning) {
  if ($DebugReady) { return 'reuse-codex' }
  if ($CodexRunning) { return 'blocked-running-without-cdp' }
  return 'launch-codex'
}

if ($SelfTest) {
  $cases = @(
    @{ DebugReady = $true; CodexRunning = $true; Expected = 'reuse-codex' },
    @{ DebugReady = $true; CodexRunning = $false; Expected = 'reuse-codex' },
    @{ DebugReady = $false; CodexRunning = $true; Expected = 'blocked-running-without-cdp' },
    @{ DebugReady = $false; CodexRunning = $false; Expected = 'launch-codex' }
  )
  foreach ($case in $cases) {
    if ((Get-CodexMonitorLaunchPlan $case.DebugReady $case.CodexRunning) -ne $case.Expected) { throw '监视器启动决策测试失败。' }
  }
  $injectorPath = Join-Path $PSScriptRoot 'injector.mjs'
  $injectorProcess = [pscustomobject]@{ ProcessId = 42; InjectorPath = $injectorPath }
  $legacyState = [pscustomobject]@{ injectorPid = 42; injectorPath = $injectorPath }
  $currentState = [pscustomobject]@{ injectorPid = 42; injectorPath = $injectorPath; runtimeVersion = $CodexUsageVersion }
  if (Test-CodexUsageReusableInjector $legacyState $injectorProcess $injectorPath) { throw '旧版状态不应复用新版监视器进程。' }
  if (-not (Test-CodexUsageReusableInjector $currentState $injectorProcess $injectorPath)) { throw '当前版本状态应允许复用监视器进程。' }
  $testListener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
  try {
    $testListener.Server.ExclusiveAddressUse = $true
    $testListener.Start()
    $occupiedPort = ([Net.IPEndPoint]$testListener.LocalEndpoint).Port
    if (Test-CodexUsageTcpPortAvailable $occupiedPort) { throw '已占用端口不应被识别为可用。' }
    $searchCount = [Math]::Min(32, 65536 - $occupiedPort)
    $availablePort = Resolve-CodexUsageAvailablePort -PreferredPort $occupiedPort -SearchCount $searchCount
    if ($availablePort -le $occupiedPort -or -not (Test-CodexUsageTcpPortAvailable $availablePort)) { throw '端口冲突时应选择后续可用端口。' }
  } finally {
    $testListener.Stop()
  }
  if (-not (Test-CodexUsageTcpPortAvailable $occupiedPort)) { throw '监听器关闭后端口应恢复可用。' }
  $orderedPorts = @(Get-CodexUsageCdpCandidates -PreferredPort 9335 -ProcessPorts @(9338, 9338) -ActiveFilePort 9337 -StatePort 9336)
  if (($orderedPorts -join ',') -ne '9338,9337,9336,9335,9229') { throw 'CDP 端口候选顺序测试失败。' }
  Write-Host 'PASS: Codex monitor launcher decisions.'
  return
}

function Show-CodexMonitorMessage([string]$Message, [string]$Icon = 'Information') {
  try {
    Add-Type -AssemblyName PresentationFramework
    [void][System.Windows.MessageBox]::Show($Message, 'Codex 用量监视器', [System.Windows.MessageBoxButton]::OK, [System.Windows.MessageBoxImage]::$Icon)
  } catch { Write-Error $Message }
}

function Write-CodexMonitorLaunchError([string]$Message) {
  try {
    New-Item -ItemType Directory -Force -Path $CodexUsageStateRoot | Out-Null
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
    [IO.File]::WriteAllText((Join-Path $CodexUsageStateRoot 'launcher-error.log'), $line, $CodexUsageUtf8)
  } catch {}
}

try {
  $desktopProcesses = @(Get-CodexUsageDesktopProcesses)
  $codexRunning = $desktopProcesses.Count -gt 0
  $activePort = if ($codexRunning) { Resolve-CodexUsageCdpPort $Port } else { 0 }
  $debugReady = [bool]$activePort
  if ($codexRunning -and -not $debugReady) {
    # A process launched with CDP can exist well before its renderer is ready.
    # Do not mistake that loading interval for a native launch without CDP.
    $activePort = Wait-CodexUsagePendingCdpPort -ExitGraceMilliseconds 8000
    $debugReady = [bool]$activePort
  }
  if (-not $debugReady) {
    # The main process can exit while CDP discovery is in progress.
    $desktopProcesses = @(Get-CodexUsageDesktopProcesses)
    $codexRunning = $desktopProcesses.Count -gt 0
  }
  $plan = Get-CodexMonitorLaunchPlan $debugReady $codexRunning
  if ($plan -eq 'blocked-running-without-cdp') {
    $message = Get-CodexUsageBlockedLaunchMessage $desktopProcesses
    Write-CodexMonitorLaunchError $message
    Show-CodexMonitorMessage $message 'Warning'
    exit 2
  }
  if ($debugReady) { $Port = $activePort }
  if (-not $debugReady) {
    $Port = Resolve-CodexUsageAvailablePort -PreferredPort $Port
    $launch = Start-CodexUsagePackagedCodex -Port $Port
    if (-not (Wait-CodexUsageCdpPort -Port $Port -ProcessId $launch.ProcessId)) { throw "Codex 调试端口 $Port 未就绪（PID $($launch.ProcessId)）；启动进程已退出或超过 180 秒启动期限，可能存在启动残留。脚本未结束 Codex，请正常退出后重试。" }
  }
  & (Join-Path $PSScriptRoot 'start-monitor.ps1') -Port $Port
  # start-monitor.ps1 throws on failure. LASTEXITCODE may still contain a failed
  # readiness probe while the daemon is legitimately waiting for the renderer.
} catch {
  $message = "启动失败。`n`n$($_.Exception.Message)"
  Write-CodexMonitorLaunchError $message
  Show-CodexMonitorMessage $message 'Error'
  exit 1
}
