import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { normalizeUsageView, toOfficialUsageSource } from "../scripts/usage-client.mjs";
import { mergeUiSettingsEdit } from "../scripts/ui-settings.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const version = (await fs.readFile(path.join(root, "VERSION"), "utf8")).trim();
const payload = (await Promise.all([
  "usage-constants.js",
  "usage-i18n.js",
  "usage-placement.js",
  "usage-history.js",
  "usage-dashboard.js",
  "usage-context.js",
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
  { id: "lastOutputSpeed", value: "39.9 tok/s", label: "输出速度", short: "速度", english: "Output speed", hint: /扣除推理.*不足 1 秒/ },
  { id: "firstTokenLatency", value: "55.4s", label: "首字延迟", short: "首字", english: "Time to first token", hint: /首个 Token/ },
  { id: "turnOutputSpeed", value: "26.1 tok/s", label: "综合速度", short: "均速", english: "Turn average speed", hint: /等待工具/ },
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
  autoResume: false,
  unifiedMetricsVersion: 1,
  showQuotaToken: true,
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
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-popover\s*\{[\s\S]*?background:\s*Canvas;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-popover\s*\{[^}]*width:\s*var\(--usage-popover-width,/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /:host\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?top:\s*var\(--usage-top/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-column\s*\{[\s\S]*?box-sizing:\s*border-box;[\s\S]*?width:\s*100%;/);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /usage-column \+ \.usage-column\s*\{[^}]*border-left/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-columns\s*\{[\s\S]*?grid-template-columns:\s*var\(--usage-column-widths, repeat\(var\(--usage-column-count, 4\), minmax\(230px, 1fr\)\)\);/);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /^\s*\.usage-popover\s*\{[^}]*overflow(?:-[xy])?:\s*auto;/m);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-detail-label\s*\{[\s\S]*?color:\s*inherit;[\s\S]*?font-weight:\s*650;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /usage-detail-select input\s*\{[\s\S]*?appearance:\s*none;[\s\S]*?width:\s*13px;[\s\S]*?height:\s*13px;/);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /usage-popover-footer/);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /:host\(\[data-density="(?:dense|packed)"\]\)\s*\{[^}]*font-size/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-summary\s*\{[\s\S]*?font-size:\s*var\(--usage-font-size,\s*11px\);/);
  assert.doesNotMatch(host.shadowRoot.querySelector("style").textContent, /:host\(\[data-density="(?:dense|packed)"\]\) \.usage-summary\s*\{[^}]*font-size/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-summary-items\s*\{[^}]*height:\s*100%;[^}]*line-height:\s*1;/);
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
  assert.notEqual(host.dataset.density, "normal");
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-summary-item")].map((item) => item.textContent), ["会话3822万", "5时75%", "余额¥20", "已用¥5", "限额不限"]);

  host.shadowRoot.querySelector(".usage-summary").click();
  assert.equal(host.shadowRoot.querySelector(".usage-popover").hidden, false);
  const columns = [...host.shadowRoot.querySelectorAll(".usage-column")];
  assert.equal(columns.length, 5);
  assert.equal(host.dataset.columnCount, "5");
  assert.equal(host.style.getPropertyValue("--usage-column-widths"), "repeat(5, minmax(0, 1fr))");
  assert.equal(host.style.getPropertyValue("--usage-popover-width"), "1000px");
  assert.equal(host.style.getPropertyValue("--usage-popover-shift"), "-222px");
  assert.deepEqual(columns.map((column) => column.querySelector(".usage-column-heading").textContent), ["本会话", "官方订阅", "重置概率预测（仅供参考）", "API 账户", "API Key"]);
  assert.deepEqual(columns.map((column) => column.dataset.status), ["ready", "ready", "ready", "loading", "error"]);
  assert.deepEqual(columns.map((column) => column.querySelectorAll(".usage-detail-row").length), [10, 10, 4, 8, 4]);
  const checkMetricHints = (language) => {
    const hints = new Map();
    for (const row of host.shadowRoot.querySelectorAll(".usage-detail-row")) {
      const input = row.querySelector("input[data-metric]");
      const { source, metric } = input.dataset;
      const key = `${source}:${metric}`;
      const hint = row.title;
      assert.ok(hint.length > 12, `${key} has an explanation even without a reading`);
      assert.equal(/\p{Script=Han}/u.test(hint), language === "zh", key);
      assert.equal(row.querySelector(".usage-detail-label").closest("[title]").title, hint);
      assert.equal(input.getAttribute("aria-description"), hint);
      const value = row.querySelector(".usage-detail-value, .usage-inline-toggle");
      assert.ok(value.title.includes(hint), `hovering the value also explains ${key}`);
      if (source === "reset-forecast") assert.ok(hint.includes(metric.match(/\d+/)[0]));
      hints.set(key, hint);
    }
    assert.equal(hints.size, 36);
    assert.notEqual(hints.get("official:todayTokens"), hints.get("api-account:todayTokens"));
    assert.match(hints.get("api-account:todayTokens"), /API/);
    for (const item of host.shadowRoot.querySelectorAll(".usage-summary-item[data-metric]")) {
      const key = `${item.dataset.source}:${item.dataset.metric}`;
      assert.ok(item.title.includes(hints.get(key)), `collapsed hint for ${key}`);
    }
  };
  checkMetricHints("zh");
  assert.match(host.shadowRoot.querySelector(".usage-refresh-countdown").title, /刷新/);
  assert.match(host.shadowRoot.querySelector('[data-metric="lastModel"]').closest(".usage-detail-row")
    .querySelector(".usage-detail-value").title, /gpt-5\.6-sol/);
  const tiboActivity = columns[2].querySelector(".usage-tibo-activity");
  assert.equal(tiboActivity.querySelector(".usage-tibo-activity-label").textContent, "Tibo 最新动态");
  assert.equal(host.shadowRoot.querySelector(".usage-reset-method").textContent, "预告方式：发放重置卡");
  assert.equal(tiboActivity.querySelector(".usage-tibo-activity-text").textContent, tiboPost);
  assert.equal(tiboActivity.querySelector(".usage-tibo-activity-link").textContent, "打开 X");
  assert.equal(tiboActivity.querySelector(".usage-tibo-activity-link").href, "https://x.com/thsottiaux/status/2094588317245509959");
  assert.match(tiboActivity.querySelector(".usage-tibo-activity-time").textContent, /^发布于 \d{2}-\d{2} \d{2}:\d{2}$/);
  const activityStyle = host.shadowRoot.querySelector("style").textContent.match(/\.usage-tibo-activity-text\s*\{([^}]*)\}/)[1];
  assert.doesNotMatch(activityStyle, /line-clamp|overflow:\s*hidden/);
  assert.match(activityStyle, /white-space:\s*pre-wrap/);
  assert.match(activityStyle, /overflow-wrap:\s*anywhere/);
  assert.deepEqual([...columns[0].querySelectorAll('input[data-source="session"][data-metric]')].map((input) => input.dataset.metric), ["currentTaskTokens", "lastTurnTokens", "cacheHitRate", "lastTurnCacheHitRate", ...speedMetrics.map(({ id }) => id), "contextCompactions", "executionTime", "autoResume"]);
  for (const { id } of speedMetrics) {
    const input = columns[0].querySelector(`input[data-metric="${id}"]`);
    assert.equal(input.checked, false);
    assert.equal(input.closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "--");
  }
  assert.equal(columns[0].querySelector('[data-metric="executionTime"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "执行总耗时");
  assert.equal(columns[0].querySelector('[data-metric="executionTime"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "11分31秒");
  assert.equal(host.shadowRoot.querySelector('[data-metric="currentStatus"]'), null);
  assert.equal(columns[0].querySelector('[data-metric="currentTaskTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "当前会话累计 Token");
  assert.equal(columns[0].querySelector('[data-metric="currentTaskTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "3822万");
  assert.equal(columns[0].querySelector('[data-metric="lastTurnTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "上次回答消耗 Token");
  assert.equal(columns[0].querySelector('[data-metric="lastTurnTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "8万");
  assert.equal(columns[0].querySelector('[data-metric="cacheHitRate"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "总缓存命中率");
  assert.equal(columns[0].querySelector('[data-metric="cacheHitRate"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "95.3%");
  assert.equal(columns[0].querySelector('[data-metric="lastTurnCacheHitRate"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "上次回答缓存命中率");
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
  assert.equal(columns[1].querySelector('[data-metric="primaryRemaining"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "07-24 12:00重置 · 75%");
  assert.equal(columns[1].querySelector('[data-metric="secondaryRemaining"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "07-30 07:00重置 · 44%");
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
  assert.deepEqual([...unavailableSessionColumn.querySelectorAll(".usage-detail-value")].map((item) => item.textContent), Array(9).fill("--"));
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
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-column-brand\s*\{[\s\S]*?align-self:\s*flex-end;[\s\S]*?width:\s*fit-content;[\s\S]*?margin:\s*0 8px 0 0;[\s\S]*?font-weight:\s*450;[\s\S]*?opacity:\s*\.55;/);
  assert.match(host.shadowRoot.querySelector("style").textContent, /\.usage-brand-product\s*\{[^}]*font-size:\s*12px;/);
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
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-mode-toggle")].map((item) => item.textContent), ["极简模式", "倒计时可视化", "30 秒刷新", "English UI", "自动更新", "API 栏", "重置概率预测栏", "用量图表"]);
  assert.equal(host.shadowRoot.querySelectorAll(".usage-mode-switches > .usage-mode-toggle input[type=checkbox]").length, 8);
  assert.equal(host.shadowRoot.querySelector(".usage-mode-toggle-api"), null);
  assert.equal(host.shadowRoot.querySelector('input[data-setting="autoResume"]').checked, false);
  assert.match(host.shadowRoot.querySelector('input[data-setting="autoResume"]').title, /关闭.*\n.*额度恢复/);
  assert.equal(host.shadowRoot.querySelector('input[data-setting="autoResume"]').closest(".usage-column").querySelector(".usage-column-heading").textContent, "本会话");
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
  const autoResumeMetric = host.shadowRoot.querySelector('input[data-source="session"][data-metric="autoResume"]');
  assert.equal(autoResumeMetric.checked, false);
  assert.equal(autoResumeMetric.closest(".usage-detail-row").nextElementSibling.className, "usage-auto-resume-field");
  autoResumeMetric.click();
  let summaryResume = host.shadowRoot.querySelector('.usage-summary-item[data-metric="autoResume"]');
  assert.equal(summaryResume.textContent, "续跑");
  assert.equal(summaryResume.querySelector('input[data-summary-setting="autoResume"]').checked, false);
  summaryResume.querySelector('input[data-summary-setting="autoResume"]').click();
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).autoResumeThreads[currentThreadId].enabled, true);
  assert.equal(host.shadowRoot.querySelector(".usage-popover").hidden, false);
  assert.equal(host.shadowRoot.querySelector('.usage-detail-row input[data-setting="autoResume"]').checked, true);
  assert.match(host.shadowRoot.querySelector('.usage-detail-row input[data-setting="autoResume"]').title, /已启用/);
  summaryResume = host.shadowRoot.querySelector('.usage-summary-item[data-metric="autoResume"]');
  summaryResume.querySelector('input[data-summary-setting="autoResume"]').click();
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).autoResumeThreads[currentThreadId].enabled, false);
  assert.equal(host.shadowRoot.querySelector(".usage-popover").hidden, false);
  host.shadowRoot.querySelector('input[data-setting="minimalMode"]').click();
  summaryResume = host.shadowRoot.querySelector('.usage-summary-item[data-metric="autoResume"]');
  assert.equal(summaryResume.textContent, "");
  assert.match(summaryResume.title, /关闭.*\n.*额度恢复/);
  assert.ok(summaryResume.querySelector('input[data-summary-setting="autoResume"]'));
  host.shadowRoot.querySelector('input[data-setting="minimalMode"]').click();
  assert.equal(host.shadowRoot.querySelector('.usage-summary-item[data-metric="autoResume"]').textContent, "续跑");
  host.shadowRoot.querySelector('input[data-source="session"][data-metric="autoResume"]').click();
  assert.equal(host.shadowRoot.querySelector('.usage-column-footer').firstElementChild.className, "usage-mode-switches");
  assert.equal(host.shadowRoot.querySelector('.usage-column-footer').lastElementChild.className, "usage-column-meta");
  assert.equal(columns[1].querySelector(".usage-column-footer").nextElementSibling, columns[1].querySelector(".usage-column-brand"));
  host.shadowRoot.querySelector('input[data-setting="showApiColumns"]').click();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-column-heading")].map((item) => item.textContent), ["本会话", "官方订阅", "重置概率预测（仅供参考）"]);
  assert.equal(host.shadowRoot.querySelector(".usage-columns").style.getPropertyValue("--usage-column-count"), "3");
  assert.equal(host.style.getPropertyValue("--usage-column-widths"), "240px 240px 160px");
  assert.equal(host.style.getPropertyValue("--usage-popover-width"), "680px");
  assert.equal(host.style.getPropertyValue("--usage-popover-shift"), "-176px");
  assert.equal(host.shadowRoot.querySelector('.usage-column[data-status="ready"] + .usage-column .usage-column-footer') !== null, true);
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).showApiColumns, false);
  host.shadowRoot.querySelector('input[data-setting="showResetForecast"]').click();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-column-heading")].map((item) => item.textContent), ["本会话", "官方订阅"]);
  assert.equal(host.style.getPropertyValue("--usage-column-widths"), "240px 240px");
  assert.equal(host.style.getPropertyValue("--usage-popover-width"), "520px");
  assert.equal(host.style.getPropertyValue("--usage-popover-shift"), "-16px");
  host.shadowRoot.querySelector('input[data-setting="showApiColumns"]').click();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-column-heading")].map((item) => item.textContent), ["本会话", "官方订阅", "API 账户", "API Key"]);
  assert.equal(host.style.getPropertyValue("--usage-column-widths"), "240px 240px 230px 170px");
  assert.equal(host.style.getPropertyValue("--usage-popover-width"), "920px");
  assert.equal(host.style.getPropertyValue("--usage-popover-shift"), "-158px");
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).showApiColumns, true);
  host.shadowRoot.querySelector('input[data-setting="showResetForecast"]').click();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(host.shadowRoot.querySelectorAll(".usage-column").length, 5);
  assert.equal(host.style.getPropertyValue("--usage-column-widths"), "repeat(5, minmax(0, 1fr))");
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).showResetForecast, true);
  assert.equal(host.shadowRoot.querySelector('input[data-setting="showQuotaToken"]'), null);
  assert.equal(host.shadowRoot.querySelector('.usage-column[data-source="quota-token"]'), null);
  assert.equal(JSON.parse(window.localStorage.getItem("codex-usage-monitor-settings-v2")).showQuotaToken, undefined);
  assert.deepEqual([...host.shadowRoot.querySelectorAll(".usage-config-trigger")].map((button) => button.textContent), ["配置", "配置"]);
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
  accountForm.requestSubmit();
  assert.equal(configurationPayloads.length, 1);
  assert.equal(configurationPayloads[0].type, "api-account");
  assert.equal(configurationPayloads[0].token, "");
  assert.equal(configurationPayloads[0].initialTokens, "123456");
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.configurationResult(configurationPayloads[0].requestId, {
    ok: true,
    configuration: window.__CODEX_USAGE_MONITOR_CONFIGURATION__,
  }), true);
  assert.match(host.shadowRoot.querySelector(".usage-config-status").textContent, /安全保存/);
  host.shadowRoot.querySelector('[data-configure-source="api-account"]').click();
  host.shadowRoot.querySelector('[data-configure-source="acme"]').click();
  const configuredProviderForm = host.shadowRoot.querySelector('[data-config-source="acme"]');
  assert.equal(configuredProviderForm.querySelector('[data-config-field="preset"]'), null);
  assert.equal(configuredProviderForm.querySelector('[data-config-field="apiKey"]').type, "password");
  assert.equal(configuredProviderForm.querySelector(".usage-config-disclosure > summary").textContent, "连接设置");
  assert.equal(configuredProviderForm.querySelector(".usage-config-disclosure").open, false);
  assert.doesNotMatch(configuredProviderForm.textContent, /CCTQ/);
  configuredProviderForm.requestSubmit();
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
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(otherUsage), true);
  assert.equal(previousEditor.isConnected, false, "changing threads must retire the previous thread's focused editor");
  previousEditor.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').value, "继续");
  assert.equal(host.shadowRoot.querySelector('input[data-setting="autoResume"]').checked, false);
  host.shadowRoot.querySelector('input[data-setting="autoResume"]').click();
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
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage({ ...usage, autoResume: {status: "queued"} });
  assert.match(host.shadowRoot.querySelector('.usage-auto-resume-note').textContent, /已排队.*重新打开/);
  assert.match(host.shadowRoot.querySelector('input[data-setting="autoResume"]').title, /已排队/);
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage({ ...usage, autoResume: {status: "waiting", reason: "desktop-queue-pending"} });
  assert.equal(host.shadowRoot.querySelector('.usage-auto-resume-note').textContent, "原任务有排队消息，等待队列处理");
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage({ ...usage, autoResume: {status: "waiting", reason: "desktop-send-timeout"} });
  assert.equal(host.shadowRoot.querySelector('.usage-auto-resume-error').textContent, "续跑发送超时，等待重试");
  window.__CODEX_USAGE_MONITOR_STATE__.updateUsage(usage);
  assert.equal(host.shadowRoot.querySelector('.usage-auto-resume-error'), null);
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

  const balance = host.shadowRoot.querySelector('input[data-source="api-account"][data-metric="balance"]');
  balance.checked = false;
  balance.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(host.shadowRoot.querySelectorAll(".usage-summary-item").length, 7);
  assert.equal(host.shadowRoot.querySelector('[data-source="api-account"][data-metric="lastModel"]').disabled, false);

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
  assert.deepEqual(
    [...host.shadowRoot.querySelectorAll(".usage-column")].map((column) => column.querySelector(".usage-column-heading").textContent),
    ["Session", "Official Subscription", "Reset Probability (FYI)", "API Account", "API Key"],
  );
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity-label").textContent, "Latest from Tibo");
  assert.equal(host.shadowRoot.querySelector(".usage-reset-method").textContent, "Announced type: Reset credit");
  assert.equal(host.shadowRoot.querySelector(".usage-tibo-activity-link").textContent, "Open X");
  assert.equal(host.shadowRoot.querySelector('input[data-metric="primaryRemaining"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "5-hour remaining");
  assert.equal(host.shadowRoot.querySelector('input[data-metric="primaryRemaining"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "resets 07-24 12:00 · 75%");
  assert.equal(host.shadowRoot.querySelector('input[data-metric="secondaryRemaining"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "resets 07-30 07:00 · 44%");
  assert.equal(host.shadowRoot.querySelector('input[data-source="official"][data-metric="todayTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "128K");
  assert.equal(host.shadowRoot.querySelector('input[data-source="official"][data-metric="lifetimeTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "12M");
  assert.equal(officialText("freeResetCount"), "1 reset");
  assert.equal(officialText("freeResetExpiresAt"), "12-26 13:56");
  assert.equal(officialText("currentStreakDays"), "28 days");
  assert.equal(officialText("longestStreakDays"), "32 days");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="currentTaskTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "Current session tokens");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="executionTime"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "Total execution time");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="executionTime"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "11m31s");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="autoResume"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "Resume after reset");
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').closest(".usage-auto-resume-field").querySelector(".usage-auto-resume-label").textContent, "Resume message");
  assert.equal(host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]').value, "请继续完成当前任务");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="currentTaskTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-value").textContent, "38.22M");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="lastTurnTokens"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "Last answer tokens");
  assert.equal(host.shadowRoot.querySelector('input[data-source="session"][data-metric="cacheHitRate"]').closest(".usage-detail-row").querySelector(".usage-detail-label").textContent, "Total cache hit rate");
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
    assert.equal(questionComposer.style.paddingBottom, '42px', 'reservation must not accumulate');
    const top = Number.parseFloat(host.style.getPropertyValue('--usage-top'));
    assert.ok(top >= 192 + 4, 'monitor must be below the editable and buttons');
    assert.ok(top + 28 <= questionComposer.getBoundingClientRect().bottom - 6);
  }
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
  assert.equal(host.shadowRoot.querySelector('input[data-setting="showApiColumns"]').checked, false);
  assert.equal(host.shadowRoot.querySelector('input[data-setting="showResetForecast"]').checked, true);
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
  };
  window.__CODEX_USAGE_MONITOR__ = usage;
  assert.equal(window.eval(payload).installed, true);
  host = window.document.getElementById("codex-usage-monitor");
  assert.deepEqual(
    [...host.shadowRoot.querySelectorAll(".usage-summary-item")].map((item) => item.dataset.metric),
    ["currentTaskTokens", "lifetimeTokens"],
  );
  assert.equal(host.dataset.minimal, "true");
  host.shadowRoot.querySelector('input[data-source="official"][data-metric="secondaryRemaining"]').click();
  assert.deepEqual(persistedPayloads.at(-1).metrics.official, ["lifetimeTokens", "secondaryRemaining"]);
  assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.cleanup(), true);
  delete window.__codexUsageMonitorSaveSettings;
  delete window.__CODEX_USAGE_MONITOR_PERSISTED_SETTINGS__;
  // Migrate a selected old status in place, then exercise the real one-second
  // updater with a deterministic clock (without waiting a minute in tests).
  window.localStorage.clear();
  window.__CODEX_USAGE_MONITOR_PERSISTED_SETTINGS__ = {
    metrics: { session: ["currentStatus"], official: ["secondaryRemaining"] },
    metricOrder: ["session:currentStatus", "official:secondaryRemaining"], unifiedMetricsVersion: 2,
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
    const speedDetail = (id) => speedRow(id).querySelector(".usage-detail-value");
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
          metric.value = outputTokens ? `${(outputTokens * 1000 / durationMs).toFixed(1)} tok/s` : "--";
        } else metric.value = outputTokens ? "≈31.2 tok/s" : "--";
      }
      return snapshot;
    };
    for (const { id, value, label, short, hint } of speedMetrics) {
      assert.equal(speedRow(id).querySelector(".usage-detail-label").textContent, label);
      assert.equal(speedRow(id).querySelector(".usage-detail-value").textContent, value);
      assert.match(speedRow(id).querySelector(".usage-detail-value").title, hint);
      speedRow(id).querySelector("input").click();
      assert.equal(speedSummary(id).textContent, `${short} ${value}`);
      assert.match(speedSummary(id).title, hint);
      speedRow(id).querySelector("input").click();
      assert.equal(speedSummary(id), null);
    }
    speedRow("firstTokenLatency").querySelector("input").click();
    speedRow("turnOutputSpeed").querySelector("input").click();
    monitor.updateUsage(liveUsage(3000));
    const editor = host.shadowRoot.querySelector('[data-setting-text="autoResumeMessage"]');
    editor.focus();
    clockNow += 1000;
    tick();
    assert.equal(speedDetail("firstTokenLatency").textContent, "…4.0s");
    assert.equal(speedSummary("firstTokenLatency").textContent, "首字 …4.0s");
    assert.match(speedSummary("firstTokenLatency").title, /…4\.0s[\s\S]*等待首条/);
    assert.equal(speedSummary("turnOutputSpeed").textContent, "均速 --", "no fabricated speed before the first usage sample");
    monitor.updateUsage(liveUsage(5000, 150, "=2.2s"));
    clockNow += 1000;
    tick();
    assert.equal(speedSummary("firstTokenLatency").textContent, "首字 2.2s", "first observed latency stops the running wait");
    assert.equal(speedSummary("turnOutputSpeed").textContent, "均速 25.0 tok/s");
    assert.match(speedSummary("turnOutputSpeed").title, /25\.0 tok\/s[\s\S]*按秒更新/);
    assert.equal(speedDetail("turnOutputSpeed").textContent, "25.0 tok/s");
    assert.equal(speedDetail("lastOutputSpeed").textContent, "31.2 tok/s", "latest call rate holds between snapshots");
    assert.equal(host.shadowRoot.activeElement, editor, "updating metrics does not rebuild focused controls");
    clockNow += 86400000;
    tick();
    assert.equal(speedDetail("turnOutputSpeed").textContent, "2.3 tok/s", "elapsed extrapolation is capped at 60 seconds");
    monitor.updateUsage(timedUsage({ durationMs: 3599000, estimated: false, running: false }));
    clockNow += 2000;
    tick();
    assert.equal(speedDetail("turnOutputSpeed").textContent, "26.1 tok/s");
    assert.equal(speedSummary("turnOutputSpeed").textContent, "均速 26.1 tok/s");
    assert.match(speedRow("turnOutputSpeed").title, /上一轮/);
    editor.blur();
    speedRow("firstTokenLatency").querySelector("input").click();
    speedRow("turnOutputSpeed").querySelector("input").click();
    speedRow("lastOutputSpeed").querySelector("input").click();
    host.shadowRoot.querySelector('[data-setting="englishUi"]').click();
    assert.equal(durationDetail().textContent, "59m59s");
    for (const { id, english } of speedMetrics) {
      assert.equal(speedRow(id).querySelector(".usage-detail-label").textContent, english);
      assert.match(speedRow(id).title, /previous turn/i);
    }
    assert.equal(speedSummary("lastOutputSpeed").textContent, "Speed 39.9 tok/s");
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
    assert.equal(speedSummary("turnOutputSpeed").textContent, "24.0tok/s");
    assert.match(speedSummary("turnOutputSpeed").title, /24\.0 tok\/s[\s\S]*every second/);
    assert.match(speedRow("lastOutputSpeed").title, /latest call/);
    monitor.updateUsage({ ...usage, currentThreadId: otherThreadId, sources: { ...usage.sources,
      session: { ...usage.sources.session, status: "loading", metrics: [] },
    } });
    clockNow += 1000;
    tick();
    assert.equal(speedSummary("turnOutputSpeed").textContent, "--");
    assert.equal(speedSummary("firstTokenLatency").textContent, "--");
    assert.equal(durationDetail().textContent, "--", "thread switches cannot inherit prior execution time");
    assert.equal(durationSummary().textContent, "--");
    for (const { id } of speedMetrics) assert.equal(speedRow(id).querySelector(".usage-detail-value").textContent, "--");
    assert.equal(speedSummary("lastOutputSpeed").textContent, "--", "thread switches clear previous speeds");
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
  const historyUsage = { ...usage, usageHistory: {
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
    assert.equal(activity.querySelectorAll(".usage-activity-cell").length, 7 * 24);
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
    for (const enabled of [false, true]) {
      const input = shadow.querySelector('[data-setting="showHourlyActivity"]');
      assert.equal(input.checked, !enabled);
      input.click();
      assert.equal(Boolean(shadow.querySelector(".usage-activity")), enabled);
      assert.equal(monitor.getSettings().showHourlyActivity, enabled);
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
    assert.equal(originalEntry.isConnected, false, 'a changed quota column replaces its entry button');
    originalBack.click();
    assert.equal(shadow.activeElement, shadow.querySelector('[data-history-open]'), 'Back focuses the live entry button after refresh');
    for (const viewport of [1280, 1024, 480, 320]) {
      window.innerWidth = viewport;
      monitor.ensure();
      const width = Number.parseFloat(host.style.getPropertyValue('--usage-popover-width'));
      const left = Number.parseFloat(host.style.getPropertyValue('--usage-left')) + Number.parseFloat(host.style.getPropertyValue('--usage-popover-shift'));
      assert.equal(width, Math.min(680, viewport - 24));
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
    first.host.shadowRoot.querySelector('input[data-setting="minimalMode"]').click();
    const shared = first.saves.at(-1);
    const sourceInput = first.host.shadowRoot.querySelector('input[data-setting="minimalMode"]');
    const counts = instances.map(({ saves }) => saves.length);
    for (const item of instances) assert.equal(item.monitor.applySettings(shared), true);
    assert.equal(first.host.shadowRoot.querySelector('input[data-setting="minimalMode"]'), sourceInput,
      "the sender's unchanged settings echo preserves its input nodes");
    for (const [index, item] of instances.entries()) {
      assert.equal(item.monitor.getSettings().minimalMode, true);
      assert.equal(item.host.dataset.minimal, "true");
      assert.equal(item.target.document.getElementById("codex-usage-monitor"), item.host);
      assert.equal(item.saves.length, counts[index], "settings broadcasts do not echo through the save binding");
    }
    assert.equal(first.monitor.usage.currentThreadId, currentThreadId);
    assert.equal(second.monitor.usage.currentThreadId, otherThreadId);

    const threadSettings = { ...shared, autoResumeThreads: {
      [currentThreadId]: { enabled: true, message: "first task" },
      [otherThreadId]: { enabled: false, message: "second task" },
    } };
    for (const item of instances) item.monitor.applySettings(threadSettings);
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
