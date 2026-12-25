import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { JSDOM, VirtualConsole } from "jsdom";

const payload = (await Promise.all([
  "usage-constants.js", "usage-i18n.js", "usage-placement.js", "usage-history.js",
  "usage-dashboard.js", "usage-pricing.cjs", "usage-ledger.js", "usage-inject.js",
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
  byId("codex-usage-dashboard-page"), document.querySelector("[contenteditable]"),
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
  let pricing = null;
  const configured = {
    rules: [{ model: "*", name: "测试渠道", input: "4", cached: "1", output: "6", reasoning: "7", active: true }],
    fields: ["number", "turn", "turnCost", "total", "cost"],
    enabled: true,
  };
  window.__CODEX_USAGE_MONITOR_MODULES__.pricingStore = {
    read: () => pricing,
    error: () => "",
    async save(settings) { pricing = settings; },
  };
  const state = window.__CODEX_USAGE_MONITOR_STATE__;
  const monitor = byId("codex-usage-monitor");
  const rows = [{ model: "test", input: 1000000, cached: 0, output: 0, reasoning: 0, requests: 1 }];
  const turnLedger = { number: 7, current: rows, total: rows, history: [{ number: 7, rows }] };
  const sampleSpeed = value => state.updateUsage({ currentThreadId: thread, sources: { session: {
    id: "session", status: "ready", turnLedger: { ...turnLedger, averageSpeed: parseFloat(value) }, metrics: [
      { id: "turnOutputSpeed", value: "30.0 tok/s", running: true, subagentActive: true,
        speedBreakdown: { combinedRate: 66.5, subagentRate: 24, combinedActive: true } },
      { id: "lastOutputSpeed", value: "37.2 tok/s" },
    ],
  } } });
  sampleSpeed("42.5 tok/s");
  const shadow = monitor.shadowRoot;
  shadow.querySelector(".usage-summary").click();
  const clickLabel = text => [...shadow.querySelectorAll(".tm button")].find(b => b.textContent === text).click();
  const barText = () => shadow.querySelector(".usage-summary").textContent;
  assert.equal(shadow.querySelectorAll(".tm nav button").length, 4);
  assert.equal(monitor.dataset.ledgerOpen, "false");
  assert.equal(monitor.dataset.ledgerBar, "false");
  assert.doesNotMatch(barText(), /第 7 轮|¥/);
  clickLabel("用量与费用");
  assert.match(shadow.querySelector(".tm-main").textContent, /1,000,000 Token/);
  assert.doesNotMatch(shadow.querySelector(".tm-main").textContent, /¥|费用/);
  clickLabel("计费设置");
  const optIn = shadow.querySelector(".tm-main input[type=checkbox]");
  assert.equal(optIn.checked, false);
  optIn.click();
  clickLabel("保存并重算");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pricing.enabled, true);
  assert.match(barText(), /第 7 轮/);
  assert.doesNotMatch(barText(), /¥/);
  pricing = configured;
  sampleSpeed("42.5 tok/s");
  assert.doesNotMatch(barText(), /tok\/s/);
  clickLabel("计费设置");
  clickLabel("Token 输出速度");
  clickLabel("保存并重算");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pricing.fields.at(-1), "speed");
  assert.match(barText(), /42\.5 tok\/s/);
  assert.doesNotMatch(barText(), /66\.5|37\.2/);
  sampleSpeed("51.0 tok/s");
  assert.match(barText(), /51\.0 tok\/s/);
  assert.match(barText(), /第 7 轮.*¥4\.0000/);
  state.updateUsage({ currentThreadId: other });
  assert.doesNotMatch(monitor.shadowRoot.querySelector(".usage-summary").textContent, /第 7 轮/);
  assert.doesNotMatch(barText(), /51\.0 tok\/s/);
  shadow.querySelector(".usage-summary").click();
  state.updateUsage({ currentThreadId: thread });
  const nav = () => byId("codex-usage-dashboard-nav");
  const toggle = () => monitor.shadowRoot.querySelector('[data-setting="showUsageDashboard"]');
  const view = () => byId("codex-usage-dashboard-page");
  function expectOpen(open) {
    assert.equal(state.analyticsView(),open?"dashboardStats":null);
    assert.equal(monitor.dataset.analyticsOpen,String(open));
    assert.equal(monitor.isConnected,true);
    assert.equal(Boolean(view()),open);
    assert.equal(nav().getAttribute("aria-pressed"),String(open));
    assert.equal(byId("codex-conversation-tabs"),null);
    assert.equal(byId("codex-context-page"),null);
    assert.equal(window.__CODEX_USAGE_CONTEXT_PANEL__,undefined);
  }
  assert.equal(monitor.dataset.anchor,"approval");
  assert.equal(nav().previousElementSibling.dataset.sidebarDestination,"builtin:automations");
  expectOpen(false);
  monitor.shadowRoot.querySelector(".usage-summary").click();
  monitor.shadowRoot.querySelector("[data-toggle-settings]").click();
  assert.equal(toggle().checked,true);
  toggle().click();
  assert.equal(nav(),null);
  assert.equal(window.__CODEX_USAGE_DASHBOARD__,undefined);
  assert.equal(state.getSettings().showUsageDashboard,false);
  assert.equal(state.getSettings().showHourlyActivity,true);
  toggle().click();
  assert.equal(toggle().checked,true);
  nav().click();
  expectOpen(true);
  assert.equal(monitor.dataset.open,"false");
  const dashboard=view(), root=dashboard.shadowRoot;
  assert.equal(dashboard.style.left,"290px");
  assert.ok(dashboard.dataset.openedAt);
  assert.match(root.textContent,/加载/);
  const select=value=>root.querySelector('[data-range="'+value+'"]').click();
  const supply=snapshot=>{
    state.analytics.dashboardStats=snapshot;
    window.__CODEX_USAGE_DASHBOARD__.sync();
  };
  assert.deepEqual([...root.querySelectorAll("[data-range]")].map(b=>b.dataset.range),["1","7","14","30","90","180","365","all"]);
  assert.equal(root.querySelector('[aria-pressed="true"]').dataset.range,"30");
  supply({error:true,sessions:[]});
  assert.match(root.textContent,/未能读取/);
  const date=offset=>{
    const d=new Date();
    d.setDate(d.getDate()-offset);
    return [d.getFullYear(),d.getMonth()+1,d.getDate()].map(n=>String(n).padStart(2,"0")).join("-");
  };
  const row=(offset,n)=>({date:date(offset),tokens:n,input:n-100,cached:5000,output:100,partsKnown:true,
    hours:[n,...Array(23).fill(0)],turns:1,tools:{exec:2},models:{model:n}});
  const recent={sessions:[{id:thread,project:"demo",days:[row(0,15000),row(13,110000)]}]};
  supply(recent);
  const total=()=>root.querySelector(".cards strong").textContent;
  assert.equal(total(),"13万");
  assert.equal(root.querySelector("tbody td:nth-child(3)").textContent,"13万");
  assert.equal(root.querySelector("tbody td:nth-child(3)").title,"125,000 Token");
  assert.equal(root.querySelector(".rankitem span").textContent,"13万");
  assert.equal(root.querySelector(".hole b").textContent,"13万");
  assert.equal(root.querySelector(".year-map button[data-spot]"),null,
    "the short snapshot cannot stand in for a full year of logs");
  {
    const flows=()=>[...root.querySelectorAll(".flow svg path[data-flow]")].map(p=>p.getAttribute("aria-label"));
    const dayCell=offset=>root.querySelector('.calendar [data-day="'+date(offset)+'"]');
    const sessions=()=>[...root.querySelectorAll("tbody tr")].map(tr=>[...tr.cells].map(td=>td.textContent));
    const project=name=>[...root.querySelectorAll(".flow button[data-project]")].find(b=>b.textContent.includes(name));
    assert.equal(flows().length,1,"combine repeated project/model pairs across days");
    for(const part of ["demo","model","13万","%"])assert.ok(flows()[0].includes(part),part);
    assert.equal(root.querySelectorAll(".calendar [data-day]").length,30);
    assert.equal(dayCell(1).disabled,true,"unrecorded days cannot be selected");
    assert.equal(dayCell(29).disabled,true);

    const lab={id:other,project:"lab",days:[{...row(5,80000),models:{Astra:60000,Sol:20000}}]};
    const title='<i data-untrusted>Monitor & "明细"</i>'+"长标题".repeat(20);
    const named={id:thread,project:"demo",title,days:[{...row(0,15000),agentTokens:5200},{...row(13,110000),agentTokens:9000}]};
    supply({sessions:[named,lab]});
    const search=term=>{
      const field=root.querySelector("input.search");
      field.value=term;
      field.dispatchEvent(new window.Event("input",{bubbles:true}));
    };
    search("monitor &");
    assert.deepEqual(sessions().map(r=>r[0]),["demo"]);
    assert.equal(root.querySelector(".session-title").textContent,title);
    assert.equal(root.querySelector(".session-title").title,title);
    assert.equal(root.querySelector(".session-title + .muted").textContent,thread.slice(-12));
    assert.equal(root.querySelector("tbody td:nth-child(2)").title,thread);
    assert.equal(root.querySelector("[data-untrusted]"),null);
    assert.equal(root.querySelector("tbody td:nth-child(3)").title,"综合 125,000 Token\n主 Agent 110,800 Token\n子 Agent 14,200 Token");
    dayCell(0).click();
    assert.equal(root.querySelector(".session-title").textContent,title);
    assert.equal(root.querySelector("tbody td:nth-child(3)").title,"综合 15,000 Token\n主 Agent 9,800 Token\n子 Agent 5,200 Token");
    root.querySelector(".sub [data-clear-scope]").click();
    search(other);
    assert.deepEqual(sessions().map(r=>r[1]),[other.slice(-12)],"unnamed sessions remain searchable by full ID");
    search("DEMO");
    assert.deepEqual(sessions().map(r=>r[0]),["demo"]);
    search("");
    supply({sessions:[...recent.sessions,lab]});
    assert.ok(flows().some(label=>label.includes("lab")&&label.includes("Astra")&&label.includes("6万")));
    assert.ok(flows().some(label=>label.includes("lab")&&label.includes("Sol")&&label.includes("2万")));
    project("lab").click();
    assert.deepEqual(sessions().map(r=>r[0]),["lab"]);
    dayCell(0).click();
    assert.deepEqual(sessions(),[["demo",thread.slice(-12),"2万","1","2",date(0)]],
      "a date replaces the project scope and counts only that day's tokens, turns and tools");
    const updated={...recent.sessions[0],days:[{...row(0,50000),turns:3,tools:{read:4,write:3}},row(13,110000)]};
    supply({sessions:[updated,lab]});
    assert.deepEqual(sessions(),[["demo",thread.slice(-12),"5万","3","7",date(0)]],
      "a new snapshot refreshes the selected day without clearing it");
    assert.equal(total(),"24万","drilling down does not change the selected period's total");
    project("lab").click();
    assert.deepEqual(sessions().map(r=>r[0]),["lab"],"a project replaces the date scope");
    root.querySelector(".sub [data-clear-scope]").click();
    assert.deepEqual(sessions().map(r=>r[2]),["16万","8万"]);
    dayCell(5).click();
    select(14);
    assert.deepEqual(sessions().map(r=>r[0]),["demo","lab"],"changing the range clears the drill-down");
    select(30);

    const name='<b data-untrusted>测试 & "项目"</b>'+"长名称".repeat(30);
    const model="<i data-untrusted>模型</i>";
    const top={id:thread,project:name,days:[{...row(0,123000000),models:{[model]:123000000}}]};
    const rest=Array.from({length:10},(_,i)=>({id:"small-"+i,project:"small-"+i,days:[row(0,10000)]}));
    supply({sessions:[top,...rest]});
    assert.equal(root.querySelector("[data-untrusted]"),null);
    assert.ok(flows().some(label=>label.includes(name)&&label.includes(model)&&label.includes("1.23亿")));
    assert.ok(flows().some(label=>label.includes("其他")),"small projects are grouped into a joint flow");
    assert.equal(flows().reduce((sum,label)=>sum+Number(label.match(/(\d+)万/)?.[1]??0),0),10,
      "grouping preserves all ten small projects' tokens");
    supply(recent);
  }
  select(1);
  assert.equal(total(),"2万");
  assert.match(root.querySelector(".barcol").title,/2万 Token/);
  assert.match(root.querySelector(".hour-map button.cell[data-spot]").getAttribute("aria-label"),/2万 Token/);
  select(7);
  assert.equal(total(),"2万");
  select(14);
  assert.equal(total(),"13万");
  select("all");
  assert.equal(state.analyticsAllTime(),true);
  assert.match(root.querySelector(".report").textContent,/完整历史/);
  assert.equal(root.querySelector(".sub").hidden,true);
  select(30);
  assert.equal(state.analyticsAllTime(),false);
  assert.equal(total(),"13万");
  select(90);
  assert.equal(state.analyticsAllTime(),true);
  supply({allTime:true,sessions:[...recent.sessions,{id:other,project:"archive",days:[
    row(89,1000000),row(90,1000000),row(179,1000000),row(180,1000000),
    row(364,1000000),row(365,1000000),row(800,123000000),
  ]}]});
  assert.equal(total(),"113万");
  {
    const year=()=>[...root.querySelectorAll(".year-map button[data-spot]")];
    const hours=()=>[...root.querySelectorAll(".hour-map button.cell[data-spot]")];
    const label=cell=>cell.getAttribute("aria-label");
    const details=()=>[...root.querySelectorAll(".map-detail")].map(d=>d.textContent);
    const move=(key,expected)=>{
      root.activeElement.dispatchEvent(new window.KeyboardEvent("keydown",{key,bubbles:true,cancelable:true}));
      assert.equal(root.activeElement,expected,key);
      assert.ok(details().some(text=>text.includes(label(expected))),"show the newly focused cell's details");
    };
    const days=year();
    assert.equal(days.length,365);
    assert.deepEqual(days.map(cell=>cell.dataset.date),Array.from({length:365},(_,i)=>date(364-i)));
    assert.ok(days.every(cell=>label(cell)?.trim()));
    assert.match(label(days[0]),/100万/);
    assert.match(label(days.at(-1)),/2万/);
    const keys=root.querySelectorAll(".map-key");
    assert.equal(keys.length,2);
    for(const key of keys){
      assert.equal(key.querySelectorAll("i[data-tone]").length,5);
      assert.match(key.textContent,/无.*记录/);
    }
    days[0].dispatchEvent(new window.MouseEvent("pointerover",{bubbles:true}));
    assert.ok(details().some(text=>text.includes(label(days[0]))));
    days.at(-1).click();
    assert.ok(details().some(text=>text.includes(label(days.at(-1)))));
    days[15].focus();
    move("ArrowLeft",days[8]);
    move("ArrowUp",days[7]);
    move("ArrowRight",days[14]);
    move("ArrowDown",days[15]);
    const cells=hours();
    assert.equal(cells.length,7*24);
    cells[25].focus();
    move("ArrowLeft",cells[24]);
    move("ArrowUp",cells[0]);
    move("ArrowRight",cells[1]);
    move("ArrowDown",cells[25]);
    select(1);
    assert.equal(hours().length,24);
    assert.deepEqual(year().map(label),days.map(label),"the year remains independent of the selected period");
  }
  select(180);
  assert.equal(total(),"313万");
  select(365);
  assert.equal(total(),"513万");
  select("all");
  assert.equal(total(),"1.29亿");
  assert.ok(root.querySelector(".header .muted").textContent.startsWith(date(800)));
  {
    const seen=new Set();
    const earlier=()=>root.querySelector('[data-weeks="1"]');
    const later=()=>root.querySelector('[data-weeks="-1"]');
    assert.ok(later().disabled);
    for(let i=0;i<10;i++){
      for(const cell of root.querySelectorAll(".calendar [data-day]")){
        assert.ok(!seen.has(cell.dataset.day));
        seen.add(cell.dataset.day);
      }
      if(earlier().disabled)break;
      earlier().click();
    }
    assert.equal(seen.size,801,"all calendar dates are reachable exactly once");
    root.querySelector('[data-day="'+date(800)+'"]').click();
    assert.equal(root.querySelector("tbody td:nth-child(3)").textContent,"1.23亿");
    later().click();
    assert.ok(root.querySelector(".sub .scope").hidden);
    assert.equal(root.querySelector("tbody td:nth-child(3)").textContent,"1.29亿");
  }
  assert.equal(root.querySelectorAll(".hour-map .cell").length,7*24);
  assert.ok([...root.querySelectorAll(".hour-map .cell")].some(c=>c.getAttribute("aria-label").includes("亿 Token")));
  assert.ok([...root.querySelectorAll(".barcol")].some(c=>c.title.includes("1.23亿 Token")));
  assert.equal(root.querySelector("tbody td:nth-child(3)").textContent,"1.29亿");
  assert.doesNotMatch(root.textContent,/返回聊天|监视器设置/);
  state.usage={sources:{official:{metrics:[{id:"lifetimeTokens",value:"123,456,789"}]},
    session:{metrics:[{id:"currentTaskTokens",value:"18765432"},{id:"lastTurnTokens",exactTokens:23456,incomplete:true}]}}};
  window.__CODEX_USAGE_DASHBOARD__.sync();
  assert.equal(root.querySelector(".cards > :last-child strong").textContent,"1.23亿");
  assert.deepEqual([...root.querySelectorAll(".current strong")].slice(0,2).map(n=>n.textContent),["1877万","2万+"]);
  const speedCard=()=>root.querySelector(".current > :last-child");
  assert.match(speedCard().textContent,/综合输出速度/);
  const displaySpeed=()=>speedCard().querySelector("strong").textContent;
  assert.equal(displaySpeed(),"--");
  const turn={id:"turnOutputSpeed",value:"30.0 tok/s",running:true,durationMs:15000,outputTokens:150,
    sampledAt:new Date(window.Date.now()-25000).toISOString()};
  state.usage.sources.session.metrics.push({id:"lastOutputSpeed",value:"24.0 tok/s"},turn);
  window.__CODEX_USAGE_DASHBOARD__.sync();
  assert.equal(displaySpeed(),"30.0 tok/s","a solo turn keeps its measured generation rate during waits");
  turn.subagentActive=true;
  turn.speedBreakdown={combinedRate:45,subagentRate:15,combinedActive:true};
  window.__CODEX_USAGE_DASHBOARD__.sync();
  assert.equal(displaySpeed(),"45.0 tok/s","the dashboard uses the active main and subagent sum");
  turn.sampledAt=new Date(window.Date.now()-90000).toISOString();
  Object.assign(turn,{waitingForTool:true,subagentActive:false});
  turn.speedBreakdown.combinedActive=false;
  window.__CODEX_USAGE_DASHBOARD__.sync();
  assert.equal(displaySpeed(),"45.0 tok/s","the dashboard holds the same rate during extended tool waits");
  turn.speedBreakdown.combinedRate=null;
  window.__CODEX_USAGE_DASHBOARD__.sync();
  assert.equal(displaySpeed(),"--","missing combined speed must not show the main rate");
  Object.assign(turn,{running:true,previousCombinedSpeed:45});
  window.__CODEX_USAGE_DASHBOARD__.sync();
  assert.equal(displaySpeed(),"45.0 tok/s");
  assert.match(speedCard().querySelector("strong").title,/等待.*上一轮/);
  const speedDimmed=()=>speedCard().querySelector("strong").hasAttribute("data-idle-speed");
  assert.ok(speedDimmed());
  assert.match(root.querySelector("style").textContent,/strong\[data-idle-speed\]\s*\{color:color-mix\(in srgb,currentColor 40%,transparent\)/);
  Object.assign(turn,{waitingForTool:false,subagentActive:true});
  Object.assign(turn.speedBreakdown,{combinedRate:45,combinedActive:true});
  window.__CODEX_USAGE_DASHBOARD__.sync();
  assert.equal(displaySpeed(),"45.0 tok/s");
  assert.equal(speedCard().querySelector("strong").title,"");
  assert.equal(speedDimmed(),false);
  for(const [running,waitingForTool,subagentActive,combinedRate,combinedActive,dimmed] of [
    [true,true,false,45,false,true],[true,true,true,15,true,false],
    [true,false,false,30,true,false],[false,false,false,30,false,true],
  ]){
    Object.assign(turn,{running,waitingForTool,subagentActive});
    Object.assign(turn.speedBreakdown,{combinedRate,combinedActive});
    window.__CODEX_USAGE_DASHBOARD__.sync();
    assert.equal(displaySpeed(),combinedRate.toFixed(1)+" tok/s");
    assert.equal(speedDimmed(),dimmed);
    assert.equal(speedCard().querySelector("strong").title,"");
  }
  Object.assign(turn,{running:true,value:"--",waitingForTool:false,previousSpeed:30});
  Object.assign(turn.speedBreakdown,{combinedRate:15,combinedActive:false});
  window.__CODEX_USAGE_DASHBOARD__.sync();
  assert.equal(displaySpeed(),"15.0 tok/s");
  assert.ok(speedDimmed(),"a main agent without a sample cannot reactivate a held child-only reading");
  nav().click();
  expectOpen(false);
  assert.ok(!state.analytics.dashboardStats);
  nav().click();
  escape();
  expectOpen(false);
  nav().click();
  state.applySettings({...state.getSettings(),showUsageDashboard:false});
  assert.equal(nav(),null);
  assert.equal(view(),null);
  assert.equal(monitor.dataset.analyticsOpen,"false");
  assert.equal(state.analyticsView(),null);
  assert.equal(window.eval(payload).installed,true);
  assert.equal(nav(),null,"setting survives reinjection");
  const fresh=window.__CODEX_USAGE_MONITOR_STATE__;
  fresh.applySettings({...fresh.getSettings(),showUsageDashboard:true});
  nav().click();
  assert.ok(view());
  assert.equal(document.querySelectorAll("#codex-usage-dashboard-nav").length,1);
  fresh.cleanup();
  for(const id of ["codex-conversation-tabs","codex-context-page","codex-usage-dashboard-nav","codex-usage-dashboard-page","codex-usage-monitor"]){
    assert.equal(byId(id),null);
  }
  assert.equal(window.__CODEX_USAGE_DASHBOARD__,undefined);
  assert.deepEqual(errors,[]);
  console.log("PASS: sidebar ranges, all-time coverage, token units, visibility settings, reinjection and cleanup");
} finally {
  window.close();
}
