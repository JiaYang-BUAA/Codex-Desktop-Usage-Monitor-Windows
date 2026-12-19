import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JSDOM, VirtualConsole } from "jsdom";

const payload = (await Promise.all([
  "usage-constants.js", "usage-i18n.js", "usage-placement.js", "usage-history.js",
  "usage-dashboard.js", "usage-context.js", "usage-inject.js",
].map(name => fs.readFile(new URL("../assets/" + name, import.meta.url), "utf8")))).join("\n");
const thread = "12345678-abcd-1234-abcd-123456789abc";
const other = "12345678-abcd-1234-abcd-123456789def";
const errors = [];
const virtualConsole = new VirtualConsole();
virtualConsole.on("jsdomError", error => errors.push(error.message));
const { window } = new JSDOM(`<!doctype html>
  <nav><div>
    <button data-sidebar-destination="builtin:automations">自动化</button>
    <button>其他页面</button>
  </div></nav>
  <main role="main">
    <header data-app-shell-titlebar>
      <div data-app-shell-main-titlebar><div><button class="conversation-header-control">Example</button></div></div>
    </header>
    <div data-app-shell-active-page="false"><div data-thread-id="${other}"></div></div>
    <div data-app-shell-active-page="true">
      <div data-above-composer-conversation-id="${thread}"></div>
      <div class="composer-surface-chrome" data-composer-placement="thread" style="position:relative">
        <div contenteditable="true"></div>
        <button aria-label="添加文件等内容"></button>
        <button>替我审批</button>
        <button>5.6 Sol 极高</button>
        <button aria-label="听写"></button>
        <button aria-label="发送"></button>
      </div>
    </div>
  </main>`, { url: "https://codex.local/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole });
const { document } = window;
const byId = id => document.getElementById(id);
document.elementsFromPoint = () => [
  byId("codex-context-page"), byId("codex-usage-dashboard-page"), document.querySelector("[contenteditable]"),
].filter(Boolean);
const escape = () => document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
window.innerWidth = 1450;
window.innerHeight = 900;
const rect = (x, y, width, height) => ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height });
window.Element.prototype.getBoundingClientRect = function () {
  if (this.matches("nav")) return rect(0, 36, 290, 864);
  if (this.matches("nav button")) return rect(8, 152, 264, 30);
  if (this.matches("main")) return rect(290, 36, 1160, 864);
  if (this.matches("[data-app-shell-main-titlebar]")) return rect(290, 36, 860, 46);
  if (this.matches("button.conversation-header-control")) return rect(300, 42, 160, 32);
  if (this.matches('[data-app-shell-active-page="true"]')) return rect(290, 82, 860, 818);
  if (this.matches(".composer-surface-chrome")) return rect(360, 730, 700, 100);
  if (this.matches('[contenteditable="true"]')) return rect(372, 742, 676, 44);
  if (this.id === "codex-usage-monitor") return rect(494, 794, 380, 28);
  if (this.matches(".composer-surface-chrome button")) {
    const name = this.getAttribute("aria-label") || this.textContent;
    if (/添加/.test(name)) return rect(368, 794, 28, 28);
    if (/审批/.test(name)) return rect(401, 794, 85, 28);
    if (/5\.6/.test(name)) return rect(882, 794, 105, 28);
    if (/听写/.test(name)) return rect(988, 794, 28, 28);
    if (/发送/.test(name)) return rect(1024, 794, 28, 28);
  }
  return rect(0, 0, 0, 0);
};

try {
  window.__CODEX_USAGE_MONITOR__ = { currentThreadId: thread };
  assert.equal(window.eval(payload).installed, true);
  const state = window.__CODEX_USAGE_MONITOR_STATE__;
  const monitor = byId("codex-usage-monitor");
  const nav = byId("codex-usage-dashboard-nav");
  const chat = byId("codex-chat-tab");
  const context = byId("codex-context-tab");
  const originalHealth = state.health;
  state.health = { ok: false, reason: "insufficient-composer-width" };
  window.__CODEX_USAGE_CONTEXT_PANEL__.sync();
  assert.ok(context.isConnected, "a narrow composer still has an active conversation");
  state.health = originalHealth;
  function expectView(view) {
    assert.equal(state.analyticsView(), view);
    assert.equal(monitor.dataset.analyticsOpen, String(view !== null));
    assert.equal(monitor.isConnected, true);
    assert.equal(Boolean(byId("codex-context-page")), view === "sessionContext");
    assert.equal(Boolean(byId("codex-usage-dashboard-page")), view === "dashboardStats");
    assert.equal(nav.getAttribute("aria-pressed"), String(view === "dashboardStats"));
    assert.equal(context.getAttribute("aria-selected"), String(view === "sessionContext"));
    assert.equal(chat.getAttribute("aria-selected"), String(view !== "sessionContext"));
  }
  assert.equal(monitor.dataset.anchor, "approval");
  assert.equal(nav.previousElementSibling.dataset.sidebarDestination, "builtin:automations");
  expectView(null);
  monitor.shadowRoot.querySelector(".usage-summary").click();
  monitor.shadowRoot.querySelector("[data-toggle-settings]").click();
  assert.equal(monitor.dataset.settingsOpen, "true");
  assert.equal(monitor.shadowRoot.querySelector(".usage-popover").hidden, false);

  context.click();
  expectView("sessionContext");
  assert.equal(monitor.dataset.open, "false");
  const page = byId("codex-context-page");
  assert.equal(page.style.left, "290px");
  assert.equal(page.style.top, "82px");
  assert.equal(page.style.width, "860px");
  assert.equal(page.dataset.dark, "false");
  context.click();
  assert.equal(page, byId("codex-context-page"));
  state.analytics.sessionContext = { threadId: other, status: "ready", lastModel: "incorrect-model" };
  window.__CODEX_USAGE_CONTEXT_PANEL__.sync();
  assert.doesNotMatch(page.shadowRoot.textContent, /incorrect-model/);
  state.analytics.sessionContext = { threadId: thread, status: "ready", lastModel: "example-model", totals: { input: 92, cached: 80, output: 8, total: 100 } };
  window.__CODEX_USAGE_CONTEXT_PANEL__.sync();
  assert.match(page.shadowRoot.textContent, /example-model/);
  chat.click();
  expectView(null);
  context.click();
  escape();
  expectView(null);

  context.click();
  nav.click();
  expectView("dashboardStats");
  assert.ok(!state.analytics.sessionContext);
  const dashboard = byId("codex-usage-dashboard-page");
  assert.equal(dashboard.style.left, "290px");
  assert.equal(dashboard.dataset.dark, "false");
  assert.match(dashboard.shadowRoot.textContent, /加载/);
  state.analytics.dashboardStats = { error: true, sessions: [] };
  window.__CODEX_USAGE_DASHBOARD__.sync();
  assert.match(dashboard.shadowRoot.textContent, /未能读取/);
  state.analytics.dashboardStats = { sessions: [] };
  window.__CODEX_USAGE_DASHBOARD__.sync();
  assert.match(dashboard.shadowRoot.textContent, /会话明细/);
  assert.doesNotMatch(dashboard.shadowRoot.textContent, /返回聊天|监视器设置/);
  context.click();
  expectView("sessionContext");
  assert.ok(!state.analytics.dashboardStats);
  nav.click();
  nav.click();
  expectView(null);
  nav.click();
  escape();
  expectView(null);

  context.click();
  document.querySelector("[data-above-composer-conversation-id]").dataset.aboveComposerConversationId = other;
  state.updateUsage({ currentThreadId: other });
  expectView(null);
  nav.click();
  state.analytics.dashboardStats = { sessions: [] };
  assert.equal(window.eval(payload).installed, true);
  assert.ok(!state.analytics.dashboardStats);
  assert.equal(monitor.isConnected, false);
  for (const id of ["codex-conversation-tabs", "codex-usage-dashboard-nav", "codex-usage-monitor"]) {
    assert.equal(document.querySelectorAll("#" + id).length, 1);
  }
  const fresh = window.__CODEX_USAGE_MONITOR_STATE__;
  assert.equal(fresh.analyticsView(), null);
  byId("codex-context-tab").click();
  assert.equal(fresh.analyticsView(), "sessionContext");
  fresh.cleanup();
  for (const id of ["codex-conversation-tabs", "codex-context-page", "codex-usage-dashboard-nav", "codex-usage-dashboard-page", "codex-usage-monitor"]) {
    assert.equal(byId(id), null);
  }
  assert.equal(window.__CODEX_USAGE_DASHBOARD__, undefined);
  assert.equal(window.__CODEX_USAGE_CONTEXT_PANEL__, undefined);
  assert.deepEqual(errors, []);
  console.log("PASS: monitor settings, dashboard and context navigation, thread isolation, reinjection and cleanup");
} finally {
  window.close();
}
