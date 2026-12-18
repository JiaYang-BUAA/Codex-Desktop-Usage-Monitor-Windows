import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JSDOM } from "jsdom";
const payload=(await Promise.all(["usage-constants.js","usage-i18n.js","usage-placement.js","usage-history.js","usage-dashboard.js","usage-context.js","usage-inject.js"].map(name=>fs.readFile(new URL("../assets/"+name,import.meta.url),"utf8")))).join("\n");
const thread="12345678-abcd-1234-abcd-123456789abc";
const dom=new JSDOM('<header data-app-shell-titlebar><div data-app-shell-main-titlebar><div><button class="conversation-header-control">Example</button></div></div></header><nav><div><button data-sidebar-destination="builtin:skills">插件</button></div></nav><main role="main"><div data-above-composer-conversation-id="'+thread+'"></div></main>',{url:"https://codex.local/",runScripts:"outside-only",pretendToBeVisual:true});
const {window}=dom;
const head=window.document.querySelector("[data-app-shell-main-titlebar]");
head.getBoundingClientRect=()=>({left:240,top:36,right:1200,bottom:82,width:960,height:46});
try{
  window.eval(payload);
  const state=window.__CODEX_USAGE_MONITOR_STATE__,host=window.document.getElementById("codex-usage-monitor");
  assert.equal(host.dataset.dashboardOnly,"true");
  assert.equal(host.dataset.anchor,"dashboard-settings");
  const chat=window.document.getElementById("codex-chat-tab"),context=window.document.getElementById("codex-context-tab");
  assert.equal(chat.getAttribute("aria-selected"),"true");
  context.click();assert.equal(context.getAttribute("aria-selected"),"true");
  assert.ok(window.document.getElementById("codex-context-page"));
  context.click();assert.ok(window.document.getElementById("codex-context-page"));
  chat.click();assert.equal(chat.getAttribute("aria-selected"),"true");assert.equal(window.document.getElementById("codex-context-page"),null);
  assert.equal(state.openDashboardSettings(),true);assert.equal(host.dataset.open,"true");
  assert.equal(host.shadowRoot.querySelector(".usage-popover").hidden,false);
  state.closeDashboardSettings();assert.equal(host.dataset.open,"false");
  state.cleanup();assert.equal(window.document.getElementById("codex-conversation-tabs"),null);
  assert.equal(window.document.getElementById("codex-usage-monitor"),null);
  console.log("PASS: dashboard-only monitor, conversation/context tabs, settings access and cleanup");
}finally{window.close();}
