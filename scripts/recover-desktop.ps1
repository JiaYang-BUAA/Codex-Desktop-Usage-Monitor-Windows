[CmdletBinding()]
param([int]$MonitorId, [int]$DesktopId, [long]$HandoffMs, [long]$LostAtMs, [int]$Port, [string]$AttemptId, [switch]$RefreshIdentity, [switch]$UserUpdate)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'monitor-utils.ps1')

function Write-RecoveryLog([string]$Result) {
  try {
    $stamp = [datetime]::UtcNow.ToString('o')
    Add-Content -LiteralPath (Join-Path $CodexUsageStateRoot 'desktop-recovery.log') -Value "$stamp monitor=$MonitorId desktop=$DesktopId $Result" -Encoding UTF8
  } catch {}
}

function Test-RecoveryOwner($state = (Get-CodexUsageState)) {
  return ($state -and $state.injectorPid -eq $MonitorId -and $state.port -eq $Port -and
    ($RefreshIdentity -or $state.desktop.processId -eq $DesktopId) -and $state.injectorPath -eq (Join-Path $PSScriptRoot 'injector.mjs') -and
    (Get-Process -Id $MonitorId -ErrorAction SilentlyContinue))
}

# A surviving monitor can reconnect without the launcher. Serialize with
# start-monitor.ps1 and update only the desktop for the still-current owner.
function Update-ReconnectedDesktop {
  $mutex = [Threading.Mutex]::new($false, 'Local\CodexUsageMonitor')
  $locked = $false
  try {
    try { $locked = $mutex.WaitOne([TimeSpan]::FromSeconds(45)) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { return 'identity-timeout' }
    $state = Get-CodexUsageState
    if (!(Test-RecoveryOwner $state) -or $state.startupPhase -ne 'ready') { return 'superseded' }
    $desktop = Get-CodexUsageUpdateIdentity $Port
    if (!$desktop -or !(Test-CodexUsageCdpPort $Port)) { return 'identity-unavailable' }
    if ($state.desktop -and $state.desktop.processId -eq $desktop.processId -and
        $state.desktop.version -eq $desktop.version) { return 'identity-current' }
    $state.desktop = $desktop
    Write-CodexUsageState $state
    return "identity-refreshed pid=$($desktop.processId) version=$($desktop.version)"
  } finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
  }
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
    'Codex 更新后没有开启监视端口。请保持 Codex 在前台。点「确定」立即请求正常退出并重开，点「取消」跳过。8 秒后自动继续。如 Codex 弹出退出确认，请自行处理。',
    8, 'Codex 用量监视器', 1 + 64 + 256 + 4096)
  return ($choice -in @(-1, 1))
}

# This window must not take focus from a quit confirmation or accept it.
function New-RecoveryNotice([int]$Seconds) {
  Add-Type -AssemblyName PresentationFramework
  $notice = New-Object System.Windows.Window
  $notice.Title = 'Codex 用量监视器 · 关闭提示可取消重开'
  $notice.WindowStyle = 'ToolWindow'
  $notice.ResizeMode = 'NoResize'
  $notice.ShowInTaskbar = $false
  $notice.ShowActivated = $false
  $notice.Topmost = $true
  $notice.SizeToContent = 'Height'
  $area = [System.Windows.SystemParameters]::WorkArea
  $notice.Width = [Math]::Min(368.0, $area.Width - 24)
  $notice.Left = $area.Right - $notice.Width - 12
  $notice.Top = [Math]::Max($area.Top, $area.Bottom - 184)
  $body = New-Object System.Windows.Controls.TextBlock
  $body.Margin = '16'
  $body.TextWrapping = 'Wrap'
  $body.FontSize = 14
  $body.Text = "Codex 更新后尚未连接监视栏。请在 $Seconds 秒内从 Codex 菜单或托盘选择「退出」，监视器会自动重开 Codex。如有退出确认，请自行处理。`n`n超时后可用桌面 Codex Usage Monitor 启动。"
  $notice.Content = $body
  return $notice
}

function Wait-RecoveryQuit($Process, [int]$TimeoutMs, [switch]$Manual) {
  $timer = [Diagnostics.Stopwatch]::StartNew()
  if (!$Manual -and $Process.WaitForExit(5000)) { return 'exited' }
  if (!(Test-RecoveryOwner)) { return 'superseded' }
  if (!(Test-RecoveryIdle)) { return 'busy-or-unknown' }
  if ($Process.HasExited) { return 'exited' }
  $notice = $null
  try {
    try {
      $seconds = [int][Math]::Floor(($TimeoutMs - $timer.ElapsedMilliseconds) / 1000)
      $notice = New-RecoveryNotice $seconds
      $notice.Show()
      Write-RecoveryLog "manual-quit-notice pid=$($Process.Id) seconds=$seconds"
    } catch {
      Write-RecoveryLog 'manual-quit-notice-unavailable'
      if ($Manual) { return 'quit-skipped' }
      $notice = $null
    }
    $nextCheck = $timer.ElapsedMilliseconds + 5000
    while (($remaining = $TimeoutMs - $timer.ElapsedMilliseconds) -gt 0) {
      if ($notice) {
        $notice.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::Background)
        if (!$notice.IsVisible) { return 'cancelled' }
      }
      if ($Process.WaitForExit([int][Math]::Min(250L, $remaining))) { return 'exited' }
      if ($timer.ElapsedMilliseconds -ge $nextCheck) {
        if (!(Test-RecoveryOwner)) { return 'superseded' }
        if (!(Test-RecoveryIdle)) { return 'busy-or-unknown' }
        $nextCheck = $timer.ElapsedMilliseconds + 5000
      }
    }
    return 'quit-timeout'
  } finally {
    if ($notice) { $notice.Close() }
  }
}

# Closing the last window can leave the Windows tray app running. Use the
# application's Quit accelerator once. Never focus a window or accept a dialog.
function Initialize-RecoveryQuit {
  if ('CodexUsageMonitorRecovery.Quit' -as [type]) { return }
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
namespace CodexUsageMonitorRecovery {
  public static class Quit {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint id);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll")] static extern uint MapVirtualKeyEx(uint vk, uint mapType, IntPtr layout);
    [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr window);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [StructLayout(LayoutKind.Sequential)]
    struct INPUT {
      public uint type;
      public KEYBDINPUT key;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT {
      public ushort vk, scan;
      public uint flags, time;
      public UIntPtr extra;
      public uint pad1, pad2; // INPUT union extends to the size of MOUSEINPUT.
    }
    static INPUT Key(ushort vk, bool up, IntPtr layout) {
      return new INPUT { type=1, key=new KEYBDINPUT { vk=vk, scan=(ushort)MapVirtualKeyEx(vk,0,layout), flags=up ? 2u : 0u } };
    }
    public static string Blocker(IntPtr window, uint pid) {
      uint owner;
      if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out owner) == 0 || owner != pid) return "window";
      var name = new StringBuilder(64);
      GetClassName(window, name, name.Capacity);
      if (name.ToString() != "Chrome_WidgetWin_1" || !IsWindowEnabled(window) || IsIconic(window)
          || GetLastActivePopup(window) != window) return "dialog-or-hidden";
      foreach (int vk in new int[] { 0x10, 0x11, 0x12, 0x51, 0x5b, 0x5c })
        if (GetAsyncKeyState(vk) < 0) return "keyboard-busy";
      return GetForegroundWindow() == window ? null : "not-foreground";
    }
    public static string Request(IntPtr window, uint pid) {
      uint owner;
      var layout = GetKeyboardLayout(GetWindowThreadProcessId(window, out owner));
      var keys = new INPUT[] { Key(0x11,false,layout), Key(0x51,false,layout), Key(0x51,true,layout), Key(0x11,true,layout) };
      int size = Marshal.SizeOf(typeof(INPUT));
      string reason = Blocker(window, pid);
      if (reason != null) return reason;
      return SendInput(4, keys, size) == 4 ? null : "input-failed";
    }
  }
}
'@
}

function Request-RecoveryQuit($Process, [IntPtr]$Window) {
  $Process.Refresh()
  if ($Process.HasExited -or $Process.MainWindowHandle -ne $Window) { return 'window-changed' }
  return [CodexUsageMonitorRecovery.Quit]::Request($Window, $Process.Id)
}

function Get-RecoveryWindowBlocker($App, $Process, [string]$ExpectedPath) {
  if (!$App.CreationDate) { return 'missing-time' }
  $age = ([datetime]::UtcNow - $App.CreationDate.ToUniversalTime()).TotalSeconds
  if ($age -lt 0 -or $age -gt 60 -or $App.CreationDate.ToUniversalTime() -lt $handoff) { return 'age' }
  if ($App.ProcessId -ne $Process.Id -or $Process.HasExited) { return 'process' }
  if ($App.State -ne 'running' -or !$App.HasWindow) { return 'window' }
  if ($Process.Path -ne $ExpectedPath) { return 'path' }
  $ticks = $Process.StartTime.ToUniversalTime().Ticks
  if (($ticks - ($ticks % 10)) -ne $App.CreationDate.ToUniversalTime().Ticks) { return 'start-time' }

  # Windows restarts Codex with its update ID. Accept only the exact handoff
  # from the old desktop, never a deep link, extra switch or another attempt.
  $line = ([string]$App.CommandLine).Trim()
  $exe = [regex]::Escape($ExpectedPath)
  if ($line -notmatch ('^(?:"{0}"|{0})(?:\s+(?<args>.+))?$' -f $exe)) { return 'command-path' }
  $arguments = [string]$Matches['args']
  if (!$arguments -and !$delayed) { return }
  if (!$arguments -or $AttemptId -notmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$') { return 'missing-attempt' }
  $expected = "--codex-update-attempt=$AttemptId"
  if ($arguments -ne $expected -and $arguments -ne ('"' + $expected + '"')) { return 'unexpected-arguments' }
}

function Connect-RecoveredMonitor([int]$SelectedPort) {
  & (Join-Path $PSScriptRoot 'start-monitor.ps1') -Port $SelectedPort | Out-Null
}

function Invoke-DesktopRecovery {
  if ($env:CODEX_USAGE_DESKTOP_PATH -or $env:CODEX_USAGE_APP_USER_MODEL_ID -or
      $MonitorId -le 0 -or $DesktopId -le 0 -or !(Test-RecoveryOwner)) { return 'superseded' }
  $handoff = [DateTimeOffset]::FromUnixTimeMilliseconds($HandoffMs).UtcDateTime
  $lost = [DateTimeOffset]::FromUnixTimeMilliseconds($LostAtMs).UtcDateTime
  $previous = [version](Get-CodexUsageState).desktop.version
  # Preparation can take minutes while the old process is still working.
  # Start the worker's budget at disconnect, retaining the original idle cutoff.
  $now = [datetime]::UtcNow
  if ($handoff -gt $now -or $lost -gt $now -or $now -gt $lost.AddSeconds(90) -or
      $handoff -gt $lost.AddSeconds(2) -or $handoff -lt $lost.AddMinutes(-15)) { return 'expired' }
  $delayed = $handoff -lt $lost.AddSeconds(-60)
  if ($delayed -and !$AttemptId) { return 'unconfirmed reason=missing-attempt' }
  $deadline = $lost.AddSeconds(150)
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
          # An older handoff cannot authorize a speculative launch. Wait for
          # the updater's matching process before allowing a single reopen.
          if (!$activated -and (!$delayed -or $reopened)) {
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
        # Only a user-initiated handoff with a matching launch argument can
        # skip the notice. Get-RecoveryWindowBlocker validates the full line.
        $immediate = $UserUpdate -and $AttemptId -and $app.CommandLine -match '--codex-update-attempt='
        $settled = !$hasPort -and $app.CreationDate -and ([datetime]::UtcNow - $app.CreationDate.ToUniversalTime()).TotalSeconds -ge 6
        if ($hasPort -or ($app.HasWindow -and ($immediate -or $settled))) {
          $active = Resolve-CodexUsageCdpPort $Port
          if (!(Test-RecoveryOwner)) { return 'superseded' }
          # Verify the target before any quit. A delayed update must also
          # prove its identity before connecting to the replacement.
          $needsReopen = !$active -and !$hasPort -and !$connectionErrors
          if (!$reopened -and ($delayed -or $needsReopen)) {
            $blocker = Get-RecoveryWindowBlocker $app $process $expected
            if ($blocker) { return "unconfirmed reason=$blocker" }
          }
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
          if (!$needsReopen) {
            Start-Sleep -Milliseconds 500
            continue
          }
          if ($reopened) { return 'unconfirmed reason=second-reopen' }
          $node = Resolve-CodexUsageNodePath
          if (!(Test-RecoveryIdle)) { return 'busy-or-unknown' }
          Initialize-RecoveryQuit
          $windowHandle = $process.MainWindowHandle
          if (!$immediate -and !(Confirm-DesktopReopen)) { return 'cancelled' }
          $latest = @(Get-CodexUsageDesktopProcesses)
          if ($latest.Count -ne 1) { return 'changed reason=window-count' }
          $blocker = Get-RecoveryWindowBlocker $latest[0] $process $expected
          if ($blocker) { return "changed reason=$blocker" }
          if ((Resolve-CodexUsageCdpPort $Port) -or !(Test-RecoveryOwner)) { return 'changed' }
          if (!(Test-RecoveryIdle)) { return 'busy-or-unknown' }
          # Reserve time to launch the new instance before this handoff expires.
          $waitMs = [int][Math]::Min(90000.0, ($deadline - [datetime]::UtcNow).TotalMilliseconds - 10000)
          if ($waitMs -lt 20000) { return 'expired' }
          $blocked = Request-RecoveryQuit $process $windowHandle
          # Before the first focus transition no keystroke was sent. Retry
          # only this readiness check, never an attempted input or a dialog.
          if ($immediate -and !$settled -and $blocked -eq 'not-foreground') {
            Start-Sleep -Milliseconds 250
            continue
          }
          if ($blocked) {
            if ($blocked -notin @('not-foreground','keyboard-busy','dialog-or-hidden','input-failed')) { return "quit-skipped reason=$blocked" }
            Write-RecoveryLog "quit-skipped reason=$blocked"
          } else {
            Write-RecoveryLog "quit-requested pid=$candidateId waitMs=$waitMs immediate=$immediate"
          }
          $outcome = Wait-RecoveryQuit $process $waitMs -Manual:([bool]$blocked)
          if ($outcome -ne 'exited') { return $outcome }
          if (!(Test-RecoveryOwner)) { return 'superseded' }
          if (!(Test-RecoveryIdle)) { return 'busy-or-unknown' }
          Write-RecoveryLog "quit-completed pid=$candidateId"
          $reopened = $true
          $activated = $false
          $candidateId = 0
          continue
        }
      }
    }
    Start-Sleep -Milliseconds 500
  }
  return 'expired'
}

if ($MyInvocation.InvocationName -ne '.') {
  if ($RefreshIdentity) {
    try { $result = Update-ReconnectedDesktop } catch { $result = "identity-error ($($_.Exception.GetType().Name))" }
    Write-RecoveryLog $result
    return
  }
  Write-RecoveryLog 'worker-started'
  try { $result = Invoke-DesktopRecovery } catch { $result = "unavailable ($($_.Exception.GetType().Name))" }
  Write-RecoveryLog $result
}
