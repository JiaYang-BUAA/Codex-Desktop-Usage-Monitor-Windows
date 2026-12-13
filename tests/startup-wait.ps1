$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/monitor-utils.ps1')

function Assert-Startup($Condition, [string]$Message) {
  if (-not $Condition) { throw $Message }
}

$now = [DateTime]::UtcNow
$desktop = [pscustomobject]@{ ProcessId = 123; CommandLine = 'ChatGPT.exe'; CreationDate = $now.AddMinutes(-5); HasWindow = $false; SuspendedThread = $true; State = '' }
Assert-Startup ((Get-CodexUsageDesktopProcessState $desktop $now) -eq 'suspected-residual') 'Old windowless suspended process must have a specific diagnostic.'
$desktop.HasWindow = $true
Assert-Startup ((Get-CodexUsageDesktopProcessState $desktop $now) -eq 'running') 'A visible instance must not be classified as a residual.'
$desktop.HasWindow = $false
$desktop.CreationDate = $now.AddSeconds(-10)
Assert-Startup ((Get-CodexUsageDesktopProcessState $desktop $now) -eq 'starting') 'Fresh suspended processes can be legitimate startup.'
$desktop.CreationDate = $now.AddMinutes(-5)
$desktop.SuspendedThread = $false
Assert-Startup ((Get-CodexUsageDesktopProcessState $desktop $now) -eq 'background') 'Windowless alone is not evidence of a residual.'
$desktop.CreationDate = $null
Assert-Startup ((Get-CodexUsageDesktopProcessState $desktop $now) -eq 'unknown') 'Missing metadata must remain conservative.'
$desktop.CommandLine = 'ChatGPT.exe --type=crashpad-handler'
Assert-Startup ((Get-CodexUsageDesktopProcessState $desktop $now) -eq 'helper') 'Crash handlers must not block startup as desktop instances.'
$desktop.State = 'suspected-residual'
Assert-Startup ((Get-CodexUsageBlockedLaunchMessage @($desktop)) -match 'PID 123' -and (Get-CodexUsageBlockedLaunchMessage @($desktop)) -match '未自动结束') 'Residual diagnostic must identify PID and preserve user control.'

# Exercise discovery through mocked OS boundaries; never stop a desktop process.
function Get-CimInstance { @(
  [pscustomobject]@{ ProcessId = 123; CommandLine = 'ChatGPT.exe'; CreationDate = $now.AddMinutes(-5) },
  [pscustomobject]@{ ProcessId = 124; CommandLine = 'ChatGPT.exe --type=crashpad-handler'; CreationDate = $now }
) }
function Get-Process { [pscustomobject]@{ StartTime = $now.AddMinutes(-5); MainWindowHandle = 0; Threads = @([pscustomobject]@{ ThreadState = 'Wait'; WaitReason = 'Suspended' }) } }
$found = @(Get-CodexUsageDesktopProcesses)
Assert-Startup ($found.Count -eq 1 -and $found[0].State -eq 'suspected-residual') 'Discovery must exclude helpers and classify the main process.'
$now = [DateTime]::new($now.Ticks - ($now.Ticks % 10), [DateTimeKind]::Utc)
function Get-Process { [pscustomobject]@{ StartTime = $now.AddMinutes(-5).AddTicks(1); MainWindowHandle = 0; Threads = @([pscustomobject]@{ ThreadState = 'Wait'; WaitReason = 'Suspended' }) } }
$found = @(Get-CodexUsageDesktopProcesses)
Assert-Startup ($found[0].State -eq 'suspected-residual') 'CIM microsecond truncation must not look like PID reuse.'
function Get-Process { [pscustomobject]@{ StartTime = $now; MainWindowHandle = 0; Threads = @() } }
Assert-Startup (@(Get-CodexUsageDesktopProcesses)[0].State -eq 'unknown') 'A reused PID must not inherit an old process classification.'
function Get-Process { throw 'Process exited or access denied' }
$found = @(Get-CodexUsageDesktopProcesses)
Assert-Startup ($found.Count -eq 1 -and $found[0].State -eq 'unknown') 'Process inspection failures must not silently authorize a second launch.'
function Get-CimInstance { @() }
Assert-Startup (@(Get-CodexUsageDesktopProcesses).Count -eq 0) 'A fresh snapshot must allow launch after the main process exits.'
Remove-Item Function:\Get-CimInstance, Function:\Get-Process

Assert-Startup ((Get-CodexUsageStartupPhase $true $false) -eq 'waiting-ui') 'A live slow-starting daemon must remain pending, not fail.'
Assert-Startup ((Get-CodexUsageStartupPhase $true $true) -eq 'ready') 'A matching live heartbeat should promote pending to ready.'
Assert-Startup ((Get-CodexUsageStartupPhase $false $false) -eq 'failed') 'A daemon that exits must fail.'
Assert-Startup ((Get-CodexUsageStartupPhase $false $true) -eq 'failed') 'A previous heartbeat must not conceal subsequent daemon exit.'

$startupTestRoot = Join-Path ([IO.Path]::GetTempPath()) ('codex-startup-wait-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $startupTestRoot | Out-Null
try {
  & {
    $queueExe = Join-Path $startupTestRoot 'codex.exe'
    [IO.File]::WriteAllBytes($queueExe, [byte[]](0, 1))
    $desktopProcess = [pscustomobject]@{Name='ChatGPT.exe'; ProcessId=100; ParentProcessId=1; CommandLine='ChatGPT.exe'; ExecutablePath='C:\desktop\ChatGPT.exe'}
    $nodeCommand = 'ChatGPT.exe --type=utility --utility-sub-type=node.mojom.NodeService'
    $nodeHelper = [pscustomobject]@{Name='ChatGPT.exe'; ProcessId=101; ParentProcessId=100; CommandLine=$nodeCommand; ExecutablePath=$desktopProcess.ExecutablePath}
    $appServer = [pscustomobject]@{Name='codex.exe'; ProcessId=110; ParentProcessId=100; CommandLine='codex.exe -c feature=true app-server --analytics-default-enabled'; ExecutablePath=$queueExe}
    $otherInstance = [pscustomobject]@{Name='codex.exe'; ProcessId=120; ParentProcessId=200; CommandLine='codex.exe app-server'; ExecutablePath=$queueExe}
    $proxy = [pscustomobject]@{Name='codex.exe'; ProcessId=130; ParentProcessId=100; CommandLine='codex.exe app-server proxy'; ExecutablePath=$queueExe}
    $unrelated = [pscustomobject]@{Name='codex.exe'; ProcessId=140; ParentProcessId=100; CommandLine='codex.exe exec-server app-server'; ExecutablePath=$queueExe}
    $connection = [pscustomobject]@{LocalAddress='127.0.0.1'; OwningProcess=100}
    $processesFixture = @($desktopProcess, $nodeHelper, $appServer, $otherInstance, $proxy, $unrelated)
    function Get-CimInstance($ClassName, $Filter, $Namespace, $ErrorAction) {
      if ($ClassName -eq 'MSFT_NetTCPConnection') {
        Assert-Startup ($Filter -eq 'LocalPort = 9336 AND State = 2') 'Queue selection must inspect the selected port.'
        return $connection
      }
      return $processesFixture
    }
    $originalRuntime = $env:CODEX_APP_RUNTIME_CLI_PATH
    try {
      $env:CODEX_APP_RUNTIME_CLI_PATH = $null
      Assert-Startup ((Resolve-CodexUsageDesktopQueueCliPath -Port 9336) -eq $queueExe) 'A normal shortcut must select the CLI serving its connected desktop.'
      $otherInstance.ParentProcessId = 100
      Assert-Startup (-not (Resolve-CodexUsageDesktopQueueCliPath 9336)) 'Multiple matching app servers are ambiguous.'
      $otherInstance.ParentProcessId = 200
      $appServer.ParentProcessId = 101
      Assert-Startup ((Resolve-CodexUsageDesktopQueueCliPath 9336) -eq $queueExe) 'Select the app-server under this desktop Node utility alongside a direct exec-server.'
      $otherInstance.ParentProcessId = 100
      Assert-Startup (-not (Resolve-CodexUsageDesktopQueueCliPath 9336)) 'A direct and a helper-owned app-server are ambiguous even when they share an executable.'
      $otherInstance.ParentProcessId = 200
      foreach ($invalidCommand in @('ChatGPT.exe --type=utility --utility-sub-type=network.mojom.NetworkService',
                                    'ChatGPT.exe --type=renderer --utility-sub-type=node.mojom.NodeService')) {
        $nodeHelper.CommandLine = $invalidCommand
        Assert-Startup (-not (Resolve-CodexUsageDesktopQueueCliPath 9336)) 'Only Electron Node utilities can host this desktop service.'
      }
      $nodeHelper.CommandLine = $nodeCommand
      $nodeHelper.ExecutablePath = 'C:\other\ChatGPT.exe'
      Assert-Startup (-not (Resolve-CodexUsageDesktopQueueCliPath 9336)) 'A similarly named helper from a different installation must be ignored.'
      $nodeHelper.ExecutablePath = $desktopProcess.ExecutablePath
      $nodeHelper.ParentProcessId = 200
      Assert-Startup (-not (Resolve-CodexUsageDesktopQueueCliPath 9336)) 'A helper owned by another desktop must be ignored.'
      $nodeHelper.ParentProcessId = 100
      $appServer.ExecutablePath = Join-Path $startupTestRoot 'missing\codex.exe'
      Assert-Startup (-not (Resolve-CodexUsageDesktopQueueCliPath 9336)) 'A missing desktop CLI must not fall back to another executable.'
      $appServer.ExecutablePath = $queueExe
      $connection.OwningProcess = 999
      Assert-Startup (-not (Resolve-CodexUsageDesktopQueueCliPath 9336)) 'A different listener cannot select the desktop CLI.'
      $connection = $null
      Assert-Startup (-not (Resolve-CodexUsageDesktopQueueCliPath 9336)) 'Discovery must tolerate a desktop that already closed.'
    } finally { $env:CODEX_APP_RUNTIME_CLI_PATH = $originalRuntime }
  }
  & {
    $CodexUsageStateRoot = $startupTestRoot
    $CodexUsageStatePath = Join-Path $startupTestRoot 'state.json'
    Write-CodexUsageState @{startupPhase='waiting-ui'}
    $bytes = [IO.File]::ReadAllBytes($CodexUsageStatePath)
    Assert-Startup ($bytes[0] -eq 0x7B) 'Startup state must begin with a JSON object, without a UTF-8 BOM.'
    $restorePath = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\restore-monitor.ps1'
    $restoreAst = [Management.Automation.Language.Parser]::ParseFile($restorePath, [ref]$null, [ref]$null)
    # Evaluate the cleanup body against fixture state and mocked process/CDP boundaries.
    $body = @($restoreAst.EndBlock.Statements | Where-Object { $_.Extent.Text -match '^(if \(Test-CodexUsageCdpPort|foreach|Remove-Item|if \(Test-Path|Write-Host)' })
    function Test-CodexUsageCdpPort { return $false }
    function Get-CodexUsageInjectorProcesses { return @() }
    function Stop-Process { throw 'Unexpected process termination.' }
    $Port = 9335
    & ([scriptblock]::Create(($body.Extent.Text -join [Environment]::NewLine)))
    Assert-Startup (-not (Test-Path -LiteralPath $CodexUsageStatePath)) 'Restore should remove its state under strict mode.'
  }
  $emptyPath = Join-Path $startupTestRoot 'empty.log'
  $outputPath = Join-Path $startupTestRoot 'stdout.log'
  [IO.File]::WriteAllText($emptyPath, '')
  [IO.File]::WriteAllText($outputPath, 'real-startup-error')
  Assert-Startup ((Read-CodexUsageStartupLog $emptyPath) -eq '') 'An empty log must return a safe empty string.'
  Assert-Startup ((Read-CodexUsageStartupLog (Join-Path $startupTestRoot 'absent.log')) -eq '') 'A missing log must not conceal the failure.'
  $failure = Get-CodexUsageStartupFailure 321 7 $emptyPath $outputPath
  Assert-Startup ($failure -match '321' -and $failure -match '退出码 7' -and $failure -match 'real-startup-error') 'Failure diagnostics should include PID, exit code, and fallback stdout.'
  $failure = Get-CodexUsageStartupFailure 321 9 $emptyPath $emptyPath
  Assert-Startup ($failure -match '日志为空' -and $failure -match '退出码 9') 'Empty logs must retain useful failure diagnostics.'
  $locked = [IO.File]::Open($outputPath, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  try {
    Assert-Startup ((Read-CodexUsageStartupLog $outputPath) -match '暂时不可读取') 'An exclusively locked log must produce a safe diagnostic.'
  } finally { $locked.Dispose() }
  $shared = [IO.File]::Open($outputPath, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite)
  try {
    Assert-Startup ((Read-CodexUsageStartupLog $outputPath) -eq 'real-startup-error') 'A live redirected log must remain readable.'
  } finally { $shared.Dispose() }
  Assert-Startup ((Read-CodexUsageStartupLog $outputPath 5) -eq 'error') 'Log diagnostics must be bounded.'
} finally {
  # The exact GUID directory above is test-owned; no user state is touched.
  Remove-Item -LiteralPath $startupTestRoot -Recurse -Force
}

# Mock only the process boundary: exercise the real retirement policy without
# launching, probing, stopping, or otherwise changing any user's monitor.
$script:stoppedStartupPids = [Collections.Generic.List[int]]::new()
$script:startupProcesses = @{
  101 = [pscustomobject]@{ ProcessId = 101; InjectorPath = 'C:\test\old\scripts\injector.mjs'; Port = 9335 }
  102 = [pscustomobject]@{ ProcessId = 102; InjectorPath = 'C:\test\new\scripts\injector.mjs'; Port = 9335 }
  103 = [pscustomobject]@{ ProcessId = 103; InjectorPath = 'C:\other\scripts\injector.mjs'; Port = 9335 }
}
function Get-CodexUsageInjectorById([int]$ProcessId) { return $script:startupProcesses[$ProcessId] }
function Stop-Process([int]$Id, [switch]$Force, $ErrorAction) { $script:stoppedStartupPids.Add($Id) }
$prior = @(
  $script:startupProcesses[101],
  $script:startupProcesses[102],
  [pscustomobject]@{ ProcessId = 103; InjectorPath = 'C:\test\old\scripts\injector.mjs'; Port = 9335 }
)
Stop-CodexUsagePreviousInjectors $prior 102 $false
Assert-Startup ($script:stoppedStartupPids.Count -eq 0) 'Pending/failed replacement must preserve every existing daemon.'
Stop-CodexUsagePreviousInjectors $prior 102 $true
Assert-Startup (($script:stoppedStartupPids -join ',') -eq '101') 'Verified replacement should retire only the old matching identity, never itself or a reused PID.'
$script:stoppedStartupPids.Clear()
Stop-CodexUsagePreviousInjectors $prior 999 $true
Assert-Startup ($script:stoppedStartupPids.Count -eq 0) 'A candidate that exits after verification must not retire the fallback runtime.'

$testPath = 'C:\test\new\scripts\injector.mjs'
$pending = [pscustomobject]@{ injectorPid = 102; injectorPath = $testPath; runtimeVersion = $CodexUsageVersion; startupPhase = 'waiting-ui' }
Assert-Startup (Test-CodexUsageReusableInjector $pending $script:startupProcesses[102] $testPath) 'Repeated shortcut launches must reuse the matching waiting daemon.'

# Parse and execute the actual verification wrapper with a mocked child runner.
$startupSource = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/start-monitor.ps1'
$parseTokens = $null
$parseErrors = $null
$startupAst = [Management.Automation.Language.Parser]::ParseFile($startupSource, [ref]$parseTokens, [ref]$parseErrors)
Assert-Startup ($parseErrors.Count -eq 0) 'Startup script must parse.'
# Stable hosts survive the desktop app's package upgrades.
& {
  $stable = Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'
  $legacy = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
  $private = [pscustomobject]@{ Source = 'C:\Program Files\WindowsApps\OpenAI.Codex_1.2.0\app\pwsh.exe' }
  $portable = [pscustomobject]@{ Source = 'C:\Tools\pwsh.exe' }
  $available = @($private, $portable)
  $hasStable = $true
  function Test-Path($LiteralPath, $PathType) { return $LiteralPath -eq $stable -and $hasStable }
  function Get-Command($Name, [switch]$All, $CommandType, $ErrorAction) { return $available }
  function Get-CodexUsageWindowsPowerShellPath { return $legacy }
  Assert-Startup ((Resolve-CodexUsagePowerShellPath) -eq $stable) 'Standard PowerShell 7 must win over a private app shell.'
  $hasStable = $false
  Assert-Startup ((Resolve-CodexUsagePowerShellPath) -eq $portable.Source) 'Portable PowerShell should survive a private PATH entry.'
  $available = @($private)
  Assert-Startup ((Resolve-CodexUsagePowerShellPath) -eq $legacy) 'Only private hosts should fall back to system PowerShell.'
  $available = @()
  Assert-Startup ((Resolve-CodexUsagePowerShellPath) -eq $legacy) 'No PowerShell 7 should fall back to system PowerShell.'
}
$probeAst = $startupAst.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Test-MonitorInjection' }, $true)
. ([scriptblock]::Create($probeAst.Extent.Text))
$node = 'mock-node'
$injector = 'C:\test\scripts\injector.mjs'
$script:probeArguments = ''
function Invoke-CodexUsageProcessWithTimeout($FilePath, $ArgumentLine, $TimeoutMs) {
  $script:probeArguments = $ArgumentLine
  return [pscustomobject]@{ TimedOut = $false; ExitCode = 0 }
}
Assert-Startup (Test-MonitorInjection 9335 102 1000) 'Successful heartbeat probe should verify.'
Assert-Startup ($script:probeArguments -match '--verify' -and $script:probeArguments -match '--expected-pid 102') 'Readiness must require the candidate backend identity, not merely a stale DOM host.'
$script:cdpProbeCount = 0
function Test-CodexUsageCdpPort([int]$Port) { $script:cdpProbeCount++; return $script:cdpProbeCount -ge 3 }
Assert-Startup (Wait-CodexUsageCdpPort 9335 1 0) 'A slow renderer should become ready after repeated port probes.'
Assert-Startup ($script:cdpProbeCount -eq 3) 'The CDP wait should not stop after its first unsuccessful probe.'
function Test-CodexUsageCdpPort([int]$Port) { return $false }
Assert-Startup (-not (Wait-CodexUsageCdpPort 9335 0 0)) 'A CDP deadline should return unavailable, not success.'

# A command-line flag proves intent, not that a process is still starting.
# Keep all process/window boundaries mocked; this never touches a live Codex.
& {
  $script:pendingCdpProcesses = @()
  $script:pendingCdpProbes = [Collections.Generic.List[int]]::new()
  $script:pendingCdpSleeps = [Collections.Generic.List[int]]::new()
  $script:pendingReadyPort = 0
  $script:shutdownPolls = 0
  $script:pendingCreateDuringDiscovery = $false
  function Get-CimInstance($ClassName, $Filter, $ErrorAction) {
    if ($Filter -match '^ProcessId = (\d+)$') {
      return $script:pendingCdpProcesses | Where-Object { $_.ProcessId -eq [int]$Matches[1] }
    }
    if ($script:pendingCreateDuringDiscovery) {
      # Simulate process creation while the CIM enumeration is in progress.
      [Threading.Thread]::Sleep(2)
      $script:pendingCdpProcesses = @([pscustomobject]@{
        ProcessId = 507; CreationDate = [DateTime]::UtcNow
        CommandLine = 'ChatGPT.exe --remote-debugging-port=9340'
      })
      $script:pendingCreateDuringDiscovery = $false
    }
    return $script:pendingCdpProcesses
  }
  function Test-CodexUsageCdpPort([int]$Port) {
    $script:pendingCdpProbes.Add($Port)
    return $Port -eq $script:pendingReadyPort
  }
  function Start-Sleep([int]$Milliseconds) {
    $script:pendingCdpSleeps.Add($Milliseconds)
    # Simulate the same process exiting between polls, without sleeping.
    if (--$script:shutdownPolls -le 0) { $script:pendingCdpProcesses = @() }
  }
  $oldProcess = [pscustomobject]@{
    ProcessId = 501; CreationDate = [DateTime]::UtcNow.AddHours(-2)
    CommandLine = 'ChatGPT.exe --remote-debugging-port=9335'
  }
  $normalProcess = [pscustomobject]@{
    ProcessId = 502; CreationDate = [DateTime]::UtcNow.AddSeconds(-1)
    CommandLine = 'ChatGPT.exe'
  }
  $script:pendingCdpProcesses = @($oldProcess, $normalProcess)
  $candidates = @(Get-CodexUsageProcessCdpCandidates)
  Assert-Startup ($candidates.Count -eq 1 -and $candidates[0].ProcessId -eq 501 -and $candidates[0].CreationDate -eq $oldProcess.CreationDate) 'CDP candidates must retain process identity and creation time.'
  foreach ($attempt in 1..2) {
    $staleFailure = ''
    try { [void](Wait-CodexUsagePendingCdpPort) } catch { $staleFailure = $_.Exception.Message }
    Assert-Startup ($staleFailure -match '调试端口未就绪' -and $staleFailure -match '残留' -and $staleFailure -match 'PID 501') 'Repeated shortcut clicks must identify stale startup processes instead of waiting another 180 seconds.'
  }
  Assert-Startup ($script:pendingCdpProbes.Count -eq 0 -and $script:pendingCdpSleeps.Count -eq 0) 'Expired candidates should return without probing or sleeping.'

  $script:pendingCdpProcesses = @($oldProcess)
  $script:shutdownPolls = 13
  Assert-Startup ((Wait-CodexUsagePendingCdpPort -ExitGraceMilliseconds 8000) -eq 0) 'An exiting desktop must release the same click for a fresh launch.'
  Assert-Startup ($script:pendingCdpSleeps.Count -eq 13 -and @(Get-CodexUsageDesktopProcesses).Count -eq 0) 'Confirm shutdown before launching.'
  $script:pendingCdpSleeps.Clear()
  $script:pendingCdpProcesses = @($oldProcess)
  $script:shutdownPolls = 100
  $failure = ''
  try { [void](Wait-CodexUsagePendingCdpPort -ExitGraceMilliseconds 8000) } catch { $failure = $_.Exception.Message }
  Assert-Startup ($failure -match 'PID 501' -and ($script:pendingCdpSleeps | Measure-Object -Sum).Sum -le 8000) 'A live residual must block another launch after one bounded grace period.'
  $script:pendingReadyPort = 9335
  Assert-Startup ((Wait-CodexUsagePendingCdpPort -ExitGraceMilliseconds 800) -eq 9335) 'Reuse a recovered port instead of starting another desktop.'
  $script:pendingCdpSleeps.Clear()
  $script:pendingCdpProbes.Clear()
  $script:shutdownPolls = 0

  $freshProcess = [pscustomobject]@{
    ProcessId = 503; CreationDate = [DateTime]::UtcNow.AddSeconds(-2)
    CommandLine = 'ChatGPT.exe --remote-debugging-port 9336'
  }
  $childProcess = [pscustomobject]@{
    ProcessId = 504; CreationDate = [DateTime]::UtcNow.AddSeconds(-1)
    CommandLine = 'ChatGPT.exe --type=renderer --remote-debugging-port=9337'
  }
  $script:pendingCdpProcesses = @($oldProcess, $freshProcess, $childProcess)
  $script:pendingReadyPort = 9336
  Assert-Startup ((Wait-CodexUsagePendingCdpPort) -eq 9336) 'A fresh main process should be selected instead of an older residual process or renderer child.'
  Assert-Startup (($script:pendingCdpProbes -join ',') -eq '9336') 'Only the current startup candidate should be awaited.'

  $script:pendingCreateDuringDiscovery = $true
  $script:pendingReadyPort = 9340
  Assert-Startup ((Wait-CodexUsagePendingCdpPort) -eq 9340) 'A process created during discovery must not be misclassified as a future or stale process.'

  $script:pendingReadyPort = 0
  $script:pendingCdpProbes.Clear()
  $budgetProcess = [pscustomobject]@{
    ProcessId = 505; CreationDate = [DateTime]::UtcNow.AddSeconds(-18)
    CommandLine = 'ChatGPT.exe --remote-debugging-port=9338'
  }
  $script:pendingCdpProcesses = @($budgetProcess)
  $budgetCandidate = @(Get-CodexUsageProcessCdpCandidates)[0]
  Assert-Startup (-not (Wait-CodexUsageCdpPort 9338 20 5000 $budgetCandidate)) 'A candidate that exits must end its wait.'
  Assert-Startup ($script:pendingCdpSleeps.Count -eq 1 -and $script:pendingCdpSleeps[0] -gt 0 -and $script:pendingCdpSleeps[0] -le 2000) 'Only the remaining creation-time budget may be slept, not a new full timeout.'
  Assert-Startup ($script:pendingCdpProbes.Count -eq 1) 'A process exit should stop before the next port probe.'
  $script:pendingCdpProcesses = @($freshProcess)
  Assert-Startup ((Wait-CodexUsagePendingCdpPort -ExitGraceMilliseconds 8000) -eq 0) 'A young desktop can also exit mid-wait without a stale error.'

  $script:pendingCdpProbes.Clear()
  $script:pendingCdpSleeps.Clear()
  $script:pendingCdpProcesses = @([pscustomobject]@{
    ProcessId = 503; CreationDate = [DateTime]::UtcNow
    CommandLine = 'ChatGPT.exe --remote-debugging-port=9336'
  })
  $script:pendingReadyPort = 9336
  Assert-Startup (-not (Wait-CodexUsageCdpPort 9336 180 0 ([pscustomobject]@{ ProcessId = 503; CreationDate = $freshProcess.CreationDate }))) 'A reused PID must not inherit the original startup wait.'
  Assert-Startup ($script:pendingCdpProbes.Count -eq 0) 'Process identity must be checked before probing a reused PID.'

  $script:pendingCdpProcesses = @()
  Assert-Startup (-not (Wait-CodexUsageCdpPort -Port 9339 -ProcessId 506)) 'A newly launched process that already exited must fail promptly.'
  Assert-Startup ($script:pendingCdpProbes.Count -eq 0 -and $script:pendingCdpSleeps.Count -eq 0) 'A missing new process must not start an unbound 180-second wait.'
  $script:pendingCdpProcesses = @($freshProcess)
  Assert-Startup (Wait-CodexUsageCdpPort -Port 9336 -ProcessId 503) 'A new process should use its actual creation time and remain eligible once CDP is ready.'

  # Age limits apply only to pending starts. An old healthy CDP process remains
  # eligible for the normal port-resolution fast path used by both entrypoints.
  $originalAppData = $env:APPDATA
  function Get-CodexUsageState { return $null }
  try {
    $env:APPDATA = Join-Path $startupTestRoot 'unused-profile'
    $script:pendingCdpProcesses = @($oldProcess)
    $script:pendingReadyPort = 9335
    Assert-Startup ((Resolve-CodexUsageCdpPort 9335) -eq 9335) 'An already-open CDP port must remain reusable regardless of process age.'
  } finally { $env:APPDATA = $originalAppData }
}
Write-Host 'PASS: startup wait, pending reuse, safe replacement, and failure diagnostics.'
