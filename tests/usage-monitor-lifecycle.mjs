import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { normalizeUsageView, toOfficialUsageSource, toSessionUsageSource } from "../scripts/usage-client.mjs";
import { mergeUiSettingsEdit } from "../scripts/ui-settings.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const version = (await fs.readFile(path.join(root, "VERSION"), "utf8")).trim();
const payload = (await Promise.all([
  "usage-news-link.cjs",
  "usage-constants.js",
  "usage-i18n.js",
  "usage-placement.js",
  "usage-history.js",
  "usage-pricing.cjs",
  "usage-details.js",
  "usage-dashboard.js",
  "usage-inject.js",
].map((name) => fs.readFile(path.join(root, "assets", name), "utf8")))).join("\n");

const composerMarkup = (withApproval = true) => `
  <div class="composer-surface-chrome" style="position: relative">
    <div contenteditable="true"></div>
    <button aria-label="添加文件等内容"></button>
    ${withApproval ? '<button style="color: rgb(70, 80, 90); font-size: 14px">替我审批</button>' : ""}
    <button>5.6 Sol 极高</button>
    <button aria-label="听写"></button>
    <button aria-label="发送"></button>
  </div>`;

const updatedComposerMarkup = () => `
  <div class="_ComposerLayoutRoot_2av5p_3" style="position: relative">
    <div class="_ComposerLayoutBody_2av5p_179">
      <div class="contents">
        <div class="_ComposerLayoutFooter_2av5p_335">
          <div contenteditable="true"></div>
          <button aria-label="添加文件等内容"></button>
          <button aria-label="权限"></button>
          <button>5.6 Sol 极高</button>
          <button aria-label="听写"></button>
          <button aria-label="发送"></button>
        </div>
      </div>
    </div>
  </div>`;

const dom = new JSDOM(`<!doctype html>
<html>
  <head></head>
  <body>
    <div id="composer-overflow-root" style="overflow: auto; width: 700px">
      <div id="composer-wrapper" style="position: relative">${composerMarkup()}</div>
    </div>
  </body>
</html>`, {
  pretendToBeVisual: true,
  runScripts: "outside-only",
  url: "https://codex.local/",
});

const { window } = dom;
window.Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
  const value = (() => {
    if (this.id === "composer-wrapper" || this.matches('.composer-surface-chrome, [class*="ComposerLayoutRoot"]')) return { x: 100, y: 100, width: 700, height: 100 };
    if (this.id === "codex-usage-monitor") return { x: 234, y: 164, width: 380, height: 28 };
    if (this.matches('[contenteditable="true"]')) return { x: 112, y: 112, width: 676, height: 44 };
    const text = `${this.getAttribute?.("aria-label") || ""} ${this.textContent || ""}`;
    if (/添加/.test(text)) return { x: 108, y: 164, width: 28, height: 28 };
    if (/(?:替我审批|请求批准|完全访问(?:权限)?|自定义(?:\s*\(config\.toml\))?)/.test(text)) return { x: 141, y: 164, width: 85, height: 28 };
    if (/权限/.test(text)) return { x: 141, y: 164, width: 28, height: 28 };
    if (/5\.6/.test(text)) return { x: 622, y: 164, width: 105, height: 28 };
    if (/听写/.test(text)) return { x: 728, y: 164, width: 28, height: 28 };
    if (/(?:发送|停止)/.test(text)) return { x: 764, y: 164, width: 28, height: 28 };
    return { x: 0, y: 0, width: 0, height: 0 };
  })();
  return { ...value, right: value.x + value.width, bottom: value.y + value.height };
};

const now = Date.now();
const currentThreadId = "019fb3b1-2638-7bb0-9a90-ec83b5bca0f2";
const otherThreadId = "019fb3b1-2638-7bb0-9a90-ec83b5bca0f4";
const speedMetrics = [
  { id: "lastOutputSpeed", value: "39.9 tok/s", label: "正文输出速度", short: "正文", english: "Answer text speed", hint: /扣除推理.*不足 1 秒/ },
  { id: "firstTokenLatency", value: "55.4s", label: "首字延迟", short: "首字", english: "Time to first token", hint: /首个 Token/ },
  { id: "turnOutputSpeed", value: "26.1 tok/s", label: "输出速度", short: "输出", english: "Output speed", hint: /排除首字等待、工具执行/ },
];
const primaryResetsAt = new Date(2026, 6, 24, 12, 0).getTime() / 1000;
const secondaryResetsAt = new Date(2026, 6, 30, 7, 0).getTime() / 1000;
const tiboPost = "Codex 使用额度已面向所有付费套餐重置。\n\n" + "More details. ".repeat(40) + "\n最后一行";
const usage = {
  schemaVersion: 2,
  currentThreadId,
  nextRefreshAt: now + 60000,
  autoResume: { enabled: false, status: "idle", resetAt: null },
  todayTokens: 128000,
  lifetimeTokens: 12000000,
  sources: {
    session: {
      id: "session", label: "本会话", accountType: "session", status: "ready", nextRefreshAt: now + 60000,
      metrics: [
        { id: "executionTime", label: "执行总耗时", display: "耗时 11分31秒", value: "11分31秒", durationMs: 691323, running: false, estimated: false, incomplete: false, sampledAt: new Date(now).toISOString(), defaultVisible: false },
        { id: "autoResume", label: "额度恢复续跑", display: "续跑 --", value: "--", defaultVisible: false },
        { id: "currentTaskTokens", label: "当前会话累计 Token", display: "会话 3822万", value: "3822万", defaultVisible: true },
        { id: "lastTurnTokens", label: "上次回答消耗 Token", display: "上次回答 8万", value: "8万", defaultVisible: false },
        { id: "cacheHitRate", label: "缓存命中率", display: "缓存 95.3%", value: "95.3%", defaultVisible: false },
        { id: "contextCompactions", label: "自动压缩上下文次数", display: "压缩 3", value: "3", defaultVisible: false },
      ],
    },
    official: {
      id: "official", label: "官方订阅", accountType: "subscription", status: "ready", nextRefreshAt: now + 60000,
      metrics: [
        { id: "primaryRemaining", label: "5小时剩余", display: "5小时 75%", value: "75%", resetsAt: primaryResetsAt, defaultVisible: true },
        { id: "secondaryRemaining", label: "7天剩余", display: "7天 44%", value: "44%", resetsAt: secondaryResetsAt, defaultVisible: false },
        { id: "primaryReset", label: "5小时重置", display: "重置 07-24 12:00", value: "07-24 12:00", defaultVisible: false },
        { id: "freeResetCount", value: "1", defaultVisible: false },
        { id: "freeResetExpiresAt", value: "12-26 13:56", defaultVisible: false },
        { id: "currentStreakDays", value: "28", defaultVisible: false },
        { id: "longestStreakDays", value: "32", defaultVisible: false },
        { id: "todayTokens", label: "今日 token", display: "今日 128k", value: "128,000", defaultVisible: true },
        { id: "last7DaysTokens", label: "近7天 Token", display: "近7天 240万", value: "240万", defaultVisible: false },
        { id: "lifetimeTokens", label: "累计 token", display: "累计 12m", value: "12,000,000", defaultVisible: false },
      ],
    },
    "api-account": {
      id: "api-account", label: "API 账户", accountType: "api-account", status: "loading", nextRefreshAt: now + 60000,
      metrics: [
        { id: "balance", label: "账户余额", value: "¥20", display: "余额 ¥20", defaultVisible: true },
        { id: "usedQuota", label: "累计已用额度", value: "¥8", display: "已用 ¥8" },
        { id: "todayTokens", label: "今日 Token", value: "4万", display: "今日 4万" },
        { id: "totalTokens", label: "累计 Token", value: "36万", display: "累计 36万" },
        { id: "lastPromptTokens", label: "上次输入 Token", value: "12,500", display: "输入 1万" },
        { id: "lastCompletionTokens", label: "上次输出 Token", value: "800", display: "输出 800" },
        { id: "lastQuota", label: "上次消耗额度", value: "¥0.12", display: "消耗 ¥0.12" },
        { id: "lastModel", label: "上次响应模型名称", value: "gpt-5.6-sol", display: "模型 gpt-5.6-sol" },
        { id: "lastRequestAt", label: "上次请求时间", value: "2026-07-24 09:30", display: "请求 2026-07-24 09:30" },
        { id: "lastLatency", label: "上次响应耗时", value: "842ms", display: "耗时 842ms" },
      ],
    },
    acme: {
      id: "acme", label: "Acme API", accountType: "api-key", status: "error", error: "request failed", nextRefreshAt: now + 60000,
      metrics: [
        { id: "usedAmount", label: "已用额度", value: "¥5", display: "已用 ¥5", defaultVisible: true },
        { id: "quotaLimit", label: "限额", value: "不限", display: "限额 不限", defaultVisible: true },
        { id: "expiresAt", label: "到期时间", value: "永久", display: "到期 永久" },
      ],
    },
    "reset-forecast": {
      id: "reset-forecast", label: "重置概率预测（仅供参考）", accountType: "forecast", status: "ready", nextRefreshAt: now + 300000,
      resetMethod: "banked",
      dailyNews: { date: "2026-12-25", provider: "60s", items: [
        { title: "First story", source: "Example", url: "https://mp.weixin.qq.com/s/example" },
        { title: "<img onerror=bad>", url: "javascript:alert(1)" },
        { title: "Spoofed domain", url: "https://ai-bot.cn.example.com/bad" },
      ] },
      latestActivity: {
        text: tiboPost,
        createdAt: now - 3600000,
        sourceUrl: "https://x.com/thsottiaux/status/2094588317245509959",
      },
      metrics: [
        { id: "probability12h", label: "12小时内", value: "33.5%", display: "12h 33.5%" },
        { id: "probability24h", label: "24小时内", value: "55.8%", display: "24h 55.8%" },
        { id: "probability48h", label: "48小时内", value: "72.0%", display: "48h 72.0%" },
        { id: "probability72h", label: "72小时内", value: "85.2%", display: "72h 85.2%" },
      ],
    },
  },
};

window.localStorage.setItem("codex-usage-monitor-settings-v1", JSON.stringify({
  metrics: {
    official: ["primaryRemaining", "currentTaskTokens"],
    "api-account": ["balance"],
    acme: ["usedAmount", "quotaLimit"],
    "quota-token": ["wholeEstimateTokens"],
  },
  minimalMode: false,
  countdownVisualization: false,
  refreshEvery30Seconds: false,
  updateNotifications: false,
  autoResume: false,
  unifiedMetricsVersion: 1,
  showQuotaToken: true,
  showResetForecast: false,
  metricOrder: ["quota-token:wholeEstimateTokens"],
}));
window.__CODEX_USAGE_MONITOR_CONFIGURATION__ = {
  account: { configured: true, baseUrl: "https://www.cctq.ai", userId: "10530", baselineConfigured: true, initialTokens: "123456" },
  provider: {
    configured: true, schemaVersion: 1, id: "cctq", label: "CCTQ API", baseUrl: "https://www.cctq.ai",
    requests: { usagePath: "/api/usage/token/", statusPath: "/api/status" },
    auth: { header: "Authorization", scheme: "Bearer" },
    response: {
      usageRoot: "data", statusRoot: "data", used: "total_used", limit: "total_granted",
      unlimited: "unlimited_quota", expiresAt: "expires_at", quotaPerUnit: "quota_per_unit",
      currency: "quota_display_type", defaultQuotaPerUnit: 500000, defaultCurrency: "CNY",
    },
  },
};
const configurationPayloads = [];
window.__codexUsageMonitorConfigureSource = (value) => configurationPayloads.push(JSON.parse(value));

try {
  assert.match(payload, /const observerTarget = document\.documentElement \|\| document;/);
  const result = window.eval(payload);
  assert.equal(result.installed, true);
  assert.equal(window.localStorage.getItem("codex-usage-monitor-settings-v1"), null);
  const migratedSettings = JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2"));
  for (const key of ["minimalMode", "refreshEvery30Seconds", "updateNotifications"]) {
    assert.equal(migratedSettings[key], false, `migration preserves an explicit opt-out for ${key}`);
  }
  assert.equal(migratedSettings.showQuotaToken, undefined);
  assert.equal(migratedSettings.metrics["quota-token"], undefined);
  assert.equal(migratedSettings.metricOrder.some(key => key.startsWith("quota-token:")), false);
  let host = window.document.getElementById("codex-usage-monitor");
  assert.ok(host?.shadowRoot);
  assert.equal(host.parentElement, window.document.body);
  assert.equal(window.document.getElementById("composer-overflow-root").contains(host), false);
  assert.equal(host.dataset.anchor, "approval");
  assert.equal(host.style.getPropertyValue("--usage-color"), "rgb(70, 80, 90)");
  assert.equal(host.style.getPropertyValue("--usage-font-size"), "14px");
  assert.equal(host.style.getPropertyValue("--usage-left"), "234px");
  assert.equal(host.style.getPropertyValue("--usage-top"), "164px");
  const initialMonitorLeft = host.style.getPropertyValue("--usage-left");
  const quickComposer = window.document.createElement("div");
  quickComposer.className = "composer-surface-chrome quick-chat-composer";
  quickComposer.innerHTML = '<div contenteditable="true"></div><button>快速聊天</button><button>发送</button>';
  window.document.getElementById("composer-wrapper").parentElement.insertBefore(quickComposer, window.document.getElementById("composer-wrapper"));
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(host.style.getPropertyValue("--usage-left"), initialMonitorLeft);
  window.document.getElementById("composer-wrapper").innerHTML = composerMarkup();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(host.dataset.anchor, "approval");
  assert.equal(host.style.getPropertyValue("--usage-left"), initialMonitorLeft);
  quickComposer.remove();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().ok, true);
  const approvalButton = [...window.document.querySelectorAll("button")]
    .find((button) => button.textContent.includes("替我审批"));
  assert.ok(approvalButton);
  window.dispatchEvent(new window.Event("blur"));
  assert.equal(host.hidden, false);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().ok, true);
  window.dispatchEvent(new window.Event("focus"));
  assert.equal(host.hidden, false);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().ok, true);
  for (const label of ["请求批准", "替我审批", "完全访问权限", "完全访问", "自定义 (config.toml)", "自定义"]) {
    approvalButton.textContent = label;
    await new Promise((resolve) => setTimeout(resolve, 250));
    host = window.document.getElementById("codex-usage-monitor");
    assert.ok(host?.shadowRoot);
    assert.equal(host.hidden, false);
    assert.equal(host.dataset.anchor, "approval");
    assert.equal(host.style.getPropertyValue("--usage-left"), initialMonitorLeft);
  }
  assert.equal(host.shadowRoot.querySelector(".usage-dot"), null);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /\.usage-source-switch/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /ready[^}]+#22c55e/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /loading[^}]+#facc15/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /stale[^}]+#fb3f4f/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /usage-status[^}]+#a1a1aa/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /usage-summary-item \+ \.usage-summary-item::before\s*\{[\s\S]*?top:\s*calc\(50% \+ 1px\);[\s\S]*?background:\s*currentColor;[\s\S]*?translateY\(-50%\)/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /height:\s*14px;[\s\S]*?opacity:\s*\.40;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-popover\s*\{[^}]*background:\s*light-dark\(/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-region, \.usage-popover \.usage-activity\s*\{[^}]*background: var\(--usage-card\)/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-popover\s*\{[^}]*width:\s*var\(--usage-popover-width,/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-popover\s*\{[^}]*padding:\s*11px 12px;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /:host\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?top:\s*var\(--usage-top/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-column\s*\{[\s\S]*?box-sizing:\s*border-box;[\s\S]*?width:\s*100%;/);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /usage-column \+ \.usage-column\s*\{[^}]*border-left/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-columns\s*\{[\s\S]*?grid-template-columns:\s*var\(--usage-column-widths, repeat\(var\(--usage-column-count, 4\), minmax\(230px, 1fr\)\)\);/);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /\.usage-popover\s*\{[^}]*overflow(?:-[xy])?:\s*auto;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-detail-label\s*\{[\s\S]*?color:\s*inherit;[\s\S]*?font-weight:\s*650;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /usage-detail-select input\s*\{[\s\S]*?appearance:\s*none;[\s\S]*?width:\s*13px;[\s\S]*?height:\s*13px;/);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /usage-popover-footer/);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /:host\(\[data-density="(?:dense|packed)"\]\)\s*\{[^}]*font-size/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-summary\s*\{[\s\S]*?font-size:\s*var\(--usage-font-size,\s*11px\);/);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /:host\(\[data-density="(?:dense|packed)"\]\) \.usage-summary\s*\{[^}]*font-size/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-summary-items\s*\{[^}]*height:\s*100%;[^}]*line-height:\s*1;/);
  const barStyle = host.shadowRoot.querySelector("style").textContent;
  assert.match(barStyle, /\.usage-summary\s*\{[^}]*overflow:\s*hidden;/);
  assert.match(barStyle, /\.usage-summary-items\s*\{[^}]*flex:\s*none;[^}]*width:\s*max-content;/);
  assert.doesNotMatch(barStyle, /--usage-fit|data-tight|Arial Narrow|\.usage-summary[^{}]*\{[^}]*\bzoom:/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-summary-item\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*height:\s*100%;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /data-density="packed"[^}]+\.usage-summary-item:nth-child\(2\)\s*\{\s*padding-left:\s*0;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /data-density="packed"[^}]+\.usage-summary-item:nth-child\(2\)::before\s*\{\s*display:\s*none;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-mode-switches\s*\{[\s\S]*?display:\s*grid;[\s\S]*?grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);[\s\S]*?grid-auto-flow:\s*row;[\s\S]*?width:\s*100%;/);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /\.usage-mode-toggle-api/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-mode-toggle\s*\{[\s\S]*?display:\s*grid;[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\) 24px;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-inline-toggle\s*\{[^}]*width:\s*24px;[^}]*height:\s*14px;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-summary-toggle\s*\{\s*flex:\s*0 0 24px;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-mode-toggle input:checked \+ \.usage-toggle-track,\s*\.usage-inline-toggle input:checked \+ \.usage-toggle-track\s*\{[^}]*border-color:\s*#86efac;[^}]*background:\s*#86efac;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-mode-toggle input:checked \+ \.usage-toggle-track::after,\s*\.usage-inline-toggle input:checked \+ \.usage-toggle-track::after\s*\{[^}]*background:\s*#166534;[^}]*transform:\s*translateX\(10px\);/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-settings-trigger\s*\{[^}]*border:\s*1px solid currentColor;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /@media \(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.usage-toggle-track::after\s*\{\s*transition:\s*none;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-refresh-ring\s*\{[\s\S]*?top:\s*0;[\s\S]*?width:\s*13px;[\s\S]*?border:\s*1\.5px solid currentColor;[\s\S]*?background:\s*transparent;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-refresh-ring::before\s*\{[\s\S]*?top:\s*-3px;[\s\S]*?width:\s*3px;[\s\S]*?height:\s*3px;[\s\S]*?background:\s*currentColor/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-refresh-ring::after\s*\{[\s\S]*?width:\s*1\.5px;[\s\S]*?height:\s*calc\(50% \+ \.5px\);[\s\S]*?background:\s*#22c55e;[\s\S]*?transform:\s*rotate\(var\(--usage-refresh-progress\)\);[\s\S]*?transform-origin:\s*50% 100%;/);

  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage), true);
  assert.equal(host.dataset.density, "dense");
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-summary-item")].map((item) => item.textContent), ["会话3822万", "5时75%", "余额¥20", "已用¥5", "限额不限"]);

  // A shrinking main toolbar must not force five normal-mode readings onto two rows.
  const picker = approvalButton.nextElementSibling;
  picker.getBoundingClientRect = () => ({ x: 352, y: 164, width: 375, height: 28, right: 727, bottom: 192 });
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  assert.equal(host.hidden, false);
  assert.ok(parseFloat(host.style.getPropertyValue("--usage-max-width")) < 130);
  assert.equal(host.dataset.density, "dense");
  delete picker.getBoundingClientRect;
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  assert.equal(host.style.getPropertyValue("--usage-left"), initialMonitorLeft);

  host.shadowRoot.querySelector(".usage-summary").click();
  assert.equal(host.shadowRoot.querySelector(".usage-popover").hidden, false);
  const columns = [...host.shadowRoot.querySelectorAll(".usage-column")];
  assert.equal(columns.length, 5);
  for (const column of columns) {
    const region = column.firstElementChild;
    assert.ok(region.matches(".usage-region"));
    assert.ok(region.querySelector(".usage-column-title"));
    assert.ok(region.querySelector(".usage-column-rows"));
    assert.equal(region.querySelector(".usage-status").dataset.status, column.dataset.status);
  }
  assert.equal(host.dataset.columnCount, "5");
  const wrappedFiveColumns = "minmax(252px, 1fr) repeat(4, minmax(0, 1fr))";
  assert.equal(host.style.getPropertyValue("--usage-column-widths"), wrappedFiveColumns);
  assert.equal(host.style.getPropertyValue("--usage-popover-width"), "1000px");
  assert.equal(host.style.getPropertyValue("--usage-popover-shift"), "-222px");
  assert.deepEqual(columns.map((column) => column.querySelector(".usage-column-heading").textContent), ["本会话", "官方订阅", "重置概率预测（仅供参考）", "API 账户", "API Key"]);
  assert.deepEqual(columns.map((column) => column.dataset.status), ["ready", "ready", "ready", "loading", "error"]);
  assert.deepEqual(columns.map((column) => column.querySelectorAll(".usage-detail-row").length), [22, 10, 4, 8, 4]);
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-group-start input")].map(input => input.dataset.metric),
    ["freeResetCount", "todayTokens", "currentStreakDays"], "missing credit metrics do not move the subscription group breaks");
  const resumeSection = () => host.shadowRoot.querySelector(".usage-auto-resume-section");
  const resumePinSelector = 'input[data-source="session"][data-metric="autoResume"]';
  const resumeSummary = () => host.shadowRoot.querySelector('.usage-summary-item[data-source="session"][data-metric="autoResume"]');
  const checkResumeSection = (state, language = "zh") => {
    const root = host.shadowRoot;
    assert.equal(root.querySelectorAll(".usage-auto-resume-section").length, 1);
    const section = resumeSection();
    const column = root.querySelector('.usage-column[data-source="session"]');
    assert.ok(root.querySelector('.usage-column[data-source="reset-forecast"]'), "the forecast remains visible");
    assert.equal(column.lastElementChild, section, "resume controls belong at the end of the session column");
    assert.ok(section.previousElementSibling.matches(".usage-region"), "resume retains its own area below session metrics");
    assert.equal(section.closest(".usage-region"), null);
    assert.equal(section.dataset.resumeState, state);
    const title = section.firstElementChild;
    assert.ok(title.matches(".usage-detail-row"));
    assert.equal(section.querySelectorAll(".usage-detail-row").length, 1);
    assert.equal(section.querySelector(".usage-status"), null);
    assert.equal(title.querySelector(".usage-detail-label").textContent, language === "en" ? "Resume after reset" : "额度恢复续跑");
    assert.ok(title.firstElementChild.querySelector(resumePinSelector), "the checkbox on the left pins the switch");
    assert.ok(title.lastElementChild.querySelector('input[data-setting="autoResume"]'), "the switch on the right enables resume");
    assert.ok(section.lastElementChild.matches(".usage-shared-resume"));
    const toggle = title.querySelector('input[data-setting="autoResume"]');
    assert.equal(toggle.checked, state !== "off");
    for (const selector of [resumePinSelector, 'input[data-setting="autoResume"]',
      '[data-setting-text="autoResumeMessage"]', 'input[data-setting="autoResumeSharedMessage"]']) {
      const controls = root.querySelectorAll(".usage-column " + selector);
      assert.equal(controls.length, 1, selector);
      assert.ok(section.contains(controls[0]), selector);
    }
    const pin = section.querySelector(resumePinSelector);
    assert.equal(pin.getAttribute("aria-label"),
      language === "en" ? "Pin to bar" : "固定到监视条");
    assert.equal(pin.checked, Boolean(resumeSummary()), "pin selection and the collapsed bar agree");
    return pin;
  };
  const checkMetricHints = (language) => {
    const hints = new Map();
    for (const row of host.shadowRoot.querySelectorAll(".usage-detail-row")) {
      const input = row.querySelector("input[data-metric]");
      const { source, metric } = input.dataset;
      const key = `${source}:${metric}`;
      const hint = row.title;
      assert.ok(hint.length > 12, `${key} has an explanation even without a reading`);
      assert.equal(/\p{Script=Han}/u.test(hint), language === "zh", key);
      assert.equal(row.querySelector(".usage-detail-select").closest("[title]").title, hint);
      assert.equal(input.getAttribute("aria-description"), hint);
      if (metric === "autoResume") {
        assert.match(hint, language === "en" ? /without turning on/i : /不会开启/);
      } else {
        assert.ok(row.querySelector(".usage-detail-value").title.includes(hint), `hovering the value also explains ${key}`);
      }
      if (source === "reset-forecast") assert.ok(hint.includes(metric.match(/\d+/)[0]));
      hints.set(key, hint);
    }
    assert.equal(hints.size, 48);
    assert.notEqual(hints.get("official:todayTokens"), hints.get("api-account:todayTokens"));
    assert.match(hints.get("api-account:todayTokens"), /API/);
    for (const item of host.shadowRoot.querySelectorAll(".usage-summary-item[data-metric]")) {
      const key = `${item.dataset.source}:${item.dataset.metric}`;
      if (item.dataset.metric === "autoResume") {
        assert.match(item.title, language === "en" ? /quota recovery/i : /额度恢复后/);
        assert.ok(!item.title.includes(hints.get(key)), "the switch explains resume, not the pin action");
      } else {
        assert.ok(item.title.includes(hints.get(key)), `collapsed hint for ${key}`);
      }
    }
  };
  checkMetricHints("zh");
  assert.match(host.shadowRoot.querySelector(".usage-refresh-countdown").title, /刷新/);
  assert.match(host.shadowRoot.querySelector('[data-metric="lastModel"]').closest(".usage-detail-row")
    .querySelector(".usage-detail-value").title, /gpt-5\.6-sol/);
  const tiboActivity = columns[2].querySelector(".usage-tibo-activity");
  const news = columns[2].querySelector(".usage-ai-daily");
  assert.equal(tiboActivity.parentElement, news.parentElement);
  for (const digest of [tiboActivity, news]) {
    assert.equal(digest.dataset.status, "ready");
    assert.equal(digest.querySelector(".usage-column-title .usage-status").getAttribute("aria-label"), "正常");
  }
  assert.equal(tiboActivity.querySelector(".usage-digest-head").firstChild.textContent, "Tibo 最新动态");
  assert.equal(host.shadowRoot.querySelector(".usage-reset-method").textContent, "预告方式：发放重置卡");
  const bodyText = tiboActivity.querySelector(".usage-tibo-activity-text");
  assert.equal(bodyText.textContent, tiboPost);
  assert.equal(tiboActivity.querySelector("a").textContent, "打开 X");
  assert.equal(tiboActivity.querySelector("a").href, "https://x.com/thsottiaux/status/2094588317245509959");
  assert.match(tiboActivity.querySelector(".usage-digest-head time").textContent, /^\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.match(tiboActivity.querySelector("time").title, /^发布于 /);
  assert.ok(bodyText.hasAttribute("data-post"));
  assert.equal(tiboActivity.querySelector(".usage-digest-scroll a"), null);
  assert.equal(tiboActivity.querySelector(".usage-digest-head .usage-tibo-meta a + time"), tiboActivity.querySelector("time"));
  assert.deepEqual(Array.from(news.querySelectorAll(".usage-news-number"), node => node.textContent), ["01", "02", "03"]);
  assert.equal(news.querySelector("time").textContent, "12-25 · 3条");
  assert.match(news.querySelector("time").title, /60s API/);
  assert.equal(news.querySelector('[data-feed-tab="news"]').textContent, "AI 日报");
  assert.equal(news.querySelectorAll("a").length, 1);
  assert.equal(news.querySelector("a").rel, "noreferrer");
  assert.equal(news.querySelector("img"), null);
  assert.match(news.textContent, /<img/);
  const newsText = news.querySelector(".usage-digest-scroll");
  const css = host.shadowRoot.querySelector("style").textContent;
  assert.match(css, /\.usage-digests\s*\{[^}]*grid-template-rows: fit-content\(40%\) minmax\(0, 1fr\)/);
  assert.match(css, /\.usage-tibo-activity \.usage-digest-scroll\s*\{[^}]*flex: 1 1 auto/);
  assert.match(css, /\.usage-digest-scroll\s*\{[^}]*overflow-y: auto;[^}]*overscroll-behavior-y: contain/);
  assert.doesNotMatch(css, /usage-tibo-pages|usage-tibo-toggle/);
  assert.match(css, /\.usage-tibo-activity-text, \.usage-news-item\s*\{[^}]*word-break: break-all/);
  assert.match(css, /\.usage-digest-scroll\s*\{[^}]*line-height: 1\.45;/);
  assert.match(css, /\.usage-tibo-activity-text\s*\{[^}]*line-height: 1\.7;/);
  assert.doesNotMatch(css, /\.usage-news-item\s*\{[^}]*line-height:/);
  assert.doesNotMatch(css, /\.usage-news-number\[data-rank/);
  assert.match(css, /\.usage-tibo-activity-text\[data-post\]\s*\{\s*text-indent: 2em;/);
  assert.match(css, /\.usage-tibo-activity-text\[data-post\], \.usage-news-item\s*\{\s*color: light-dark\(#[0-9a-f]{6}, #[0-9a-f]{6}\)/);
  assert.match(css, /\.usage-tibo-meta\s*\{[^}]*margin-left: auto;[^}]*font-size: 9px;[^}]*white-space: nowrap/);
  assert.doesNotMatch(css, /\.usage-(?:digest|news-row)\s*\{[^}]*border-top/);
  const postText = tiboActivity.querySelector(".usage-digest-scroll");
  postText.scrollTop = 48;
  newsText.scrollTop = 25;
  const dailyState = window.__CODEX_USAGE_MONITOR_STATE__;
  const expandNews = () => host.shadowRoot.querySelector(".usage-ai-daily .usage-news-expand");
  const reader = () => host.shadowRoot.querySelector(".usage-popover > .usage-news-reader");
  assert.match(css, /\.usage-news-reader\s*\{[^}]*position: absolute;\s*inset: 0;/);
  assert.doesNotMatch(css, /--reader-height|:host\(\[data-news-open\]\) \.usage-popover\s*\{[^}]*padding:/);
  assert.match(css, /:not\(\.usage-news-reader\)\s*\{\s*visibility: hidden;\s*\}/);
  assert.match(css, /\.usage-news-reader section\s*\{[^}]*flex: 1 1 0;[^}]*min-height: 0;/);
  const expandTibo = () => host.shadowRoot.querySelector(".usage-tibo-expand");
  assert.equal(expandTibo().previousElementSibling, tiboActivity.querySelector(".usage-digest-refresh"));
  assert.equal(expandTibo().getAttribute("aria-label"), "展开阅读 Tibo 动态");
  expandTibo().querySelector("svg").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  const readingPost = reader().querySelector(".usage-tibo-reading");
  assert.equal(host.shadowRoot.activeElement, readingPost);
  assert.equal(readingPost.textContent, tiboPost);
  assert.equal(reader().querySelector("a").href, tiboActivity.querySelector("a").href);
  assert.equal(reader().querySelector("a").rel, "noreferrer");
  assert.equal(reader().querySelector("time").dateTime, tiboActivity.querySelector("time").dateTime);
  assert.equal(reader().querySelector("[data-reader-feed]"), null);
  assert.equal(dailyState.topicsOpen(), false);
  assert.notEqual(dailyState.refreshForecast, true);
  reader().querySelector(".usage-news-back").click();
  assert.equal(host.shadowRoot.activeElement, expandTibo());
  assert.equal(postText.scrollTop, 48);
  assert.equal(newsText.scrollTop, 25);
  assert.equal(expandNews().previousElementSibling, news.querySelector(".usage-digest-refresh"));
  assert.equal(expandNews().querySelector("svg").getAttribute("width"), "10");
  for (const section of [tiboActivity, news]) {
    assert.equal(section.querySelector(".usage-digest-refresh svg").getAttribute("width"), "12");
  }
  assert.equal(expandNews().getAttribute("aria-label"), "展开 AI 日报和实时热点");
  expandNews().querySelector("svg").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  assert.ok(reader());
  assert.notEqual(dailyState.refreshNews, true, "reading a loaded edition requires no network request");
  assert.equal(reader().querySelector("time").dateTime, "2026-12-25");
  assert.equal(reader().querySelector(".usage-news-source"), null);
  assert.equal(reader().querySelector(".usage-news-item").title, "来源 · Example");
  assert.equal(reader().querySelectorAll("a").length, 1, "invalid links stay inert");
  assert.equal(reader().querySelector("a").rel, "noreferrer");
  assert.equal(reader().querySelector("img"), null);
  assert.match(reader().textContent, /<img/);
  assert.deepEqual(Array.from(reader().querySelectorAll(".usage-news-number"), node => node.textContent), ["01", "02", "03"]);
  const openedList = reader().querySelector(".usage-news-list");
  assert.equal(host.shadowRoot.activeElement, openedList);
  openedList.scrollTop = 98;
  dailyState.updateUsage(usage);
  assert.equal(reader().querySelector(".usage-news-list"), openedList);
  assert.equal(openedList.scrollTop, 98);
  const escape = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true });
  openedList.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(reader(), null);
  assert.equal(host.shadowRoot.activeElement, expandNews());
  assert.equal(host.dataset.open, "true");
  assert.equal(newsText.scrollTop, 25);
  assert.equal(postText.scrollTop, 48);
  tiboActivity.querySelector(".usage-digest-refresh").click();
  assert.equal(dailyState.refreshForecast, true);
  assert.notEqual(dailyState.refreshNews, true);
  dailyState.refreshForecast = false;
  news.querySelector(".usage-digest-refresh").click();
  assert.equal(dailyState.refreshNews, true);
  assert.equal(dailyState.refreshForecast, false);
  dailyState.updateUsage(usage);
  dailyState.ensure();
  assert.equal(postText.scrollTop, 48);
  assert.equal(newsText.scrollTop, 25);
  const shortPost = structuredClone(usage);
  shortPost.sources["reset-forecast"].latestActivity.text = "Short update";
  expandTibo().click();
  reader().querySelector(".usage-tibo-reading").scrollTop = 70;
  dailyState.updateUsage(shortPost);
  assert.equal(reader().querySelector(".usage-tibo-reading").textContent, tiboPost, "a new post cannot replace the opened one");
  assert.equal(reader().querySelector(".usage-tibo-reading").scrollTop, 70);
  reader().querySelector(".usage-tibo-reading").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
  assert.equal(reader(), null);
  assert.equal(host.shadowRoot.activeElement, expandTibo());
  assert.equal(tiboActivity.isConnected, false);
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity-text").textContent, "Short update");
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity .usage-digest-scroll").scrollTop, 0);
  assert.equal(host.shadowRoot.querySelector(".usage-ai-daily .usage-digest-scroll").scrollTop, 25);
  const noPost = structuredClone(usage);
  noPost.sources["reset-forecast"].latestActivity = null;
  noPost.sources["reset-forecast"].dailyNews = { stale: true, items: [] };
  dailyState.updateUsage(noPost);
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity-text").textContent, "暂无动态");
  assert.equal(expandTibo(), null);
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity-text[data-post], .usage-tibo-meta, .usage-tibo-activity a"), null, "no indent or X link without a post");
  assert.equal(host.shadowRoot.querySelector(".usage-ai-daily .usage-digest-scroll").textContent, "日报暂时无法更新");
  assert.equal(host.shadowRoot.querySelector(".usage-ai-daily").dataset.status, "unavailable");
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity").dataset.status, "unavailable");
  assert.equal(host.shadowRoot.querySelector(".usage-ai-daily .usage-status").title, "日报暂时无法更新");
  const empty = noPost.sources["reset-forecast"];
  empty.status = "unavailable";
  empty.dailyNews = { items: [], refreshing: false };
  dailyState.updateUsage(noPost);
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity-text").textContent, "动态暂时无法更新");
  assert.equal(host.shadowRoot.querySelector(".usage-ai-daily .usage-digest-scroll").textContent, "暂无新资讯");
  empty.refreshing = empty.dailyNews.refreshing = true;
  dailyState.updateUsage(noPost);
  for (const region of host.shadowRoot.querySelectorAll(".usage-digest")) {
    assert.equal(region.querySelector(".usage-digest-scroll").textContent, "正在获取…");
    assert.equal(region.dataset.status, "loading");
    assert.equal(region.querySelector(".usage-status").title, "请求中");
    assert.equal(region.querySelector(".usage-digest-refresh").disabled, true);
  }
  assert.equal(expandNews().disabled, false, "the ranking remains accessible while the daily feed is loading");
  empty.dailyNews = { provider: "AI225", date: "2026-12-26", items: [
    { title: "Paper", url: "https://arxiv.org/abs/2612.12345" },
    { title: "Spoofed", url: "https://arxiv.org.evil.test/abs/12345" },
  ] };
  dailyState.updateUsage(noPost);
  const primaryDate = host.shadowRoot.querySelector(".usage-ai-daily time");
  assert.equal(primaryDate.textContent, "12-26 · 2条");
  assert.equal(primaryDate.title, "2026-12-26 · AI225");
  empty.dailyNews.stale = true;
  dailyState.updateUsage(noPost);
  assert.equal(host.shadowRoot.querySelector(".usage-ai-daily time").textContent, "缓存 12-26 · 2条");
  assert.equal(host.shadowRoot.querySelector(".usage-ai-daily").dataset.status, "stale");
  assert.equal(host.shadowRoot.querySelector(".usage-ai-daily .usage-status").title, "数据过期");
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity").dataset.status, "loading");
  assert.equal(host.shadowRoot.querySelector(".usage-ai-daily time").title, "2026-12-26 · AI225");
  assert.equal(host.shadowRoot.querySelectorAll(".usage-ai-daily a").length, 1);
  empty.dailyNews.refreshing = true;
  dailyState.updateUsage(noPost);
  assert.equal(host.shadowRoot.querySelector(".usage-ai-daily .usage-digest-refresh").disabled, true);
  assert.equal(expandNews().disabled, false, "cached items remain readable during refresh");
  expandNews().click();
  const cachedDate = reader().querySelector("time");
  assert.equal(cachedDate.textContent, "缓存 12-26 · 2条");
  assert.equal(cachedDate.title, "2026-12-26 · AI225");
  assert.equal(cachedDate.getAttribute("aria-label"), "缓存 2026-12-26 · AI225 · 2条");
  const cachedList = reader().querySelector(".usage-news-list");
  cachedList.scrollTop = 18;
  const cachedPost = structuredClone(usage);
  cachedPost.sources["reset-forecast"].latestActivity.stale = true;
  dailyState.updateUsage(cachedPost);
  assert.equal(reader().querySelector(".usage-news-list"), cachedList, "a changed feed cannot replace the open edition");
  assert.equal(cachedList.scrollTop, 18);
  reader().querySelector(".usage-news-back").click();
  assert.equal(reader(), null);
  assert.equal(host.shadowRoot.activeElement, expandNews());
  const fullIssue = structuredClone(usage);
  const original = "https://www.oschina.net/news/123456";
  fullIssue.sources["reset-forecast"].dailyNews = {
    provider: "AIHOT", date: "2026-12-26", items: [
      { title: "Unrated", importance: "90" },
      { title: "Zero", importance: 0, url: "https://www.oschina.net.example/story" },
      ...Array.from({ length: 22 }, (_, i) => ({ title: "Story " + i, importance: i + 1 })),
      { title: "First", summary: "Line 1\nLine 2", category: "Open source", importance: 93.5, reason: "Why", source: "Publisher", url: original },
      { title: "Second", importance: 93.5, url: "javascript:alert(1)" },
    ],
  };
  dailyState.updateUsage(fullIssue);
  const validatedItems = dailyState.usage.sources["reset-forecast"].dailyNews.items;
  dailyState.updateUsage(dailyState.usage);
  assert.equal(dailyState.usage.sources["reset-forecast"].dailyNews.items, validatedItems, "repeated samples reuse validated articles");
  assert.ok(Object.isFrozen(validatedItems) && Object.isFrozen(validatedItems[0]));
  expandNews().click();
  for (const region of [host.shadowRoot.querySelector(".usage-ai-daily"), reader()]) {
    assert.equal(region.querySelector("time").textContent, "12-26 · 26条");
    assert.equal(region.querySelector("time").title, "2026-12-26 · AIHOT");
    const items = [...region.querySelectorAll(".usage-news-item")];
    assert.equal(items.length, 26);
    assert.equal(region.querySelectorAll(".usage-news-number")[25].textContent, "26");
    assert.deepEqual(items.slice(0, 3).map(item => item.textContent), ["First", "Second", "Story 21"]);
    assert.deepEqual(items.slice(-2).map(item => item.textContent), ["Zero", "Unrated"]);
    assert.equal(region.querySelectorAll("a").length, 1);
    assert.equal(items[0].href, original);
    assert.equal(items[0].title, "摘要 · Line 1\nLine 2\n分类 · Open source\n重要性 · 93.5\n推荐理由 · Why\n来源 · Publisher");
    assert.match(items.at(-2).title, /重要性 · 0/);
    assert.doesNotMatch(items.at(-1).title, /重要性|摘要|分类/);
    assert.doesNotMatch(region.textContent, /Line 1|Publisher|Open source|93\.5/);
  }
  reader().querySelector(".usage-news-back").click();
  {
    const tab = key => host.shadowRoot.querySelector('[data-feed-tab="' + key + '"]');
    const list = () => host.shadowRoot.querySelector(".usage-ai-daily .usage-digest-scroll");
    const withRank = structuredClone(usage);
    const ranking = withRank.sources["reset-forecast"].hotTopics = { checkedAt: now, items: [
      { rank: 2, title: "Other", change: "new", url: "javascript:alert()" },
      { rank: 1, title: "Top", change: 2, sourceCount: 4, sourceNames: ["First", "Second"], url: original },
    ] };
    dailyState.updateUsage(withRank);
    list().scrollTop = 42;
    tab("topics").click();
    assert.equal(tab("topics").getAttribute("aria-pressed"), "true");
    assert.equal(dailyState.topicsOpen(), true);
    assert.deepEqual(Array.from(list().querySelectorAll(".usage-news-item"), n => n.textContent), ["Top", "Other"]);
    assert.match(list().querySelector("a").title, /↑ 2.*\n报道来源 · 4[\s\S]*First、Second/);
    assert.equal(list().querySelectorAll("a").length, 1);
    assert.match(list().lastChild.lastChild.title, /新上榜/);
    list().scrollTop = 39;
    tab("news").click();
    assert.equal(dailyState.topicsOpen(), false);
    assert.equal(list().scrollTop, 42);
    expandNews().click();
    assert.equal(dailyState.topicsOpen(), true);
    assert.equal(reader().querySelector("[data-feed-tab]"), null);
    const [dailyList, rankedList] = reader().querySelectorAll("ol");
    dailyList.scrollTop = 27;
    rankedList.scrollTop = 17;
    ranking.items[1].title = "Changed";
    dailyState.updateUsage(withRank);
    assert.equal(rankedList.querySelector("a").textContent, "Changed");
    assert.equal(rankedList.scrollTop, 17);
    assert.equal(dailyList.scrollTop, 27);
    reader().querySelector(".usage-news-back").click();
    tab("topics").click();
    assert.equal(list().scrollTop, 39);
    host.shadowRoot.querySelector(".usage-ai-daily .usage-digest-refresh").click();
    assert.equal(dailyState.refreshTopics, true);
    tab("news").click();
  }
  dailyState.updateUsage(cachedPost);
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity").dataset.status, "stale");
  assert.equal(host.shadowRoot.querySelector(".usage-ai-daily").dataset.status, "ready");
  assert.equal(host.shadowRoot.querySelector('.usage-column[data-source="reset-forecast"]').dataset.status, "ready");
  dailyState.updateUsage(usage);
  const agentInput = id => host.shadowRoot.querySelector('input[data-source="session"][data-metric="' + id + '"]');
  const agentRow = id => agentInput(id).closest(".usage-detail-row");
  const comparison = () => host.shadowRoot.querySelector('.usage-column[data-source="session"] .usage-comparison');
  const scopeLabels = () => [...comparison().querySelectorAll("thead th")].slice(1).map(th => th.textContent);
  const compareValues = id => [...comparison().querySelectorAll(`[data-metric-id="${id}"] .usage-detail-value`)].map(el => el.textContent.trim());
  const tablePins = [
    ["currentTaskTokens", "mainThreadTokens", "subagentTokens"],
    ["lastTurnTokens", "mainLastTurnTokens", "subagentLastTurnTokens"],
    ["combinedCacheHitRate", "cacheHitRate", "subagentCacheHitRate"],
    ["combinedLastTurnCacheHitRate", "lastTurnCacheHitRate", "subagentLastTurnCacheHitRate"],
    ["combinedTurnOutputSpeed", "turnOutputSpeed", "subagentTurnOutputSpeed"],
  ];
  assert.deepEqual([...columns[0].querySelectorAll('input[data-source="session"][data-metric]')].map((input) => input.dataset.metric),
    [...tablePins.flat(), "subagentCount", "sessionCredits", "lastOutputSpeed", "firstTokenLatency", "contextCompactions", "executionTime", "autoResume"]);
  for (const { id } of speedMetrics) {
    const input = columns[0].querySelector(`input[data-metric="${id}"]`);
    assert.equal(input.checked, false);
    assert.equal(input.closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "--");
  }
  assert.equal(columns[0].querySelector('[data-metric="executionTime"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "执行总耗时");
  assert.equal(columns[0].querySelector('[data-metric="executionTime"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "11分31秒");
  assert.equal(host.shadowRoot.querySelector('[data-metric="currentStatus"]'), null);
  assert.deepEqual(scopeLabels(), ["综合", "主 Agent", "子 Agent"]);
  assert.equal(agentInput("currentTaskTokens").getAttribute("aria-label"), "当前会话累计 Token");
  assert.equal(agentInput("lastTurnTokens").getAttribute("aria-label"), "上次回答消耗 Token");
  assert.equal(agentInput("cacheHitRate").getAttribute("aria-label"), "总缓存命中率");
  assert.equal(agentInput("lastTurnCacheHitRate").getAttribute("aria-label"), "上次回答缓存命中率");
  assert.deepEqual(compareValues("currentTaskTokens"), ["3822万", "3822万", "—"]);
  assert.deepEqual(compareValues("lastTurnTokens"), ["8万", "8万", "—"]);
  assert.deepEqual(compareValues("cacheHitRate"), ["95.3%", "95.3%", "—"]);
  const previousVersionUsage = structuredClone(usage);
  previousVersionUsage.sources["quota-token"] = {
    id: "quota-token", accountType: "quota-token", status: "ready",
    metrics: [{ id: "wholeEstimateTokens", label: "推算 100% 周额度 Token", value: "≈4000万" }],
  };
  previousVersionUsage.sources.session.metrics.push({ id: "lastTurnCacheHitRate", label: "上次回答缓存命中率", value: "97.24%" });
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(previousVersionUsage), true);
  assert.equal(host.shadowRoot.querySelector('.usage-column[data-source="quota-token"]'), null);
  assert.equal(host.shadowRoot.querySelector('[data-metric="wholeEstimateTokens"]'), null);
  assert.equal(host.shadowRoot.querySelector('[data-metric="lastTurnCacheHitRate"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "97.24%");
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage), true);

  assert.equal(columns[0].querySelector('[data-metric="contextCompactions"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "自动压缩上下文次数");
  assert.equal(columns[0].querySelector('[data-metric="contextCompactions"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "3");
  assert.equal(columns[1].querySelector('[data-metric="primaryRemaining"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "5小时剩余");
  assert.equal(columns[1].querySelector('[data-metric="secondaryRemaining"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "7天剩余");
  assert.equal(columns[1].querySelector('[data-metric="todayTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "13万");
  assert.equal(columns[1].querySelector('[data-metric="last7DaysTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "240万");
  assert.equal(columns[1].querySelector('[data-metric="lifetimeTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "1200万");
  assert.equal(columns[1].querySelector('[data-metric="requestStatus"]'), null);
  const officialInput = id => host.shadowRoot.querySelector(`input[data-source="official"][data-metric="${id}"]`);
  const officialText = id => officialInput(id).closest(".usage-detail-row").querySelector(".usage-detail-value").textContent;
  for (const [id, value] of Object.entries({
    freeResetCount: "1 次", freeResetExpiresAt: "12-26 13:56", currentStreakDays: "28 天", longestStreakDays: "32 天",
  })) {
    assert.equal(officialText(id),value);
    assert.equal(officialInput(id).checked,false);
    officialInput(id).click();
    const summary = host.shadowRoot.querySelector(`.usage-summary-item[data-metric="${id}"]`);
    assert.ok(summary.textContent.includes(value.replace(/ (次|天)/,"$1")) || summary.textContent.includes(value));
    officialInput(id).click();
  }
  const usageWithoutTaskMetrics = structuredClone(usage);
  usageWithoutTaskMetrics.sources.session.status = "unavailable";
  usageWithoutTaskMetrics.sources.session.metrics = [];
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usageWithoutTaskMetrics), true);
  const unavailableSessionColumn = host.shadowRoot.querySelector('.usage-column[data-status="unavailable"]');
  assert.ok(unavailableSessionColumn);
  assert.equal(unavailableSessionColumn.querySelector(".usage-status").getAttribute("aria-label"), "暂无数据");
  assert.deepEqual(scopeLabels(), ["综合", "主 Agent", "子 Agent"]);
  assert.deepEqual([...unavailableSessionColumn.querySelectorAll(".usage-detail-value")].map((item) => item.textContent), Array(21).fill("--"));
  usageWithoutTaskMetrics.sources.session = toSessionUsageSource({ currentThreadId: null });
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usageWithoutTaskMetrics);
  assert.deepEqual(compareValues("lastTurnTokens"), ["--", "--", "--"], "an unrecognized session has no confirmed subagent subtotal");
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage), true);
  assert.deepEqual(columns.map((column) => column.querySelector(".usage-status").getAttribute("aria-label")), ["正常", "正常", "正常", "请求中", "请求失败"]);
  const limitedUsage = structuredClone(usage);
  limitedUsage.sources.acme.status = "rate-limited";
  limitedUsage.sources.acme.error = "Acme API 请求受限（HTTP 429），稍后自动重试";
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(limitedUsage), true);
  assert.equal(host.shadowRoot.querySelector('.usage-column[data-status="rate-limited"] .usage-status').getAttribute("aria-label"), "请求受限");
  assert.equal(host.shadowRoot.querySelector('[data-source="acme"][data-metric="requestStatus"]')?.closest(".usage-detail-row")?.querySelector(".usage-detail-value")?.textContent, "请求受限");
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage), true);
  assert.equal(host.shadowRoot.querySelectorAll('input[data-metric]:checked').length, 5);
  assert.deepEqual([...columns[1].querySelectorAll(".usage-column-brand > *")].map((item) => item.textContent), [`Codex Usage Monitor for Windows v${version}`, "—— Designed by +羊 and Codex"]);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-column-brand\s*\{[^}]*align-self:\s*flex-end;[^}]*width:\s*fit-content;[^}]*font-weight:\s*450;[^}]*opacity:\s*\.86;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-brand-product\s*\{[^}]*font-size:\s*11px;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-brand-credit\s*\{\s*font-size:\s*9px;\s*font-weight:\s*450;\s*text-align:\s*right;/);
  assert.equal(columns[0].querySelector(".usage-column-meta"), null);
  assert.equal(columns[1].querySelector(".usage-column-meta span:first-of-type").textContent, "最多显示 8 项");
  assert.equal(columns[2].querySelector(".usage-column-meta"), null);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-column-meta\s*\{[\s\S]*?justify-content:\s*flex-end;/);
  assert.match(host.shadowRoot.querySelector(".usage-refresh-countdown").textContent, /^刷新 \d+秒后$/);
  assert.equal(host.shadowRoot.querySelector(".usage-mode-switches").hidden, true);
  assert.equal(host.shadowRoot.querySelector("[data-toggle-settings]").textContent, "设置");
  host.shadowRoot.querySelector("[data-toggle-settings]").click();
  assert.equal(host.shadowRoot.querySelector(".usage-mode-switches").hidden, false);
  assert.match(css, /\.usage-mode-toggle\s*\{[^}]*font-size: 9px;[^}]*opacity: \.72;/);
  assert.match(css, /\.usage-mode-toggle\s*\{ font-size: 8px;/);
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-mode-toggle")].map((item) => item.textContent), ["极简模式", "倒计时可视化", "30 秒刷新", "English UI", "自动更新", "API 栏", "用量图表", "用量统计面板"]);
  assert.match(host.shadowRoot.querySelector('input[data-setting="updateNotifications"]').closest("label").title, /12 小时/);
  assert.equal(host.shadowRoot.querySelectorAll(".usage-mode-switches > .usage-mode-toggle input[type=checkbox]").length, 8);
  assert.equal(host.shadowRoot.querySelector('[data-setting="showResetForecast"]'), null);
  assert.equal(host.shadowRoot.querySelector(".usage-mode-toggle-api"), null);
  checkResumeSection("off");
  assert.match(host.shadowRoot.querySelector('input[data-setting="autoResume"]').title, /关闭.*\n.*额度恢复/);
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').value, "继续");
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').closest(".usage-auto-resume-field").querySelector(".usage-auto-resume-label").textContent, "续跑发送内容");
  assert.equal(host.shadowRoot.querySelector('[data-setting="showHourlyActivity"]').closest(".usage-column").dataset.source, "official");
  const refreshToggle = () => host.shadowRoot.querySelector('input[data-setting="refreshEvery30Seconds"]');
  assert.equal(refreshToggle().checked, false);
  refreshToggle().click();
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.getSettings().refreshEvery30Seconds, true);
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).refreshEvery30Seconds, true);
  refreshToggle().click();
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.getSettings().refreshEvery30Seconds, false);
  const autoResumeMetric = checkResumeSection("off");
  assert.equal(autoResumeMetric.checked, false);
  autoResumeMetric.click();
  checkResumeSection("off");
  checkMetricHints("zh");
  assert.equal(resumeSummary().textContent, "续跑");
  assert.equal(resumeSummary().querySelector('input[data-summary-setting="autoResume"]').checked, false);
  resumeSummary().querySelector('input[data-summary-setting="autoResume"]').click();
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).autoResumeThreads[currentThreadId].enabled, true);
  assert.equal(host.shadowRoot.querySelector(".usage-popover").hidden, false);
  checkResumeSection("idle");
  assert.match(resumeSection().querySelector('input[data-setting="autoResume"]').title, /已启用/);
  resumeSummary().querySelector('input[data-summary-setting="autoResume"]').click();
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).autoResumeThreads[currentThreadId].enabled, false);
  assert.equal(host.shadowRoot.querySelector(".usage-popover").hidden, false);
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage({ ...usage, autoResume: { status: "queued" } });
  checkResumeSection("off");
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  host.shadowRoot.querySelector('input[data-setting="minimalMode"]').click();
  assert.equal(resumeSummary().textContent, "");
  assert.match(resumeSummary().title, /关闭.*\n.*额度恢复/);
  assert.ok(resumeSummary().querySelector('input[data-summary-setting="autoResume"]'));
  host.shadowRoot.querySelector('input[data-setting="minimalMode"]').click();
  assert.equal(resumeSummary().textContent, "续跑");
  checkResumeSection("off").click();
  assert.equal(resumeSummary(), null);
  assert.equal(host.shadowRoot.querySelector('.usage-column-footer').firstElementChild.className, "usage-mode-switches");
  assert.equal(host.shadowRoot.querySelector('.usage-column-footer').lastElementChild.className, "usage-column-meta");
  assert.equal(columns[1].querySelector(".usage-column-footer").nextElementSibling, columns[1].querySelector(".usage-column-brand"));
  host.shadowRoot.querySelector('input[data-setting="showApiColumns"]').click();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-column-heading")].map((item) => item.textContent), ["本会话", "官方订阅", "重置概率预测（仅供参考）"]);
  assert.equal(host.shadowRoot.querySelector(".usage-columns").style.getPropertyValue("--usage-column-count"), "3");
  assert.equal(host.style.getPropertyValue("--usage-column-widths"), "264px 240px 240px");
  assert.equal(host.style.getPropertyValue("--usage-popover-width"), "768px", "three columns plus 12px on each side");
  const regions = [...host.shadowRoot.querySelectorAll(".usage-columns .usage-region")];
  assert.equal(regions.length, 5);
  for (const [index, selector] of [".usage-comparison", ".usage-column-footer", ".usage-reset-method", ".usage-tibo-activity-text", ".usage-feed-tabs"].entries()) {
    assert.ok(regions[index].querySelector(selector));
    assert.equal(regions[index].querySelector(".usage-region"), null, "each section has its own frame");
  }
  assert.equal(host.style.getPropertyValue("--usage-popover-shift"), "-176px");
  assert.equal(host.shadowRoot.querySelector('.usage-column[data-status="ready"] + .usage-column .usage-column-footer') !== null, true);
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).showApiColumns, false);
  checkResumeSection("off").click();
  assert.equal(resumeSummary().textContent, "续跑");
  host.shadowRoot.querySelector('input[data-setting="showApiColumns"]').click();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-column-heading")].map((item) => item.textContent),
    ["本会话", "官方订阅", "重置概率预测（仅供参考）", "API 账户", "API Key"]);
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).showApiColumns, true);
  assert.equal(host.shadowRoot.querySelectorAll(".usage-column").length, 5);
  assert.equal(host.style.getPropertyValue("--usage-column-widths"), wrappedFiveColumns);
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).showResetForecast, undefined);
  assert.equal(checkResumeSection("off").checked, true, "changing the API columns keeps the bar selection");
  resumeSection().querySelector(resumePinSelector).click();
  assert.equal(resumeSummary(), null);
  assert.equal(host.shadowRoot.querySelector('input[data-setting="showQuotaToken"]'), null);
  assert.equal(host.shadowRoot.querySelector('.usage-column[data-source="quota-token"]'), null);
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).showQuotaToken, undefined);
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-config-trigger")].map((button) => button.textContent), ["配置", "配置"]);
  // Both forms share the same button. Mixing currentColor with Canvas used to hide its label.
  const submitStyle = host.shadowRoot.querySelector("style").textContent.match(/\.usage-config-submit\s*\{([^}]*)\}/)[1];
  assert.match(submitStyle, /color:\s*white;/);
  assert.match(submitStyle, /background:\s*#147f69;/);
  host.shadowRoot.querySelector('[data-configure-source="api-account"]').click();
  let accountForm = host.shadowRoot.querySelector('[data-config-source="api-account"]');
  assert.ok(accountForm);
  assert.equal(accountForm.querySelector('[data-config-field="baseUrl"]').value, "https://www.cctq.ai");
  assert.equal(accountForm.querySelector('[data-config-field="userId"]').value, "10530");
  assert.equal(accountForm.querySelector('[data-config-field="token"]').type, "password");
  assert.equal(accountForm.querySelector('[data-config-field="token"]').closest(".usage-config-field").querySelector(".usage-config-label").textContent, "访问令牌（Access Token）");
  assert.match(accountForm.querySelector('[data-config-field="token"]').closest(".usage-config-field").querySelector(".usage-config-hint").textContent, /不显示已保存的凭据/);
  assert.equal(accountForm.querySelector('[data-config-field="initialTokens"]').value, "123456");
  assert.match(accountForm.querySelector('[data-config-field="initialTokens"]').closest(".usage-config-field").querySelector(".usage-config-hint").textContent, /完整整数/);
  accountForm.querySelector(".usage-config-submit").click();
  assert.equal(host.shadowRoot.querySelector(".usage-config-submit:disabled").textContent, "正在验证并保存…");
  assert.equal(configurationPayloads.length, 1);
  assert.equal(configurationPayloads[0].type, "api-account");
  assert.equal(configurationPayloads[0].token, "");
  assert.equal(configurationPayloads[0].initialTokens, "123456");
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.configurationResult(configurationPayloads[0].requestId, {
    ok: true,
    configuration: window.__CODEX_USAGE_MONITOR_CONFIGURATION__,
  }), true);
  assert.match(host.shadowRoot.querySelector(".usage-config-status").textContent, /安全保存/);
  assert.equal(host.shadowRoot.querySelector(".usage-config-submit:enabled").textContent, "保存配置");
  host.shadowRoot.querySelector('[data-configure-source="api-account"]').click();
  host.shadowRoot.querySelector('[data-configure-source="acme"]').click();
  const configuredProviderForm = host.shadowRoot.querySelector('[data-config-source="acme"]');
  assert.equal(configuredProviderForm.querySelector('[data-config-field="preset"]'), null);
  assert.equal(configuredProviderForm.querySelector('[data-config-field="apiKey"]').type, "password");
  assert.equal(configuredProviderForm.querySelector(".usage-config-disclosure > summary").textContent, "连接设置");
  assert.equal(configuredProviderForm.querySelector(".usage-config-disclosure").open, false);
  assert.doesNotMatch(configuredProviderForm.textContent, /CCTQ/);
  configuredProviderForm.querySelector(".usage-config-submit").click();
  assert.equal(configurationPayloads.length, 2);
  assert.equal(configurationPayloads[1].type, "api-key");
  assert.equal(configurationPayloads[1].preset, undefined);
  assert.equal(configurationPayloads[1].provider.label, "API Key");
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.configurationResult(configurationPayloads[1].requestId, {
    ok: true,
    configuration: window.__CODEX_USAGE_MONITOR_CONFIGURATION__,
  }), true);
  host.shadowRoot.querySelector('[data-configure-source="acme"]').click();
  assert.equal(host.shadowRoot.querySelector(".usage-summary").firstElementChild.className, "usage-refresh-ring");
  assert.equal(host.shadowRoot.querySelector(".usage-refresh-ring").hidden, true);

  host.shadowRoot.querySelector('input[data-setting="minimalMode"]').click();
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).minimalMode, true);
  assert.equal(host.dataset.density, "normal");
  assert.equal(host.shadowRoot.querySelector(".usage-column-meta span:first-of-type").textContent, "极简最多 14 项");
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-summary-item")].map((item) => item.textContent), ["3822万", "75%", "¥20", "¥5", "不限"]);
  const minimalExtraSelectors = [
    'input[data-source="official"][data-metric="todayTokens"]',
    'input[data-source="official"][data-metric="lifetimeTokens"]',
    'input[data-source="api-account"][data-metric="totalTokens"]',
    'input[data-source="api-account"][data-metric="todayTokens"]',
    'input[data-source="api-account"][data-metric="usedQuota"]',
    'input[data-source="api-account"][data-metric="lastQuota"]',
    'input[data-source="api-account"][data-metric="lastModel"]',
    'input[data-source="api-account"][data-metric="lastRequestAt"]',
    'input[data-source="api-account"][data-metric="lastLatency"]',
  ];
  for (const [index, selector] of minimalExtraSelectors.entries()) {
    host.shadowRoot.querySelector(selector).click();
    if (index === 2) assert.equal(host.shadowRoot.querySelectorAll(".usage-summary-item").length, 8);
    if (index === 2) assert.equal(host.dataset.density, "normal");
  }
  assert.equal(host.shadowRoot.querySelectorAll(".usage-summary-item").length, 14);
  assert.equal(host.dataset.density, "packed");
  const fifteenth = host.shadowRoot.querySelector('input[data-source="acme"][data-metric="expiresAt"]');
  assert.equal(fifteenth.disabled, true);
  assert.equal(resumeSection().querySelector(resumePinSelector).disabled, true);
  assert.equal(resumeSection().querySelector('input[data-setting="autoResume"]').disabled, false,
    "a full bar blocks pinning, not enabling resume");
  fifteenth.checked = true;
  fifteenth.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(host.shadowRoot.querySelectorAll(".usage-summary-item").length, 14);
  for (const selector of minimalExtraSelectors) {
    const input = host.shadowRoot.querySelector(selector);
    input.checked = false;
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
  }
  assert.deepEqual(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).metrics["api-account"], ["balance"]);
  host.shadowRoot.querySelector('input[data-setting="minimalMode"]').click();
  assert.notEqual(host.dataset.density, "normal");

  host.shadowRoot.querySelector('input[data-setting="countdownVisualization"]').click();
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).countdownVisualization, true);
  assert.equal(host.shadowRoot.querySelector(".usage-refresh-ring").hidden, false);
  const realDateNow = window.Date.now;
  let ringNow = realDateNow();
  window.Date.now = () => ringNow;
  const firstCycleUsage = structuredClone(usage);
  firstCycleUsage.nextRefreshAt = ringNow + 60000;
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(firstCycleUsage), true);
  assert.equal(host.shadowRoot.querySelector(".usage-refresh-ring").style.getPropertyValue("--usage-refresh-progress"), "0deg");
  ringNow += 30000;
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(firstCycleUsage), true);
  assert.equal(host.shadowRoot.querySelector(".usage-refresh-ring").style.getPropertyValue("--usage-refresh-progress"), "180deg");
  ringNow += 30000;
  const reverseCycleUsage = structuredClone(usage);
  reverseCycleUsage.nextRefreshAt = ringNow + 60000;
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(reverseCycleUsage), true);
  assert.equal(host.shadowRoot.querySelector(".usage-refresh-ring").style.getPropertyValue("--usage-refresh-progress"), "0deg");
  ringNow += 60000;
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(reverseCycleUsage), true);
  assert.equal(host.shadowRoot.querySelector(".usage-refresh-ring").style.getPropertyValue("--usage-refresh-progress"), "360deg");
  window.Date.now = realDateNow;
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage), true);

  const proUsage = structuredClone(usage);
  proUsage.sources.official = toOfficialUsageSource(normalizeUsageView({
    rateLimits: { limitId: "codex", planType: "pro", primary: { usedPercent: 56, windowDurationMins: 10080, resetsAt: secondaryResetsAt } },
    rateLimitsByLimitId: { codex_bengalfox: { limitId: "codex_bengalfox", primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: primaryResetsAt } } },
  }, null));
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(proUsage);
  const primaryCheckbox = () => host.shadowRoot.querySelector('input[data-source="official"][data-metric="primaryRemaining"]');
  const primarySummary = () => host.shadowRoot.querySelector('.usage-summary-item[data-source="official"][data-metric="primaryRemaining"]');
  assert.ok(primaryCheckbox(), "Pro retains the 5h row and checkbox");
  assert.equal(primaryCheckbox().checked, true, "saved selection survives");
  assert.equal(primaryCheckbox().closest('.usage-detail-row').querySelector('.usage-detail-value').textContent, "--");
  assert.equal(primarySummary().textContent, "5时--");
  host.shadowRoot.querySelector('input[data-setting="minimalMode"]').click();
  assert.equal(primarySummary().textContent, "--");
  host.shadowRoot.querySelector('input[data-setting="minimalMode"]').click();
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  assert.equal(primarySummary().textContent, "5时75%", "other plans resume their normal value");

  const resumeMessageInput = host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]');
  resumeMessageInput.value = "请继续完成当前任务";
  resumeMessageInput.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).autoResumeThreads[currentThreadId].message, "请继续完成当前任务");
  host.shadowRoot.querySelector('input[data-setting="autoResume"]').click();
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).autoResumeThreads[currentThreadId].enabled, true);

  const otherUsage = structuredClone(usage);
  otherUsage.currentThreadId = otherThreadId;
  const previousEditor = host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]');
  previousEditor.focus();
  previousEditor.value = "Uncommitted text for A";
  const whileTyping = structuredClone(usage);
  whileTyping.sources.session.metrics.find(metric => metric.id === "currentTaskTokens").value = "3999万";
  whileTyping.autoResume = { status: "sending" };
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(whileTyping);
  assert.match(host.shadowRoot.querySelector('.usage-column[data-source="session"]').textContent, /3999万/,
    "typing a resume message must not freeze the main session metrics");
  assert.equal(resumeSection().dataset.resumeState, "sending");
  assert.match(resumeSection().querySelector('input[data-setting="autoResume"]').getAttribute("aria-description"), /正在.*发送/);
  assert.equal(host.shadowRoot.activeElement, previousEditor);
  assert.equal(previousEditor.value, "Uncommitted text for A");
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(otherUsage), true);
  assert.equal(previousEditor.isConnected, false, "changing threads must retire the previous thread's focused editor");
  previousEditor.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').value, "继续");
  checkResumeSection("off");
  host.shadowRoot.querySelector('input[data-setting="autoResume"]').click();
  checkResumeSection("idle");
  const otherMessageInput = host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]');
  otherMessageInput.value = "继续 B";
  otherMessageInput.dispatchEvent(new window.Event("change", { bubbles: true }));
  const independentSettings = JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2"));
  assert.equal(independentSettings.autoResumeThreads[currentThreadId].enabled, true);
  assert.equal(independentSettings.autoResumeThreads[currentThreadId].message, "请继续完成当前任务");
  assert.equal(independentSettings.autoResumeThreads[otherThreadId].enabled, true);
  assert.equal(independentSettings.autoResumeThreads[otherThreadId].message, "继续 B");
  host.shadowRoot.querySelector('[data-configure-source="api-account"]').click();
  const focusedApiInput = host.shadowRoot.querySelector('[data-config-field="baseUrl"]');
  focusedApiInput.focus();
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage), true);
  assert.equal(host.shadowRoot.activeElement, focusedApiInput, "switching threads preserves the unrelated API editor");
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').value, "请继续完成当前任务");
  const changedQuota = structuredClone(usage);
  changedQuota.sources.official.metrics[0].value = "63%";
  const compactQuota = host.shadowRoot.querySelector('.usage-summary-item[data-metric="primaryRemaining"]');
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(changedQuota);
  assert.match(host.shadowRoot.querySelector('.usage-column[data-source="official"]').textContent, /63%/,
    "typing in the API form must not freeze the official quota in the expanded panel");
  assert.equal(host.shadowRoot.activeElement, focusedApiInput);
  assert.equal(host.shadowRoot.querySelector('.usage-summary-item[data-metric="primaryRemaining"]'), compactQuota,
    "a data update must keep the collapsed hover target mounted");
  assert.match(compactQuota.title, /63%/);
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  assert.match(compactQuota.title, /75%/);
  host.shadowRoot.querySelector('[data-configure-source="api-account"]').click();
  assert.equal(host.shadowRoot.querySelector('input[data-setting="autoResume"]').checked, true);
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').value, "请继续完成当前任务");

  const sharedSelector = 'input[data-setting="autoResumeSharedMessage"]';
  const updateResume = (status, reason, expectedState = status) => {
    window.__CODEX_USAGE_MONITOR_STATE__.updateUsage({ ...usage, autoResume: { status, reason } });
    assert.equal(resumeSection().dataset.resumeState, expectedState, reason || status);
    assert.equal(resumeSection().querySelector('[data-setting-text="autoResumeMessage"]').value, "请继续完成当前任务");
  };
  updateResume("waiting");
  updateResume("sending");
  updateResume("queued");
  assert.match(host.shadowRoot.querySelector('.usage-auto-resume-note').textContent, /已排队.*后台.*请勿重复发送/);
  assert.match(host.shadowRoot.querySelector('input[data-setting="autoResume"]').title, /已排队/);
  updateResume("waiting", "desktop-queue-pending");
  assert.equal(host.shadowRoot.querySelector('.usage-auto-resume-note').textContent, "原任务有排队消息，等待队列处理");
  updateResume("waiting", "desktop-send-timeout", "error");
  assert.equal(host.shadowRoot.querySelector('.usage-auto-resume-error').textContent, "续跑发送超时，等待重试");
  updateResume("sent");
  assert.equal(host.shadowRoot.querySelector('.usage-auto-resume-error'), null);
  assert.equal(host.shadowRoot.querySelector('.usage-auto-resume-note'), null);
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  checkResumeSection("idle");
  assert.equal(host.shadowRoot.querySelector(sharedSelector).checked, false);
  host.shadowRoot.querySelector(sharedSelector).click();
  const sharedMessageInput = host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]');
  sharedMessageInput.value = "所有对话继续";
  sharedMessageInput.dispatchEvent(new window.Event("change", { bubbles: true }));
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage({ ...usage, currentThreadId: otherThreadId });
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').value, "所有对话继续");
  host.shadowRoot.querySelector('input[data-setting="autoResume"]').click();
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).autoResumeThreads[otherThreadId].message, "继续 B");
  host.shadowRoot.querySelector('input[data-setting="autoResume"]').click();
  host.shadowRoot.querySelector(sharedSelector).click();
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').value, "所有对话继续");
  const retainedSettings = JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2"));
  assert.equal(retainedSettings.autoResumeThreads[currentThreadId].message, "所有对话继续");
  assert.equal(retainedSettings.autoResumeThreads[otherThreadId].message, "所有对话继续");
  const independentMessage = host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]');
  independentMessage.value = "B 单独修改";
  independentMessage.dispatchEvent(new window.Event("change", { bubbles: true }));
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').value, "所有对话继续");
  const currentMessage = host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]');
  currentMessage.value = "请继续完成当前任务";
  currentMessage.dispatchEvent(new window.Event("change", { bubbles: true }));
  const densityToggle = host.shadowRoot.querySelector('input[data-source="api-account"][data-metric="balance"]');
  assert.equal(densityToggle.checked, true);
  densityToggle.click();
  assert.deepEqual(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).metrics["api-account"], []);
  assert.equal(host.shadowRoot.querySelectorAll(".usage-summary-item").length, 4);
  assert.equal(host.dataset.density, "normal");
  host.shadowRoot.querySelector('input[data-source="api-account"][data-metric="balance"]').click();
  assert.equal(host.shadowRoot.querySelectorAll(".usage-summary-item").length, 5);
  assert.notEqual(host.dataset.density, "normal");

  const stableInput = host.shadowRoot.querySelector('[data-source="api-account"][data-metric="totalTokens"]');
  stableInput.focus();
  const initialColumns = [...host.shadowRoot.querySelectorAll(".usage-column")];
  const refreshedSession = structuredClone(usage);
  refreshedSession.sources.session.metrics.find(metric => metric.id === "currentTaskTokens").value = "3900万";
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(refreshedSession);
  assert.equal(host.shadowRoot.activeElement, stableInput, "a session update keeps keyboard focus in an unchanged column");
  assert.match(host.shadowRoot.querySelector('.usage-column[data-source="session"]').textContent, /3900万/);
  assert.ok(initialColumns.slice(1).every(column => column.isConnected), "only the changed column should be rebuilt");
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(host.shadowRoot.querySelector('[data-source="api-account"][data-metric="totalTokens"]'), stableInput);
  stableInput.blur();

  for (const selector of [
    '[data-source="api-account"][data-metric="totalTokens"]',
    '[data-source="api-account"][data-metric="todayTokens"]',
    '[data-source="acme"][data-metric="expiresAt"]',
  ]) {
    const input = host.shadowRoot.querySelector(selector);
    input.checked = true;
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
  }
  assert.equal(host.shadowRoot.querySelectorAll(".usage-summary-item").length, 8);
  assert.equal(host.dataset.density, "packed");
  assert.deepEqual(
    [...host.shadowRoot.querySelectorAll(".usage-summary-item")].map((item) => `${item.dataset.source}:${item.dataset.metric}`),
    [
      "session:currentTaskTokens",
      "official:primaryRemaining",
      "acme:usedAmount",
      "acme:quotaLimit",
      "api-account:balance",
      "api-account:totalTokens",
      "api-account:todayTokens",
      "acme:expiresAt",
    ],
  );
  const ninth = host.shadowRoot.querySelector('[data-source="api-account"][data-metric="lastModel"]');
  assert.equal(ninth.disabled, true);
  ninth.checked = true;
  ninth.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(host.shadowRoot.querySelectorAll(".usage-summary-item").length, 8);

  // Swapping the two totals reuses a slot, even at the bar's limit.
  const withAgents = structuredClone(usage);
  const agentView = { currentThreadId, currentTaskTokens: 2_614_206, lastTurnTokens: 37_105,
    cacheHitRate: 50, cacheBreakdown: { hasSubagents: true, subagentRate: 80, combinedRate: 60, incomplete: false },
    lastTurnCacheHitRate: 35.24, lastTurnCacheBreakdown: { hasSubagents: true, subagentRate: 74.56, combinedRate: 48.19, incomplete: false },
    lastTurnSubagents: [{ name: "Alpha", tokens: 2_000 }],
    subagents: [{ name: "Alpha", tokens: 522_742 }, { name: "Beta", tokens: null }] };
  const updateAgents = () => {
    withAgents.sources.session = toSessionUsageSource(agentView);
    window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(withAgents);
  };
  const barTotal = () => host.shadowRoot.querySelector('.usage-summary-item[data-source="session"]');
  updateAgents();
  assert.equal(comparison().localName, "table");
  assert.deepEqual(scopeLabels(), ["综合", "主 Agent", "子 Agent"]);
  assert.deepEqual([...comparison().querySelectorAll("tbody tr")].map(tr =>
    [...tr.querySelectorAll("td input")].map(el => el.dataset.metric)), tablePins);
  assert.deepEqual([...comparison().querySelectorAll("tbody th")].map(th => th.firstChild.textContent),
    ["累计 Token", "上轮 Token", "总命中率", "上轮命中率", "输出速度"]);
  assert.equal(comparison().querySelector("th small").textContent, "tok/s");
  assert.deepEqual(compareValues("lastTurnTokens"), ["4万", "4万", "2000"]);
  assert.deepEqual(compareValues("cacheHitRate"), ["60%", "50%", "80%"]);
  assert.deepEqual(compareValues("lastTurnCacheHitRate"), ["48.2%", "35.2%", "74.6%"]);
  assert.deepEqual(compareValues("turnOutputSpeed"), ["--", "--", "--"]);
  for (const id of tablePins.flat()) {
    assert.equal(host.shadowRoot.querySelectorAll(`input[data-source="session"][data-metric="${id}"]`).length, 1, id);
    assert.ok(agentInput(id).getAttribute("aria-label") && agentRow(id).querySelector("label .usage-detail-value"), id);
    assert.ok(agentRow(id).title.length > 12 && agentInput(id).getAttribute("aria-description") === agentRow(id).title, id);
  }
  assert.equal(agentRow("subagentCount").querySelector(".usage-detail-value").textContent, "2");
  assert.match(agentRow("subagentTokens").querySelector(".usage-detail-value").title, /Alpha · 522,742\n2\. Beta · --/);
  assert.equal(barTotal().dataset.metric, "currentTaskTokens");
  assert.equal(agentInput("taskTotalTokens"), null);
  const sessionHint = agentRow("currentTaskTokens").querySelector(".usage-detail-value").title;
  assert.match(sessionHint, /3,136,948\+ Token\n主会话 · 2,614,206\n子 Agent 合计 · 522,742\+\n1\. Alpha · 522,742\n2\. Beta · --/);
  assert.ok(barTotal().title.includes(sessionHint));
  assert.match(agentRow("lastTurnTokens").title, /39,105 Token\n主会话 · 37,105\n子 Agent 合计 · 2,000\n1\. Alpha · 2,000/);
  assert.doesNotMatch(agentRow("lastTurnTokens").title, /Beta|522,742/);
  {
    const agents = counts => counts.map((tokens, i) => ({ name: "ABCDEFGH"[i], tokens }));
    const ranked = toSessionUsageSource({ ...agentView,
      subagents: agents([10_010, 10_013, 10_012, 10_011, 10_010, 10_009, 10_014, null]),
      lastTurnSubagents: agents([2, 5, 4, 1, 8, 3, 6, 0]) });
    window.__CODEX_USAGE_MONITOR_STATE__.updateUsage({ ...withAgents, sources: { ...withAgents.sources, session: ranked } });
    const names = hint => Array.from(hint.matchAll(/^\d+\. (\w+) · /gm), match => match[1]).join("");
    assert.equal(agentRow("subagentCount").querySelector(".usage-detail-value").textContent, "8");
    assert.match(barTotal().title, /2,684,285\+ Token[\s\S]*子 Agent 合计 · 70,079\+/);
    for (const hint of [barTotal().title, agentRow("currentTaskTokens").title, agentRow("subagentTokens").title]) {
      assert.equal(names(hint), "GBCDA", "exact counts, stable ties, and only five ranked entries");
    }
    for (const id of ["lastTurnTokens", "subagentLastTurnTokens"]) assert.equal(names(agentRow(id).title), "EGBCF");
    const en = window.__CODEX_USAGE_MONITOR_MODULES__.i18n.createTranslator("en");
    const combined = ranked.metrics.find(m => m.id === "currentTaskTokens");
    const english = en.metricHint(combined.id, "session", combined);
    assert.match(english, /Subagents · 70,079\+/);
    assert.equal(names(english), "GBCDA");
    assert.equal(names(en.metricHint("subagentTokens", "session", { agents: agents([null, 0]) })), "BA");
    updateAgents();
  }
  assert.equal(agentInput("mainThreadTokens").disabled, false);
  agentInput("mainThreadTokens").click();
  assert.equal(agentInput("currentTaskTokens").checked, false);
  assert.equal(barTotal().dataset.metric, "mainThreadTokens");
  assert.match(barTotal().title, /2,614,206 Token/);
  assert.doesNotMatch(barTotal().title, /Alpha/);
  assert.equal(host.shadowRoot.querySelector(".usage-summary-item"), barTotal());
  const plainChat = { ...usage, currentThreadId: otherThreadId };
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(plainChat);
  assert.deepEqual(scopeLabels(), ["综合", "主 Agent", "子 Agent"]);
  assert.deepEqual(compareValues("currentTaskTokens"), ["3822万", "3822万", "—"]);
  assert.equal(agentRow("subagentCount").querySelector(".usage-detail-value").textContent, "0");
  assert.equal(agentInput("mainThreadTokens").checked, true);
  assert.equal(agentInput("currentTaskTokens").checked, false);
  assert.equal(barTotal().dataset.metric, "mainThreadTokens");
  assert.match(barTotal().title, /仅主会话 Token.*3822万/);
  assert.doesNotMatch(agentRow("subagentTokens").title, /Alpha|Beta/);
  agentView.subagents[1].tokens = 52;
  updateAgents();
  assert.equal(agentInput("mainThreadTokens").checked, true);
  agentInput("currentTaskTokens").click();
  assert.match(barTotal().title, /3,137,000/);
  assert.deepEqual(compareValues("currentTaskTokens"), ["314万", "261万", "52万"]);
  assert.doesNotMatch(barTotal().textContent, /\+/);
  assert.match(agentRow("subagentTokens").title, /Beta · 52/);
  agentView.subagents[1].tokens++;
  updateAgents();
  assert.match(agentRow("subagentTokens").title, /Beta · 53/, "refresh details even when rounded totals do not change");
  assert.match(agentRow("currentTaskTokens").title, /3,137,001/);
  const pointMetric = (target, type, relatedTarget = null) =>
    target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, relatedTarget }));
  {
    const row = agentRow("currentTaskTokens");
    const input = agentInput("currentTaskTokens");
    const detail = row.querySelector(".usage-detail-value");
    const summary = barTotal();
    const original = row.title;
    pointMetric(detail, "pointerover");
    for (let i = 1; i <= 3; i++) {
      const previous = detail.textContent;
      agentView.subagents[1].tokens += 20000;
      updateAgents();
      assert.equal(agentRow("currentTaskTokens"), row);
      assert.equal(row.querySelector(".usage-detail-value"), detail);
      assert.notEqual(detail.textContent, previous);
      assert.equal(row.title, original);
      assert.equal(detail.title, original);
      assert.notEqual(input.getAttribute("aria-description"), original);
      assert.ok(summary.title.includes(input.getAttribute("aria-description")));
      if (i === 1) {
        pointMetric(detail, "pointerout", input);
        pointMetric(input, "pointerover", detail);
      }
    }
    pointMetric(input, "pointerout");
    assert.equal(row.title, input.getAttribute("aria-description"));
    assert.equal(detail.title, row.title);
    assert.match(detail.title, /3,197,001/);
    const summaryHint = summary.title;
    pointMetric(summary, "pointerover");
    agentView.subagents[1].tokens = 53;
    updateAgents();
    assert.equal(barTotal(), summary);
    assert.equal(summary.title, summaryHint);
    assert.match(summary.textContent, /314万/);
    pointMetric(summary, "pointercancel");
    assert.ok(summary.title.includes(row.title));
    assert.match(summary.title, /3,137,001/);
  }
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);

  const balance = host.shadowRoot.querySelector('input[data-source="api-account"][data-metric="balance"]');
  balance.checked = false;
  balance.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(host.shadowRoot.querySelectorAll(".usage-summary-item").length, 7);
  assert.equal(host.shadowRoot.querySelector('[data-source="api-account"][data-metric="lastModel"]').disabled, false);

  updateAgents();
  agentInput("lastTurnTokens").click();
  const barLastTurn = () => host.shadowRoot.querySelector('.usage-summary-item[data-metric="lastTurnTokens"]');
  assert.ok(barLastTurn().title.includes(agentRow("lastTurnTokens").title));
  agentView.lastTurnIncomplete = true;
  updateAgents();
  assert.match(barLastTurn().title, /只计入能确认属于该轮.*\n.*\n39,105\+/);
  assert.match(barLastTurn().textContent, /\+/);
  agentView.lastTurnIncomplete = false;
  agentInput("lastTurnTokens").click();
  updateAgents();
  for (const [id, key, label, main, details] of [
    ["cacheHitRate", "cacheBreakdown", "总缓存", "50%", "子 Agent · 80%\n综合 · 60%"],
    ["lastTurnCacheHitRate", "lastTurnCacheBreakdown", "上次缓存", "35.2%", "子 Agent · 74.6%\n综合 · 48.2%"],
  ]) {
    agentInput(id).click();
    const checkCache = breakdown => {
      const value = agentRow(id).querySelector(".usage-detail-value");
      const summary = host.shadowRoot.querySelector(`.usage-summary-item[data-metric="${id}"]`);
      assert.equal(value.textContent, main);
      assert.equal(summary.textContent.replace(/\s/g, ""), label + main);
      assert.match(value.title, /主会话.*不含子 Agent/);
      assert.ok(value.title.includes("主会话 · " + main + "\n" + breakdown), value.title);
      assert.match(value.title, /缓存输入 Token 总数除以输入 Token 总数/);
      assert.equal(agentRow(id).title, value.title);
      assert.ok(summary.title.includes(value.title), summary.title);
    };
    checkCache(details);
    // Only the secondary rates change. Neither main display value should change.
    const original = agentView[key];
    agentView[key] = { ...original, subagentRate: 0, combinedRate: 25 };
    updateAgents();
    checkCache("子 Agent · 0%\n综合 · 25%");
    assert.deepEqual(compareValues(id), ["25%", main, "0%"]);
    agentView[key] = { hasSubagents: true, subagentRate: null, combinedRate: null, incomplete: true };
    updateAgents();
    checkCache("子 Agent · --\n综合 · --");
    assert.deepEqual(compareValues(id), ["--", main, "--"]);
    assert.match(agentRow(id).title, /记录缺失/);
    agentView[key] = original;
    updateAgents();
    agentInput(id).click();
  }
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);

  const saved = JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2"));
  assert.equal(saved.unifiedMetricsVersion, 2);
  assert.equal(saved.source, undefined);
  assert.deepEqual(saved.metrics["api-account"], ["totalTokens", "todayTokens"]);
  assert.deepEqual(saved.metricOrder, [
    "session:currentTaskTokens",
    "official:primaryRemaining",
    "acme:usedAmount",
    "acme:quotaLimit",
    "api-account:totalTokens",
    "api-account:todayTokens",
    "acme:expiresAt",
  ]);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().ok, true);
  assert.match(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().strategy, /composer|editable/);

  host.shadowRoot.querySelector('input[data-setting="englishUi"]').click();
  checkMetricHints("en");
  assert.equal(host.shadowRoot.querySelector('[data-setting="showUsageDashboard"]').getAttribute("aria-label"), "Usage dashboard");
  assert.deepEqual(
    [...host.shadowRoot.querySelectorAll(".usage-column")].map((column) => column.querySelector(".usage-column-heading").textContent),
    ["Session", "Official Subscription", "Reset Probability (FYI)", "API Account", "API Key"],
  );
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity .usage-digest-head").firstChild.textContent, "Tibo’s latest");
  assert.equal(host.shadowRoot.querySelector(".usage-reset-method").textContent, "Announced type: Reset credit");
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity a").textContent, "Open X");
  assert.equal(expandTibo().title, "Expand Tibo’s latest post");
  assert.equal(host.shadowRoot.querySelector('[data-feed-tab="news"]').textContent, "AI Daily");
  assert.equal(expandNews().title, "Expand AI Daily and Hot Topics");
  expandNews().click();
  assert.match(reader().querySelector(".usage-news-back").textContent, /Back/);
  assert.equal(reader().querySelector("time").textContent, "12-25 · 3 items");
  assert.equal(reader().querySelector(".usage-news-item").title, "Source · Example");
  reader().querySelector(".usage-news-back").click();
  assert.equal(host.shadowRoot.querySelector('input[data-metric="primaryRemaining"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "5-hour remaining");
  assert.equal(host.shadowRoot.querySelector('input[data-source="official"][data-metric="todayTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "128K");
  assert.equal(host.shadowRoot.querySelector('input[data-source="official"][data-metric="lifetimeTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "12M");
  assert.equal(officialText("freeResetCount"), "1 reset");
  assert.equal(officialText("freeResetExpiresAt"), "12-26 13:56");
  assert.equal(officialText("currentStreakDays"), "28 days");
  assert.equal(officialText("longestStreakDays"), "32 days");
  assert.deepEqual(scopeLabels(), ["Combined", "Main agent", "Subagents"]);
  assert.equal(agentInput("currentTaskTokens").getAttribute("aria-label"), "Current session tokens");
  const speedBreakdown = { combinedRate: 75, subagentRate: 45, combinedActive: true,
    agentCount: 2, peakConcurrency: 1, incomplete: false };
  Object.assign(agentView, { turnOutputSpeed: 30, speedBreakdown });
  updateAgents();
  assert.equal(agentInput("mainThreadTokens").getAttribute("aria-label"), "Main chat tokens");
  assert.deepEqual(scopeLabels(), ["Combined", "Main agent", "Subagents"]);
  assert.deepEqual(compareValues("lastTurnCacheHitRate"), ["48.2%", "35.2%", "74.6%"]);
  assert.equal(compareValues("currentTaskTokens")[0], "3.14M");
  assert.deepEqual(compareValues("turnOutputSpeed"), ["75.0", "30.0", "45.0"]);
  assert.match(agentRow("turnOutputSpeed").title, /combined.*75\.0/i);
  assert.match(agentRow("combinedTurnOutputSpeed").title, /currently generating output.*Faded readings are excluded/);
  assert.match(agentRow("subagentTurnOutputSpeed").title, /subagents currently generating output/);
  assert.match(agentRow("turnOutputSpeed").title, /less than 1 second.*usage but not speed/);
  assert.match(agentRow("turnOutputSpeed").title, /peak.*1/i);
  assert.equal(agentRow("currentTaskTokens").querySelector(".usage-detail-value").textContent, "3.14M");
  assert.match(agentRow("currentTaskTokens").title, /3,137,001 tokens\nMain chat · 2,614,206\nSubagents · 522,795/);
  assert.match(agentRow("lastTurnTokens").title, /39,105 tokens\nMain chat · 37,105\nSubagents · 2,000/);
  assert.match(agentRow("cacheHitRate").title, /Main chat · 50%\nSubagents · 80%\nCombined · 60%/);
  assert.match(agentRow("lastTurnCacheHitRate").title, /Main chat · 35\.2%\nSubagents · 74\.6%\nCombined · 48\.2%/);
  for (const id of ["cacheHitRate", "lastTurnCacheHitRate"]) assert.match(agentRow(id).title, /main chat.*Excludes subagents/);
  assert.match(agentRow("subagentTokens").title, /subagents.*\n522,795/);
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="executionTime"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "Total execution time");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="executionTime"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "11m31s");
  checkResumeSection("idle", "en");
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').closest(".usage-auto-resume-field").querySelector(".usage-auto-resume-label").textContent, "Resume message");
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').value, "请继续完成当前任务");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="currentTaskTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "38.22M");
  assert.equal(agentInput("lastTurnTokens").getAttribute("aria-label"), "Last answer tokens");
  assert.equal(agentInput("cacheHitRate").getAttribute("aria-label"), "Total cache hit rate");
  assert.equal(host.shadowRoot.querySelector('input[data-source="official"][data-metric="last7DaysTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "Tokens in last 7 days");
  assert.equal(host.shadowRoot.querySelector('input[data-source="official"][data-metric="last7DaysTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "2.4M");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="lastTurnTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "80K");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="contextCompactions"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "Automatic context compactions");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="contextCompactions"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "3");
  assert.equal(host.shadowRoot.querySelector('input[data-source="api-account"][data-metric="todayTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "40K");
  assert.equal(host.shadowRoot.querySelector('input[data-source="api-account"][data-metric="totalTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "360K");
  host.shadowRoot.querySelector('input[data-setting="englishUi"]').click();

  window.document.getElementById("composer-wrapper").innerHTML = composerMarkup();
  await new Promise((resolve) => setTimeout(resolve, 250));
  window.__CODEX_USAGE_MONITOR_STATE__.ensure();
  host = window.document.getElementById("codex-usage-monitor");
  assert.ok(host?.shadowRoot);
  assert.equal(host.shadowRoot.querySelectorAll(".usage-summary-item").length, 7);
  assert.equal(host.shadowRoot.querySelector(".usage-refresh-ring").hidden, false);

  // Goal/plan mode chips occupy the old permission-adjacent anchor.
  const modeComposer = window.document.querySelector('.composer-surface-chrome');
  const modeChips = [];
  for (const specs of [[['计划模式', 228, 80]], [['目标', 228, 110]], [['计划模式', 228, 80], ['目标', 312, 90]]]) {
    for (const chip of modeChips.splice(0)) chip.remove();
    for (const [label, x, width] of specs) {
      const chip = window.document.createElement('button');
      chip.textContent = label;
      chip.getBoundingClientRect = () => ({ x, y: 164, width, height: 28, right: x + width, bottom: 192 });
      modeComposer.append(chip);
      modeChips.push(chip);
    }
    window.__CODEX_USAGE_MONITOR_STATE__.ensure();
    assert.equal(host.hidden, false, 'mode chips should use the available gap to their right');
    assert.equal(host.dataset.anchor, 'right-control-gap');
    const left = Number.parseFloat(host.style.getPropertyValue('--usage-left'));
    const width = Number.parseFloat(host.style.getPropertyValue('--usage-max-width'));
    assert.equal(left, Math.max(...specs.map(([, x, width]) => x + width)) + 8);
    assert.ok(left + width <= 622 - 8, 'monitor must not overlap the model selector');
  }
  for (const chip of modeChips) chip.remove();
  window.__CODEX_USAGE_MONITOR_STATE__.ensure();
  assert.equal(host.dataset.anchor, 'approval');
  assert.equal(host.style.getPropertyValue('--usage-left'), '234px');

  // A question card puts the editable into the toolbar gap. Reserve a real
  // row beneath it and undo the reservation when the layout returns to normal.
  const questionComposer = window.document.querySelector('.composer-surface-chrome');
  const questionEditable = questionComposer.querySelector('[contenteditable="true"]');
  questionComposer.style.setProperty('padding-bottom', '6px', 'important');
  questionComposer.getBoundingClientRect = () => {
    const extra = Number.parseFloat(questionComposer.style.paddingBottom) - 6;
    return { x: 100, y: 100, width: 700, height: 100 + extra, right: 800, bottom: 200 + extra };
  };
  questionEditable.getBoundingClientRect = () =>
    ({ x: 234, y: 164, width: 380, height: 28, right: 614, bottom: 192 });
  for (let repeat = 0; repeat < 3; repeat += 1) {
    window.__CODEX_USAGE_MONITOR_STATE__.ensure();
    assert.equal(host.hidden, false);
    assert.equal(host.dataset.anchor, 'reserved-composer-row');
    assert.equal(host.style.getPropertyValue('--usage-left'), '128px', 'clear the rounded lower-left corner');
    assert.equal(host.style.getPropertyValue('--usage-max-width'), '644px');
    assert.equal(questionComposer.style.paddingBottom, '42px', 'reservation must not accumulate');
    const top = Number.parseFloat(host.style.getPropertyValue('--usage-top'));
    assert.ok(top >= 192 + 4, 'monitor must be below the editable and buttons');
    assert.ok(top + 28 <= questionComposer.getBoundingClientRect().bottom - 6);
  }
  questionEditable.getBoundingClientRect = () =>
    ({ x: 234, y: 158, width: 380, height: 40, right: 614, bottom: 198 });
  window.__CODEX_USAGE_MONITOR_STATE__.ensure();
  assert.ok(parseFloat(host.style.getPropertyValue('--usage-top')) >= 202, 'clear taller question inputs as well');
  window.__CODEX_USAGE_MONITOR_STATE__.cleanup();
  assert.equal(questionComposer.style.paddingBottom, '6px', 'cleanup restores native spacing');
  assert.equal(questionComposer.style.getPropertyPriority('padding-bottom'), 'important');
  window.eval(payload);
  host = window.document.getElementById('codex-usage-monitor');
  assert.equal(host.dataset.anchor, 'reserved-composer-row');
  delete questionEditable.getBoundingClientRect;
  window.__CODEX_USAGE_MONITOR_STATE__.ensure();
  assert.equal(questionComposer.style.paddingBottom, '6px', 'normal input restores native spacing');
  assert.equal(host.dataset.anchor, 'approval');
  assert.equal(host.style.getPropertyValue('--usage-left'), initialMonitorLeft, 'normal toolbar keeps its original position');

  window.document.getElementById("composer-wrapper").innerHTML = updatedComposerMarkup();
  await new Promise((resolve) => setTimeout(resolve, 250));
  window.__CODEX_USAGE_MONITOR_STATE__.ensure();
  host = window.document.getElementById("codex-usage-monitor");
  assert.ok(host?.shadowRoot);
  assert.equal(host.hidden, false);
  assert.equal(host.dataset.anchor, "control-gap");
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().ok, true);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().strategy, "explicit-editable");
  assert.ok(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().availableWidth > 300);

  // Both desktop modes share the layout and data-codex-composer attribute.
  // ChatGPT Work must remain supported under the same global ChatGPT mode.
  const savedModeSettings = JSON.stringify(window.__CODEX_USAGE_MONITOR_STATE__.getSettings());
  const placementModule = window.__CODEX_USAGE_MONITOR_MODULES__.placement;
  const chatEditable = window.document.querySelector('#composer-wrapper [contenteditable="true"]');
  const modeSwitch = window.document.createElement("button");
  modeSwitch.setAttribute("aria-haspopup", "menu");
  modeSwitch.setAttribute("aria-label", "切换模式，当前模式：Codex");
  modeSwitch.textContent = "Codex";
  modeSwitch.getBoundingClientRect = () => ({ x: 10, y: 10, width: 100, height: 30, right: 110, bottom: 40 });
  window.document.body.appendChild(modeSwitch);
  host.shadowRoot.querySelector(".usage-summary").click();
  modeSwitch.textContent = "ChatGPT";
  modeSwitch.setAttribute("aria-label", "切换模式，当前模式：ChatGPT");
  for (const attribute of ["aria-label", "placeholder", "data-placeholder"]) {
    chatEditable.removeAttribute("aria-label");
    for (const label of ["使用 ChatGPT Work", "Use ChatGPT Work", "Work with ChatGPT"]) {
      chatEditable.setAttribute(attribute, label);
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.ok(window.document.getElementById("codex-usage-monitor"), `${attribute}=${label} must keep ChatGPT Work mounted`);
    }
    chatEditable.removeAttribute(attribute);
  }
  chatEditable.setAttribute("aria-label", "给 ChatGPT 发送消息");
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(window.document.getElementById("codex-usage-monitor"), null);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().reason, "chatgpt-composer");
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  assert.equal(window.document.getElementById("codex-usage-monitor"), null, "usage refresh must not remount in ChatGPT");
  assert.equal(window.eval(payload).installed, false, "fresh injection in ChatGPT must stay hidden");
  modeSwitch.firstChild.data = "Codex";
  modeSwitch.setAttribute("aria-label", "Switch mode, current mode: Codex");
  chatEditable.setAttribute("aria-label", "随心输入");
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(window.document.getElementById("codex-usage-monitor")?.shadowRoot);
  modeSwitch.firstChild.data = "ChatGPT";
  modeSwitch.setAttribute("aria-label", "Switch mode, current mode: ChatGPT");
  chatEditable.setAttribute("aria-label", "Message ChatGPT");
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(window.document.getElementById("codex-usage-monitor"), null);
  modeSwitch.remove();

  chatEditable.removeAttribute("aria-label");
  chatEditable.setAttribute("data-codex-composer", "true");
  for (const [attribute, label] of [["aria-label", "给 ChatGPT 发送消息"], ["placeholder", "Message ChatGPT"]]) {
    chatEditable.setAttribute(attribute, label);
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(window.document.getElementById("codex-usage-monitor"), null);
    assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().reason, "chatgpt-composer");
    chatEditable.removeAttribute(attribute);
  }
  const wrapper = window.document.getElementById("composer-wrapper");
  wrapper.setAttribute("data-conversation-id", "chatgpt:test-conversation");
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), null);
  for (const label of ["Use ChatGPT Work", "Work with ChatGPT"]) {
    chatEditable.setAttribute("aria-label", label);
    assert.ok(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), `${label} metadata wins over a shared ChatGPT namespace`);
  }
  chatEditable.removeAttribute("aria-label");
  wrapper.removeAttribute("data-conversation-id");
  assert.ok(window.__CODEX_USAGE_MONITOR_STATE__.ensure());
  const chatSide = window.document.createElement("div");
  chatSide.innerHTML = composerMarkup().replace('contenteditable="true"', 'contenteditable="true" aria-label="Message ChatGPT"');
  window.document.body.prepend(chatSide);
  assert.ok(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), "a ChatGPT side composer must not hide the main Codex monitor");
  const placement = placementModule.findPlacement("codex-usage-monitor");
  assert.ok(wrapper.contains(placement.composer), "fresh selection must exclude the ChatGPT side composer");
  const sideField = chatSide.querySelector('[contenteditable]');
  const sideRect = sideField.getBoundingClientRect.bind(sideField);
  let sideMeasurements = 0;
  sideField.getBoundingClientRect = () => { sideMeasurements++; return sideRect(); };
  for (let i = 0; i < 5; i++) assert.ok(window.__CODEX_USAGE_MONITOR_STATE__.ensure());
  assert.equal(sideMeasurements, 0, "a valid preferred composer should avoid measuring unrelated editors");
  wrapper.setAttribute("inert", "");
  chatSide.querySelector('[contenteditable]').removeAttribute("aria-label");
  assert.ok(chatSide.contains(placementModule.findPlacement("codex-usage-monitor", placement.composer).composer),
    "an ineligible preferred composer must fall back to a new eligible composer");
  wrapper.removeAttribute("inert");
  chatSide.remove();
  assert.equal(JSON.stringify(window.__CODEX_USAGE_MONITOR_STATE__.getSettings()), savedModeSettings);

  // Dot shares the composer layout, but its page has Orbit-specific variables.
  wrapper.style.setProperty('--orbit-message-link-color', 'var(--color-text-chat-accent-slate)');
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), null);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().reason, 'dot-composer');
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  assert.equal(window.document.getElementById('codex-usage-monitor'), null, 'refresh must not mount in Dot');
  assert.equal(window.eval(payload).installed, false, 'fresh injection in Dot must stay hidden');
  wrapper.style.removeProperty('--orbit-message-link-color');
  assert.ok(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), 'leaving Dot restores the monitor');
  // Delegated Dot tasks use an ordinary composer inside an Orbit activity tab.
  wrapper.setAttribute('data-tab-id', 'orbit-activity:durable:test-task');
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), null);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().reason, 'dot-composer');
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  assert.equal(window.document.getElementById('codex-usage-monitor'), null, 'updates must not mount in delegated Dot tasks');
  assert.equal(window.eval(payload).installed, false, 'reinjection must keep delegated Dot tasks hidden');
  wrapper.setAttribute('data-tab-id', 'thread:ordinary-task');
  assert.ok(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), 'ordinary task tabs remain supported');
  wrapper.removeAttribute('data-tab-id');
  const delegatedSide = window.document.createElement('div');
  delegatedSide.setAttribute('data-tab-id', 'orbit-activity:durable:side-task');
  delegatedSide.innerHTML = composerMarkup();
  window.document.body.prepend(delegatedSide);
  assert.ok(wrapper.contains(placementModule.findPlacement('codex-usage-monitor').composer), 'a separate Dot activity must not hide the ordinary task');
  delegatedSide.remove();
  assert.equal(JSON.stringify(window.__CODEX_USAGE_MONITOR_STATE__.getSettings()), savedModeSettings);
  const dotSide = window.document.createElement('div');
  dotSide.style.setProperty('--orbit-messages-content-x', '0px');
  dotSide.innerHTML = composerMarkup();
  window.document.body.prepend(dotSide);
  assert.ok(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), 'a Dot side composer must not hide the main monitor');
  assert.ok(wrapper.contains(placementModule.findPlacement('codex-usage-monitor').composer));
  // The desktop retains the task DOM when navigating into Dot. Its body-level
  // monitor must follow the active page before the browser paints the Dot input.
  wrapper.setAttribute('data-composer-placement', 'thread');
  wrapper.setAttribute('data-app-shell-active-page', 'false');
  dotSide.setAttribute('data-app-shell-active-page', 'true');
  await Promise.resolve();
  assert.equal(window.document.getElementById('codex-usage-monitor'), null, 'switching to Dot must remove the old portal before paint');
  wrapper.setAttribute('data-app-shell-active-page', 'true');
  dotSide.setAttribute('data-app-shell-active-page', 'false');
  await Promise.resolve();
  assert.ok(window.document.getElementById('codex-usage-monitor'), 'switching back restores the active task monitor');
  wrapper.removeAttribute('data-composer-placement');
  dotSide.remove();
  assert.equal(JSON.stringify(window.__CODEX_USAGE_MONITOR_STATE__.getSettings()), savedModeSettings);

  wrapper.setAttribute('data-app-shell-active-page', 'true');
  const mainInput = wrapper.querySelector('[contenteditable]');
  mainInput.setAttribute('aria-label', '消息');
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), null, 'shared generic composer on a tab is insufficient');
  wrapper.setAttribute('data-composer-placement', 'thread');
  assert.ok(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), 'active thread composer');
  const overlay = window.document.createElement('div');
  overlay.setAttribute('data-app-shell-active-page', 'true');
  overlay.setAttribute('data-right-panel-composer-overlay-content', '');
  overlay.innerHTML = updatedComposerMarkup();
  overlay.querySelector('[contenteditable]').setAttribute('aria-label', 'Work with ChatGPT');
  window.document.body.append(overlay);
  assert.equal(placementModule.findPlacement('codex-usage-monitor').composer, mainInput.closest('[class*="ComposerLayoutRoot"]'));
  wrapper.setAttribute('data-app-shell-active-page', 'false');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(window.document.getElementById('codex-usage-monitor'), null, 'document overlay and inactive main thread are both ineligible');
  overlay.remove();
  wrapper.removeAttribute('data-app-shell-active-page');
  wrapper.removeAttribute('data-composer-placement');
  mainInput.removeAttribute('aria-label');

  // The document tab may cover a live chat or replace it with its own editor.
  const editor = window.document.createElement('section');
  editor.innerHTML = '<div data-testid="composer-document"><div contenteditable="true"></div><button>加粗</button><button>插图</button></div>';
  window.document.body.append(editor);
  window.document.elementsFromPoint = () => [editor, chatEditable];
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), null, 'covered chat must release the portal');
  window.document.elementsFromPoint = () => [chatEditable];
  assert.ok(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), 'uncovered chat is eligible again');
  delete window.document.elementsFromPoint;
  wrapper.replaceChildren(...editor.children);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), null, 'rich text and toolbar are not a chat composer');
  wrapper.innerHTML = '<div class="composer-surface-chrome"><button>发送</button></div>';
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), null, 'empty stale composer shell is insufficient');
  editor.remove();

  window.document.getElementById("composer-wrapper").replaceChildren();
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.ensure(), null);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().ok, false);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().reason, "visible-editable-not-found");
  window.document.getElementById("composer-wrapper").innerHTML = composerMarkup();
  assert.ok(window.__CODEX_USAGE_MONITOR_STATE__.ensure()?.shadowRoot);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().ok, true);

  const reinjected = window.eval(payload);
  assert.equal(reinjected.installed, true);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.diagnose().ok, true);

  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.cleanup(), true);
  assert.equal(window.document.getElementById("codex-usage-monitor"), null);
  assert.equal(window.__CODEX_USAGE_MONITOR_MODULES__, undefined);

  const persistedPayloads = [];
  window.__codexUsageMonitorSaveSettings = (value) => persistedPayloads.push(JSON.parse(value));
  window.localStorage.clear();
  delete window.__CODEX_USAGE_MONITOR_PERSISTED_SETTINGS__;
  window.__CODEX_USAGE_MONITOR_CONFIGURATION__ = {
    account: { configured: false, baseUrl: "https://www.cctq.ai", userId: "", baselineConfigured: false, initialTokens: "0" },
    provider: { configured: false },
  };
  window.__CODEX_USAGE_MONITOR__ = usage;
  assert.equal(window.eval(payload).installed, true);
  host = window.document.getElementById("codex-usage-monitor");
  host.shadowRoot.querySelector(".usage-summary").click();
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-column-heading")].map((item) => item.textContent), ["本会话", "官方订阅", "重置概率预测（仅供参考）"]);
  host.shadowRoot.querySelector("[data-toggle-settings]").click();
  const freshDefaults = {
    minimalMode: true, countdownVisualization: false,
    refreshEvery30Seconds: true, englishUi: false,
    updateNotifications: true, showApiColumns: false,
    showHourlyActivity: true, showUsageDashboard: true,
  };
  const freshSettings = window.__CODEX_USAGE_MONITOR_STATE__.getSettings();
  assert.equal(host.dataset.minimal, "true");
  for (const [key, enabled] of Object.entries(freshDefaults)) {
    assert.equal(freshSettings[key], enabled, `new installation defaults to ${key}=${enabled}`);
    assert.equal(host.shadowRoot.querySelector(`input[data-setting="${key}"]`).checked, enabled, key);
  }
  assert.equal(freshSettings.autoResume, false);
  assert.equal(host.shadowRoot.querySelector('[data-setting="showResetForecast"]'), null);
  checkResumeSection("off");
  host.shadowRoot.querySelector('input[data-setting="showApiColumns"]').click();
  assert.equal(host.shadowRoot.querySelectorAll(".usage-column").length, 5);
  host.shadowRoot.querySelector('[data-configure-source="acme"]').click();
  const beginnerForm = host.shadowRoot.querySelector('[data-config-source="acme"]');
  assert.equal(beginnerForm.querySelector('[data-config-field="preset"]'), null);
  assert.equal(beginnerForm.querySelector('[data-config-field="baseUrl"]').value, "");
  assert.equal(beginnerForm.querySelector('[data-config-field="usagePath"]').value, "");
  assert.equal(beginnerForm.querySelector(".usage-config-disclosure > summary").textContent, "高级设置（通常无需修改）");
  assert.doesNotMatch(beginnerForm.textContent, /CCTQ/);
  for (const [name, value] of [["apiKey", "test-key"], ["baseUrl", "https://api.example.com"], ["usagePath", "/v1/usage"], ["authHeader", ""]]) {
    const input = beginnerForm.querySelector(`[data-config-field="${name}"]`);
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  }
  beginnerForm.requestSubmit();
  assert.equal(beginnerForm.querySelector(".usage-config-disclosure").open, true);
  assert.match(beginnerForm.querySelector('[data-config-error="authHeader"]').textContent, /不能为空/);
  host.shadowRoot.querySelector('[data-configure-source="acme"]').click();
  host.shadowRoot.querySelector(".usage-summary").click();
  assert.deepEqual(
    [...host.shadowRoot.querySelectorAll(".usage-summary-item")].map((item) => item.dataset.metric),
    ["currentTaskTokens", "secondaryRemaining"],
  );
  assert.deepEqual(
    [...host.shadowRoot.querySelectorAll('input[data-source="session"]:checked, input[data-source="official"]:checked')].map((item) => `${item.dataset.source}:${item.dataset.metric}`),
    ["session:currentTaskTokens", "official:secondaryRemaining"],
  );
  assert.equal(host.shadowRoot.querySelectorAll('input[data-source="api-account"]:checked, input[data-source="acme"]:checked').length, 0);
  assert.ok(persistedPayloads.length >= 1);
  assert.deepEqual(persistedPayloads.at(-1).metrics, {});
  for (const key of ["minimalMode", "refreshEvery30Seconds", "updateNotifications"]) {
    assert.equal(persistedPayloads.at(-1)[key], true, `editing API visibility preserves the new default for ${key}`);
  }

  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.cleanup(), true);
  window.localStorage.clear();
  window.__CODEX_USAGE_MONITOR_PERSISTED_SETTINGS__ = {
    schemaVersion: 1,
    metrics: { official: ["lifetimeTokens"] },
    apiKeyMetricsVersion: 0,
    officialMetricsVersion: 0,
    unifiedMetricsVersion: 2,
    minimalMode: true,
    countdownVisualization: false,
    englishUi: false,
    updateNotifications: false,
    autoResume: false,
    showResetForecast: false,
  };
  window.__CODEX_USAGE_MONITOR__ = usage;
  assert.equal(window.eval(payload).installed, true);
  host = window.document.getElementById("codex-usage-monitor");
  assert.deepEqual(
    [...host.shadowRoot.querySelectorAll(".usage-summary-item")].map((item) => item.dataset.metric),
    ["currentTaskTokens", "lifetimeTokens"],
  );
  assert.equal(host.dataset.minimal, "true");
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.getSettings().updateNotifications, false,
    "an existing installation keeps automatic updates disabled when requested");
  checkResumeSection("off");
  assert.equal(host.shadowRoot.querySelector('[data-setting="showResetForecast"]'), null);
  host.shadowRoot.querySelector('input[data-source="official"][data-metric="secondaryRemaining"]').click();
  assert.deepEqual(persistedPayloads.at(-1).metrics.official, ["lifetimeTokens", "secondaryRemaining"]);
  assert.equal(persistedPayloads.at(-1).showResetForecast, undefined);
  assert.equal(persistedPayloads.at(-1).showUsageDashboard, true, "older settings default to the dashboard being visible");
  const preview = window.__CODEX_USAGE_MONITOR_STATE__;
  const mockCredits = structuredClone(withAgents);
  mockCredits.sources.official = toOfficialUsageSource({ creditsBalance: "12345.604", balanceObservedAt: new Date(2026, 0, 1, 12, 34, 56).getTime(), dailyNet: "0.257" });
  mockCredits.sources.session = toSessionUsageSource({ ...agentView, sessionCredits: "0.008" });
  const summaryPin = id => host.shadowRoot.querySelector(`.usage-summary-item[data-metric="${id}"]`);
  preview.updateUsage(mockCredits);
  for (const minimalMode of [false, true]) {
    preview.applySettings({ unifiedMetricsVersion: 2, minimalMode, metrics: { session: [], official: [] } });
    for (const id of tablePins.flat()) {
      const cell = agentRow(id).querySelector(".usage-detail-value");
      const expected = cell.textContent;
      cell.click();
      assert.equal(agentInput(id).checked, true, id);
      assert.ok(summaryPin(id).textContent.includes(expected), id);
      assert.ok(summaryPin(id).title.includes(agentRow(id).title), id);
      agentInput(id).click();
      assert.equal(summaryPin(id), null, id);
    }
    for (const [id, expected, raw] of [["creditsBalance", "12,345.60", "12345.604"],
      ["todayCredits", minimalMode ? "估0.26" : "估 0.26", "0.257"], ["sessionCredits", "<0.01", "0.008"]]) {
      const pin = host.shadowRoot.querySelector(`input[data-metric="${id}"]`);
      assert.ok(pin.getAttribute("aria-description").includes(raw));
      assert.equal(pin.closest(".usage-detail-row").querySelector(".usage-detail-value").textContent,
        id === "todayCredits" ? "估 0.26" : expected);
      pin.click();
      assert.ok(summaryPin(id).textContent.endsWith(expected));
      if (minimalMode) assert.equal(summaryPin(id).textContent, expected);
      assert.ok(summaryPin(id).title.includes(raw + " Credits"));
    }
    assert.match(summaryPin("creditsBalance").title, /余额采样时间 · 12:34:56/);
    assert.match(summaryPin("todayCredits").title, /缺少今天首次用量前的余额/);
    assert.match(summaryPin("todayCredits").title, /其他设备.*充值或赠送/);
    agentInput("mainThreadTokens").click();
    agentInput("currentTaskTokens").click();
    assert.ok(summaryPin("mainThreadTokens") && summaryPin("currentTaskTokens"));
    preview.updateUsage(plainChat);
    assert.deepEqual([...host.shadowRoot.querySelectorAll('.usage-summary-item[data-source="session"]')].map(item => item.dataset.metric),
      ["sessionCredits", "mainThreadTokens", "currentTaskTokens"], "main and combined stay pinned in the selected order even when equal");
    assert.ok(agentInput("mainThreadTokens").checked && agentInput("currentTaskTokens").checked);
    agentInput("currentTaskTokens").click();
    assert.equal(summaryPin("currentTaskTokens"), null);
    assert.ok(summaryPin("mainThreadTokens"));
    preview.updateUsage(mockCredits);
    assert.ok(!agentInput("currentTaskTokens").checked && agentInput("mainThreadTokens").checked);
    assert.match(summaryPin("mainThreadTokens").title, /2,614,206 Token/);
  }
  preview.applySettings({ unifiedMetricsVersion: 2, englishUi: true, minimalMode: true, metrics: { session: [], official: ["todayCredits", "creditsBalance"] } });
  assert.match(summaryPin("creditsBalance").title, /Balance sampled at 12:34:56/);
  assert.equal(summaryPin("todayCredits").textContent, "Est.0.26");
  assert.match(summaryPin("todayCredits").title, /No reading preceded the first usage/);
  assert.match(summaryPin("todayCredits").title, /other devices.*Top-ups or grants/);
  mockCredits.sources.official = toOfficialUsageSource({ todayCredits: "0.26" });
  preview.updateUsage(mockCredits);
  assert.equal(summaryPin("todayCredits").textContent, "0.26");
  assert.doesNotMatch(summaryPin("todayCredits").title, /No reading preceded/);
  mockCredits.sources.official = toOfficialUsageSource({});
  preview.updateUsage(mockCredits);
  assert.equal(summaryPin("todayCredits").textContent, "--");
  assert.doesNotMatch(summaryPin("todayCredits").title, /Unrounded/);
  preview.updateUsage(usage);
  const previousTotals = { metrics: { session: ["taskTotalTokens", "lastTurnTokens"], official: ["primaryRemaining"] },
    metricOrder: ["official:primaryRemaining", "session:taskTotalTokens", "session:lastTurnTokens"], unifiedMetricsVersion: 2 };
  window.__CODEX_USAGE_MONITOR_STATE__.applySettings(previousTotals);
  assert.deepEqual(Array.from(window.__CODEX_USAGE_MONITOR_STATE__.getSettings().metrics.session), ["currentTaskTokens", "lastTurnTokens"]);
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-summary-item")].map(item => item.dataset.metric),
    ["primaryRemaining", "currentTaskTokens", "lastTurnTokens"]);
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage({ ...usage, sources: { ...usage.sources, session: toSessionUsageSource({
    currentThreadId, currentTaskTokens: 21_300, lastTurnTokens: 12_123, subagents: [], lastTurnSubagents: [],
    cacheHitRate: 50, cacheBreakdown: { hasSubagents: false, subagentRate: null, combinedRate: 50, incomplete: false },
    lastTurnCacheHitRate: 0, lastTurnCacheBreakdown: { hasSubagents: false, subagentRate: null, combinedRate: 0, incomplete: false },
  }) } });
  assert.match(agentRow("cacheHitRate").title, /主会话 · 50%\n子 Agent · 无用量\n综合 · 50%/);
  assert.match(agentRow("lastTurnCacheHitRate").title, /主会话 · 0%\n子 Agent · 无用量\n综合 · 0%/);
  assert.match(agentRow("currentTaskTokens").title, /21,300 Token/);
  assert.match(agentRow("lastTurnTokens").title, /12,123 Token/);
  assert.doesNotMatch(agentRow("lastTurnTokens").title, /子 Agent 合计/);
  assert.deepEqual(compareValues("currentTaskTokens"), ["2万", "2万", "—"]);
  assert.deepEqual(compareValues("lastTurnTokens"), ["1万", "1万", "—"]);
  assert.deepEqual(compareValues("cacheHitRate"), ["50%", "50%", "—"]);
  assert.deepEqual(compareValues("lastTurnCacheHitRate"), ["0%", "0%", "—"]);
  assert.equal(agentRow("subagentCount").querySelector(".usage-detail-value").textContent, "0");
  assert.match(agentRow("mainThreadTokens").title, /21,300 Token/);
  const partialSession = { currentThreadId, currentTaskTokens: null, subagents: [{ name: "Zero", tokens: 0 }],
    lastTurnTokens: 55, lastTurnSubagents: [], lastTurnIncomplete: true };
  const updatePartial = () => window.__CODEX_USAGE_MONITOR_STATE__.updateUsage({
    ...usage, sources: { ...usage.sources, session: toSessionUsageSource(partialSession) },
  });
  updatePartial();
  assert.deepEqual(compareValues("currentTaskTokens"), ["0+", "--", "0"]);
  assert.deepEqual(compareValues("lastTurnTokens"), ["55+", "55", "--"]);
  assert.match(agentRow("currentTaskTokens").title, /0\+ Token\n主会话 · --\n子 Agent 合计 · 0\n1\. Zero · 0/);
  assert.match(agentRow("lastTurnTokens").title, /55\+ Token\n主会话 · 55\n子 Agent 合计 · --/);
  assert.doesNotMatch(agentRow("lastTurnTokens").title, /Zero/);
  partialSession.subagents[0].tokens = null;
  updatePartial();
  assert.deepEqual(compareValues("currentTaskTokens"), ["--", "--", "--"]);
  assert.match(agentRow("currentTaskTokens").title, /-- Token\n主会话 · --\n子 Agent 合计 · --\n1\. Zero · --/);
  assert.equal(barTotal().textContent, "会话 --");
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.cleanup(), true);
  delete window.__codexUsageMonitorSaveSettings;
  delete window.__CODEX_USAGE_MONITOR_PERSISTED_SETTINGS__;
  // Migrate a selected old status in place, then exercise the real one-second
  // updater with a deterministic clock (without waiting a minute in tests).
  window.localStorage.clear();
  window.__CODEX_USAGE_MONITOR_PERSISTED_SETTINGS__ = {
    metrics: { session: ["currentStatus"], official: ["secondaryRemaining"] },
    metricOrder: ["session:currentStatus", "official:secondaryRemaining"], unifiedMetricsVersion: 2,
    showUsageDashboard: false,
  };
  const originalNow = window.Date.now;
  const originalInterval = window.setInterval;
  let clockNow = now;
  let tick;
  window.Date.now = () => clockNow;
  window.setInterval = (callback, delay, ...args) => {
    if (delay === 1000) tick = callback;
    return originalInterval.call(window, callback, delay, ...args);
  };
  const timedUsage = (overrides = {}) => ({ ...usage, sources: { ...usage.sources, session: {
    ...usage.sources.session, metrics: usage.sources.session.metrics.map((metric) => metric.id === "executionTime"
      ? { ...metric, durationMs: 3600000, estimated: true, running: true, sampledAt: new Date(now).toISOString(), ...overrides } : metric)
      .concat(speedMetrics.map(({ id, value }) => ({ id, value }))),
  } } });
  try {
    window.__CODEX_USAGE_MONITOR__ = timedUsage();
    assert.equal(window.eval(payload).installed, true);
    assert.equal(window.__CODEX_USAGE_DASHBOARD__, undefined, "an explicit opt-out prevents mounting at startup");
    host = window.document.getElementById("codex-usage-monitor");
    const monitor = window.__CODEX_USAGE_MONITOR_STATE__;
    assert.deepEqual(Array.from(monitor.getSettings().metrics.session), ["executionTime"]);
    assert.deepEqual(Array.from(monitor.getSettings().metricOrder), ["session:executionTime", "official:secondaryRemaining"]);
    assert.equal(host.shadowRoot.querySelector('[data-metric="currentStatus"]'), null);
    const durationDetail = () => host.shadowRoot.querySelector('[data-duration-value]');
    const durationSummary = () => host.shadowRoot.querySelector('.usage-summary-item[data-metric="executionTime"]');
    assert.equal(durationDetail().textContent, "1时00分00秒");
    assert.equal(durationSummary().textContent, "耗时 1时00分00秒");
    assert.match(durationSummary().title, /含估算值/);
    const unchangedInput = host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]');
    clockNow += 2500;
    tick();
    assert.equal(durationDetail().textContent, "1时00分02秒");
    assert.equal(durationSummary().textContent, "耗时 1时00分02秒");
    assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]'), unchangedInput, "clock does not rebuild controls");
    clockNow = now + 86400000;
    tick();
    assert.equal(durationDetail().textContent, "1时01分00秒+", "stale feed cannot count an entire offline day");
    assert.match(durationDetail().title, /记录不完整/);
    monitor.updateUsage(timedUsage({ durationMs: 3599000, estimated: false, running: false }));
    assert.equal(durationDetail().textContent, "59分59秒", "official duration replaces estimate");
    clockNow += 5000;
    tick();
    assert.equal(durationDetail().textContent, "59分59秒", "completed execution remains frozen");
    const speedRow = (id) => host.shadowRoot.querySelector(`input[data-metric="${id}"]`).closest(".usage-detail-row");
    const speedSummary = (id) => host.shadowRoot.querySelector(`.usage-summary-item[data-metric="${id}"]`);
    const compactSpeed = id => speedSummary(id).textContent.replaceAll(" ", "");
    const speedDetail = (id) => speedRow(id).querySelector(".usage-detail-value");
    const speedLabel = id => id === "turnOutputSpeed" ? agentInput(id).getAttribute("aria-label")
      : speedRow(id).querySelector(".usage-detail-label").textContent;
    const liveUsage = (durationMs, outputTokens, latency, upperBound = false) => {
      const snapshot = timedUsage();
      for (const metric of snapshot.sources.session.metrics) {
        if (!speedMetrics.some(({ id }) => id === metric.id)) continue;
        Object.assign(metric, { running: true, durationMs, sampledAt: new Date(clockNow).toISOString() });
        if (metric.id === "firstTokenLatency") {
          metric.waiting = !latency;
          metric.upperBound = upperBound;
          metric.value = latency || `…${(durationMs / 1000).toFixed(1)}s`;
        } else if (metric.id === "turnOutputSpeed") {
          metric.outputTokens = outputTokens;
          metric.value = outputTokens ? "30.0 tok/s" : "--";
        } else metric.value = outputTokens ? "≈31.2 tok/s" : "--";
      }
      return snapshot;
    };
    for (const { id, value, label, short, hint } of speedMetrics) {
      assert.equal(speedLabel(id), label);
      assert.equal(speedDetail(id).textContent, id === "turnOutputSpeed" ? "26.1" : value);
      assert.match(speedRow(id).querySelector(".usage-detail-value").title, hint);
      if (id !== "firstTokenLatency") assert.match(speedRow(id).title, /主会话/);
      speedRow(id).querySelector("input").click();
      assert.equal(speedSummary(id).textContent, `${short} ${value}`);
      assert.match(speedSummary(id).title, hint);
      speedRow(id).querySelector("input").click();
      assert.equal(speedSummary(id), null);
    }
    speedRow("firstTokenLatency").querySelector("input").click();
    speedRow("turnOutputSpeed").querySelector("input").click();
    agentInput("combinedTurnOutputSpeed").click();
    assert.equal(compactSpeed("combinedTurnOutputSpeed"), "综合输出26.1tok/s");
    monitor.updateUsage(liveUsage(3000));
    const editor = host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]');
    editor.focus();
    clockNow += 1000;
    tick();
    assert.equal(speedDetail("firstTokenLatency").textContent, "…4.0s");
    assert.equal(compactSpeed("firstTokenLatency"), "首字…4.0s");
    assert.match(speedSummary("firstTokenLatency").title, /…4\.0s[\s\S]*等待首条/);
    assert.equal(compactSpeed("turnOutputSpeed"), "输出--", "no fabricated speed before the first usage sample");
    assert.equal(compactSpeed("combinedTurnOutputSpeed"), "综合输出--");
    monitor.updateUsage(liveUsage(15000, 150, "=2.2s"));
    clockNow += 1000;
    tick();
    assert.equal(compactSpeed("firstTokenLatency"), "首字2.2s", "first observed latency stops the running wait");
    assert.equal(compactSpeed("turnOutputSpeed"), "输出30.0tok/s", "use the measured rate, not tokens divided by elapsed time");
    assert.match(speedSummary("turnOutputSpeed").title, /30\.0 tok\/s[\s\S]*生成时间/);
    assert.deepEqual(compareValues("turnOutputSpeed"), ["30.0", "30.0", "—"]);
    assert.equal(compactSpeed("combinedTurnOutputSpeed"), "综合输出30.0tok/s");
    assert.equal(speedDetail("lastOutputSpeed").textContent, "31.2 tok/s", "latest text rate holds between snapshots");
    assert.equal(host.shadowRoot.activeElement, editor, "updating metrics does not rebuild focused controls");
    clockNow += 86400000;
    tick();
    assert.deepEqual(compareValues("turnOutputSpeed"), ["30.0", "30.0", "—"], "a long pause cannot dilute measured generation speed");

    // The backend adds only live agent rates, before rounding for display.
    const updateAgentSpeed = breakdown => monitor.updateUsage({ ...usage, sources: { ...usage.sources,
      session: toSessionUsageSource({ ...agentView, executionTimeRunning: true,
        liveSpeed: { durationMs: 18000, outputTokens: 150, subagentActive: true }, turnOutputSpeed: 30, speedBreakdown: breakdown }, clockNow),
    } });
    updateAgentSpeed(speedBreakdown);
    assert.deepEqual(compareValues("turnOutputSpeed"), ["75.0", "30.0", "45.0"]);
    assert.equal(compactSpeed("turnOutputSpeed"), "输出30.0tok/s");
    assert.equal(compactSpeed("combinedTurnOutputSpeed"), "综合输出75.0tok/s");
    assert.match(speedSummary("combinedTurnOutputSpeed").title, /正在生成.*相加.*淡色读数不计入/);
    assert.match(speedRow("subagentTurnOutputSpeed").title, /正在生成的子 Agent.*相加/);
    assert.match(speedRow("turnOutputSpeed").title, /不足 1 秒.*跳过测速.*仍计入用量/);
    agentInput("subagentTurnOutputSpeed").click();
    host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').focus();
    const hoveredRate = speedSummary("combinedTurnOutputSpeed");
    const rateHint = hoveredRate.title;
    pointMetric(hoveredRate, "pointerover");
    clockNow += 45000;
    tick();
    assert.deepEqual(compareValues("turnOutputSpeed"), ["75.0", "30.0", "45.0"], "wall-clock ticks cannot change the measured speeds");
    assert.equal(hoveredRate.title, rateHint, "timer ticks leave the active tooltip intact");
    pointMetric(hoveredRate, "pointerout");
    for (const [id, expected] of [["combinedTurnOutputSpeed", "75.0"], ["turnOutputSpeed", "30.0"], ["subagentTurnOutputSpeed", "45.0"]]) {
      assert.ok(compactSpeed(id).endsWith(expected + "tok/s"), id);
      assert.ok(speedSummary(id).title.includes(expected + " tok/s"), id);
    }
    for (const target of [speedDetail("turnOutputSpeed"), speedSummary("turnOutputSpeed")]) {
      assert.match(target.title, /主 Agent.*30\.0/);
      assert.match(target.title, /子 Agent.*45\.0/);
      assert.match(target.title, /综合.*75\.0/);
      assert.match(target.title, /参与.*2/);
      assert.match(target.title, /并发.*1/);
    }
    updateAgentSpeed({ ...speedBreakdown, subagentRate: null, combinedRate: 30 });
    assert.deepEqual(compareValues("turnOutputSpeed"), ["30.0", "30.0", "--"], "an unsampled child adds no speed");
    updateAgentSpeed({ ...speedBreakdown, combinedRate: 0 });
    assert.deepEqual(compareValues("turnOutputSpeed"), ["--", "30.0", "45.0"], "an invalid combined reading cannot borrow the child rate");
    updateAgentSpeed({ ...speedBreakdown, incomplete: true, subagentRate: null, combinedRate: null });
    assert.deepEqual(compareValues("turnOutputSpeed"), ["--", "30.0", "--"]);
    assert.doesNotMatch(speedSummary("turnOutputSpeed").title, /45\.0|75\.0/);
    assert.ok(speedSummary("combinedTurnOutputSpeed").textContent.endsWith("--"));
    assert.ok(speedSummary("subagentTurnOutputSpeed").textContent.endsWith("--"));
    assert.equal(host.shadowRoot.activeElement, host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]'));

    // Last turn's rates are independent placeholders. Matching live numbers must still clear the tint.
    assert.match(host.shadowRoot.querySelector("style").textContent,
      /\[data-previous-speed\]\s*\{\s*color:\s*color-mix\(in srgb, currentColor 40%, transparent\)/,
      "previous speeds inherit the composer's text transparency");
    agentInput("lastOutputSpeed").click();
    const previousRates = { lastOutputSpeed: "31.2", combinedTurnOutputSpeed: "75.0", turnOutputSpeed: "30.0", subagentTurnOutputSpeed: "45.0" };
    const withPreviousRates = () => {
      const snapshot = liveUsage(5000);
      const metrics = Object.fromEntries(snapshot.sources.session.metrics.map(item => [item.id, item]));
      metrics.lastOutputSpeed.previousSpeed = 31.24;
      Object.assign(metrics.turnOutputSpeed, {
        previousSpeed: 30, previousCombinedSpeed: 75, previousSubagentSpeed: 45,
        speedBreakdown: { ...speedBreakdown, incomplete: true, combinedRate: null, subagentRate: null, combinedActive: false },
      });
      return { snapshot, metrics };
    };
    const checkSpeedHints = (english = false) => {
      const tone = english ? "Faded text shows the last measured speed" : "淡色数字显示最近一次有效速度";
      for (const id of Object.keys(previousRates)) {
        const row = speedRow(id);
        assert.equal(row.querySelector("input").getAttribute("aria-description"), row.title, id);
        for (const node of [row, speedDetail(id), speedSummary(id)]) {
          assert.equal(node.title.split(tone).length, 2, id + " explains the speed color exactly once");
        }
      }
      for (const node of [speedDetail("firstTokenLatency"), speedSummary("firstTokenLatency"), durationDetail()]) {
        assert.ok(!node.title.includes(tone), "non-speed readings keep their own hints");
      }
    };
    const checkRates = (live = [], expected = previousRates) => {
      checkSpeedHints();
      for (const [id, rate] of Object.entries(expected)) {
        const previous = !live.includes(id);
        assert.equal(speedDetail(id).textContent, id === "lastOutputSpeed" ? rate + " tok/s" : rate, id);
        assert.ok(compactSpeed(id).endsWith(rate + "tok/s"), id);
        for (const node of [speedDetail(id), speedSummary(id)]) {
          assert.equal(node.hasAttribute("data-previous-speed"), previous, id);
          if (previous) {
            assert.match(node.title, /上一轮/, id);
            assert.match(node.title, /等待/, id);
          } else assert.doesNotMatch(node.title, /上一轮/, id);
        }
      }
      assert.ok(!speedDetail("firstTokenLatency").hasAttribute("data-previous-speed"));
      assert.ok(!speedSummary("firstTokenLatency").hasAttribute("data-previous-speed"));
    };
    const waiting = withPreviousRates();
    monitor.updateUsage(waiting.snapshot);
    checkRates();
    clockNow += 2500;
    tick();
    checkRates();
    assert.equal(speedDetail("firstTokenLatency").textContent, "…7.5s");
    const firstSample = withPreviousRates();
    Object.assign(firstSample.metrics.turnOutputSpeed, { value: "30.0 tok/s", outputTokens: 150 });
    Object.assign(firstSample.metrics.turnOutputSpeed.speedBreakdown, { combinedRate: 30, combinedActive: true });
    monitor.updateUsage(firstSample.snapshot);
    checkRates(["turnOutputSpeed", "combinedTurnOutputSpeed"], { ...previousRates, combinedTurnOutputSpeed: "30.0" });
    firstSample.metrics.lastOutputSpeed.value = "31.2 tok/s";
    firstSample.metrics.turnOutputSpeed.subagentActive = true;
    firstSample.metrics.turnOutputSpeed.speedBreakdown = speedBreakdown;
    monitor.updateUsage(firstSample.snapshot);
    checkRates(Object.keys(previousRates));
    const checkIdle = (waiting, child, running, combinedRate, idle) => {
      for (const metric of [firstSample.metrics.lastOutputSpeed, firstSample.metrics.turnOutputSpeed]) {
        Object.assign(metric, { waitingForTool: waiting, subagentActive: child, running });
      }
      firstSample.metrics.turnOutputSpeed.speedBreakdown = {
        ...speedBreakdown, combinedRate, combinedActive: running && (!waiting || child),
      };
      monitor.updateUsage(firstSample.snapshot);
      tick();
      checkSpeedHints();
      for (const [id, rate] of Object.entries({ ...previousRates, combinedTurnOutputSpeed: combinedRate.toFixed(1) })) {
        for (const node of [speedDetail(id), speedSummary(id)]) {
          assert.equal(node.hasAttribute("data-idle-speed"), idle.includes(id), id);
          assert.equal(node.hasAttribute("data-previous-speed"), false, id);
          assert.ok(node.textContent.includes(rate), id);
        }
      }
      assert.equal(speedDetail("firstTokenLatency").hasAttribute("data-idle-speed"), false);
    };
    checkIdle(true, false, true, 75, Object.keys(previousRates));
    checkIdle(true, true, true, 45, ["turnOutputSpeed", "lastOutputSpeed"]);
    checkIdle(false, false, true, 30, ["subagentTurnOutputSpeed"]);
    checkIdle(false, true, true, 75, []);
    checkIdle(false, false, false, 75, Object.keys(previousRates));
    checkIdle(false, true, true, 75, []);
    const measured = firstSample.metrics.turnOutputSpeed;
    measured.value = "72.2 tok/s";
    for (const [subagentActive, combinedRate] of [[false, 72.24], [true, 157.74]]) {
      measured.subagentActive = subagentActive;
      measured.speedBreakdown = { ...speedBreakdown, combinedRate, subagentRate: 85.5 };
      monitor.updateUsage(firstSample.snapshot);
      assert.deepEqual(compareValues("turnOutputSpeed"), [combinedRate.toFixed(1), "72.2", "85.5"]);
      assert.ok(compactSpeed("combinedTurnOutputSpeed").endsWith(combinedRate.toFixed(1) + "tok/s"));
      assert.equal(speedDetail("subagentTurnOutputSpeed").hasAttribute("data-idle-speed"), !subagentActive);
    }
    measured.value = "30.0 tok/s";
    host.shadowRoot.querySelector('[data-setting="englishUi"]').click();
    checkSpeedHints(true);
    host.shadowRoot.querySelector('[data-setting="englishUi"]').click();
    firstSample.metrics.turnOutputSpeed.speedBreakdown = null;
    monitor.updateUsage(firstSample.snapshot);
    assert.deepEqual(compareValues("turnOutputSpeed"), ["30.0", "30.0", "—"], "no child output is distinct from an unknown rate");
    assert.equal(host.shadowRoot.querySelector("[data-previous-speed]"), null);
    const stopped = withPreviousRates();
    for (const metric of Object.values(stopped.metrics)) metric.running = false;
    monitor.updateUsage(stopped.snapshot);
    assert.deepEqual(compareValues("turnOutputSpeed"), ["--", "--", "--"]);
    assert.equal(speedDetail("lastOutputSpeed").textContent, "--");
    assert.equal(host.shadowRoot.querySelector("[data-previous-speed]"), null);
    Object.assign(stopped.metrics.turnOutputSpeed, { retained: true, speedBreakdown: null, previousSubagentSpeed: undefined });
    monitor.updateUsage(stopped.snapshot);
    assert.deepEqual(compareValues("turnOutputSpeed"), ["75.0", "30.0", "--"]);
    assert.ok(speedSummary("combinedTurnOutputSpeed").hasAttribute("data-previous-speed"));
    assert.match(speedSummary("combinedTurnOutputSpeed").title, /不足 1 秒/);
    stopped.metrics.turnOutputSpeed.retained = false;
    monitor.updateUsage(stopped.snapshot);
    agentInput("lastOutputSpeed").click();
    agentInput("combinedTurnOutputSpeed").click();
    agentInput("subagentTurnOutputSpeed").click();
    monitor.updateUsage(timedUsage({ durationMs: 3599000, estimated: false, running: false }));
    assert.deepEqual(scopeLabels(), ["综合", "主 Agent", "子 Agent"]);
    clockNow += 2000;
    tick();
    assert.deepEqual(compareValues("turnOutputSpeed"), ["26.1", "26.1", "—"]);
    assert.equal(speedSummary("turnOutputSpeed").textContent, "输出 26.1 tok/s");
    assert.match(speedRow("turnOutputSpeed").title, /上一轮/);
    editor.blur();
    speedRow("firstTokenLatency").querySelector("input").click();
    speedRow("turnOutputSpeed").querySelector("input").click();
    speedRow("lastOutputSpeed").querySelector("input").click();
    host.shadowRoot.querySelector('[data-setting="englishUi"]').click();
    assert.equal(durationDetail().textContent, "59m59s");
    for (const { id, english } of speedMetrics) {
      assert.equal(speedLabel(id), english);
      assert.match(speedRow(id).title, /previous turn/i);
      if (id !== "firstTokenLatency") assert.match(speedRow(id).title, /main chat/i);
    }
    assert.equal(speedSummary("lastOutputSpeed").textContent, "Text 39.9 tok/s");
    host.shadowRoot.querySelector('[data-setting="minimalMode"]').click();
    assert.equal(durationSummary().textContent, "59m59s", "minimal mode omits the label only");
    assert.equal(speedSummary("lastOutputSpeed").textContent, "39.9tok/s");
    monitor.updateUsage(timedUsage({ durationMs: 0, estimated: false, incomplete: true, running: false }));
    assert.equal(durationDetail().textContent, "0s+");
    speedRow("firstTokenLatency").querySelector("input").click();
    speedRow("turnOutputSpeed").querySelector("input").click();
    monitor.updateUsage(liveUsage(8000, 240, "3.7s", true));
    clockNow += 2000;
    tick();
    assert.equal(speedSummary("firstTokenLatency").textContent, "3.7s");
    assert.equal(speedDetail("firstTokenLatency").textContent, "3.7s");
    assert.match(speedSummary("firstTokenLatency").title, /upper bound/);
    assert.equal(speedSummary("turnOutputSpeed").textContent, "30.0tok/s");
    assert.match(speedSummary("turnOutputSpeed").title, /30\.0 tok\/s[\s\S]*exclude first-token delays/);
    assert.match(speedRow("lastOutputSpeed").title, /latest timed message/);
    monitor.updateUsage(withPreviousRates().snapshot);
    for (const id of ["lastOutputSpeed", "turnOutputSpeed"]) {
      assert.equal(speedSummary(id).textContent, previousRates[id] + "tok/s");
      assert.match(speedSummary(id).title, /previous turn/i);
      assert.ok(speedSummary(id).hasAttribute("data-previous-speed"));
    }
    monitor.updateUsage({ ...usage, currentThreadId: otherThreadId, sources: { ...usage.sources,
      session: { ...usage.sources.session, status: "loading", metrics: [] },
    } });
    clockNow += 1000;
    tick();
    assert.equal(speedSummary("turnOutputSpeed").textContent, "--");
    assert.equal(speedSummary("firstTokenLatency").textContent, "--");
    assert.equal(durationDetail().textContent, "--", "thread switches cannot inherit prior execution time");
    assert.equal(durationSummary().textContent, "--");
    assert.deepEqual(scopeLabels(), ["Combined", "Main agent", "Subagents"]);
    for (const id of ["currentTaskTokens", "lastTurnTokens", "cacheHitRate", "lastTurnCacheHitRate", "turnOutputSpeed"]) {
      assert.deepEqual(compareValues(id), ["--", "--", "--"], id);
    }
    assert.equal(agentRow("subagentCount").querySelector(".usage-detail-value").textContent, "--");
    for (const { id } of speedMetrics) assert.equal(speedRow(id).querySelector(".usage-detail-value").textContent, "--");
    assert.equal(speedSummary("lastOutputSpeed").textContent, "--", "thread switches clear previous speeds");
    assert.equal(host.shadowRoot.querySelector("[data-previous-speed]"), null);
    const readyMetrics = monitor.usage.sources.official.metrics;
    assert.ok(readyMetrics.length);
    monitor.updateUsage({ ...usage, sources: { ...usage.sources,
      official: { ...usage.sources.official, status: "loading", fetchedAt: now, metrics: [] },
    } });
    assert.deepEqual(monitor.usage.sources.official.metrics, readyMetrics, "a same-account refresh can carry the last measurement");
    const focusedMessage = host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]');
    focusedMessage.focus();
    monitor.updateUsage({ ...usage, sources: { ...usage.sources,
      official: { ...usage.sources.official, status: "loading", fetchedAt: null, metrics: [] },
    } });
    assert.equal(monitor.usage.sources.official.metrics.length, 0, "a cleared official sample must not recover the previous account's quota");
    assert.equal(host.shadowRoot.querySelector('.usage-column[data-source="official"]').dataset.status, "loading");
    assert.doesNotMatch(host.shadowRoot.querySelector('.usage-column[data-source="official"]').textContent, /75%/);
    assert.equal(host.shadowRoot.activeElement, focusedMessage, "clearing another account's quota preserves the active message editor");
    window.__CODEX_USAGE_MONITOR_BACKEND__ = { pid: 123, at: clockNow, phase: "connected" };
    tick();
    assert.equal(host.dataset.backend, "connected");
    assert.equal(host.shadowRoot.querySelector('.usage-backend-warning').hidden, true);
    const preservedData = JSON.stringify(monitor.usage);
    clockNow += 31000;
    tick();
    assert.equal(host.dataset.backend, "disconnected");
    assert.equal(host.shadowRoot.querySelector('.usage-backend-warning').textContent, "Monitor disconnected");
    assert.equal(host.shadowRoot.querySelector('.usage-backend-warning').hidden, false);
    assert.match(host.shadowRoot.querySelector('.usage-backend-notice').textContent, /desktop shortcut/);
    assert.match(host.shadowRoot.querySelector('.usage-summary').getAttribute('aria-label'), /outdated/);
    assert.equal(JSON.stringify(monitor.usage), preservedData, "disconnect warning preserves last data, not fabricated zeroes");
    window.__CODEX_USAGE_MONITOR_BACKEND__.at = clockNow;
    tick();
    assert.equal(host.dataset.backend, "connected");
    assert.equal(host.shadowRoot.querySelector('.usage-backend-notice').hidden, true);
    assert.doesNotMatch(host.shadowRoot.querySelector('.usage-summary').getAttribute('aria-label'), /disconnected/);

    // Advance the existing clock without a usage refresh. The pinned reset
    // tracks one window, but each percentage keeps its own deadline.
    delete window.__CODEX_USAGE_MONITOR_BACKEND__;
    const resetSettings = { unifiedMetricsVersion: 2, showUsageDashboard: false, minimalMode: false,
      metrics: { session: [], official: ["primaryReset"] }, metricOrder: ["official:primaryReset"] };
    const resetBar = () => host.shadowRoot.querySelector('.usage-summary-item[data-metric="primaryReset"]');
    const quotaTitle = id => officialInput(id).closest(".usage-detail-row").querySelector(".usage-detail-value").title;
    clockNow = primaryResetsAt * 1000 - 330 * 60000;
    monitor.applySettings(resetSettings);
    monitor.updateUsage(usage);
    assert.equal(resetBar().textContent, "距重置 5h30m");
    assert.equal(officialText("primaryReset"), "5h30m");
    assert.equal(officialText("primaryRemaining"), "5h30m后重置 · 75%");
    assert.equal(officialText("secondaryRemaining"), "6d0h后重置 · 44%");
    assert.match(resetBar().title, /07-24 12:00/);
    assert.match(quotaTitle("primaryRemaining"), /07-24 12:00/);
    assert.match(quotaTitle("secondaryRemaining"), /07-30 07:00/);
    monitor.applySettings({ ...resetSettings, englishUi: true });
    assert.equal(resetBar().textContent, "Reset in 5h30m");
    assert.equal(officialText("primaryRemaining"), "in 5h30m · 75%");
    assert.equal(officialText("secondaryRemaining"), "in 6d0h · 44%");
    monitor.applySettings({ ...resetSettings, minimalMode: true });
    const pin = officialInput("primaryReset");
    for (const [seconds, expected] of [[300, "0h05m"], [59, "<1m"], [0, "--"], [-1, "--"]]) {
      clockNow = primaryResetsAt * 1000 - seconds * 1000;
      tick();
      assert.equal(resetBar().textContent, expected);
      assert.equal(officialText("primaryReset"), expected);
      assert.equal(officialText("primaryRemaining"), seconds > 0 ? expected + "后重置 · 75%" : "75%");
      assert.equal(officialInput("primaryReset"), pin);
    }
    clockNow = secondaryResetsAt * 1000 - 53 * 3600000;
    monitor.updateUsage(proUsage);
    assert.equal(officialText("primaryRemaining"), "--");
    assert.equal(resetBar().textContent, "2d5h");
    assert.match(resetBar().title, /07-30 07:00/);
    for (const [seconds, expected] of [[86400, "1d0h"], [86399, "23h59m"]]) {
      clockNow = secondaryResetsAt * 1000 - seconds * 1000;
      tick();
      assert.equal(resetBar().textContent, expected);
      assert.equal(officialText("secondaryRemaining"), expected + "后重置 · 44%");
    }
    const unknownReset = structuredClone(usage);
    for (const metric of unknownReset.sources.official.metrics) metric.resetsAt = null;
    monitor.updateUsage(unknownReset);
    assert.equal(resetBar().textContent, "--", "never parse a displayed date without a timestamp");
    assert.equal(officialText("primaryRemaining"), "75%");
    assert.equal(officialText("secondaryRemaining"), "44%");

    // A public notice is separate from the four probabilities and the user's reset timer.
    const local = (d, h, m = 0) => +new Date(2026, 11, d, h, m);
    clockNow = local(29, 17);
    const sample = structuredClone(unknownReset);
    const forecast = sample.sources["reset-forecast"];
    forecast.status = "unavailable";
    forecast.resetMethod = "unknown";
    const post = forecast.latestActivity = { ...forecast.latestActivity, text: "明天会再次重置",
      originalText: "Another reset tomorrow", provider: "AIHOT" };
    const notice = forecast.resetNotice = { ...post, from: local(29, 16), through: local(30, 16),
      expiresAt: local(30, 16), precision: "date", kind: "forced", corroborated: true,
      estimateFrom: local(30, 8), estimateThrough: local(30, 13, 30), reason: "根据前两天的重置时间估计" };
    const method = () => host.shadowRoot.querySelector(".usage-reset-method");
    const timing = () => method().querySelector(".usage-reset-notice-time");
    const activity = () => host.shadowRoot.querySelector(".usage-tibo-activity");
    const alert = host.shadowRoot.querySelector(".usage-reset-alert");
    const bar = host.shadowRoot.querySelector(".usage-summary");
    if (host.dataset.open === "true") bar.click();
    assert.ok(alert.hidden, "probabilities and Tibo activity alone are not notices");
    monitor.updateUsage(sample);
    assert.equal(alert.hidden, false);
    assert.equal(alert.querySelector("span").textContent, "重置预告");
    assert.match(alert.getAttribute("aria-label"), /已预告重置/);
    tick();
    assert.equal(alert.hidden, false);
    alert.click();
    assert.equal(host.dataset.open, "true");
    assert.ok(alert.hidden);
    assert.equal(window.localStorage.getItem("codex-usage-monitor-read-resets"), notice.sourceUrl.split("/").pop());
    assert.equal(method().dataset.notice, "forced");
    assert.equal(method().firstChild.textContent, "已预告重置");
    assert.equal(timing().textContent, "预计 12-30 08:00–13:30");
    assert.equal(timing().title, method().firstChild.title);
    for (const detail of ["Another reset tomorrow", "只公布日期", "12-29 16:00–12-30 16:00", "AIHOT 模型推算",
      notice.reason, "Did Codex Reset", "官方额度"]) assert.ok(method().title.includes(detail), detail);
    assert.equal(activity().dataset.status, "ready");
    assert.match(activity().querySelector("time").title, /AIHOT/);
    assert.equal(activity().querySelector("small"), null);
    assert.equal(resetBar().textContent, "--");
    bar.click();
    monitor.updateUsage(sample);
    assert.ok(alert.hidden, "closing and refreshing do not restore a read notice");
    monitor.applySettings({ ...resetSettings, englishUi: true });
    assert.equal(timing().textContent, "Est. 12-30 08:00–13:30");
    assert.equal(activity().querySelector(".usage-tibo-activity-text").textContent, post.originalText);
    clockNow = notice.estimateThrough;
    tick();
    assert.equal(timing().textContent, "12-29–12-30", "expired estimates leave only the announced dates");
    assert.ok(alert.hidden);
    assert.doesNotMatch(method().title, /model estimate/);
    Object.assign(notice, { kind: "banked", precision: "deadline", from: notice.through,
      provider: "Did Codex Reset", corroborated: false });
    monitor.updateUsage(sample);
    assert.ok(alert.hidden, "a new provider or classification of the same post is not a new alert");
    Object.assign(notice, { stale: true, sourceUrl: "https://x.com/thsottiaux/status/12345678" });
    monitor.updateUsage(sample);
    assert.ok(alert.hidden, "a cached announcement alone cannot trigger an alert");
    assert.equal(method().firstChild.textContent, "Reset credit announced · Saved");
    assert.equal(timing().textContent, "By 12-30 16:00");
    assert.doesNotMatch(method().title, /also lists/);
    notice.stale = false;
    monitor.updateUsage(sample);
    assert.equal(alert.hidden, false);
    assert.match(alert.title, /Reset credit announced/);
    bar.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    assert.ok(alert.hidden);
    assert.equal(host.dataset.open, "true");
    bar.click();
    notice.sourceUrl = "https://x.com/thsottiaux/status/12345679";
    monitor.updateUsage(sample);
    assert.equal(alert.hidden, false);
    window.dispatchEvent(new window.StorageEvent("storage", { key: "codex-usage-monitor-read-resets", newValue: "12345678,12345679" }));
    assert.ok(alert.hidden, "reading in another window clears the same notice");
    notice.sourceUrl = "https://x.com/thsottiaux/status/12345680";
    Object.assign(notice, { precision: "unknown", from: null, through: null });
    monitor.updateUsage(sample);
    assert.equal(alert.hidden, false);
    assert.equal(timing().textContent, "Time to be confirmed");
    clockNow = notice.expiresAt;
    tick();
    assert.ok(alert.hidden, "an unread alert expires with its notice");
    assert.equal(method().textContent, "Announced type: Unspecified");
    clockNow -= 10000;
    notice.sourceUrl = "https://x.com.example/thsottiaux/status/123456789";
    monitor.updateUsage(sample);
    assert.ok(alert.hidden);
    assert.equal(timing(), null, "untrusted notice source");
  } finally {
    window.__CODEX_USAGE_MONITOR_STATE__.cleanup();
    window.Date.now = originalNow;
    window.setInterval = originalInterval;
    delete window.__CODEX_USAGE_MONITOR_BACKEND__;
    delete window.__CODEX_USAGE_MONITOR_PERSISTED_SETTINGS__;
  }
  // A new official sample can replace the history entry while its chart is open.
  window.localStorage.clear();
  window.document.getElementById("composer-wrapper").innerHTML = composerMarkup();
  const historyNow = new Date(2026, 9, 13, 12).getTime();
  const historyUsage = { ...usage, lifetimeTokens: 10_000_000_000, weeklyAgents: { count: 32, days: 4, peak: 12 }, usageHistory: {
    updatedAt: historyNow,
    tokenBuckets: [{ start: historyNow - 3600000, totalTokens: 12000000,
      inputTokens: 10000000, cachedInputTokens: 8000000, outputTokens: 2000000 }],
    quotaSamples: [{ at: historyNow - 300000, secondaryRemaining: 42, secondaryResetsAt: 123 }],
  } };
  const historyOriginalNow = window.Date.now;
  const historyOriginalWidth = window.innerWidth;
  window.Date.now = () => historyNow;
  try {
    window.__CODEX_USAGE_MONITOR__ = historyUsage;
    assert.equal(window.eval(payload).installed, true);
    host = window.document.getElementById("codex-usage-monitor");
    const monitor = window.__CODEX_USAGE_MONITOR_STATE__;
    const shadow = host.shadowRoot;
    shadow.querySelector('.usage-summary').click();
    monitor.ensure();
    const activity = shadow.querySelector(".usage-activity");
    assert.match(shadow.querySelector("[data-history-style]").textContent, /\.usage-activity\s*\{[^}]*width:\s*100%;/);
    assert.equal(activity.querySelectorAll(".usage-activity-cell").length, 7 * 24);
    assert.doesNotMatch(activity.querySelector(".usage-activity-footer").textContent, /使用画像/);
    assert.equal(activity.querySelectorAll("[data-title]").length, 4);
    assert.match(activity.querySelector('[data-title="tokens"]').textContent, /Token 黑洞/);
    assert.match(activity.querySelector('[data-title="agents"]').textContent, /Agent 军团指挥官/);
    const recordedHour = activity.querySelector('button[data-level="4"]');
    recordedHour.focus();
    assert.match(activity.querySelector(".usage-activity-detail").textContent, /1200万/);
    recordedHour.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    assert.equal(shadow.activeElement, recordedHour.nextElementSibling);
    assert.equal(activity.querySelectorAll(".usage-chart-slide").length, 4);
    assert.match(activity.querySelector('[data-chart-point="6"]').getAttribute("aria-label"), /1200万/);
    assert.match(activity.querySelector(".usage-token-parts").textContent, /800万/);
    assert.match(activity.querySelector(".usage-cache-plot [data-chart-point=\"6\"]").getAttribute("aria-label"), /80.0%/);
    const nextChart = activity.querySelector('[data-chart-step="1"]');
    nextChart.click();
    assert.equal(activity.dataset.chart, "1");
    assert.equal(activity.querySelectorAll(".usage-chart-slide:not([inert])").length, 1);
    monitor.updateUsage({ ...historyUsage, usageHistory: { ...historyUsage.usageHistory, updatedAt: historyNow + 1 } });
    assert.equal(activity.dataset.chart, "1", "refresh keeps the chart selected");
    assert.equal(activity.querySelector("[data-chart-count]").textContent, "2 / 4");
    shadow.querySelector("[data-toggle-settings]").click();
    const dashboard = window.__CODEX_USAGE_DASHBOARD__;
    assert.ok(dashboard);
    for (const enabled of [false, true]) {
      const input = shadow.querySelector('[data-setting="showHourlyActivity"]');
      assert.equal(input.checked, !enabled);
      input.click();
      assert.equal(Boolean(shadow.querySelector(".usage-activity")), enabled);
      assert.equal(monitor.getSettings().showHourlyActivity, enabled);
      assert.equal(window.__CODEX_USAGE_DASHBOARD__, dashboard);
    }
    for (const enabled of [false, true]) {
      const input = shadow.querySelector('[data-setting="showUsageDashboard"]');
      assert.equal(input.checked, !enabled);
      input.click();
      assert.equal(Boolean(window.__CODEX_USAGE_DASHBOARD__), enabled);
      assert.equal(monitor.getSettings().showUsageDashboard, enabled);
      assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).showUsageDashboard, enabled);
      assert.ok(shadow.querySelector(".usage-activity"), "dashboard visibility is independent of the charts");
    }
    shadow.querySelector("[data-toggle-settings]").click();
    monitor.updateUsage(historyUsage);
    const originalEntry = shadow.querySelector('[data-history-open]');
    originalEntry.click();
    assert.equal(host.style.getPropertyValue('--usage-popover-width'), '450px', 'history uses its own width');
    for (const viewport of [1024, 480]) {
      window.innerWidth = viewport;
      monitor.ensure();
      const left = Number.parseFloat(host.style.getPropertyValue('--usage-left')) + Number.parseFloat(host.style.getPropertyValue('--usage-popover-shift'));
      assert.ok(left >= 12 && left + 450 <= viewport - 12, 'history chart stays inside both window edges');
    }
    window.innerWidth = historyOriginalWidth;
    const originalBack = shadow.querySelector('[data-history-close]');
    monitor.updateUsage(historyUsage);
    assert.equal(shadow.querySelector('[data-history-close]'), originalBack, 'unchanged history should retain its chart DOM');
    assert.equal(originalEntry.isConnected, true, 'unchanged quota should retain the column entry button');
    monitor.updateUsage({ ...historyUsage, todayTokens: 999000 });
    assert.equal(shadow.querySelector('[data-history-open]'), originalEntry, 'value updates keep the quota controls mounted');
    assert.equal(shadow.querySelector('input[data-source="official"][data-metric="todayTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "100万");
    originalBack.click();
    assert.equal(shadow.activeElement, shadow.querySelector('[data-history-open]'), 'Back focuses the live entry button after refresh');
    for (const viewport of [1280, 1024, 792, 791, 480, 320]) {
      window.innerWidth = viewport;
      monitor.ensure();
      const width = Number.parseFloat(host.style.getPropertyValue('--usage-popover-width'));
      const left = Number.parseFloat(host.style.getPropertyValue('--usage-left')) + Number.parseFloat(host.style.getPropertyValue('--usage-popover-shift'));
      assert.equal(width, Math.min(768, viewport - 24));
      assert.equal(host.dataset.wrappedColumns, String(viewport < 792));
      assert.equal(host.hasAttribute("data-paired-columns"), viewport === 480);
      if (viewport === 480) assert.equal(host.style.getPropertyValue("--usage-column-widths"), "repeat(2, minmax(0, 1fr))");
      assert.ok(left >= 12 && left + width <= viewport - 12, 'all columns remain reachable within the viewport');
    }
    assert.equal(host.style.getPropertyValue("--usage-column-widths"), "repeat(1, minmax(0, 1fr))");
    const popover = shadow.querySelector(".usage-popover");
    Object.defineProperty(popover, "offsetHeight", { value: window.innerHeight + 100, configurable: true });
    monitor.ensure();
    const scale = Number(host.style.getPropertyValue("--usage-popover-scale"));
    const bottomOffset = Number.parseFloat(host.style.getPropertyValue("--usage-popover-bottom"));
    const panelTop = Number.parseFloat(host.style.getPropertyValue("--usage-top")) + 28 - bottomOffset - popover.offsetHeight * scale;
    assert.ok(popover.offsetHeight * scale <= window.innerHeight - 24, "a tall panel fits the viewport");
    assert.ok(bottomOffset >= 36 || panelTop >= Number.parseFloat(host.style.getPropertyValue("--usage-top")) + 36,
      "a tall panel leaves the monitor bar available for closing");
    delete popover.offsetHeight;
    window.innerWidth = historyOriginalWidth;

    shadow.querySelector('[data-history-open]').click();
    let revision = historyNow;
    for (const selector of ['[data-history-close]', '.usage-history-bar', '.usage-history-dot']) {
      shadow.querySelector(selector).focus();
      monitor.updateUsage({ ...historyUsage, usageHistory: { ...historyUsage.usageHistory, updatedAt: ++revision } });
      assert.equal(shadow.activeElement, shadow.querySelector(selector), 'live history refresh preserves keyboard focus');
    }
  } finally {
    window.__CODEX_USAGE_MONITOR_STATE__?.cleanup();
    window.Date.now = historyOriginalNow;
    window.innerWidth = historyOriginalWidth;
  }
} finally {
  dom.window.close();
}

// A wake overlay may fade out via CSS without a resize or another DOM mutation.
// Drive just the one-shot timers so the 20-second layout fallback cannot mask a missed retry.
{
  const instance = new JSDOM(`<!doctype html><body><div id="composer-wrapper">${composerMarkup()}</div></body>`, {
    pretendToBeVisual: true, runScripts: "outside-only", url: "https://codex.local/",
  });
  const target = instance.window;
  const { document } = target;
  target.Element.prototype.getBoundingClientRect = window.Element.prototype.getBoundingClientRect;
  const editable = document.querySelector("[contenteditable]");
  let covered = false;
  document.elementsFromPoint = () => covered ? [document.body, editable] : [editable];
  const pending = new Map();
  target.setTimeout = (callback, delay) => {
    pending.set(callback, delay);
    return callback;
  };
  target.clearTimeout = (callback) => pending.delete(callback);
  const advance = (delay) => {
    assert.deepEqual([...pending.values()], [delay], "only one placement retry can be pending");
    const callback = pending.keys().next().value;
    pending.delete(callback);
    callback();
  };
  const wake = () => target.dispatchEvent(new target.Event("codex-usage-monitor-wake"));
  const visible = (value) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: !value });
    document.dispatchEvent(new target.Event("visibilitychange"));
  };
  try {
    target.__CODEX_USAGE_MONITOR__ = usage;
    assert.equal(target.eval(payload).installed, true);
    const monitor = target.__CODEX_USAGE_MONITOR_STATE__;
    wake();
    assert.equal(pending.size, 0, "a healthy composer needs no extra polling");
    covered = true;
    target.dispatchEvent(new target.Event("focus"));
    assert.ok(monitor.host, "ordinary focus does not remeasure a healthy host");
    visible(false);
    visible(true);
    assert.equal(monitor.host, null);
    advance(250);
    wake();
    monitor.updateUsage(usage);
    advance(750);
    covered = false;
    advance(2000);
    assert.ok(monitor.host?.shadowRoot, "CSS-only reveal recovers at 3 seconds");
    assert.equal(pending.size, 0);

    covered = true;
    monitor.ensure();
    covered = false;
    advance(250);
    assert.ok(monitor.host?.shadowRoot, "a lost anchor also recovers without a wake event");
    assert.equal(pending.size, 0, "successful placement stops retries early");

    monitor.observer.takeRecords();
    const model = document.querySelectorAll("button")[2];
    model.getBoundingClientRect = () => ({ x: 270, y: 164, width: 456, height: 28, right: 726, bottom: 192 });
    monitor.ensure();
    assert.equal(monitor.host.hidden, true);
    await Promise.resolve();
    advance(250);
    await Promise.resolve();
    assert.deepEqual([...pending.values()], [750], "host.hidden must not start a second debounce loop");
    delete model.getBoundingClientRect;
    target.dispatchEvent(new target.Event("focus"));
    assert.equal(monitor.host.hidden, false);
    assert.equal(pending.size, 0, "a successful focus check cancels the pending retry");

    covered = true;
    wake();
    for (const delay of [250, 750, 2000]) advance(delay);
    monitor.updateUsage(usage);
    assert.equal(monitor.host, null, "a covered document must not get a monitor");
    assert.equal(pending.size, 0, "ordinary updates cannot restart an exhausted retry sequence");
    wake();
    visible(false);
    assert.equal(pending.size, 0, "hidden windows cancel retries");
    visible(true);
    covered = false;
    document.getElementById("composer-wrapper").setAttribute("data-tab-id", "orbit-activity:test");
    advance(250);
    assert.equal(monitor.diagnose().reason, "dot-composer");
    assert.equal(pending.size, 0, "Dot is intentionally excluded");
    document.getElementById("composer-wrapper").removeAttribute("data-tab-id");
    covered = true;
    wake();
    assert.equal(pending.size, 1);
    monitor.cleanup();
    covered = false;
    wake();
    assert.equal(pending.size, 0);
    assert.equal(document.getElementById("codex-usage-monitor"), null, "cleanup removes the wake listener");
  } finally {
    instance.window.close();
  }
}

// The project home and a cached task can coexist between two backend samples.
{
  const instance = new JSDOM(`<!doctype html><body>
    <main data-app-shell-active-page="true"><div data-app-shell-main-pane>
      <div data-codex-composer-root data-composer-placement="thread">
        <div data-above-composer-conversation-id="local:${currentThreadId}"></div>${composerMarkup()}
      </div>
    </div></main>
    <main data-app-shell-active-page="false"><div data-app-shell-main-pane>
      <div data-codex-composer-root data-composer-placement="home">${updatedComposerMarkup()}</div>
    </div></main>
  </body>`, { pretendToBeVisual: true, runScripts: "outside-only", url: "https://codex.local/" });
  const target = instance.window;
  const { document } = target;
  target.Element.prototype.getBoundingClientRect = window.Element.prototype.getBoundingClientRect;
  const [thread, home] = document.querySelectorAll("main");
  const root = home.querySelector("[data-codex-composer-root]");
  const input = root.querySelector("[contenteditable]");
  input.setAttribute("aria-label", "随心输入");
  input.setAttribute("data-codex-composer", "true");
  const showHome = async visible => {
    thread.setAttribute("data-app-shell-active-page", String(!visible));
    home.setAttribute("data-app-shell-active-page", String(visible));
    await Promise.resolve();
  };
  target.__CODEX_USAGE_MONITOR__ = usage;
  try {
    assert.ok(target.eval(payload).installed);
    const monitor = target.__CODEX_USAGE_MONITOR_STATE__;
    const summary = id => monitor.host.shadowRoot.querySelector(`.usage-summary-item[data-metric="${id}"]`).textContent;
    const resume = () => monitor.host.shadowRoot.querySelector('input[data-setting="autoResume"]');
    const settings = JSON.stringify(monitor.getSettings());
    assert.equal(summary("currentTaskTokens"), "3822万");
    await showHome(true);
    assert.equal(monitor.composer, root.firstElementChild);
    assert.equal(monitor.host.hidden, false);
    assert.equal(summary("secondaryRemaining"), "44%");
    assert.equal(summary("currentTaskTokens"), "--");
    assert.equal(resume().disabled, true);
    assert.equal(monitor.usage.currentThreadId, null);
    const delayed = structuredClone(usage);
    delayed.sources.official.metrics.find(item => item.id === "secondaryRemaining").value = "43%";
    delayed.sources.session.metrics.push({ id: "turnOutputSpeed", value: "77 tok/s" });
    monitor.updateUsage(delayed);
    assert.equal(summary("currentTaskTokens"), "--", "late sample must not bring the old task back");
    assert.equal(summary("secondaryRemaining"), "43%", "global usage still updates");
    const values = monitor.host.shadowRoot.querySelectorAll('.usage-column[data-source="session"] .usage-detail-value');
    assert.ok(values.length > 0 && [...values].every(item => item.textContent === "--"));
    await showHome(false);
    assert.equal(summary("currentTaskTokens"), "3822万", "restore the same task before the next backend poll");
    assert.equal(resume().disabled, false);
    await showHome(true);
    input.setAttribute("aria-label", "Ask anything");
    assert.ok(monitor.ensure(), "home does not depend on a translated prompt");
    const find = () => target.__CODEX_USAGE_MONITOR_MODULES__.placement.findPlacement("codex-usage-monitor").composer;
    for (const [node, attribute, value] of [
      [home, "data-app-shell-active-page", "false"], [home.firstElementChild, "data-app-shell-main-pane", null],
      [root, "data-codex-composer-root", null], [root, "data-composer-placement", null],
      [input, "data-codex-composer", null], [root, "data-chatgpt-composer", ""],
      [root, "data-merged-composer-mode", "chat"], [input, "aria-label", "给 ChatGPT 发送消息"],
      [root, "data-dot-composer", ""], [root, "data-tab-id", "orbit-activity:foo"],
      [root, "data-tab-id", "sidechat:other"], [root, "data-app-shell-focus-area", "right-panel"],
      [root, "data-right-panel-composer-overlay-content", ""], [root, "inert", ""],
    ]) {
      const before = node.getAttribute(attribute);
      if (value == null) node.removeAttribute(attribute);
      else node.setAttribute(attribute, value);
      assert.equal(find(), null, `reject lookalike home with ${attribute}=${value}`);
      if (before == null) node.removeAttribute(attribute);
      else node.setAttribute(attribute, before);
    }
    assert.ok(find());
    root.setAttribute("data-chatgpt-composer", "");
    root.setAttribute("data-thread-find-composer", "true");
    assert.equal(find(), null, "ChatGPT can share a thread-find marker on Home");
    input.setAttribute("aria-label", "Work with ChatGPT");
    assert.ok(find(), "explicit Work label remains supported");
    root.removeAttribute("data-chatgpt-composer");
    root.removeAttribute("data-thread-find-composer");
    input.setAttribute("aria-label", "随心输入");
    const task = thread.querySelector("[data-codex-composer-root]");
    task.firstElementChild.removeAttribute("data-above-composer-conversation-id");
    for (const attr of ["data-above-composer-conversation-id", "data-conversation-id", "data-thread-id"]) {
      const marker = attr === "data-above-composer-conversation-id" ? task.firstElementChild : task;
      marker.setAttribute(attr, "local:" + otherThreadId.toUpperCase());
      monitor.updateUsage(delayed);
      await showHome(false);
      assert.equal(summary("currentTaskTokens"), "--", "a new task must not borrow the old total");
      monitor.updateUsage(delayed);
      assert.equal(summary("currentTaskTokens"), "--", attr);
      assert.equal(resume().disabled, true);
      monitor.updateUsage({ ...usage, currentThreadId: otherThreadId, sources: { ...usage.sources,
        session: toSessionUsageSource({ currentThreadId: otherThreadId, currentTaskTokens: 49000 }) } });
      assert.equal(summary("currentTaskTokens"), "5万");
      await showHome(true);
      marker.removeAttribute(attr);
    }
    assert.equal(JSON.stringify(monitor.getSettings()), settings);
    monitor.cleanup();
  } finally {
    target.close();
  }
}

// The desktop leaves side tabs mounted. Even a higher-scoring side composer
// must never become the anchor for the main conversation.
{
  const split = new JSDOM(`<!doctype html><body><main data-app-shell-active-page="true">
    <aside data-app-shell-focus-area="right-panel">
      <div data-tab-id="sidechat:tab" data-codex-composer-root data-composer-placement="thread">
        <div data-above-composer-conversation-id="local:${otherThreadId}"></div>${composerMarkup()}
      </div>
    </aside>
    <div data-app-shell-main-pane data-composer-placement="thread">
      <div data-above-composer-conversation-id="${currentThreadId}"></div>${composerMarkup(false)}
    </div>
  </main></body>`, { pretendToBeVisual: true, runScripts: "outside-only", url: "https://codex.local/" });
  const target = split.window;
  const { document } = target;
  const tab = document.querySelector("[data-tab-id]");
  const marker = tab.firstElementChild;
  const sideComposer = tab.querySelector(".composer-surface-chrome");
  const mainComposer = document.querySelector("[data-app-shell-main-pane] .composer-surface-chrome");
  const sideHost = () => document.querySelector('[data-side-chat="true"]');
  const mainHost = () => document.getElementById("codex-usage-monitor");
  const rect = window.Element.prototype.getBoundingClientRect;
  target.Element.prototype.getBoundingClientRect = function () {
    const box = rect.call(this);
    if (tab.contains(this)) { box.x += 800; box.right += 800; }
    if (this.matches('[contenteditable]') && this.parentElement.hasAttribute("data-inline")) {
      box.y += 40; box.bottom += 40;
    }
    return box;
  };
  const saves = [];
  target.__codexUsageMonitorSaveSettings = value => saves.push(JSON.parse(value));
  const reading = (id, tokens) => ({
    ...usage, sideChats: [{ currentThreadId: id, session: toSessionUsageSource({
      currentThreadId: id, currentTaskTokens: tokens, subagents: [{ name: "Side worker", tokens: 1000 }],
    }) }],
  });
  const summary = (host, metric) => host.shadowRoot.querySelector(`.usage-summary-item[data-metric="${metric}"]`);
  const total = host => summary(host, "currentTaskTokens").textContent;
  target.__CODEX_USAGE_MONITOR__ = usage;
  try {
    assert.equal(target.eval(payload).installed, true);
    const monitor = target.__CODEX_USAGE_MONITOR_STATE__;
    const main = mainHost();
    assert.equal(main.dataset.anchor, "control-gap");
    assert.equal(sideHost(), null, "wait for the side reading instead of copying the main one");
    monitor.updateUsage(reading(otherThreadId, 49000));
    const side = sideHost();
    assert.equal(mainHost(), main);
    assert.equal(side.dataset.anchor, "approval");
    assert.equal(side.style.getPropertyValue("--usage-left"), "1034px");
    assert.equal(total(side), "5万");
    assert.equal(total(main), "3822万");
    assert.equal(summary(side, "secondaryRemaining").textContent, summary(main, "secondaryRemaining").textContent);
    const savedBeforeNotice = saves.length;
    const announced = structuredClone(reading(otherThreadId, 49000));
    const forecast = announced.sources["reset-forecast"];
    forecast.resetNotice = { ...forecast.latestActivity, provider: "AIHOT", expiresAt: Date.now() + 60000, kind: "forced" };
    const alerts = () => [main, side].map(host => host.shadowRoot.querySelector(".usage-reset-alert").hidden);
    monitor.updateUsage(announced);
    assert.deepEqual(alerts(), [false, false]);
    side.shadowRoot.querySelector(".usage-summary").click();
    assert.deepEqual(alerts(), [true, true], "opening either panel acknowledges the shared notice");
    assert.equal(saves.length, savedBeforeNotice, "reading does not edit monitor settings");
    monitor.updateUsage(announced);
    assert.deepEqual(alerts(), [true, true]);
    side.shadowRoot.querySelector(".usage-summary").click();
    main.shadowRoot.querySelector(".usage-summary").click();
    main.shadowRoot.querySelector(".usage-news-expand").click();
    assert.ok(main.shadowRoot.querySelector(".usage-news-reader"));
    side.shadowRoot.querySelector(".usage-summary").click();
    assert.equal(main.dataset.open, "false");
    assert.equal(main.shadowRoot.querySelector(".usage-news-reader"), null);
    side.shadowRoot.querySelector(".usage-news-expand").click();
    assert.ok(side.shadowRoot.querySelector(".usage-news-reader"));
    side.shadowRoot.querySelector(".usage-summary").click();
    assert.equal(side.shadowRoot.querySelector(".usage-news-reader"), null);
    side.shadowRoot.querySelector(".usage-summary").click();
    assert.equal(side.shadowRoot.querySelector(".usage-news-reader"), null, "reopening starts in the regular panel");
    assert.match(side.shadowRoot.querySelector('input[data-metric="currentTaskTokens"]').closest(".usage-detail-row").title, /Side worker/);
    side.shadowRoot.querySelector('input[data-metric="turnOutputSpeed"]').click();
    for (const host of [main, side]) assert.ok(summary(host, "turnOutputSpeed"));
    side.shadowRoot.querySelector('input[data-setting="autoResume"]').click();
    assert.equal(saves.at(-1).edit.threadId, otherThreadId);
    assert.equal(monitor.getSettings().autoResumeThreads[currentThreadId], undefined);
    monitor.updateUsage(reading(otherThreadId, 59000));
    assert.equal(sideHost(), side);
    assert.equal(total(side), "6万");
    assert.equal(total(main), "3822万");
    // In a 419px side pane the gear and model controls leave 114px.
    // Narrowing the slot must not compact or discard any selected readings.
    const barReadings = host => [...host.shadowRoot.querySelectorAll(".usage-summary-item")]
      .map(item => [item.dataset.metric, item.textContent]);
    const wideReadings = barReadings(side);
    const buttons = [...sideComposer.querySelectorAll("button")];
    const gear = buttons[1], model = buttons[2];
    const originalLabel = gear.textContent;
    const origin = sideComposer.getBoundingClientRect().x;
    gear.textContent = "权限";
    const narrow = (node, offset, width) => {
      const box = node.getBoundingClientRect(), x = origin + offset;
      node.getBoundingClientRect = () => ({ ...box, x, width, right: x + width });
    };
    narrow(sideComposer, 0, 419);
    narrow(sideComposer.querySelector("[contenteditable]"), 12, 395);
    [[8, 28], [36, 28], [178, 161], [347, 28], [383, 28]].forEach(([x, w], i) => narrow(buttons[i], x, w));
    monitor.ensure();
    assert.notEqual(side.dataset.anchor, "reserved-composer-row", "a narrow side chat stays on the toolbar");
    for (const [host, composer] of [[main, mainComposer], [side, sideComposer]]) {
      assert.equal(host.hidden, false);
      assert.equal(composer.style.paddingBottom, "");
      const button = composer.querySelector("button").getBoundingClientRect();
      const top = Number.parseFloat(host.style.getPropertyValue("--usage-top"));
      assert.ok(Math.abs(top - button.y) <= 2, "the monitor aligns with the toolbar buttons");
    }
    const left = Number.parseFloat(side.style.getPropertyValue("--usage-left"));
    const width = Number.parseFloat(side.style.getPropertyValue("--usage-max-width"));
    assert.ok(width > 0 && left >= gear.getBoundingClientRect().right && left + width <= model.getBoundingClientRect().x);
    const ring = document.createElement("span");
    ring.setAttribute("role", "img");
    ring.setAttribute("aria-label", "Context");
    ring.dataset.state = "closed";
    ring.getBoundingClientRect = () => {
      const r = model.getBoundingClientRect();
      return { ...r, x: r.x - 20, right: r.x - 4, width: 16, y: r.y + 6, height: 16, bottom: r.bottom - 6 };
    };
    model.before(ring);
    monitor.ensure();
    assert.equal(side.hidden, false);
    assert.deepEqual(barReadings(side), wideReadings);
    assert.equal(side.dataset.tight, undefined);
    assert.equal(side.shadowRoot.querySelector(".usage-summary-items").style.getPropertyValue("--usage-fit"), "");
    assert.equal(side.dataset.anchor, "control-gap");
    assert.equal(sideComposer.style.paddingBottom, "");
    assert.ok(parseFloat(side.style.getPropertyValue("--usage-left")) +
      parseFloat(side.style.getPropertyValue("--usage-max-width")) <= ring.getBoundingClientRect().x);
    ring.remove();
    for (const node of [sideComposer, sideComposer.querySelector("[contenteditable]"), ...buttons]) delete node.getBoundingClientRect;
    gear.textContent = originalLabel;
    monitor.ensure();
    assert.deepEqual(barReadings(side), wideReadings);
    assert.equal(side.style.getPropertyValue("--usage-left"), "1034px");
    assert.equal(side.dataset.anchor, "approval");
    assert.equal(sideComposer.style.paddingBottom, "");
    const next = "019fb3b1-2638-7bb0-9a90-ec83b5bca0f6";
    marker.dataset.aboveComposerConversationId = otherThreadId + "f";
    await Promise.resolve();
    assert.equal(sideHost(), null, "a reused tab must drop the old portal before new readings arrive");
    marker.dataset.aboveComposerConversationId = next;
    tab.removeAttribute("data-codex-composer-root");
    document.querySelector("main").setAttribute("data-codex-composer-root", "");
    monitor.updateUsage(reading(next, 69000));
    assert.equal(total(sideHost()), "7万");
    assert.equal(sideHost().style.getPropertyValue("--usage-left"), "1034px");
    assert.equal(sideHost().shadowRoot.querySelector('input[data-setting="autoResume"]').checked, false);
    tab.setAttribute("aria-hidden", "true");
    monitor.ensure();
    assert.equal(sideHost(), null);
    tab.removeAttribute("aria-hidden");
    for (const node of [mainComposer, sideComposer]) node.setAttribute("data-inline", "");
    monitor.ensure();
    for (const node of [mainComposer, sideComposer]) assert.ok(node.style.paddingBottom);
    tab.remove();
    await Promise.resolve();
    assert.equal(sideHost(), null);
    assert.equal(sideComposer.style.paddingBottom, "");
    assert.ok(mainComposer.style.paddingBottom);
    assert.equal(mainHost(), main);
    monitor.updateUsage(usage);
    document.querySelector("aside").append(tab);
    monitor.ensure();
    assert.equal(sideHost(), null);
    monitor.updateUsage(reading(next, 79000));
    assert.equal(total(sideHost()), "8万");
    monitor.cleanup();
    assert.equal(mainComposer.style.paddingBottom, "");
    assert.equal(document.querySelectorAll('[data-codex-usage-ui="monitor"]').length, 0);
  } finally {
    target.__CODEX_USAGE_MONITOR_STATE__?.cleanup();
    target.close();
  }
}

// Backend settings broadcasts must update all windows without sending the same
// payload back to the backend, or replacing each window's task/host.
{
  const instances = [currentThreadId, otherThreadId].map((threadId) => {
    const instance = new JSDOM(`<!doctype html><body><div id="composer-wrapper">${composerMarkup()}</div></body>`, {
      pretendToBeVisual: true, runScripts: "outside-only", url: "https://codex.local/",
    });
    const target = instance.window;
    target.Element.prototype.getBoundingClientRect = window.Element.prototype.getBoundingClientRect;
    const saves = [];
    target.__codexUsageMonitorSaveSettings = (value) => saves.push(JSON.parse(value));
    target.__CODEX_USAGE_MONITOR__ = { ...usage, currentThreadId: threadId };
    assert.equal(target.eval(payload).installed, true);
    const monitor = target.__CODEX_USAGE_MONITOR_STATE__;
    const host = target.document.getElementById("codex-usage-monitor");
    host.shadowRoot.querySelector(".usage-summary").click();
    return { instance, target, monitor, host, saves };
  });
  try {
    const [first, second] = instances;
    assert.equal(first.monitor.getSettings().minimalMode, true);
    first.host.shadowRoot.querySelector('input[data-setting="minimalMode"]').click();
    const shared = first.saves.at(-1);
    const sourceInput = first.host.shadowRoot.querySelector('input[data-setting="minimalMode"]');
    const counts = instances.map(({ saves }) => saves.length);
    for (const item of instances) assert.equal(item.monitor.applySettings(shared), true);
    assert.equal(first.host.shadowRoot.querySelector('input[data-setting="minimalMode"]'), sourceInput,
      "the sender's unchanged settings echo preserves its input nodes");
    for (const [index, item] of instances.entries()) {
      assert.equal(item.monitor.getSettings().minimalMode, false);
      assert.equal(item.host.dataset.minimal, "false");
      assert.equal(item.target.document.getElementById("codex-usage-monitor"), item.host);
      assert.equal(item.saves.length, counts[index], "settings broadcasts do not echo through the save binding");
    }
    assert.equal(first.monitor.usage.currentThreadId, currentThreadId);
    assert.equal(second.monitor.usage.currentThreadId, otherThreadId);

    first.host.shadowRoot.querySelector('input[data-setting="showUsageDashboard"]').click();
    const hideDashboard = first.saves.at(-1);
    assert.equal(hideDashboard.edit.key, "showUsageDashboard");
    const hidden = mergeUiSettingsEdit(shared, hideDashboard, hideDashboard.edit);
    second.monitor.applySettings(hidden);
    for (const item of instances) {
      assert.equal(item.target.__CODEX_USAGE_DASHBOARD__, undefined);
      assert.equal(item.host.shadowRoot.querySelector('input[data-setting="showUsageDashboard"]').checked, false);
      assert.equal(item.host.isConnected, true);
    }

    const threadSettings = { ...shared, autoResumeThreads: {
      [currentThreadId]: { enabled: true, message: "first task" },
      [otherThreadId]: { enabled: false, message: "second task" },
    } };
    for (const item of instances) {
      item.monitor.applySettings(threadSettings);
      assert.ok(item.target.__CODEX_USAGE_DASHBOARD__, "reenabling via broadcast remounts the dashboard");
    }
    assert.equal(first.host.shadowRoot.querySelector('input[data-setting="autoResume"]').checked, true);
    assert.equal(second.host.shadowRoot.querySelector('input[data-setting="autoResume"]').checked, false,
      "shared settings render the resume switch for each window's own task");
    second.host.shadowRoot.querySelector('input[data-setting="autoResume"]').click();
    const secondSave = second.saves.at(-1);
    assert.equal(secondSave.autoResumeThreads[currentThreadId].enabled, true,
      "editing the second window retains the first window's task setting");
    assert.equal(secondSave.autoResumeThreads[otherThreadId].enabled, true);
    const beforeMigration = second.saves.length;
    second.monitor.applySettings({ ...secondSave, unifiedMetricsVersion: 0, metricOrder: [], englishUi: true });
    assert.equal(second.saves.length, beforeMigration, "render-time settings migration cannot echo a broadcast");
    assert.equal(second.monitor.getSettings().unifiedMetricsVersion, 2);
    assert.equal(second.monitor.applySettings(null), false);
    assert.equal(second.monitor.applySettings([]), false);

    // Both windows edit their own tasks before either sees a broadcast.
    for (const item of instances) item.monitor.applySettings({ ...shared, autoResumeThreads: {} });
    first.host.shadowRoot.querySelector('input[data-setting="autoResume"]').click();
    second.host.shadowRoot.querySelector('input[data-setting="autoResume"]').click();
    const firstEdit = first.saves.at(-1);
    const secondEdit = second.saves.at(-1);
    const afterFirst = mergeUiSettingsEdit(shared, firstEdit, firstEdit.edit);
    assert.equal(second.monitor.applySettings(afterFirst, null), false, "a pending local click must survive an earlier broadcast");
    assert.equal(second.monitor.getSettings().autoResumeThreads[otherThreadId].enabled, true);
    const afterBoth = mergeUiSettingsEdit(afterFirst, secondEdit, secondEdit.edit);
    for (const [index, item] of instances.entries()) {
      assert.equal(item.monitor.applySettings(afterBoth, [firstEdit, secondEdit][index].edit), true);
      assert.equal(item.monitor.getSettings().autoResumeThreads[currentThreadId].enabled, true);
      assert.equal(item.monitor.getSettings().autoResumeThreads[otherThreadId].enabled, true);
    }
    const full = Object.fromEntries(Array.from({ length: 128 }, (_, i) => [
      "019fb3b1-2638-7bb0-9a90-" + String(i).padStart(12, "0"),
      { enabled: i > 0, message: "task " + i },
    ]));
    first.monitor.applySettings({ ...shared, autoResumeThreads: full });
    const beforeLimit = first.saves.length;
    first.host.shadowRoot.querySelector('input[data-setting="autoResume"]').click();
    assert.equal(first.saves.length, beforeLimit);
    assert.equal(first.host.shadowRoot.querySelector('input[data-setting="autoResume"]').checked, false);
    assert.match(first.host.shadowRoot.querySelector(".usage-settings-notice").textContent, /128/);
    const removableId = Object.keys(full)[0];
    first.monitor.updateUsage({ ...usage, currentThreadId: removableId });
    first.host.shadowRoot.querySelector("[data-forget-resume-thread]").click();
    const removal = first.saves.at(-1);
    assert.equal(removal.edit.key, "forgetThread");
    const afterRemoval = mergeUiSettingsEdit({ ...shared, autoResumeThreads: full }, removal, removal.edit);
    assert.equal(Object.keys(afterRemoval.autoResumeThreads).length, 127);
    assert.equal(afterRemoval.autoResumeThreads[removableId], undefined);
    first.monitor.updateUsage({ ...usage, currentThreadId });
    first.host.shadowRoot.querySelector('input[data-setting="autoResume"]').click();
    assert.equal(first.monitor.getSettings().autoResumeThreads[currentThreadId].enabled, true);
  } finally {
    for (const { instance, monitor } of instances) {
      monitor.cleanup();
      instance.window.close();
    }
  }
}

console.log("PASS: unified panel, defaults, shared window settings, persistent settings bridge, replacement recovery, and cleanup lifecycle.");
