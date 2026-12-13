[CmdletBinding()]
param(
  [ValidateRange(1024, 65535)]
  [int]$Port = 9335,
  [switch]$LaunchCodex,
  [switch]$Replace,
  [switch]$Foreground
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'monitor-utils.ps1')

$injector = Join-Path $PSScriptRoot 'injector.mjs'
$node = Resolve-CodexUsageNodePath
$env:CODEX_USAGE_POWERSHELL_PATH = Resolve-CodexUsagePowerShellPath
$cliPath = Resolve-CodexUsageCliPath
if ($cliPath) { $env:CODEX_USAGE_CODEX_PATH = Resolve-CodexUsageRunnableCliPath -CliPath $cliPath }
try {
  [void](Import-CodexUsagePersistedProvider)
} catch {
  Write-Warning $_.Exception.Message
}
try {
  [void](Import-CodexUsagePersistedAccount)
} catch {
  Write-Warning $_.Exception.Message
}
$env:CODEX_USAGE_ACCOUNT_COUNTER_PATH = $CodexUsageAccountCounterPath

$mutexName = 'Local\CodexUsageMonitor'
$mutex = [Threading.Mutex]::new($false, $mutexName)
$mutexAcquired = $false
try {
  try { $mutexAcquired = $mutex.WaitOne([TimeSpan]::FromSeconds(45)) }
  catch [Threading.AbandonedMutexException] { $mutexAcquired = $true }
  if (-not $mutexAcquired) { throw '另一个监视器启动操作仍在进行，请稍后再试。' }

function Test-MonitorInjection([int]$CandidatePort, [int]$ExpectedPid, [int]$TimeoutMs = 4000) {
  $probeTimeoutMs = [Math]::Min(120000, [Math]::Max(1000, $TimeoutMs + 2000))
  $argumentLine = "`"$injector`" --verify --port $CandidatePort --expected-pid $ExpectedPid --monitor-only --timeout-ms $TimeoutMs"
  try {
    $result = Invoke-CodexUsageProcessWithTimeout -FilePath $node -ArgumentLine $argumentLine -TimeoutMs $probeTimeoutMs
  } catch {
    Write-Warning "注入验证探针失败，将继续重试：$($_.Exception.Message)"
    return $false
  }
  if ($result.TimedOut) {
    Write-Warning "注入验证进程超过 $probeTimeoutMs 毫秒，已自动终止。"
    return $false
  }
  return $result.ExitCode -eq 0
}

$activePort = Resolve-CodexUsageCdpPort $Port
if (-not $activePort) {
  $activePort = Wait-CodexUsagePendingCdpPort
}
if (-not $activePort) {
  if (-not $LaunchCodex) { throw '没有找到带 CDP 的 Codex。请先使用“Codex Usage Monitor”快捷方式启动 Codex。' }
  $desktops = @(Get-CodexUsageDesktopProcesses)
  if ($desktops.Count -gt 0) {
    throw (Get-CodexUsageBlockedLaunchMessage $desktops)
  }
  $Port = Resolve-CodexUsageAvailablePort -PreferredPort $Port
  $launch = Start-CodexUsagePackagedCodex -Port $Port
  if (-not (Wait-CodexUsageCdpPort -Port $Port -ProcessId $launch.ProcessId)) { throw "Codex 调试端口 $Port 未就绪（PID $($launch.ProcessId)）；启动进程已退出或超过 180 秒启动期限，可能存在启动残留。脚本未结束 Codex，请正常退出后重试。" }
  $activePort = $Port
}
$Port = $activePort

$currentInjectorPath = [IO.Path]::GetFullPath($injector)
$owned = @(Get-CodexUsageInjectorProcesses)
$ownedOnPort = @($owned | Where-Object { $_.Port -eq $Port })
$state = Get-CodexUsageState
$reusable = @($ownedOnPort | Where-Object { Test-CodexUsageReusableInjector $state $_ $currentInjectorPath })
if (-not $Replace) {
  foreach ($candidate in $reusable) {
    $candidateVerified = Test-MonitorInjection $Port $candidate.ProcessId
    $liveCandidate = Get-CodexUsageInjectorById $candidate.ProcessId
    if (-not $liveCandidate -or $liveCandidate.InjectorPath -ne $currentInjectorPath -or $liveCandidate.Port -ne $Port) { continue }
    if ($candidateVerified) {
      $state | Add-Member -NotePropertyName desktop -NotePropertyValue (Get-CodexUsageUpdateIdentity $Port) -Force
      $state | Add-Member -NotePropertyName startupPhase -NotePropertyValue 'ready' -Force
      $state | Add-Member -NotePropertyName startupVerifiedAt -NotePropertyValue (Get-Date).ToString('o') -Force
      Write-CodexUsageState $state
      Complete-CodexUsagePendingUpdate $currentInjectorPath
      Stop-CodexUsagePreviousInjectors $owned $candidate.ProcessId $true
      Remove-CodexUsageExpiredLogs $state
      Write-Host "Codex 用量监视器已在端口 $Port 运行（PID $($candidate.ProcessId)）。"
      return
    }
    Write-Host "监视器后台正在等待 Codex 界面就绪（端口 $Port，PID $($candidate.ProcessId)）；已复用等待中的后台，不重复启动。"
    return
  }
}

if ($Foreground) {
  if ($owned.Count -gt 0) { throw '已有监视器后台正在运行；前台诊断不会结束它。如需更新，请使用不带 -Foreground 的 -Replace。' }
  & $node --optimize-for-size $injector --watch --port $Port --monitor-only
  exit $LASTEXITCODE
}

New-Item -ItemType Directory -Force -Path $CodexUsageStateRoot | Out-Null
$launchId = "$PID-$(Get-Date -Format 'yyyyMMddHHmmssfff')"
$stdoutPath = Join-Path $CodexUsageStateRoot "injector-$launchId.log"
$stderrPath = Join-Path $CodexUsageStateRoot "injector-$launchId-error.log"
$arguments = @('--optimize-for-size', "`"$injector`"", '--watch', '--port', "$Port", '--monitor-only')
$daemon = Start-Process -FilePath $node -ArgumentList $arguments -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath

$verified = $false
$deadline = (Get-Date).AddSeconds(45)
do {
  Start-Sleep -Milliseconds 600
  $daemon.Refresh()
  if ($daemon.HasExited) { break }
  if (Test-MonitorInjection $Port $daemon.Id 5000) { $verified = $true; break }
} while ((Get-Date) -lt $deadline)

$daemon.Refresh()
$startupPhase = Get-CodexUsageStartupPhase (-not $daemon.HasExited) $verified
if ($startupPhase -eq 'failed') {
  throw (Get-CodexUsageStartupFailure $daemon.Id $daemon.ExitCode $stderrPath $stdoutPath)
}

try {
  Write-CodexUsageState ([ordered]@{
    schemaVersion = 2
    runtimeVersion = $CodexUsageVersion
    desktop = Get-CodexUsageUpdateIdentity $Port
    port = $Port
    injectorPid = $daemon.Id
    injectorPath = $currentInjectorPath
    startedAt = (Get-Date).ToString('o')
    stdoutPath = $stdoutPath
    stderrPath = $stderrPath
    startupPhase = $startupPhase
    startupVerifiedAt = if ($verified) { (Get-Date).ToString('o') } else { $null }
    previousInjectors = @($owned | Select-Object ProcessId, InjectorPath, Port)
    providerConfigPath = if ($env:CODEX_USAGE_PROVIDER_CONFIG_PATH) { [IO.Path]::GetFullPath($env:CODEX_USAGE_PROVIDER_CONFIG_PATH) } else { $null }
  })
} catch {
  if (-not $daemon.HasExited) { Stop-Process -Id $daemon.Id -Force -ErrorAction SilentlyContinue }
  throw
}

Stop-CodexUsagePreviousInjectors $owned $daemon.Id $verified
if (-not $verified) {
  Write-Host "监视器后台已启动，正在等待 Codex 界面加载（端口 $Port，PID $($daemon.Id)）。后台会继续重试，原监视器暂时保留。"
  return
}
Complete-CodexUsagePendingUpdate $currentInjectorPath
Remove-CodexUsageExpiredLogs $state
Write-Host "Codex 用量监视器已启动：端口 $Port，PID $($daemon.Id)。"
} finally {
  if ($mutexAcquired) { try { $mutex.ReleaseMutex() } catch {} }
  $mutex.Dispose()
}
