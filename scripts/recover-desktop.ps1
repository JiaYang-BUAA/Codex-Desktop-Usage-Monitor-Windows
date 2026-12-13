[CmdletBinding()]
param([int]$MonitorId, [int]$DesktopId, [long]$HandoffMs, [int]$Port)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'monitor-utils.ps1')

function Write-RecoveryLog([string]$Result) {
  try {
    $stamp = [datetime]::UtcNow.ToString('o')
    Add-Content -LiteralPath (Join-Path $CodexUsageStateRoot 'desktop-recovery.log') -Value "$stamp monitor=$MonitorId desktop=$DesktopId $Result" -Encoding UTF8
  } catch {}
}

function Test-RecoveryOwner {
  $state = Get-CodexUsageState
  return ($state -and $state.injectorPid -eq $MonitorId -and $state.port -eq $Port -and
    $state.desktop.processId -eq $DesktopId -and $state.injectorPath -eq (Join-Path $PSScriptRoot 'injector.mjs') -and
    (Get-Process -Id $MonitorId -ErrorAction SilentlyContinue))
}

function Get-UpdatedDesktopPackage([version]$Previous) {
  $package = Get-AppxPackage -Name OpenAI.Codex -ErrorAction Stop | Select-Object -First 1
  if ($package -and $package.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and
      $package.Status -eq 'Ok' -and [version]$package.Version -gt $Previous) { return $package }
}

function Test-RecoveryIdle {
  & $node --no-warnings (Join-Path $PSScriptRoot 'desktop-recovery.mjs') $HandoffMs
  return ($LASTEXITCODE -eq 0)
}

function Confirm-DesktopReopen {
  # A timed notice only for a second, graceful restart. Cancel never closes the window.
  $choice = (New-Object -ComObject WScript.Shell).Popup(
    'Codex 更新后没有开启监视端口。8 秒后将正常关闭并重新打开空闲的 Codex，以恢复监视栏。如正在工作，请点「取消」。',
    8, 'Codex 用量监视器', 1 + 64 + 256 + 4096)
  return ($choice -in @(-1, 1))
}

function Test-RecoveryWindow($App, $Process, [string]$ExpectedPath) {
  $age = ([datetime]::UtcNow - $App.CreationDate.ToUniversalTime()).TotalSeconds
  if ($age -lt 0 -or $age -gt 60 -or $App.CreationDate.ToUniversalTime() -lt $handoff -or
      $App.ProcessId -ne $Process.Id -or $App.State -ne 'running' -or !$App.HasWindow -or
      $Process.HasExited -or $Process.Path -ne $ExpectedPath -or
      $App.CommandLine.Trim().Trim('"') -ne $ExpectedPath) { return $false }
  $ticks = $Process.StartTime.ToUniversalTime().Ticks
  return (($ticks - ($ticks % 10)) -eq $App.CreationDate.ToUniversalTime().Ticks)
}

function Connect-RecoveredMonitor([int]$SelectedPort) {
  & (Join-Path $PSScriptRoot 'start-monitor.ps1') -Port $SelectedPort | Out-Null
}

function Invoke-DesktopRecovery {
  if ($env:CODEX_USAGE_DESKTOP_PATH -or $env:CODEX_USAGE_APP_USER_MODEL_ID -or
      $MonitorId -le 0 -or $DesktopId -le 0 -or !(Test-RecoveryOwner)) { return 'superseded' }
  $handoff = [DateTimeOffset]::FromUnixTimeMilliseconds($HandoffMs).UtcDateTime
  $previous = [version](Get-CodexUsageState).desktop.version
  if ($handoff -gt [datetime]::UtcNow -or [datetime]::UtcNow -gt $handoff.AddSeconds(90)) { return 'expired' }
  $deadline = $handoff.AddSeconds(150)
  $package = $null
  $candidateId = 0
  $activated = $false
  $reopened = $false
  $packageErrors = 0
  $connectionErrors = 0
  while ([datetime]::UtcNow -lt $deadline) {
    if (!(Test-RecoveryOwner)) { return 'superseded' }
    if (!(Get-Process -Id $DesktopId -ErrorAction SilentlyContinue)) {
      if (!$package) {
        try { $package = Get-UpdatedDesktopPackage $previous } catch {
          if (++$packageErrors -ge 3) { throw }
          Write-RecoveryLog "package-retry attempt=$packageErrors"
        }
      }
      if ($package) {
        $apps = @(Get-CodexUsageDesktopProcesses)
        if ($apps.Count -gt 1) { return 'ambiguous' }
        if (!$apps.Count) {
          # Only compete for the first launch after a confirmed version change.
          # Never reopen a replacement the user has already closed.
          if ($candidateId) { return 'closed' }
          if (!$activated) {
            $selected = Resolve-CodexUsageAvailablePort -PreferredPort $Port
            if (!(Test-RecoveryOwner)) { return 'superseded' }
            if (!@(Get-CodexUsageDesktopProcesses).Count) {
              $activated = $true
              $null = Start-CodexUsagePackagedCodex -Port $selected -Package $package
            }
          }
          # The native updater may have won the race. Inspect the actual
          # replacement instead of assuming the activation carried our flags.
          Start-Sleep -Milliseconds 500
          continue
        }
        $app = $apps[0]
        if ($candidateId -and $app.ProcessId -ne $candidateId) { return 'changed' }
        $candidateId = $app.ProcessId
        $expected = Join-Path $package.InstallLocation 'app\ChatGPT.exe'
        $process = Get-Process -Id $candidateId -ErrorAction SilentlyContinue
        if (!$process -or $process.Path -ne $expected) { return 'changed' }
        $hasPort = $app.CommandLine -match '(?:^|\s)--remote-debugging-port(?:=|\s+)'
        if ($hasPort -or ($app.HasWindow -and ([datetime]::UtcNow - $app.CreationDate.ToUniversalTime()).TotalSeconds -ge 6)) {
          $active = Resolve-CodexUsageCdpPort $Port
          if (!(Test-RecoveryOwner)) { return 'superseded' }
          if ($active) {
            try { Connect-RecoveredMonitor $active } catch {
              if (++$connectionErrors -ge 3) { throw }
              Write-RecoveryLog "connect-retry attempt=$connectionErrors port=$active"
              Start-Sleep -Milliseconds 1000
              continue
            }
            if ($activated) { return 'launched' }
            return 'reconnected'
          }
          if ($hasPort -or $connectionErrors) {
            Start-Sleep -Milliseconds 500
            continue
          }
          if ($reopened -or !(Test-RecoveryWindow $app $process $expected)) { return 'unconfirmed' }
          $node = Resolve-CodexUsageNodePath
          if (!(Test-RecoveryIdle)) { return 'busy-or-unknown' }
          if (!(Confirm-DesktopReopen)) { return 'cancelled' }
          $latest = @(Get-CodexUsageDesktopProcesses)
          if ($latest.Count -ne 1 -or !(Test-RecoveryWindow $latest[0] $process $expected) -or
              (Resolve-CodexUsageCdpPort $Port) -or !(Test-RecoveryOwner)) { return 'changed' }
          if (!(Test-RecoveryIdle)) { return 'busy-or-unknown' }
          $process.Refresh()
          if (!$process.CloseMainWindow() -or !$process.WaitForExit(20000)) { return 'quit-timeout' }
          $reopened = $true
          $activated = $false
          $candidateId = 0
        }
      }
    }
    Start-Sleep -Milliseconds 500
  }
  return 'expired'
}

if ($MyInvocation.InvocationName -ne '.') {
  Write-RecoveryLog 'worker-started'
  try { $result = Invoke-DesktopRecovery } catch { $result = "unavailable ($($_.Exception.GetType().Name))" }
  Write-RecoveryLog $result
}
