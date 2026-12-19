$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\recover-desktop.ps1')
# This test runs in a separate shell. No real process, window, package or port is touched.
$env:CODEX_USAGE_DESKTOP_PATH = $null
$env:CODEX_USAGE_APP_USER_MODEL_ID = $null
$MonitorId = 41
$DesktopId = 42
$Port = 9335
$HandoffMs = [DateTimeOffset]::UtcNow.AddSeconds(-30).ToUnixTimeMilliseconds()
$LostAtMs = $HandoffMs + 12000
$start = [DateTimeOffset]::FromUnixTimeMilliseconds($HandoffMs).UtcDateTime.AddSeconds(12)
$pkg = [pscustomobject]@{
  PackageFamilyName='OpenAI.Codex_2p2nqsd0c76g0'; InstallLocation='C:\Mock\Updated'; Version='2.0.0.0'; Status='Ok'
}
$exe = Join-Path $pkg.InstallLocation 'app\ChatGPT.exe'
$window = [pscustomobject]@{ProcessId=43; HasWindow=$true; State='running'; CommandLine='"'+$exe+'"'; CreationDate=$start}
$mock = [pscustomobject]@{Id=43; StartTime=$start; HasExited=$false; Path=$exe; MainWindowHandle=[IntPtr]123}
$mock | Add-Member ScriptMethod Refresh {}
$mock | Add-Member ScriptMethod WaitForExit {
  param($timeout)
  $this.HasExited=$script:exits -or ($timeout -le 250 -and $script:manualExit)
  if ($this.HasExited -and $script:busyOnExit) { $script:idle=$false }
  return $this.HasExited
}
# Compile the real native helper. An invalid handle must fail closed without
# sending input. All later tests use a fake quit request.
Initialize-RecoveryQuit
if ([CodexUsageMonitorRecovery.Quit]::Blocker([IntPtr]::Zero,43) -ne 'window') { throw 'Missing window accepted' }
if ((Request-RecoveryQuit $mock ([IntPtr]456)) -ne 'window-changed') { throw 'Window change not detected' }
# Exercise the real dispatcher without showing a window or touching an app.
Add-Type -AssemblyName WindowsBase
$manualExit=$false
$cancelNotice=$false
$busyOnExit=$false
$manualNotices=0
$dismissals=0
function New-RecoveryNotice($Seconds) {
  $script:manualNotices++
  $script:noticeSeconds=$Seconds
  $hint=[pscustomobject]@{ IsVisible=$false; Dispatcher=[Windows.Threading.Dispatcher]::CurrentDispatcher }
  $hint | Add-Member ScriptMethod Show { $this.IsVisible=!$script:cancelNotice }
  $hint | Add-Member ScriptMethod Close { $script:dismissals++ }
  return $hint
}
$quitBlocker=$null
$focusPending=$false
$notices=0
function Request-RecoveryQuit($Process,$Window) {
  if ($Process.Id -ne 43 -or $Window -ne [IntPtr]123) { throw 'Wrong quit target' }
  if ($script:focusPending) { $script:focusPending=$false; return 'not-foreground' }
  if ($script:quitBlocker) { return $script:quitBlocker }
  $script:closed++
}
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
$absentProbes=0
function Get-CodexUsageDesktopProcesses {
  if ($script:absentProbes -gt 0) { $script:absentProbes--; return }
  if ($script:launched) {
    $script:ready = 9337
    $mock.HasExited = $false
    return [pscustomobject]@{ ProcessId=44; CommandLine=$exe+' --remote-debugging-port=9337' }
  }
  if (!$mock.HasExited) { return $script:apps }
}
function Start-Sleep { if (++$script:waits -gt 5) { throw 'Unexpected wait' } }
function Resolve-CodexUsageNodePath { return 'mock' }
function Test-RecoveryIdle { return $script:idle }
function Confirm-DesktopReopen {
  $script:notices++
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
Check-Recovery 'unconfirmed reason=missing-attempt'
$AttemptId='01234567-1234-4abc-8234-0123456789ab'
$switch="--codex-update-attempt=$AttemptId"
foreach ($extra in @('codex://threads/example', '--example', "$switch codex://threads/example",
    "$switch --other", "$switch $switch", '--codex-update-attempt=01234567-1234-4abc-8234-0123456789ac')) {
  $window.CommandLine='"'+$exe+'" '+$extra
  Check-Recovery 'unconfirmed reason=unexpected-arguments'
}
$window.CommandLine='"'+$exe+'" '+$switch
Check-Recovery 'launched' 1 1 9337
$ready=0
$window.CommandLine='"'+$exe+'" "'+$switch+'"'
$consent=$false
Check-Recovery 'cancelled'
$UserUpdate=$true
$notices=0
$window.CreationDate=$mock.StartTime=[DateTimeOffset]::FromUnixTimeMilliseconds([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-500).UtcDateTime
Check-Recovery 'launched' 1 1 9337
if ($notices -or $waits -ne 1 -or $recoveryEvents[-2] -notlike '*immediate=True') { throw 'Manual update delayed before quit or relaunch.' }
$ready=0
$focusPending=$true
Check-Recovery 'launched' 1 1 9337
if ($notices -or $waits -ne 2) { throw 'Initial foreground transition should retry once.' }
$ready=0
$idle=$false
Check-Recovery 'busy-or-unknown'
$idle=$true
$window.CommandLine=$exe+' '+$switch+' --other'
Check-Recovery 'unconfirmed reason=unexpected-arguments'
$window.CreationDate=$mock.StartTime=$start
$window.CommandLine=$exe
Check-Recovery 'cancelled'
if ($notices -ne 1) { throw 'An unmarked desktop must retain the notice.' }
$UserUpdate=$false
$consent=$true
$window.CommandLine=$exe+'x '+$switch
Check-Recovery 'unconfirmed reason=command-path'
$window.CommandLine=$exe
$mock.StartTime=$start.AddSeconds(1)
Check-Recovery 'unconfirmed reason=start-time'
$mock.StartTime=$start
$consent=$false
Check-Recovery 'cancelled'
$consent=$true; $becomesBusy=$true
Check-Recovery 'busy-or-unknown'
$becomesBusy=$false
Check-Recovery 'busy-or-unknown'
$idle=$true
$cancelNotice=$true
foreach ($quitBlocker in @('not-foreground','keyboard-busy','dialog-or-hidden','input-failed')) {
  Check-Recovery 'cancelled'
  if ($recoveryEvents[-2] -ne "quit-skipped reason=$quitBlocker") { throw 'Missing input blocker diagnostic.' }
}
$cancelNotice=$false
$quitBlocker='window-changed'
Check-Recovery 'quit-skipped reason=window-changed'
$quitBlocker='not-foreground'
Check-Recovery 'launched' 0 1 9337
$ready=0
$quitBlocker=$null
$exits=$false
$cancelNotice=$true
Check-Recovery 'cancelled' 1
if ($noticeSeconds -lt 20 -or $noticeSeconds -gt 90) { throw 'Confirmation wait outside safe bounds.' }
if ($recoveryEvents[-2] -notlike 'quit-requested pid=43 *' -or $recoveryEvents[-1] -notlike 'manual-quit-notice *') { throw 'Missing exit notice.' }
$cancelNotice=$false
if ((Wait-RecoveryQuit $mock 10 -Manual) -ne 'quit-timeout') { throw 'A live desktop must time out without a second request.' }
$manualExit=$true
Check-Recovery 'launched' 1 1 9337
$ready=0
$busyOnExit=$true
Check-Recovery 'busy-or-unknown' 1
if ($manualNotices -ne 9 -or $dismissals -ne $manualNotices) { throw 'Manual recovery notice leaked or was repeated.' }
$busyOnExit=$false
$manualExit=$false
$idle=$true
$exits=$true
Check-Recovery 'launched' 1 1 9337
if ($recoveryEvents[-1] -ne 'quit-completed pid=43') { throw 'Missing quit completion log.' }
# The updater handed off 336.332 seconds before the old endpoint vanished.
# No application may be launched or closed on the strength of that record alone.
$HandoffMs = $LostAtMs - 336332
$ready=0
$UserUpdate=$true
$notices=0
$absentProbes=2
$window.CommandLine='"'+$exe+'" '+$switch
Check-Recovery 'launched' 1 1 9337
if ($waits -ne 3 -or $notices -or $recoveryEvents[-2] -notmatch 'waitMs=(\d+)' -or [int]$Matches[1] -lt 20000) {
  throw 'Delayed update failed to wait for its own process or lost its confirmation budget.'
}
$ready=0
$window.CommandLine=$exe
Check-Recovery 'unconfirmed reason=missing-attempt'
$window.CommandLine=$exe+' --codex-update-attempt=01234567-1234-4abc-8234-0123456789ac'
Check-Recovery 'unconfirmed reason=unexpected-arguments'
$ready=9338
Check-Recovery 'unconfirmed reason=unexpected-arguments'
$ready=0
$window.CommandLine=$exe+' '+$switch+' codex://threads/example'
Check-Recovery 'unconfirmed reason=unexpected-arguments'
$window.CommandLine=$exe+' '+$switch
$idle=$false
Check-Recovery 'busy-or-unknown'
$idle=$true
$UserUpdate=$false
$consent=$false
Check-Recovery 'cancelled'
if ($notices -ne 1) { throw 'Only a matching manual update can skip the notice.' }
$AttemptId=''
Check-Recovery 'unconfirmed reason=missing-attempt'
$HandoffMs = $LostAtMs - 900001
Check-Recovery 'expired'
$LostAtMs -= 120000
$HandoffMs = $LostAtMs - 1000
Check-Recovery 'expired'

# Exercise the same-port refresh with isolated state. A stale monitor must
# never overwrite the desktop recorded by its replacement.
$RefreshIdentity=$true
$refreshState=Get-CodexUsageState
$refreshState | Add-Member NoteProperty startupPhase 'ready'
$writes=0
function Get-CodexUsageState { return $refreshState }
function Test-CodexUsageCdpPort($Port) { return $script:portReady }
function Get-CodexUsageUpdateIdentity($Port) { return @{processId=43;version='2.0.0.0'} }
function Write-CodexUsageState($State) { $script:writes++ }
$portReady=$false
if ((Update-ReconnectedDesktop) -ne 'identity-unavailable' -or $writes) { throw 'Unavailable port overwrote state.' }
$portReady=$true
if ((Update-ReconnectedDesktop) -ne 'identity-refreshed pid=43 version=2.0.0.0' -or
    $writes -ne 1 -or $refreshState.desktop.processId -ne 43 -or $refreshState.desktop.version -ne '2.0.0.0') { throw 'Missing desktop refresh.' }
if ((Update-ReconnectedDesktop) -ne 'identity-current' -or $writes -ne 1) { throw 'Duplicate desktop write.' }
$refreshState.injectorPid=999
if ((Update-ReconnectedDesktop) -ne 'superseded' -or $writes -ne 1) { throw 'Stale owner wrote identity.' }
Write-Host 'PASS: desktop update handoff, port reuse, idle checks, cancellation and graceful restart.'
