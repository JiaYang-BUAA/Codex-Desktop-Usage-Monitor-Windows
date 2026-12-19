# Codex Usage Monitor for Windows

[![最新正式版](https://img.shields.io/github/v/release/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows)](https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/releases/latest)
[![Windows CI](https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/actions/workflows/ci.yml/badge.svg)](https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/actions/workflows/ci.yml)

**在 Codex 输入框旁看剩余额度和 Token 用量。长任务因额度耗尽中断，还能在额度恢复后自动续跑。**

![Codex 输入框旁的监视条，显示会话 Token、5 小时和 7 天剩余额度以及输出速度](docs/images/monitor-collapsed.png)

查看官方订阅和本机用量 **无需 API Key**。本项目是非官方项目。

[让 Codex 帮我安装](#1-三步开始使用) · [下载正式版](https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/releases/latest) · [更新日志](CHANGELOG.md)

## 点开监视条，查看用量和速度

![v3.3.8 展开面板，包含本会话、官方订阅、社区重置预测和近 7 天小时活跃度热图](docs/images/monitor-expanded.png)

*以上为 v3.3.8 界面，使用演示数据。勾选的指标会显示在输入框旁，面板底部可切换四张用量图表。*

| 常见问题 | 面板里能看到什么 |
| --- | --- |
| **额度还够吗？** | 直接读取 Codex 的 5 小时和 7 天剩余额度、重置时间，以及免费重置次数和最早到期时间。 |
| **刚才那轮用了多少？** | 对照上次回答和整个会话的 Token 用量与缓存命中率。多窗口分别统计任务用量，共享账号额度。 |
| **回答慢在哪里？** | 分开看首字延迟、估算的正文输出速度和整轮平均速度。 |
| **哪天、几点最忙？** | 近 7 天的小时热图、每日 Token、Token 构成和缓存命中率。点「历史」回看近 30 天的用量和额度变化。 |
| **额度用完了怎么办？** | 为长任务开启[额度恢复续跑](#3-额度恢复续跑什么时候触发)，恢复后自动向原对话发送「继续」或自定义消息。 |

<details>
<summary>查看极简模式</summary>

![极简模式隐藏指标名称，只显示 Token 用量、剩余百分比和输出速度](docs/images/monitor-minimal.png)

</details>

## 看一次请求，或回顾近 30 天

- **会话标题旁的「上下文」** 可以查看当前对话的 Token 构成、缓存、耗时、上下文占用和工具调用。切换「请求 / 轮次」，点击时间线上的柱子查看明细。按 Esc 或点「对话」回到原来的聊天。
- **侧边栏的「用量统计」** 可以按日期查看 Token 趋势、活跃热力图、项目与模型排行、订阅额度和会话明细。入口在「插件」或「自动化」下方。再次点击或按 Esc 可关闭。

输入框旁的监视条和设置入口保持不变。打开统计页时才汇总本机日志，首次加载时间取决于日志大小。只在本机处理，缺少日志的会话可能无法计入。上下文页只分析当前会话，最近一次请求的输入量用于估算上下文占用。

<details>
<summary>查看两个页面的演示图</summary>

![会话标题旁的对话和上下文标签](docs/images/conversation-tabs.png)

![会话上下文的请求时间线和轮次明细](docs/images/session-context.png)

![用量统计的趋势、排行和会话明细](docs/images/usage-dashboard.png)

*演示图来自 PR #20，使用虚构数据。入口位置和控件以实际版本为准。*

</details>

## 1. 三步开始使用

1. 把下面这句话发给已登录的 Windows 版 Codex。

   ```text
   请帮我安装 https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows 的最新正式版，按仓库 AGENTS.md 操作，验证桌面快捷方式，保留当前 Codex 会话。
   ```

2. 安装完成后，正常退出 Codex。
3. 从桌面的 **Codex Usage Monitor** 快捷方式启动。以后也用这个入口，原生图标不会启动监视器。

<details>
<summary>系统要求与手动安装</summary>

支持 Windows 10/11 的 Microsoft Store 版和非 Store 版 Codex。需要 Node.js 22+，推荐 PowerShell 7。

下载并解压[最新正式版](https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/releases/latest)的 Windows ZIP，在解压目录运行 `pwsh -NoProfile -File .\install.ps1`，然后按上面的第 2、3 步启动。详见[安装与验证说明](AGENTS.md)。

监视器通过本机回环地址连接 Codex，不修改应用文件、登录信息或模型配置。遇到安全软件拦截时，请先核对下载来源和拦截记录，切勿直接关闭杀毒软件。

</details>

## 2. 把常看的数字留在输入框旁

点击监视条展开面板，**按想要的顺序勾选指标**，再点一次收起。鼠标悬停在名称或数值上，就能看到来源和计算方法。

- **日常使用**　勾选「7 天剩余」「重置时间」「当前会话累计 Token」。
- **观察长任务**　加上「上次回答消耗 Token」「自动压缩上下文次数」和「额度恢复续跑」。勾选只会固定开关。

在「官方订阅 → 设置」里可切换普通模式（最多 8 项）或极简模式（最多 14 项），开启倒计时可视化、自动更新，或把订阅和 API 的刷新间隔从 60 秒改为 30 秒。

## 3. 额度恢复续跑什么时候触发

**每个对话单独开启，默认关闭。** 在「本会话」里打开右侧开关，任务已因额度耗尽中断时也能开启。

监视器运行时，以下三个条件都满足才会向**原对话**发送一次「继续」或自定义消息。

1. 原任务因官方额度耗尽（`usage_limit_exceeded`）停止，之后没有开始新一轮。
2. 同一账号的新读数确认受限周期已恢复，其他主额度窗口也有剩余。即使 5 小时额度已满，周额度仍为零时也会继续等。
3. Codex 可以接收消息。支持官方队列时，会先等已有消息处理完。

手动开始新一轮或关闭开关会取消等待。倒计时归零和社区预测都不会触发续跑。[查看排队与重试说明](docs/troubleshooting.md#8-额度恢复后没有自动续跑)

<details>
<summary>更多数据源与读数说明</summary>

- **官方订阅**　「今日 Token」统计本机订阅用量，「近7天 Token」和累计值以官方汇总为基准。Pro 的 5 小时项显示 `--`，请看 7 天窗口。红灯表示本次读取失败，显示的可能是上次成功值。
- **社区预测**　[Codex Reset Observatory](https://github.com/gussuri/codex-reset-observatory) 提供重置概率、预告和 Tibo 动态（`latestTiboActivity`），仅供参考。
- **第三方 API**　默认隐藏。API 账户可查账户余额和请求日志，首次配置需服务地址、数字用户 ID、访问令牌和累计 Token 基准。API Key 可查单个密钥的限额、到期时间和请求状态，取决于服务商接口。请在[本机配置面板](docs/images/configure-api-key.png)填写密钥，由 Windows DPAPI 加密保存，切勿发到聊天里。

</details>

[指标与计算方法](docs/data-sources.md) · [启动与更新排障](docs/troubleshooting.md) · [反馈问题](https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/issues)

## 贡献者

<table>
  <tr>
    <td align="center" valign="top" width="25%">
      <a href="https://github.com/jhaoclass">
        <img src="https://avatars.githubusercontent.com/u/127275417?s=128" width="64" height="64" alt="jhaoclass"><br>
        <strong>@jhaoclass</strong>
      </a><br>
      会话上下文<br>与侧边栏用量统计<br>
      <a href="https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/pull/20">PR #20</a>
    </td>
    <td align="center" valign="top" width="25%">
      <a href="https://github.com/Cheap-Cheer">
        <img src="https://avatars.githubusercontent.com/u/111098017?s=128" width="64" height="64" alt="Cheap-Cheer"><br>
        <strong>@Cheap-Cheer</strong>
      </a><br>
      修复 Dot 输入框遮挡<br>并补充回归测试<br>
      <a href="https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/pull/17">PR #17</a>
    </td>
    <td align="center" valign="top" width="25%">
      <a href="https://github.com/Peytonlukm">
        <img src="https://avatars.githubusercontent.com/u/274372511?s=128" width="64" height="64" alt="Peytonlukm"><br>
        <strong>@Peytonlukm</strong>
      </a><br>
      支持识别英文输入框<br>Work with ChatGPT<br>
      <a href="https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/pull/13">PR #13</a>
    </td>
    <td align="center" valign="top" width="25%">
      <a href="https://github.com/arccat-114">
        <img src="https://avatars.githubusercontent.com/u/214633032?s=128" width="64" height="64" alt="arccat-114"><br>
        <strong>@arccat-114</strong>
      </a><br>
      改进 PowerShell 7 下的<br>商店版 Codex 检测<br>
      <a href="https://github.com/JiaYang-BUAA/Codex-Desktop-Usage-Monitor-Windows/pull/7">PR #7</a>
    </td>
  </tr>
</table>

---

由 [+羊](https://github.com/JiaYang-BUAA) 发起和维护，[Codex](https://github.com/codex) 协作开发。运行时注入思路源自 [Fei-Away/Codex-Dream-Skin](https://github.com/Fei-Away/Codex-Dream-Skin)。[MIT License](LICENSE) · [第三方说明](NOTICE.md)
