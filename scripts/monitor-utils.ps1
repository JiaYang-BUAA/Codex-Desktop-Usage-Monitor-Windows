Set-StrictMode -Version 2.0

$CodexUsageRoot = Split-Path -Parent $PSScriptRoot
$CodexUsageStateRoot = Join-Path $env:LOCALAPPDATA 'CodexUsageMonitor'
$CodexUsageStatePath = Join-Path $CodexUsageStateRoot 'state.json'
$CodexUsagePersistedProviderConfigPath = Join-Path $CodexUsageStateRoot 'provider.json'
$CodexUsagePersistedProviderKeyPath = Join-Path $CodexUsageStateRoot 'api-key.dpapi'
$CodexUsagePersistedProviderEntropy = [Text.Encoding]::UTF8.GetBytes('CodexUsageMonitor/v1/APIKey')
$CodexUsagePersistedAccountConfigPath = Join-Path $CodexUsageStateRoot 'account.json'
$CodexUsagePersistedAccountTokenPath = Join-Path $CodexUsageStateRoot 'account-token.dpapi'
$CodexUsagePersistedAccountEntropy = [Text.Encoding]::UTF8.GetBytes('CodexUsageMonitor/v1/APIAccountToken')
$CodexUsageAccountCounterPath = Join-Path $CodexUsageStateRoot 'account-token-counter.json'
$CodexUsageVersion = (Get-Content -LiteralPath (Join-Path $CodexUsageRoot 'VERSION') -Raw).Trim()
$CodexUsageUtf8 = [Text.UTF8Encoding]::new($false)
try { [Console]::OutputEncoding = $CodexUsageUtf8 } catch {}
$global:OutputEncoding = $CodexUsageUtf8

function Invoke-CodexUsageProcessWithTimeout {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)]
    [string]$FilePath,
    [string]$ArgumentLine = '',
    [ValidateRange(100, 120000)]
    [int]$TimeoutMs = 10000
  )

  $startInfo = New-Object Diagnostics.ProcessStartInfo
  $startInfo.FileName = $FilePath
  $startInfo.Arguments = $ArgumentLine
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true

  $process = New-Object Diagnostics.Process
  $process.StartInfo = $startInfo
  $stdoutTask = $null
  $stderrTask = $null
  try {
    if (-not $process.Start()) { throw "无法启动进程：$FilePath" }
    $processId = $process.Id
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $timedOut = -not $process.WaitForExit($TimeoutMs)
    if ($timedOut) {
      try {
        if (-not $process.HasExited) { $process.Kill() }
      } catch {}
      if (-not $process.WaitForExit(5000)) { throw "超时进程无法终止：PID $processId" }
    } else {
      $process.WaitForExit()
    }
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    return [pscustomobject]@{
      ProcessId = $processId
      ExitCode = if ($timedOut) { 124 } else { $process.ExitCode }
      TimedOut = $timedOut
      StandardOutput = $stdout
      StandardError = $stderr
    }
  } finally {
    if ($process) { $process.Dispose() }
  }
}

# Existing DPAPI files contain a single printable ASCII credential. A newline
# distinguishes the bound format even if a legacy token happens to contain JSON.
function Read-CodexUsageBoundCredential([byte[]]$PlainBytes, [string]$BaseUrl, [string]$UserId = '') {
  $parts = [Text.Encoding]::UTF8.GetString($PlainBytes).Split([char]10)
  if ($parts.Count -eq 1 -and $parts[0] -match '^[\x21-\x7E]+$') { return $parts[0] }
  if ($parts.Count -ne 3 -or $parts[0] -cne $BaseUrl -or $parts[1] -cne $UserId -or $parts[2] -notmatch '^[\x21-\x7E]+$') {
    throw '凭据与当前配置不匹配，请重新输入凭据。'
  }
  return $parts[2]
}

function Save-CodexUsagePersistedProvider {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)]
    [string]$ConfigPath,
    [Parameter(Mandatory = $true)]
    [string]$ApiKey
  )

  if ([string]::IsNullOrWhiteSpace($ApiKey)) { throw 'API key 不能为空。' }
  if ($ApiKey.Length -gt 16384 -or $ApiKey -notmatch '^[\x21-\x7E]+$') { throw 'API key 必须是单行 ASCII 文本。' }
  $resolvedConfig = (Resolve-Path -LiteralPath $ConfigPath -ErrorAction Stop).Path
  New-Item -ItemType Directory -Force -Path $CodexUsageStateRoot | Out-Null
  $temporaryConfig = "$CodexUsagePersistedProviderConfigPath.$PID.tmp"
  $temporaryKey = "$CodexUsagePersistedProviderKeyPath.$PID.tmp"
  $plainBytes = $null
  $protectedBytes = $null
  try {
    $configJson = [IO.File]::ReadAllText($resolvedConfig)
    $baseUrl = Resolve-CodexUsageCredentialBaseUrl ([string]($configJson | ConvertFrom-Json).baseUrl)
    $plainBytes = [Text.Encoding]::UTF8.GetBytes("$baseUrl`n`n$ApiKey")
    $protectedBytes = [Security.Cryptography.ProtectedData]::Protect(
      $plainBytes,
      $CodexUsagePersistedProviderEntropy,
      [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    [IO.File]::WriteAllText($temporaryConfig, $configJson, $CodexUsageUtf8)
    [IO.File]::WriteAllBytes($temporaryKey, $protectedBytes)
    Move-Item -LiteralPath $temporaryKey -Destination $CodexUsagePersistedProviderKeyPath -Force
    Move-Item -LiteralPath $temporaryConfig -Destination $CodexUsagePersistedProviderConfigPath -Force
  } finally {
    Remove-Item -LiteralPath $temporaryConfig,$temporaryKey -Force -ErrorAction SilentlyContinue
    if ($plainBytes) { [Array]::Clear($plainBytes, 0, $plainBytes.Length) }
    if ($protectedBytes) { [Array]::Clear($protectedBytes, 0, $protectedBytes.Length) }
  }
}

function Get-CodexUsagePersistedProvider {
  $hasConfig = Test-Path -LiteralPath $CodexUsagePersistedProviderConfigPath -PathType Leaf
  $hasKey = Test-Path -LiteralPath $CodexUsagePersistedProviderKeyPath -PathType Leaf
  if (-not $hasConfig -and -not $hasKey) { return $null }
  if (-not $hasConfig -or -not $hasKey) { throw '持久化 API Provider 配置不完整，请重新运行配置命令。' }

  $protectedBytes = $null
  $plainBytes = $null
  try {
    $configJson = [IO.File]::ReadAllText($CodexUsagePersistedProviderConfigPath)
    $baseUrl = Resolve-CodexUsageCredentialBaseUrl ([string]($configJson | ConvertFrom-Json).baseUrl)
    $protectedBytes = [IO.File]::ReadAllBytes($CodexUsagePersistedProviderKeyPath)
    $plainBytes = [Security.Cryptography.ProtectedData]::Unprotect(
      $protectedBytes,
      $CodexUsagePersistedProviderEntropy,
      [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    $apiKey = Read-CodexUsageBoundCredential $plainBytes $baseUrl
    return [pscustomobject]@{
      ApiKey = $apiKey
      BaseUrl = $baseUrl
      ConfigJson = $configJson
      ConfigPath = [IO.Path]::GetFullPath($CodexUsagePersistedProviderConfigPath)
    }
  } catch {
    throw "无法解密持久化 API key。它可能由其他 Windows 用户或其他系统写入，请重新运行配置命令。$($_.Exception.Message)"
  } finally {
    if ($protectedBytes) { [Array]::Clear($protectedBytes, 0, $protectedBytes.Length) }
    if ($plainBytes) { [Array]::Clear($plainBytes, 0, $plainBytes.Length) }
  }
}

function Import-CodexUsagePersistedProvider {
  if ($env:CODEX_USAGE_DISABLE_PERSISTED_PROVIDER -eq '1') { return $false }
  if ($env:CODEX_USAGE_API_KEY -or $env:CODEX_USAGE_PROVIDER_CONFIG_PATH) { return $false }
  $stored = Get-CodexUsagePersistedProvider
  if (-not $stored) { return $false }
  $env:CODEX_USAGE_API_KEY = $stored.ApiKey
  $env:CODEX_USAGE_PROVIDER_CONFIG_PATH = $stored.ConfigPath
  $env:CODEX_USAGE_PROVIDER_CONFIG_SNAPSHOT = $stored.ConfigJson
  return $true
}

function Remove-CodexUsagePersistedProvider {
  Remove-Item -LiteralPath $CodexUsagePersistedProviderConfigPath,$CodexUsagePersistedProviderKeyPath -Force -ErrorAction SilentlyContinue
}

function Test-CodexUsagePersistedProvider {
  return (Test-Path -LiteralPath $CodexUsagePersistedProviderConfigPath -PathType Leaf) -and
    (Test-Path -LiteralPath $CodexUsagePersistedProviderKeyPath -PathType Leaf)
}

function Resolve-CodexUsageCredentialBaseUrl {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)]
    [string]$BaseUrl,
    [string]$Label = 'BaseUrl'
  )

  if ($BaseUrl.Length -gt 2048) { throw "$Label 无效。" }
  $baseUri = $null
  if (-not [Uri]::TryCreate($BaseUrl, [UriKind]::Absolute, [ref]$baseUri) -or $baseUri.Scheme -notin @('http', 'https')) {
    throw "$Label 必须是有效的 HTTP 或 HTTPS 地址。"
  }
  if (-not [string]::IsNullOrEmpty($baseUri.UserInfo)) { throw "$Label 不能包含凭据。" }
  if (-not [string]::IsNullOrEmpty($baseUri.Query) -or -not [string]::IsNullOrEmpty($baseUri.Fragment)) {
    throw "$Label 不能包含查询参数或片段。"
  }
  $hostName = $baseUri.DnsSafeHost.Trim('[', ']').ToLowerInvariant()
  if ($baseUri.Scheme -ne 'https' -and $hostName -notin @('localhost', '127.0.0.1', '::1')) {
    throw "$Label 必须使用 HTTPS；只有本机回环地址允许 HTTP。"
  }
  return $baseUri.AbsoluteUri.TrimEnd('/')
}

function Save-CodexUsagePersistedAccount {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)]
    [string]$Token,
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[1-9][0-9]{0,19}$')]
    [string]$UserId,
    [string]$BaseUrl = 'https://www.cctq.ai'
  )

  if ([string]::IsNullOrWhiteSpace($Token)) { throw 'API 账户令牌不能为空。' }
  if ($Token.Length -gt 16384 -or $Token -notmatch '^[\x21-\x7E]+$') { throw 'API 账户令牌必须是单行 ASCII 文本。' }
  $normalizedBaseUrl = Resolve-CodexUsageCredentialBaseUrl -BaseUrl $BaseUrl -Label 'API 账户 BaseUrl'
  New-Item -ItemType Directory -Force -Path $CodexUsageStateRoot | Out-Null
  $temporaryConfig = "$CodexUsagePersistedAccountConfigPath.$PID.tmp"
  $temporaryToken = "$CodexUsagePersistedAccountTokenPath.$PID.tmp"
  $plainBytes = $null
  $protectedBytes = $null
  try {
    $plainBytes = [Text.Encoding]::UTF8.GetBytes("$normalizedBaseUrl`n$UserId`n$Token")
    $protectedBytes = [Security.Cryptography.ProtectedData]::Protect(
      $plainBytes,
      $CodexUsagePersistedAccountEntropy,
      [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    $configJson = [ordered]@{ schemaVersion = 1; baseUrl = $normalizedBaseUrl; userId = $UserId } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($temporaryConfig, $configJson, $CodexUsageUtf8)
    [IO.File]::WriteAllBytes($temporaryToken, $protectedBytes)
    Move-Item -LiteralPath $temporaryToken -Destination $CodexUsagePersistedAccountTokenPath -Force
    Move-Item -LiteralPath $temporaryConfig -Destination $CodexUsagePersistedAccountConfigPath -Force
  } finally {
    Remove-Item -LiteralPath $temporaryConfig,$temporaryToken -Force -ErrorAction SilentlyContinue
    if ($plainBytes) { [Array]::Clear($plainBytes, 0, $plainBytes.Length) }
    if ($protectedBytes) { [Array]::Clear($protectedBytes, 0, $protectedBytes.Length) }
  }
}

function Get-CodexUsagePersistedAccount {
  $hasConfig = Test-Path -LiteralPath $CodexUsagePersistedAccountConfigPath -PathType Leaf
  $hasToken = Test-Path -LiteralPath $CodexUsagePersistedAccountTokenPath -PathType Leaf
  if (-not $hasConfig -and -not $hasToken) { return $null }
  if (-not $hasConfig -or -not $hasToken) { throw '持久化 API 账户配置不完整，请重新运行配置命令。' }

  $protectedBytes = $null
  $plainBytes = $null
  try {
    $config = Get-Content -LiteralPath $CodexUsagePersistedAccountConfigPath -Raw | ConvertFrom-Json
    if ($config.schemaVersion -ne 1 -or [string]::IsNullOrWhiteSpace([string]$config.baseUrl) -or [string]$config.userId -notmatch '^[1-9][0-9]{0,19}$') {
      throw 'API 账户配置格式无效。'
    }
    $normalizedBaseUrl = Resolve-CodexUsageCredentialBaseUrl -BaseUrl ([string]$config.baseUrl) -Label 'API 账户 BaseUrl'
    $protectedBytes = [IO.File]::ReadAllBytes($CodexUsagePersistedAccountTokenPath)
    $plainBytes = [Security.Cryptography.ProtectedData]::Unprotect(
      $protectedBytes,
      $CodexUsagePersistedAccountEntropy,
      [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    $token = Read-CodexUsageBoundCredential $plainBytes $normalizedBaseUrl ([string]$config.userId)
    return [pscustomobject]@{ Token = $token; UserId = [string]$config.userId; BaseUrl = $normalizedBaseUrl }
  } catch {
    throw "无法读取持久化 API 账户凭据，请重新运行配置命令。$($_.Exception.Message)"
  } finally {
    if ($protectedBytes) { [Array]::Clear($protectedBytes, 0, $protectedBytes.Length) }
    if ($plainBytes) { [Array]::Clear($plainBytes, 0, $plainBytes.Length) }
  }
}

function Import-CodexUsagePersistedAccount {
  if ($env:CODEX_USAGE_DISABLE_PERSISTED_ACCOUNT -eq '1') { return $false }
  if ($env:CODEX_USAGE_ACCOUNT_TOKEN -or $env:CODEX_USAGE_ACCOUNT_USER_ID) { return $false }
  $stored = Get-CodexUsagePersistedAccount
  if (-not $stored) { return $false }
  $env:CODEX_USAGE_ACCOUNT_TOKEN = $stored.Token
  $env:CODEX_USAGE_ACCOUNT_USER_ID = $stored.UserId
  $env:CODEX_USAGE_ACCOUNT_BASE_URL = $stored.BaseUrl
  return $true
}

function Remove-CodexUsagePersistedAccount {
  Remove-Item -LiteralPath $CodexUsagePersistedAccountConfigPath,$CodexUsagePersistedAccountTokenPath -Force -ErrorAction SilentlyContinue
}

function Test-CodexUsagePersistedAccount {
  return (Test-Path -LiteralPath $CodexUsagePersistedAccountConfigPath -PathType Leaf) -and
    (Test-Path -LiteralPath $CodexUsagePersistedAccountTokenPath -PathType Leaf)
}

function Save-CodexUsageTokenBaseline {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)]
    [ValidateRange(0, [long]::MaxValue)]
    [long]$InitialTokens,
    [Parameter(Mandatory = $true)]
    [ValidateRange(0, [long]::MaxValue)]
    [long]$CheckpointAt,
    [string[]]$RecentLogIds = @(),
    [ValidatePattern('^\d{4}-\d{2}-\d{2}$')]
    [string]$DailyDate = (Get-Date -Format 'yyyy-MM-dd'),
    [ValidateRange(0, [long]::MaxValue)]
    [long]$DailyTokens = 0,
    [ValidateRange(0, [long]::MaxValue)]
    [long]$DailyCheckpointAt = 0,
    [string[]]$DailyLogIds = @()
  )

  New-Item -ItemType Directory -Force -Path $CodexUsageStateRoot | Out-Null
  $temporaryPath = "$CodexUsageAccountCounterPath.$PID.tmp"
  try {
    $now = (Get-Date).ToUniversalTime().ToString('o')
    $state = [ordered]@{
      schemaVersion = 5
      baselineConfigured = $true
      initialTokens = $InitialTokens
      totalTokens = $InitialTokens
      checkpointAt = $CheckpointAt
      recentLogIds = @($RecentLogIds | Where-Object { $_ } | Select-Object -Last 100000)
      dailyDate = $DailyDate
      dailyTokens = $DailyTokens
      dailyCheckpointAt = $DailyCheckpointAt
      dailyLogIds = @($DailyLogIds | Where-Object { $_ } | Select-Object -Last 100000)
      configuredAt = $now
      updatedAt = $now
    }
    [IO.File]::WriteAllText($temporaryPath, ($state | ConvertTo-Json -Depth 4), $CodexUsageUtf8)
    Move-Item -LiteralPath $temporaryPath -Destination $CodexUsageAccountCounterPath -Force
  } finally {
    Remove-Item -LiteralPath $temporaryPath -Force -ErrorAction SilentlyContinue
  }
}

function Get-CodexUsageTokenBaseline {
  if (-not (Test-Path -LiteralPath $CodexUsageAccountCounterPath -PathType Leaf)) { return $null }
  $state = Get-Content -LiteralPath $CodexUsageAccountCounterPath -Raw | ConvertFrom-Json
  if ($state.schemaVersion -notin @(1, 2, 3, 4, 5) -or [long]$state.totalTokens -lt 0 -or [long]$state.checkpointAt -lt 0) {
    throw '累计 Token 初始值配置格式无效，请重新配置。'
  }
  if ($state.schemaVersion -ge 2 -and ($state.dailyDate -notmatch '^\d{4}-\d{2}-\d{2}$' -or [long]$state.dailyTokens -lt 0)) {
    throw '每日 Token 计数格式无效，请重新配置。'
  }
  return $state
}

function Remove-CodexUsageTokenBaseline {
  Remove-Item -LiteralPath $CodexUsageAccountCounterPath -Force -ErrorAction SilentlyContinue
}

function Resolve-CodexUsageNodePath {
  $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
  $candidates = @(
    (Join-Path $CodexUsageRoot 'runtime\node.exe'),
    $env:CODEX_USAGE_NODE_PATH,
    (Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'),
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    $(if ($nodeCommand) { $nodeCommand.Source } else { $null })
  ) | Where-Object { $_ } | Select-Object -Unique
  $outdated = @()
  foreach ($candidate in $candidates) {
    if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
    $version = (& $candidate -p 'process.versions.node' 2>$null)
    $major = 0
    if ($LASTEXITCODE -eq 0 -and [int]::TryParse(([string]$version).Split('.')[0], [ref]$major) -and $major -ge 22) {
      return [IO.Path]::GetFullPath($candidate)
    }
    $outdated += "${candidate} ($version)"
  }
  if ($outdated.Count) { throw "需要 Node.js 22+。已找到但版本不兼容：$($outdated -join ', ')" }
  throw 'Node.js 未找到。请安装 Node.js 22+，或设置 CODEX_USAGE_NODE_PATH。'
}

function Get-CodexUsageWindowsPowerShellPath {
  $windowsRoot = [Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
  if (-not $windowsRoot) { return $null }
  $windowsPowerShell = Join-Path $windowsRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  if (Test-Path -LiteralPath $windowsPowerShell -PathType Leaf) {
    return [IO.Path]::GetFullPath($windowsPowerShell)
  }
  return $null
}

function Resolve-CodexUsagePowerShellPath {
  $stable = Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'
  if (Test-Path -LiteralPath $stable -PathType Leaf) { return $stable }
  foreach ($command in @(Get-Command pwsh.exe -All -CommandType Application -ErrorAction SilentlyContinue)) {
    if ($command -and $command.Source -notmatch '(?i)[\\/]WindowsApps[\\/]OpenAI\.Codex[^\\/]*[\\/]') {
      return $command.Source
    }
  }
  $legacy = Get-CodexUsageWindowsPowerShellPath
  if ($legacy) { return $legacy }
  throw '找不到可用于启动监视器的 PowerShell。'
}

function Get-CodexUsageAppPackageViaWindowsPowerShell {
  [CmdletBinding()]
  param([string]$WindowsPowerShellPath)

  $windowsPowerShell = if ($WindowsPowerShellPath) {
    if (Test-Path -LiteralPath $WindowsPowerShellPath -PathType Leaf) {
      [IO.Path]::GetFullPath($WindowsPowerShellPath)
    } else {
      $null
    }
  } else {
    Get-CodexUsageWindowsPowerShellPath
  }
  if (-not $windowsPowerShell) { return $null }
  $query = @'
$package = Get-AppxPackage -ErrorAction SilentlyContinue |
  Where-Object {
    $_.InstallLocation -and
    ((@($env:CODEX_USAGE_APP_PACKAGE_NAME, 'OpenAI.Codex') -contains $_.Name) -or ($_.Name -match '(?i)OpenAI|Codex|ChatGPT')) -and
    (Test-Path -LiteralPath (Join-Path $_.InstallLocation 'app\ChatGPT.exe') -PathType Leaf)
  } |
  Sort-Object Version -Descending |
  Select-Object -First 1
if ($package) {
  $package | Select-Object Name,InstallLocation,PackageFamilyName,Version | ConvertTo-Json -Compress
}
'@
  try {
    $json = @(& $windowsPowerShell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command $query 2>$null) -join [Environment]::NewLine
    if (-not [string]::IsNullOrWhiteSpace($json)) { return ($json | ConvertFrom-Json) }
  } catch {}
  return $null
}

function Get-CodexUsageAppPackage {
  $appxCommand = Get-Command Get-AppxPackage -ErrorAction SilentlyContinue
  if ($appxCommand) {
    $packageNames = @($env:CODEX_USAGE_APP_PACKAGE_NAME, 'OpenAI.Codex') | Where-Object { $_ } | Select-Object -Unique
    foreach ($name in $packageNames) {
      $package = Get-AppxPackage -Name $name -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1
      if ($package) { return $package }
    }
    try {
      $package = Get-AppxPackage -ErrorAction Stop | Where-Object {
        $_.InstallLocation -and
        ($_.Name -match '(?i)OpenAI|Codex|ChatGPT') -and
        (Test-Path -LiteralPath (Join-Path $_.InstallLocation 'app\ChatGPT.exe') -PathType Leaf)
      } | Sort-Object Version -Descending | Select-Object -First 1
      if ($package) { return $package }
    } catch {}
  }

  $package = Get-CodexUsageAppPackageViaWindowsPowerShell
  if ($package) { return $package }

  $codexCommand = Get-Command codex.exe -ErrorAction SilentlyContinue
  $codexPath = @($env:CODEX_USAGE_CODEX_PATH, $(if ($codexCommand) { $codexCommand.Source } else { $null })) |
    Where-Object { $_ -and $_ -match '(?i)[\\/]WindowsApps[\\/]' -and (Test-Path -LiteralPath $_ -PathType Leaf) } |
    Select-Object -First 1
  if (-not $codexPath) { return $null }
  $installLocation = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent ([IO.Path]::GetFullPath($codexPath))))
  $folderName = Split-Path -Leaf $installLocation
  $match = [regex]::Match($folderName, '^(?<name>.+)_(?<version>\d+(?:\.\d+){3})_[^_]+__(?<publisher>[^_]+)$')
  if (-not $match.Success -or -not (Test-Path -LiteralPath (Join-Path $installLocation 'AppxManifest.xml') -PathType Leaf)) { return $null }
  return [pscustomobject]@{
    Name = $match.Groups['name'].Value
    InstallLocation = $installLocation
    PackageFamilyName = "$($match.Groups['name'].Value)_$($match.Groups['publisher'].Value)"
    Version = [version]$match.Groups['version'].Value
  }
}

function Get-CodexUsageNonStoreDesktopCandidates {
  [CmdletBinding()]
  param([string[]]$CandidatePaths)

  if ($CandidatePaths) {
    return @($CandidatePaths | Where-Object { $_ } | Select-Object -Unique)
  }

  $command = Get-Command ChatGPT.exe -ErrorAction SilentlyContinue
  $candidates = [Collections.Generic.List[string]]::new()
  foreach ($candidate in @(
    $env:CODEX_USAGE_DESKTOP_PATH,
    $(if ($command) { $command.Source } else { $null }),
    $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\ChatGPT\ChatGPT.exe' }),
    $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\OpenAI Codex\ChatGPT.exe' }),
    $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\OpenAI\Codex\ChatGPT.exe' }),
    $(if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'ChatGPT\ChatGPT.exe' }),
    $(if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'OpenAI Codex\ChatGPT.exe' }),
    $(if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'OpenAI\Codex\ChatGPT.exe' }),
    $(if (${env:ProgramFiles(x86)}) { Join-Path ${env:ProgramFiles(x86)} 'ChatGPT\ChatGPT.exe' }),
    $(if (${env:ProgramFiles(x86)}) { Join-Path ${env:ProgramFiles(x86)} 'OpenAI Codex\ChatGPT.exe' })
  ) | Where-Object { $_ }) {
    try { [void]$candidates.Add([IO.Path]::GetFullPath([string]$candidate)) } catch {}
  }

  $scanRoots = @(
    $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs' }),
    $env:ProgramFiles,
    ${env:ProgramFiles(x86)}
  ) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } | Select-Object -Unique
  foreach ($root in $scanRoots) {
    try {
      Get-ChildItem -LiteralPath $root -Filter 'ChatGPT.exe' -File -Recurse -Depth 4 -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notmatch '(?i)[\\/]WindowsApps[\\/]|[\\/]node_modules[\\/]|[\\/]Temp[\\/]' } |
        ForEach-Object { [void]$candidates.Add($_.FullName) }
    } catch {}
  }
  return @($candidates | Select-Object -Unique)
}

function Resolve-CodexUsageNonStoreDesktopPath {
  [CmdletBinding()]
  param([string[]]$CandidatePaths)

  foreach ($candidate in Get-CodexUsageNonStoreDesktopCandidates -CandidatePaths $CandidatePaths) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { return [IO.Path]::GetFullPath($candidate) }
  }
  return $null
}

function Resolve-CodexUsageCliPath {
  [CmdletBinding()]
  param([string]$DesktopPath)

  $command = Get-Command codex.exe -ErrorAction SilentlyContinue
  foreach ($candidate in @(
    $env:CODEX_USAGE_CODEX_PATH,
    $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\OpenAI Codex CLI\codex.exe' }),
    $(if ($command) { $command.Source })
  ) | Where-Object { $_ }) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf -ErrorAction SilentlyContinue) { return [IO.Path]::GetFullPath($candidate) }
  }
  $package = Get-CodexUsageAppPackage
  if ($package) {
    $bundled = Join-Path $package.InstallLocation 'app\resources\codex.exe'
    if (Test-Path -LiteralPath $bundled -PathType Leaf) { return [IO.Path]::GetFullPath($bundled) }
  }

  $desktop = if ($DesktopPath) { $DesktopPath } else { Resolve-CodexUsageNonStoreDesktopPath }
  if ($desktop -and (Test-Path -LiteralPath $desktop -PathType Leaf)) {
    $desktopDirectory = Split-Path -Parent ([IO.Path]::GetFullPath($desktop))
    $installDirectory = Split-Path -Parent $desktopDirectory
    foreach ($candidate in @(
      (Join-Path $desktopDirectory 'resources\codex.exe'),
      (Join-Path $installDirectory 'resources\codex.exe'),
      (Join-Path $installDirectory 'codex.exe'),
      (Join-Path $desktopDirectory 'codex.exe')
    )) {
      if (Test-Path -LiteralPath $candidate -PathType Leaf) { return [IO.Path]::GetFullPath($candidate) }
    }
  }

  return $null
}

function Test-CodexUsageWindowsAppsPath([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
  try { $fullPath = [IO.Path]::GetFullPath($Path) } catch { return $false }
  return $fullPath -match '(?i)(?:^|[\\/])WindowsApps(?:[\\/]|$)'
}

# The usage reader may use an independently installed CLI. Queueing must use
# the CLI serving the connected desktop, even when launched from a shortcut.
function Resolve-CodexUsageDesktopQueueCliPath([int]$Port) {
  try {
    $owners = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter "LocalPort = $Port AND State = 2" -ErrorAction Stop |
      Where-Object { $_.LocalAddress -in @('127.0.0.1', '::1') } | Select-Object -ExpandProperty OwningProcess -Unique)
    if ($owners.Count -ne 1) { return $null }
    $owner = [int]$owners[0]
    $desktopProcesses = @(Get-CimInstance Win32_Process -Filter "Name = 'ChatGPT.exe' AND (ProcessId = $owner OR ParentProcessId = $owner)" -ErrorAction Stop)
    $desktop = @($desktopProcesses | Where-Object { $_.ProcessId -eq $owner -and $_.Name -eq 'ChatGPT.exe' -and $_.CommandLine -and $_.CommandLine -notmatch '(?:^|\s)--type(?:=|\s)' })
    if ($desktop.Count -ne 1) { return $null }
    # Recent desktops start app-server from an Electron Node utility instead of the main process.
    $parentIds = @($owner) + @($desktopProcesses | Where-Object {
      $_.ParentProcessId -eq $owner -and $_.Name -eq 'ChatGPT.exe' -and $_.ExecutablePath -and
      $_.ExecutablePath -eq $desktop[0].ExecutablePath -and
      $_.CommandLine -match '(?:^|\s)--type(?:=|\s+)utility(?=\s|$)' -and
      $_.CommandLine -match '(?:^|\s)--utility-sub-type(?:=|\s+)node\.mojom\.NodeService(?=\s|$)'
    } | Select-Object -ExpandProperty ProcessId)
    $parentFilter = ($parentIds | ForEach-Object { "ParentProcessId = $([int]$_)" }) -join ' OR '
    $children = @(Get-CimInstance Win32_Process -Filter "Name = 'codex.exe' AND ($parentFilter)" -ErrorAction Stop)
    # Match the CLI subcommand after the executable and global config flags.
    # Another child (e.g. exec-server) can mention app-server as an argument.
    $serverCommand = '^\s*(?:"[^"]+"|\S+)(?:\s+(?:-c|--config|--enable|--disable)\s+(?:"(?:[^"\\]|\\.)*"|\S+))*\s+app-server(?:\s+-|\s*$)'
    $servers = @($children | Where-Object {
      $_.ParentProcessId -in $parentIds -and $_.Name -eq 'codex.exe' -and $_.ExecutablePath -and
      [IO.Path]::GetFileName($_.ExecutablePath) -eq 'codex.exe' -and
      $_.CommandLine -match $serverCommand -and
      $_.CommandLine -notmatch '(?:^|\s)(?:proxy|daemon|generate-ts|generate-json-schema|help)(?=\s|$)'
    })
    if ($servers.Count -ne 1) { return $null }
    return Resolve-CodexUsageRunnableCliPath -CliPath $servers[0].ExecutablePath
  } catch {
    # Queue support is optional. Normal monitoring still works without CIM
    # permission, or if the desktop's process changed during discovery.
    return $null
  }
}

function Resolve-CodexUsageRunnableCliPath {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)]
    [string]$CliPath,
    [string]$MirrorRoot = (Join-Path $CodexUsageStateRoot 'runtime\codex-cli')
  )

  $sourcePath = [IO.Path]::GetFullPath($CliPath)
  if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) { throw "Codex CLI 不存在：$sourcePath" }
  if (-not (Test-CodexUsageWindowsAppsPath $sourcePath)) { return $sourcePath }

  $source = Get-Item -LiteralPath $sourcePath -ErrorAction Stop
  $identity = "$sourcePath|$($source.Length)|$($source.LastWriteTimeUtc.Ticks)"
  $identityBytes = [Text.Encoding]::UTF8.GetBytes($identity)
  $hasher = [Security.Cryptography.SHA256]::Create()
  try {
    $fingerprint = ([BitConverter]::ToString($hasher.ComputeHash($identityBytes))).Replace('-', '').ToLowerInvariant().Substring(0, 20)
  } finally {
    $hasher.Dispose()
    [Array]::Clear($identityBytes, 0, $identityBytes.Length)
  }

  $MirrorRoot = [IO.Path]::GetFullPath($MirrorRoot)
  $destination = Join-Path $MirrorRoot "codex-$fingerprint.exe"
  if ((Test-Path -LiteralPath $destination -PathType Leaf) -and (Get-Item -LiteralPath $destination).Length -eq $source.Length) {
    return $destination
  }

  New-Item -ItemType Directory -Force -Path $MirrorRoot | Out-Null
  $temporary = Join-Path $MirrorRoot ".$fingerprint-$([guid]::NewGuid().ToString('N')).tmp"
  try {
    $sourceStream = $null
    $destinationStream = $null
    try {
      $sourceStream = [IO.File]::Open($sourcePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
      $destinationStream = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
      $sourceStream.CopyTo($destinationStream, 1MB)
      $destinationStream.Flush()
    } finally {
      if ($destinationStream) { $destinationStream.Dispose() }
      if ($sourceStream) { $sourceStream.Dispose() }
    }
    # Windows transparently decompresses read-only executable images. Only
    # compress our new copy, never the Store package or the independent CLI.
    if ($source.Length -ge 1MB) {
      try {
        $compact = Join-Path ([Environment]::SystemDirectory) 'compact.exe'
        [void](Invoke-CodexUsageProcessWithTimeout -FilePath $compact -ArgumentLine ('/C /Q /EXE:XPRESS8K "' + $temporary + '"') -TimeoutMs 5000)
      } catch { Write-Verbose 'CLI mirror compression unavailable. Using the regular copy.' }
    }
    if ((Get-Item -LiteralPath $temporary -ErrorAction Stop).Length -ne $source.Length) { throw '复制后的 Codex CLI 大小不一致。' }
    Move-Item -LiteralPath $temporary -Destination $destination -Force
  } catch {
    throw "无法为 Microsoft Store 版 Codex 创建用户级 CLI 副本：$($_.Exception.Message)"
  } finally {
    Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
  }

  Get-ChildItem -LiteralPath $MirrorRoot -Filter 'codex-*.exe' -File -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -ne $destination -and $_.Name -match '^codex-[a-f0-9]{20}\.exe$' -and
      -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
    Remove-Item -Force -ErrorAction SilentlyContinue
  return $destination
}

function Get-CodexUsageState {
  foreach ($statePath in @($CodexUsageStatePath)) {
    if (-not (Test-Path -LiteralPath $statePath -PathType Leaf)) { continue }
    try { return Get-Content -LiteralPath $statePath -Raw -Encoding utf8 | ConvertFrom-Json } catch {}
  }
  return $null
}

# Read logs written by a live child process without hiding the original failure
# behind a sharing violation, missing file, or a null .Trim() call.
function Read-CodexUsageStartupLog([string]$Path, [int]$MaxCharacters = 4000) {
  $stream = $null
  $reader = $null
  try {
    if ([string]::IsNullOrWhiteSpace($Path) -or -not [IO.File]::Exists($Path)) { return '' }
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete)
    if ($stream.Length -gt ($MaxCharacters * 4)) { [void]$stream.Seek(-($MaxCharacters * 4), [IO.SeekOrigin]::End) }
    $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $true)
    $text = ([string]$reader.ReadToEnd()).Trim()
    if ($text.Length -gt $MaxCharacters) { $text = $text.Substring($text.Length - $MaxCharacters) }
    return $text
  } catch { return '(日志暂时不可读取；请稍后查看日志文件。)' }
  finally {
    if ($reader) { $reader.Dispose() }
    elseif ($stream) { $stream.Dispose() }
  }
}

function Get-CodexUsageStartupPhase([bool]$ProcessAlive, [bool]$Verified) {
  if (-not $ProcessAlive) { return 'failed' }
  if ($Verified) { return 'ready' }
  return 'waiting-ui'
}

function Get-CodexUsageStartupFailure([int]$ProcessId, $ExitCode, [string]$StderrPath, [string]$StdoutPath) {
  $detail = Read-CodexUsageStartupLog $StderrPath
  if ([string]::IsNullOrWhiteSpace($detail)) { $detail = Read-CodexUsageStartupLog $StdoutPath }
  if ([string]::IsNullOrWhiteSpace($detail)) { $detail = '日志为空，后台未留下进一步错误信息。' }
  return "监视器后台已退出（PID $ProcessId，退出码 $ExitCode）。$detail 日志：$StderrPath"
}

function Stop-CodexUsagePreviousInjectors($PreviousInjectors, [int]$KeepProcessId, [bool]$Verified) {
  # Never retire the healthy previous runtime until the replacement itself has
  # produced a fresh heartbeat. Recheck command-line ownership to avoid PID reuse.
  if (-not $Verified) { return }
  if (-not (Get-CodexUsageInjectorById $KeepProcessId)) { return }
  foreach ($previous in @($PreviousInjectors)) {
    if ($previous.ProcessId -eq $KeepProcessId) { continue }
    $live = Get-CodexUsageInjectorById $previous.ProcessId
    if ($live -and $live.InjectorPath -eq $previous.InjectorPath -and $live.Port -eq $previous.Port) {
      Stop-Process -Id $live.ProcessId -Force -ErrorAction SilentlyContinue
    }
  }
}

function Get-CodexUsageInjectorPathFromCommandLine([string]$CommandLine) {
  if (-not $CommandLine -or $CommandLine -notmatch '(?i)(?:^|\s)--watch(?:\s|$)') { return $null }
  $match = [regex]::Match($CommandLine, '(?i)(?:"(?<quoted>[^\"]*[\\/]scripts[\\/]injector\.mjs)"|(?<plain>\S*[\\/]scripts[\\/]injector\.mjs))')
  if (-not $match.Success) { return $null }
  $value = if ($match.Groups['quoted'].Success) { $match.Groups['quoted'].Value } else { $match.Groups['plain'].Value }
  try { return [IO.Path]::GetFullPath($value) } catch { return $null }
}

function Test-CodexUsagePackagePath([string]$InjectorPath) {
  if (-not $InjectorPath) { return $false }
  try {
    $full = [IO.Path]::GetFullPath($InjectorPath)
    if ([IO.Path]::GetFileName($full) -ine 'injector.mjs') { return $false }
    $scripts = Split-Path -Parent $full
    $package = Split-Path -Parent $scripts
    foreach ($relative in @(
      'VERSION',
      'assets\usage-constants.js', 'assets\usage-i18n.js', 'assets\usage-placement.js', 'assets\usage-inject.js',
      'scripts\auto-updater.mjs', 'scripts\auto-update.ps1', 'scripts\usage-client.mjs', 'scripts\usage\scheduling.mjs', 'scripts\monitor-utils.ps1'
    )) {
      if (-not (Test-Path -LiteralPath (Join-Path $package $relative) -PathType Leaf)) { return $false }
    }
    return $true
  } catch { return $false }
}

function Get-CodexUsageInjectorProcesses {
  try {
    foreach ($process in Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction Stop) {
      $commandLine = [string]$process.CommandLine
      $injectorPath = Get-CodexUsageInjectorPathFromCommandLine $commandLine
      if (-not $injectorPath -or -not (Test-CodexUsagePackagePath $injectorPath)) { continue }
      $port = 0
      $match = [regex]::Match($commandLine, '(?i)(?:^|\s)--port(?:=|\s+)(\d+)(?:\s|$)')
      if ($match.Success) { [void][int]::TryParse($match.Groups[1].Value, [ref]$port) }
      [pscustomobject]@{
        ProcessId = [int]$process.ProcessId
        ParentProcessId = [int]$process.ParentProcessId
        InjectorPath = $injectorPath
        Port = $port
        CommandLine = $commandLine
      }
    }
  } catch {}
}

function Get-CodexUsageInjectorById([int]$ProcessId) {
  if ($ProcessId -le 0) { return $null }
  return Get-CodexUsageInjectorProcesses | Where-Object { $_.ProcessId -eq $ProcessId } | Select-Object -First 1
}

function Test-CodexUsageReusableInjector($State, $InjectorProcess, [string]$InjectorPath) {
  if (-not $State -or -not $InjectorProcess -or -not $InjectorPath) { return $false }
  $statePid = if ($State.PSObject.Properties['injectorPid']) { [int]$State.injectorPid } else { 0 }
  $statePath = if ($State.PSObject.Properties['injectorPath']) { [string]$State.injectorPath } else { '' }
  $stateVersion = if ($State.PSObject.Properties['runtimeVersion']) { [string]$State.runtimeVersion } else { '' }
  return $InjectorProcess.ProcessId -eq $statePid -and
    $InjectorProcess.InjectorPath -eq $InjectorPath -and
    $statePath -eq $InjectorPath -and
    $stateVersion -eq $CodexUsageVersion
}

function Get-CodexUsageTargets([int]$Port) {
  if ($Port -lt 1024 -or $Port -gt 65535) { return @() }
  foreach ($hostName in @('127.0.0.1', '[::1]', 'localhost')) {
    $response = $null
    $reader = $null
    try {
      $request = [Net.HttpWebRequest]::Create("http://${hostName}:$Port/json/list")
      $request.Proxy = $null
      $request.Timeout = 1000
      $response = $request.GetResponse()
      $reader = [IO.StreamReader]::new($response.GetResponseStream(), $CodexUsageUtf8)
      return @(($reader.ReadToEnd() | ConvertFrom-Json))
    } catch {} finally {
      if ($reader) { $reader.Dispose() }
      if ($response) { $response.Dispose() }
    }
  }
  return @()
}

function Test-CodexUsageCdpPort([int]$Port) {
  return [bool](Get-CodexUsageTargets $Port | Where-Object { $_.type -eq 'page' -and [string]$_.url -like 'app://*' })
}

function Wait-CodexUsageCdpPort([int]$Port, [int]$TimeoutSeconds = 180, [int]$PollMilliseconds = 400, $ProcessCandidate = $null, [int]$ProcessId = 0) {
  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  if (-not $ProcessCandidate -and $ProcessId -gt 0) {
    try {
      $launchedProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop
      if (-not $launchedProcess -or -not $launchedProcess.CreationDate) { return $false }
      $ProcessCandidate = [pscustomobject]@{ ProcessId = $ProcessId; CreationDate = $launchedProcess.CreationDate; Port = $Port }
    } catch { return $false }
  }
  if ($ProcessCandidate) {
    if (-not $ProcessCandidate.CreationDate -or $ProcessCandidate.ProcessId -le 0) { return $false }
    $createdAt = ([DateTime]$ProcessCandidate.CreationDate).ToUniversalTime()
    $deadline = $createdAt.AddSeconds($TimeoutSeconds)
  }
  do {
    if ($ProcessCandidate) {
      if ([DateTime]::UtcNow -ge $deadline) { return $false }
      try {
        $liveProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $([int]$ProcessCandidate.ProcessId)" -ErrorAction Stop
        if (-not $liveProcess -or -not $liveProcess.CreationDate -or
          ([DateTime]$liveProcess.CreationDate).ToUniversalTime() -ne $createdAt) { return $false }
      } catch { return $false }
    }
    if (Test-CodexUsageCdpPort $Port) { return $true }
    $remainingMilliseconds = [Math]::Ceiling(($deadline - [DateTime]::UtcNow).TotalMilliseconds)
    if ($remainingMilliseconds -le 0) { return $false }
    Start-Sleep -Milliseconds ([Math]::Min($PollMilliseconds, $remainingMilliseconds))
  } while ($true)
}

function Get-CodexUsageDesktopProcessState($Process, [DateTime]$Now = [DateTime]::UtcNow) {
  # Missing/inaccessible metadata must never authorize bypassing a live instance.
  if ([string]$Process.CommandLine -match '(?:^|\s)--type(?:=|\s)') { return 'helper' }
  if ($Process.HasWindow) { return 'running' }
  if (-not $Process.CreationDate) { return 'unknown' }
  $age = ($Now - ([DateTime]$Process.CreationDate).ToUniversalTime()).TotalSeconds
  if ($age -lt 0) { return 'unknown' }
  if ($age -lt 180) { return 'starting' }
  if ($Process.SuspendedThread) { return 'suspected-residual' }
  return 'background'
}

function Get-CodexUsageDesktopProcesses {
  $rows = @(Get-CimInstance Win32_Process -Filter "Name = 'ChatGPT.exe'" -ErrorAction Stop)
  foreach ($row in $rows) {
    if ([string]$row.CommandLine -match '(?:^|\s)--type(?:=|\s)') { continue }
    $snapshot = [pscustomobject]@{
      ProcessId = [int]$row.ProcessId; CreationDate = $row.CreationDate
      CommandLine = $row.CommandLine; HasWindow = $false; SuspendedThread = $false
      State = 'unknown'
    }
    try {
      $live = Get-Process -Id $row.ProcessId -ErrorAction Stop
      # CIM timestamps have microsecond precision; Process.StartTime has 100 ns.
      $liveTicks = $live.StartTime.ToUniversalTime().Ticks
      $cimTicks = ([DateTime]$row.CreationDate).ToUniversalTime().Ticks
      if (($liveTicks - ($liveTicks % 10)) -ne ($cimTicks - ($cimTicks % 10))) {
        $snapshot; continue
      }
      $snapshot.HasWindow = $live.MainWindowHandle -ne 0
      foreach ($thread in $live.Threads) {
        if ($thread.ThreadState -eq 'Wait' -and $thread.WaitReason -eq 'Suspended') {
          $snapshot.SuspendedThread = $true
        }
      }
      $snapshot.State = Get-CodexUsageDesktopProcessState $snapshot
    } catch {
      # It may have exited during discovery; refresh on the next launch attempt.
    }
    $snapshot
  }
}

function Get-CodexUsageBlockedLaunchMessage([object[]]$Processes) {
  $details = ($Processes | ForEach-Object { "PID $($_.ProcessId)：$($_.State)" }) -join '；'
  if (@($Processes | Where-Object State -eq 'suspected-residual').Count -gt 0) {
    return "检测到疑似挂起残留的 Codex 进程（无窗口，启动超过 180 秒且存在挂起线程）。即使看不到 Codex 窗口，残留进程也可能阻止监视器启动。`n$details`n请先正常退出可见的 Codex；若仍提示残留，请核对任务管理器中的进程 PID 后再处理。脚本未自动结束任何 Codex 进程。"
  }
  if (@($Processes | Where-Object State -eq 'starting').Count -gt 0) {
    return "Codex 进程正在启动，但尚未发现可用的监视端口。请等待启动完成后重试；若从原生入口启动，请正常退出后使用监视器快捷方式。`n$details"
  }
  return "检测到 Codex 窗口或后台进程，但没有可用的监视端口，无法在不中断会话的情况下补加端口。关闭窗口不一定会退出后台进程，请先正常退出 Codex，再点击 Codex Usage Monitor 快捷方式。`n$details`n脚本未自动结束任何 Codex 进程。"
}

function Get-CodexUsageProcessCdpCandidates {
  $candidates = [Collections.Generic.List[object]]::new()
  try {
    foreach ($process in Get-CimInstance Win32_Process -Filter "Name = 'ChatGPT.exe'" -ErrorAction Stop) {
      if ([string]$process.CommandLine -match '(?:^|\s)--type(?:=|\s)') { continue }
      $createdAt = $null
      if ($process.CreationDate) {
        try { $createdAt = ([DateTime]$process.CreationDate).ToUniversalTime() } catch {}
      }
      $processPorts = [Collections.Generic.HashSet[int]]::new()
      foreach ($match in [regex]::Matches([string]$process.CommandLine, '--remote-debugging-port(?:=|\s+)(\d+)')) {
        $candidate = 0
        if ([int]::TryParse($match.Groups[1].Value, [ref]$candidate) -and $candidate -ge 1024 -and $candidate -le 65535 -and $processPorts.Add($candidate)) {
          $candidates.Add([pscustomobject]@{ ProcessId = [int]$process.ProcessId; CreationDate = $createdAt; Port = $candidate })
        }
      }
    }
  } catch {}
  return $candidates.ToArray()
}

function Get-CodexUsageProcessCdpPorts {
  return @(Get-CodexUsageProcessCdpCandidates | Select-Object -ExpandProperty Port -Unique)
}

function Wait-CodexUsagePendingCdpPort([int]$TimeoutSeconds = 180, [int]$PollMilliseconds = 400, [int]$ExitGraceMilliseconds = 0) {
  $candidates = @(Get-CodexUsageProcessCdpCandidates)
  $now = [DateTime]::UtcNow
  $pending = @($candidates | Where-Object {
    $_.CreationDate -and $_.ProcessId -gt 0 -and $_.CreationDate -le $now -and
      $_.CreationDate.AddSeconds($TimeoutSeconds) -gt $now
  } | Sort-Object CreationDate -Descending)
  foreach ($candidate in $pending) {
    if (Wait-CodexUsageCdpPort -Port $candidate.Port -TimeoutSeconds $TimeoutSeconds -PollMilliseconds $PollMilliseconds -ProcessCandidate $candidate) {
      return $candidate.Port
    }
  }
  if (!$candidates.Count) { return 0 }
  # The port can disappear several seconds before the old main process exits.
  # Share one short grace period across old PIDs, never renew a startup timeout.
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $remaining = if ($pending.Count) { 0 } else { $ExitGraceMilliseconds }
  while ($true) {
    $current = @(Get-CodexUsageProcessCdpCandidates)
    # Both callers check all desktop processes again before allowing a launch.
    if (!$current.Count) { return 0 }
    $remaining = [Math]::Min([int]$remaining, [int]($ExitGraceMilliseconds - $timer.ElapsedMilliseconds))
    if ($remaining -le 0) { break }
    $delay = [Math]::Min([Math]::Max(1, $PollMilliseconds), $remaining)
    Start-Sleep -Milliseconds $delay
    $remaining -= $delay
  }
  if ($ExitGraceMilliseconds -gt 0) {
    foreach ($item in $current) {
      if (Test-CodexUsageCdpPort $item.Port) { return $item.Port }
    }
    $current = @(Get-CodexUsageProcessCdpCandidates)
    if (!$current.Count) { return 0 }
  }
  $details = ($current | Select-Object -First 3 | ForEach-Object { "PID $($_.ProcessId)，端口 $($_.Port)" }) -join '；'
  throw "Codex 调试端口未就绪（$details）。仍检测到 Codex 进程，可能正在退出或存在上次启动残留。脚本未结束 Codex，请正常退出后重试。"
}

function Test-CodexUsageTcpPortAvailable([int]$Port) {
  if ($Port -lt 1024 -or $Port -gt 65535) { return $false }
  $listener = $null
  try {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    $listener.Server.ExclusiveAddressUse = $true
    $listener.Start()
    return $true
  } catch {
    return $false
  } finally {
    if ($listener) { try { $listener.Stop() } catch {} }
  }
}

function Resolve-CodexUsageAvailablePort {
  [CmdletBinding()]
  param(
    [ValidateRange(1024, 65535)][int]$PreferredPort = 9335,
    [ValidateRange(1, 100)][int]$SearchCount = 20
  )
  for ($offset = 0; $offset -lt $SearchCount; $offset++) {
    $candidate = $PreferredPort + $offset
    if ($candidate -gt 65535) { break }
    if (Test-CodexUsageTcpPortAvailable $candidate) { return $candidate }
  }
  throw "从端口 $PreferredPort 开始的 $SearchCount 个本机端口均不可用。"
}

function Get-CodexUsageCdpCandidates {
  [CmdletBinding()]
  param(
    [ValidateRange(1024, 65535)][int]$PreferredPort = 9335,
    [int[]]$ProcessPorts = @(),
    [int]$ActiveFilePort = 0,
    [int]$StatePort = 0
  )

  $candidates = [Collections.Generic.List[int]]::new()
  foreach ($candidate in @($ProcessPorts) + @($ActiveFilePort, $StatePort, $PreferredPort, 9229, 9335)) {
    if ($candidate -lt 1024 -or $candidate -gt 65535) { continue }
    if (-not $candidates.Contains($candidate)) { $candidates.Add($candidate) }
  }
  return $candidates.ToArray()
}

function Resolve-CodexUsageCdpPort {
  [CmdletBinding()]
  param([ValidateRange(1024, 65535)][int]$PreferredPort = 9335)
  $processPorts = @(Get-CodexUsageProcessCdpPorts)
  $activeFilePort = 0
  $activePortPath = Join-Path $env:APPDATA 'Codex\DevToolsActivePort'
  if (Test-Path -LiteralPath $activePortPath -PathType Leaf) {
    [void][int]::TryParse([string](Get-Content -LiteralPath $activePortPath -TotalCount 1), [ref]$activeFilePort)
  }
  $state = Get-CodexUsageState
  $statePort = if ($state -and $state.port) { [int]$state.port } else { 0 }
  $candidates = Get-CodexUsageCdpCandidates -PreferredPort $PreferredPort -ProcessPorts $processPorts -ActiveFilePort $activeFilePort -StatePort $statePort
  foreach ($candidate in $candidates) { if (Test-CodexUsageCdpPort $candidate) { return $candidate } }
  return 0
}

function Get-CodexUsageUpdateIdentity([int]$Port) {
  # Bind a later update handoff to the desktop that owned this monitor.
  try {
    $apps = @(Get-CimInstance Win32_Process -Filter "Name = 'ChatGPT.exe'" -ErrorAction Stop | Where-Object {
      $_.CommandLine -notmatch '(?:^|\s)--type(?:=|\s)' -and
      $_.CommandLine -match "(?:^|\s)--remote-debugging-port(?:=|\s+)$Port(?:\s|$)"
    })
    if ($apps.Count -eq 1 -and $apps[0].ExecutablePath -match '\\WindowsApps\\OpenAI\.Codex_(\d+\.\d+\.\d+\.\d+)_[^\\]+__2p2nqsd0c76g0\\app\\ChatGPT\.exe$') {
      return @{ processId = [int]$apps[0].ProcessId; version = $Matches[1] }
    }
  } catch { return $null }
}

function Start-CodexUsagePackagedCodex {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)]
    [ValidateRange(1024, 65535)]
    [int]$Port,
    $Package = $null
  )
  $arguments = @(
    "--remote-debugging-port=$Port",
    '--remote-debugging-address=127.0.0.1',
    "--remote-allow-origins=http://127.0.0.1:$Port"
  )
  $desktopPath = $null
  if ($env:CODEX_USAGE_DESKTOP_PATH) {
    $desktopPath = [IO.Path]::GetFullPath($env:CODEX_USAGE_DESKTOP_PATH)
    if (-not (Test-Path -LiteralPath $desktopPath -PathType Leaf)) { throw "CODEX_USAGE_DESKTOP_PATH 不存在：$desktopPath" }
  } else {
    if (-not $package) { $package = Get-CodexUsageAppPackage }
    if (-not $package) { $desktopPath = Resolve-CodexUsageNonStoreDesktopPath }
  }
  if ($desktopPath) {
    $process = Start-Process -FilePath $desktopPath -ArgumentList $arguments -PassThru
    return [pscustomobject]@{ ProcessId = $process.Id; Port = $Port; AppUserModelId = $null }
  }
  $appUserModelId = $env:CODEX_USAGE_APP_USER_MODEL_ID
  if (-not $appUserModelId) {
    if (-not $package) { $package = Get-CodexUsageAppPackage }
    if (-not $package) { throw '未找到 Codex Store 应用包。可通过 CODEX_USAGE_APP_PACKAGE_NAME 或 CODEX_USAGE_DESKTOP_PATH 指定其他安装。' }
    $manifestPath = Join-Path $package.InstallLocation 'AppxManifest.xml'
    if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
      $manifest = [xml](Get-Content -LiteralPath $manifestPath -Raw)
    } else {
      $manifest = Get-AppxPackageManifest -Package $package
    }
    $applications = @($manifest.Package.Applications.Application)
    $application = $applications | Where-Object { [string]$_.Executable -match '(?i)ChatGPT\.exe$' } | Select-Object -First 1
    if (-not $application) { $application = $applications | Select-Object -First 1 }
    if (-not $application -or -not $application.Id) { throw '无法解析 Codex 应用入口。' }
    $appUserModelId = "$($package.PackageFamilyName)!$($application.Id)"
  }
  if (-not ('CodexUsageMonitorActivation.Launcher' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace CodexUsageMonitorActivation {
  [Flags] public enum ActivateOptions { None = 0, DesignMode = 1, NoErrorUI = 2, NoSplashScreen = 4 }
  [ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IApplicationActivationManager {
    [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, [MarshalAs(UnmanagedType.LPWStr)] string arguments, ActivateOptions options, out uint processId);
  }
  [ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] public class ApplicationActivationManager {}
  public static class Launcher {
    public static uint Activate(string id, string args) {
      var manager = (IApplicationActivationManager)new ApplicationActivationManager();
      uint processId;
      int result = manager.ActivateApplication(id, args, ActivateOptions.NoErrorUI, out processId);
      Marshal.ThrowExceptionForHR(result);
      return processId;
    }
  }
}
'@
  }
  $processId = [CodexUsageMonitorActivation.Launcher]::Activate($appUserModelId, ($arguments -join ' '))
  return [pscustomobject]@{ ProcessId = [int]$processId; Port = $Port; AppUserModelId = $appUserModelId }
}

function Write-CodexUsageState($State) {
  New-Item -ItemType Directory -Force -Path $CodexUsageStateRoot | Out-Null
  $temporary = "$CodexUsageStatePath.$PID.tmp"
  try {
    [IO.File]::WriteAllText($temporary, ($State | ConvertTo-Json -Depth 8), $CodexUsageUtf8)
    Move-Item -LiteralPath $temporary -Destination $CodexUsageStatePath -Force
  } finally { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
}

function Test-CodexUsagePlainDirectory([string]$Path) {
  $dir = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if (-not $dir.PSIsContainer) { return $false }
  while ($dir) {
    if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }
    $dir = $dir.Parent
  }
  return $true
}

function Remove-CodexUsageExpiredLogs($PreviousState) {
  try {
    if (-not (Test-CodexUsagePlainDirectory $CodexUsageStateRoot)) { return }
    $protected = foreach ($record in @($PreviousState, (Get-CodexUsageState))) {
      if ($record) { $record.stdoutPath; $record.stderrPath }
    }
    $cutoff = [DateTime]::UtcNow.AddDays(-7)
    foreach ($log in Get-ChildItem -LiteralPath $CodexUsageStateRoot -File -Filter 'injector-*.log') {
      if ($log.Name -notmatch '^injector-\d+-\d{17}(-error)?\.log$' -or
          $log.LastWriteTimeUtc -ge $cutoff -or $log.FullName -in $protected -or
          $log.LinkType -or ($log.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
      try {
        # Only retire a closed log, including when a second launcher is active.
        [IO.File]::Open($log.FullName, 'Open', 'Read', 'None').Dispose()
        Remove-Item -LiteralPath $log.FullName -ErrorAction Stop
      } catch { continue }
    }
  } catch { Write-Verbose "Skipping log maintenance: $($_.Exception.Message)" }
}

# Only fresh installs in the standard version directory get a receipt.
# An existing or manually modified installation is not an automatic cleanup target.
function Write-CodexUsageInstallReceipt([string]$Directory, [string[]]$Files) {
  $standard = Join-Path $env:LOCALAPPDATA "Programs\CodexUsageMonitor\$CodexUsageVersion"
  if ($Directory -ne $standard -or -not (Test-CodexUsagePlainDirectory $Directory)) { return }
  $receipts = Join-Path $CodexUsageStateRoot 'updates'
  New-Item -ItemType Directory -Path $receipts -Force | Out-Null
  if (-not (Test-CodexUsagePlainDirectory $receipts)) { return }
  $hashes = @{}
  foreach ($file in $Files) {
    $hashes[$file.Replace('/','\')] = (Get-FileHash -LiteralPath (Join-Path $CodexUsageRoot $file) -Algorithm SHA256).Hash
  }
  $receipt = Join-Path $receipts "installed-$CodexUsageVersion.json"
  $stream = [IO.File]::Open($receipt, 'CreateNew', 'Write', 'None')
  try {
    $bytes = $CodexUsageUtf8.GetBytes(($hashes | ConvertTo-Json -Compress))
    $stream.Write($bytes, 0, $bytes.Length)
  } finally { $stream.Dispose() }
}

function Remove-CodexUsagePristineVersion($Directory, $Receipt) {
  if ($Receipt.LinkType -or $Receipt.Length -gt 256KB -or -not (Test-CodexUsagePlainDirectory $Directory.FullName)) { return }
  $hashes = Get-Content -LiteralPath $Receipt.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
  if (-not $hashes.VERSION -or -not $hashes.'scripts\injector.mjs' -or -not $hashes.'config\package-files.json') { return }
  $dirs = @($Directory.FullName)
  $files = @()
  for ($i = 0; $i -lt $dirs.Count; $i++) {
    foreach ($item in Get-ChildItem -LiteralPath $dirs[$i] -Force -ErrorAction Stop) {
      if ($item.LinkType -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }
      $relative = $item.FullName.Substring($Directory.FullName.Length + 1)
      if ($item.PSIsContainer) {
        if (-not @($hashes.PSObject.Properties.Name | Where-Object { $_.StartsWith("$relative\") }).Count) { return }
        $dirs += $item.FullName
      } else {
        if (-not $hashes.PSObject.Properties[$relative] -or $item.Length -gt 64MB -or
            (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash -ne $hashes.$relative) { return }
        $files += $item.FullName
      }
    }
  }
  if ($files.Count -ne @($hashes.PSObject.Properties).Count -or
      [IO.File]::ReadAllText((Join-Path $Directory.FullName 'VERSION')).Trim() -ne $Directory.Name) { return }
  # Delete only the checked files. A newly arrived file prevents removing its directory.
  foreach ($file in $files) { [IO.File]::Delete($file) }
  for ($i = $dirs.Count - 1; $i -ge 0; $i--) { [IO.Directory]::Delete($dirs[$i], $false) }
  [IO.File]::Delete($Receipt.FullName)
}

function Remove-CodexUsageSupersededVersions([string]$PreviousVersion) {
  $base = Join-Path $env:LOCALAPPDATA 'Programs\CodexUsageMonitor'
  $receipts = Join-Path $CodexUsageStateRoot 'updates'
  if ($CodexUsageRoot -ne (Join-Path $base $CodexUsageVersion) -or
      $PreviousVersion -notmatch '^\d+\.\d+\.\d+$' -or [version]$PreviousVersion -ge [version]$CodexUsageVersion -or
      -not (Test-CodexUsagePlainDirectory $receipts) -or -not (Test-CodexUsagePlainDirectory $CodexUsageRoot)) { return }
  $runtime = Get-CodexUsageState
  if (-not $runtime -or $runtime.startupPhase -ne 'ready' -or -not $runtime.startupVerifiedAt -or
      $runtime.injectorPath -ne (Join-Path $CodexUsageRoot 'scripts\injector.mjs') -or
      -not (Test-Path -LiteralPath (Join-Path $base "$PreviousVersion\scripts\injector.mjs") -PathType Leaf)) { return }
  $active = $null
  foreach ($directory in Get-ChildItem -LiteralPath $base -Directory -ErrorAction Stop) {
    if ($directory.Name -notmatch '^\d+\.\d+\.\d+$' -or [version]$directory.Name -ge [version]$PreviousVersion) { continue }
    $receipt = Join-Path $receipts "installed-$($directory.Name).json"
    if (-not (Test-Path -LiteralPath $receipt -PathType Leaf)) { continue }
    if (-not $active) {
      $active = Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='pwsh.exe' OR Name='powershell.exe'" -Property CommandLine -ErrorAction Stop
      if (-not $active) { return }
    }
    $prefix = $directory.FullName + '\'
    if ($active | Where-Object { ([string]$_.CommandLine).Replace('/','\').IndexOf($prefix, [StringComparison]::OrdinalIgnoreCase) -ge 0 }) { continue }
    try { Remove-CodexUsagePristineVersion $directory (Get-Item -LiteralPath $receipt) }
    catch { Write-Verbose "Skipping old monitor version: $($_.Exception.Message)" }
  }
}

function Complete-CodexUsagePendingUpdate([string]$InjectorPath) {
  $updatePath = Join-Path $CodexUsageStateRoot 'update-state.json'
  if (-not (Test-Path -LiteralPath $updatePath -PathType Leaf)) { return }
  $temporary = "$updatePath.$PID.tmp"
  try {
    $update = Get-Content -LiteralPath $updatePath -Raw | ConvertFrom-Json
    if ($update.status -ne 'waiting-ui' -or $update.installedVersion -ne $CodexUsageVersion -or $update.installedInjectorPath -ne $InjectorPath) { return }
    $previousVersion = $update.currentVersion
    $update.status = 'installed'
    $update.currentVersion = $CodexUsageVersion
    $update.checkedAt = (Get-Date).ToUniversalTime().ToString('o')
    [IO.File]::WriteAllText($temporary, ($update | ConvertTo-Json), $CodexUsageUtf8)
    Move-Item -LiteralPath $temporary -Destination $updatePath -Force
    try { Remove-CodexUsageSupersededVersions $previousVersion }
    catch { Write-Verbose "Skipping version maintenance: $($_.Exception.Message)" }
  } catch { Write-Warning "更新状态记录失败：$($_.Exception.Message)" }
  finally { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
}
