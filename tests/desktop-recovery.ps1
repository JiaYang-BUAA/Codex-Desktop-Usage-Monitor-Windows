$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\recover-desktop.ps1')
# This test runs in a separate shell. No real process, window, package or port is touched.
$env:CODEX_USAGE_DESKTOP_PATH = $null
$env:CODEX_USAGE_APP_USER_MODEL_ID = $null
$MonitorId = 41
$DesktopId = 42
$Port = 9335
$HandoffMs = [DateTimeOffset]::UtcNow.AddSeconds(-30).ToUnixTimeMilliseconds()
$start = [DateTimeOffset]::FromUnixTimeMilliseconds($HandoffMs).UtcDateTime.AddSeconds(12)
$pkg = [pscustomobject]@{
  PackageFamilyName='OpenAI.Codex_2p2nqsd0c76g0'; InstallLocation='C:\Mock\Updated'; Version='2.0.0.0'; Status='Ok'
}
$exe = Join-Path $pkg.InstallLocation 'app\ChatGPT.exe'
$window = [pscustomobject]@{ProcessId=43; HasWindow=$true; State='running'; CommandLine='"'+$exe+'"'; CreationDate=$start}
$mock = [pscustomobject]@{Id=43; StartTime=$start; HasExited=$false; Path=$exe}
$mock | Add-Member ScriptMethod Refresh {}
$mock | Add-Member ScriptMethod CloseMainWindow { $script:closed++; return $true }
$mock | Add-Member ScriptMethod WaitForExit { param($timeout) $this.HasExited=$script:exits; return $this.HasExited }
function Get-Process($Id,$ErrorAction) { if ($Id -in @($MonitorId,43,44)) { return $mock } }
function Get-CodexUsageState {
  return [pscustomobject]@{injectorPid=41; port=9335; desktop=@{processId=42; version='1.0.0.0'}
    injectorPath=(Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\injector.mjs')}
}
$packageFailures = 0
$connectionFailures = 0
$recoveryEvents = [Collections.Generic.List[string]]::new()
function Write-RecoveryLog($Result) { $script:recoveryEvents.Add($Result) }
function Get-AppxPackage($Name,$ErrorAction) {
  if ($script:packageFailures -gt 0) { $script:packageFailures--; throw 'Package registration pending' }
  return $pkg
}
function Get-CodexUsageDesktopProcesses {
  if ($script:launched) {
    $script:ready = 9337
    $mock.HasExited = $false
    return [pscustomobject]@{ ProcessId=44; CommandLine=$exe+' --remote-debugging-port=9337' }
  }
  if (!$mock.HasExited) { return $apps }
}
function Start-Sleep { if (++$script:waits -gt 5) { throw 'Unexpected wait' } }
function Resolve-CodexUsageNodePath { return 'mock' }
function Test-RecoveryIdle { return $script:idle }
function Confirm-DesktopReopen {
  if ($script:becomesBusy) { $script:idle = $false }
  return $script:consent
}
function Resolve-CodexUsageCdpPort { return $script:ready }
function Resolve-CodexUsageAvailablePort { return 9337 }
function Start-CodexUsagePackagedCodex { $script:launched++; return @{ProcessId=44} }
function Connect-RecoveredMonitor($SelectedPort) {
  if ($script:connectionFailures -gt 0) { $script:connectionFailures--; throw 'Port not ready' }
  $script:connected=$SelectedPort
}
function Check-Recovery($Expected, $Closes=0, $Launches=0, $Connection=0) {
  $script:closed=0; $script:launched=0; $script:connected=0; $script:waits=0; $mock.HasExited=$false
  $result=Invoke-DesktopRecovery
  if ($result -ne $Expected -or $closed -ne $Closes -or $launched -ne $Launches -or $connected -ne $Connection) {
    throw "Expected $Expected, got $result, closes=$closed launches=$launched connected=$connected"
  }
}

if (Get-UpdatedDesktopPackage '2.0.0.0') { throw 'Unchanged version must not qualify.' }
$apps=@()
$ready=0; $idle=$true; $becomesBusy=$false; $consent=$true; $exits=$true
Check-Recovery 'launched' 0 1 9337
$ready=0
$apps=@($window,$window)
Check-Recovery 'ambiguous'
$apps=@($window)
$window.CommandLine=$exe+' --remote-debugging-port=9338'
$ready=9338
Check-Recovery 'reconnected' 0 0 9338
$packageFailures=1
$connectionFailures=1
Check-Recovery 'reconnected' 0 0 9338
if (($recoveryEvents -join ',') -ne 'package-retry attempt=1,connect-retry attempt=1 port=9338') { throw 'Transient failures must log and retry without reopening.' }
$connectionFailures=4
try { Check-Recovery 'reconnected' 0 0 9338; throw 'Missing retry limit' } catch {
  if ($_.Exception.Message -ne 'Port not ready' -or $connectionFailures -ne 1 -or $closed -or $launched) { throw }
}
$connectionFailures=0
$ready=0
$window.CommandLine=$exe+' codex://threads/example'
Check-Recovery 'unconfirmed'
$window.CommandLine=$exe
$mock.StartTime=$start.AddSeconds(1)
Check-Recovery 'unconfirmed'
$mock.StartTime=$start
$consent=$false
Check-Recovery 'cancelled'
$consent=$true; $becomesBusy=$true
Check-Recovery 'busy-or-unknown'
$becomesBusy=$false
Check-Recovery 'busy-or-unknown'
$idle=$true; $exits=$false
Check-Recovery 'quit-timeout' 1
$exits=$true
Check-Recovery 'launched' 1 1 9337
$HandoffMs -= 120000
Check-Recovery 'expired'
Write-Host 'PASS: desktop update handoff, port reuse, idle checks, cancellation and graceful restart.'
