# 故障排查指南

本文档提供 Codex Usage Monitor 的日志位置、动态端口检查和常见恢复步骤。优先采用只读检查，不要直接修改 WindowsApps、`app.asar`、Codex 登录文件或模型配置。

## 1. 点击快捷方式没有反应

1. 正常退出已经打开的 Codex。
2. 检查 Node.js：

   ```powershell
   node -v
   ```

3. 确认版本为 22 或更高。
4. 从当前版本目录重新运行安装器：

   ```powershell
   pwsh -NoProfile -File .\install.ps1
   ```

隐藏启动器会把脚本缺失、启动异常或非零退出码写入：

```text
%LOCALAPPDATA%\CodexUsageMonitor\launcher-error.log
```

## 2. Codex 启动但没有监视栏

如果没有打开窗口却提示无法补加监视端口，可能仍有 Codex 后台进程。启动器会忽略 `--type` 标记的辅助进程，并区分有窗口、启动中、后台运行和疑似挂起残留。无窗口、启动超过 180 秒且存在挂起线程时，会提示疑似残留并列出 PID；这不是自动终止进程的依据。先正常退出 Codex，仍有残留时核对任务管理器中的 PID 后再处理。具体原因也会保存到 `launcher-error.log`，脚本不会自动结束 Codex。

必须从桌面的 `Codex Usage Monitor` 快捷方式启动。原生 Codex 图标不会开放 CDP 端口。

刚退出 Codex 就点快捷方式时，如果旧进程仍在关闭、端口已经断开，启动器会给旧进程最多 8 秒退出。进程退出后会在同一次点击中继续启动，端口恢复时直接复用。仍有进程且端口不可用时，启动器会提示检查进程，不会强制结束它。

新进程的 180 秒启动期限从进程创建时算起。后台进程已运行、页面仍在加载时会保留后台继续重试，不会因面板尚未出现就停止。读取实际动态端口：

```powershell
$state = Get-Content -Raw -LiteralPath "$env:LOCALAPPDATA\CodexUsageMonitor\state.json" | ConvertFrom-Json
$state.port
```

检查 CDP 是否可连接：

```powershell
Invoke-RestMethod "http://127.0.0.1:$($state.port)/json/list"
```

首选端口被占用时，启动器会自动选择后续可用端口，因此不要硬编码历史端口。

`state.json` 中的 `startupPhase` 为 `waiting-ui` 时表示后台仍在等待页面连接，`ready` 表示已验证指定后台进程的心跳；这不代表每个数据源的网络请求都已成功。启动验证只读，不会重新注入面板。CDP 仍可访问但尚无可用页面时，后台继续等待；CDP 连续不可访问 180 秒后才退出，避免关闭 Codex 后残留后台。

如果监视栏显示“监视器已断连”，展开面板会保留旧数据并标注连接中断。已有 CDP 端口时，双击桌面专用快捷方式即可重新连接，无需关闭 Codex；仅有残留面板不能证明后台还在运行。后台真正退出时，启动诊断会记录进程和退出信息，不再被空日志的空值错误覆盖。

## 3. Codex 更新后监视栏消失或位置异常

如果监视栏盖住 Dot 的消息输入框，先比较 `state.json` 的 `runtimeVersion` 和桌面快捷方式指向的版本。更新快捷方式后，已打开的窗口可能仍在运行旧版监视器。如果当前窗口已开启 CDP，双击新版快捷方式即可在原会话中切换监视器。打开 Dot 时监视栏应消失，切回普通任务后应恢复。

从监视器快捷方式启动后，Codex 内的「更新并重启」和空闲时自动更新均可触发恢复。原端口恢复后，监视器可以直接重新连接。额外的恢复流程仅适用于 Windows 打包版，要求旧进程退出前留下本次更新的交接记录，且系统已注册同一应用的更高版本。监视器最多等待到交接后的第 150 秒，不会因普通退出而重新打开 Codex。

若新版还没启动，监视器会尝试带端口启动它。若新版已启动且端口改变，监视器会重新定位端口。若新版没有打开端口，监视器会检查主进程和任务状态。近期任务仍在运行、更新后已有新任务、队列中有消息或状态无法确认时，会跳过重开。

**请让 Codex 保持在前台。** 手动点「更新并重启」后，如果新窗口的更新编号与交接记录一致，监视器会在确认窗口就绪、任务空闲后立即请求正常退出，跳过 8 秒提示。后台自动更新或新窗口没有更新编号时，仍会显示 8 秒可取消提示，点「确定」即可提前继续。

关闭最后一个窗口可能只会把应用隐藏到托盘。监视器会再次核对窗口和任务状态，在目标窗口处于前台时用 `Ctrl+Q` 请求正常退出一次。如果 Codex 弹出退出确认，请自行选择。监视器最多等待 90 秒，受上述 150 秒总时限约束。进程一退出就尝试重新打开，不会代点确认或强制结束进程。

可在 `%LOCALAPPDATA%\CodexUsageMonitor\desktop-recovery.log` 查看恢复结果。日志使用 UTC 时间。`no-matching-handoff` 表示未找到匹配的更新记录，普通退出时也可能出现。`worker-requested` 表示已请求恢复，`worker-started` 表示恢复脚本已执行。`package-retry` 和 `connect-retry` 表示正在重试版本检查或端口连接。

新版 Codex 可能带着 `--codex-update-attempt` 参数重启。监视器只接受与旧进程交接记录一致的更新编号。带聊天链接、其他参数或编号不一致的窗口会保留原状。`unconfirmed reason=...` 记录未通过的检查，`changed reason=...` 表示提示期间窗口状态发生变化。日志不记录完整启动参数。

`quit-skipped` 表示没有成功发出退出请求，例如 `not-foreground` 表示 Codex 不在前台。`quit-requested` 表示已发出请求，`quit-completed` 表示进程已退出，`quit-timeout` 表示等待期内进程仍在运行。`busy-or-unknown` 表示任务忙或无法确认，`cancelled` 表示取消了监视器的重开提示。

`launched` 和 `reconnected` 表示已启动或已尝试重连，请结合 `state.json` 的 `startupPhase` 确认连接。同一后台重新连上新窗口后，`identity-refreshed` 表示已记下新进程和版本。若恢复跳过且监视栏未显示，等任务结束后从 Codex 菜单退出或按 `Ctrl+Q`，再使用监视器快捷方式。

Codex 更新可能改变 Composer DOM。先检查：

- `%LOCALAPPDATA%\CodexUsageMonitor\state.json` 中的 `runtimeVersion`、`port` 和 `injectorPid`。
- `injectorPid` 对应进程是否仍在运行。
- CDP `/json/list` 是否仍能看到 Codex 页面。
- 监视器日志是否出现 `insufficient-composer-width`、`composer-not-found` 或注入异常。

只替换监视器后台、不重启 Codex：

```powershell
pwsh -NoProfile -File .\scripts\start-monitor.ps1 -Port <实际端口> -Replace
```

不要反复重装或强制关闭当前 Codex；先确认是启动失败、端口变化还是页面布局不兼容。

## 4. 官方订阅指示灯反复变红

红色表示已有数据因本次官方请求失败而暂时过期，不代表额度耗尽。可能原因包括：

- 本机 app-server 暂时未响应。
- 独立 Codex CLI 与桌面捆绑 CLI 版本不兼容。
- Microsoft Store 更新后运行时副本需要刷新。
- 网络或本机代理临时异常。

监视器优先使用用户设置的 `CODEX_USAGE_CODEX_PATH`，其次查找本机已有的独立 CLI。需要调用 WindowsApps 中的 CLI 时，监视器会先将它复制到 `%LOCALAPPDATA%\CodexUsageMonitor\runtime\codex-cli`。创建新副本时会尝试使用 Windows 的 XPRESS8K 压缩，不支持压缩时仍可使用普通副本。首次复制需要容纳完整文件的临时空间。可在文件属性里查看实际占用空间。不会压缩原始程序或改动现有镜像。

## 5. API Key 重启后失败

检查下列文件是否存在，不要输出文件内容：

```text
%LOCALAPPDATA%\CodexUsageMonitor\provider.json
%LOCALAPPDATA%\CodexUsageMonitor\api-key.dpapi
```

DPAPI 凭据只能由保存时的 Windows 用户在同一台电脑上解密。换用户、换电脑或删除本地状态后需要重新配置。

如果显示“请求受限”，说明用量接口返回 `HTTP 429`，不等于 Key 失效。等待 60、120、240 或 300 秒自动重试，避免反复重启、手动刷新或重复保存配置。

## 6. API 账户请求失败

确认：

- 用户 ID 是数字。
- Base URL 与服务商公开文档一致。
- 访问令牌是完整单行文本。
- 账户接口返回 JSON。
- 远程接口使用 HTTPS。

不要把真实令牌、完整私有响应或用户 ID 发到聊天或提交到仓库。需要适配字段时，只提供公开文档或脱敏后的响应结构。

## 7. 设置没有记住

显示项和六个界面开关保存在：

```text
%LOCALAPPDATA%\CodexUsageMonitor\ui-settings.json
```

文件应只包含白名单设置，不包含账号凭据。如果设置文件损坏，后台会回退到安全默认值：“7天剩余”和“当前会话累计 Token”。

## 8. 额度恢复后没有自动续跑

确认原任务展开面板中的“额度恢复续跑”已开启，并检查：

- 原任务是否明确以官方 `usage_limit_exceeded` 结束。
- 耗尽事件之后，官方查询是否已返回同一账户、同一受阻周期的新百分比。启用 30 秒刷新时，通常需等下一次 30 秒轮询，默认间隔为 60 秒。
- 若提示无法确认原账号，检查是否切换了账号或工作区。只有登录文件标记可用时，凭据轮换也可能让旧等待失去可验证的关联。
- 原任务是否已经停止运行；监视器会按任务 ID 发送，无需停留在原任务页面。可见输入框内容不会阻止内部续跑请求。
- 是否已经手动发送了新消息；手动开始新一轮会取消旧的自动等待。
- “续跑发送内容”是否为非空单行文本；留空或填写无效内容时会恢复默认值“继续”。

Windows 版 Codex Desktop `26.1106.6628.0` 支持按任务 ID 写入官方队列。显示「已排队」时，桌面已收到续跑消息；已加载且空闲的原任务通常会在约 10 秒内取走它。若任务已卸载，重新打开原对话可让桌面处理该队列。已有其他排队消息时，监视器会先等待，避免重复接续。若显示「桌面请求客户端不可用」，可从监视器快捷方式重新启动并确认原对话仍能打开。

等待状态保存在 `%LOCALAPPDATA%\CodexUsageMonitor\auto-resume-state.json`，记录事件和任务 ID、账户指纹、受阻窗口、时间与发送状态。自定义发送内容保存在 `ui-settings.json`。若桌面发送通道不可用，监视器保留等待并稍后重试。若提示发送回执未确认，请打开原任务查看是否已开始新一轮；监视器会停止自动重发该事件。

## 9. 安全软件拦截

项目没有编译 EXE、自启动服务或下载器，但隐藏 PowerShell、Node 后台进程和 CDP 参数可能触发启发式检测。添加相关行为放行，或直接关闭杀毒软件。

检查安全软件隔离记录后，重新运行 `install.ps1` 并验证桌面快捷方式。

## 10. 旧版本和日志保留

监视器自动更新并验证新版本启动成功后，保留新版及升级前的版本。更早的版本只有在默认安装目录中、具备首次安装时记录的文件校验值、内容完整且未被改动时才会清理。未记录校验值的旧安装、含额外文件或链接的目录以及检测到仍在使用的版本会保留。

成功启动新的监视器后台时，自动清理超过 7 天且已关闭的 `injector-*.log`，保留当前和上次启动关联的日志。此操作不会删除设置、用量历史或长期归档。

## 11. 完整测试

在源码目录运行：

```powershell
npm ci
pwsh -NoProfile -File .\tests\run-tests.ps1
```

测试包括协议解析、UI 生命周期、设置持久化、额度恢复状态机、Codex Desktop 输入发送保护、DPAPI、配置校验、启动器、安全扫描和发布包白名单。如果完整测试通过但实时界面异常，应继续检查动态 CDP 端口和当前 Codex DOM。
