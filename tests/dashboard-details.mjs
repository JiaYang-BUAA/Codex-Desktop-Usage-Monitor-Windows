const {default:assert} = await import("node:assert/strict");
const {readFile} = await import("node:fs/promises");
const {JSDOM} = await import("jsdom");
const {registerTurnBinding} = await import("../scripts/injector.mjs");

const {window} = new JSDOM('<nav><button data-sidebar-destination="builtin:skills">插件</button></nav><main></main>',
  {runScripts:"outside-only",pretendToBeVisual:true});
const {document} = window;
const monitor = { analytics:{}, usage:{}, ensure(){} };
window.__CODEX_USAGE_MONITOR_STATE__ = monitor;
const model = "gpt-6.3-astra";
const billing = [{model,input:100000,cached:80000,output:20000,reasoning:12000,requests:3,long:false}];
const date = new Date();
const today = [date.getFullYear(),date.getMonth()+1,date.getDate()].map(n=>String(n).padStart(2,"0")).join("-");
const day = {date:today,tokens:120000,agentTokens:13000,turns:2,mainTurns:1,tools:{read:1},
  models:{[model]:120000},partsKnown:true,input:100000,cached:80000,output:20000,hours:Array(24).fill(0),billing};
const sessions = ["alpha","beta"].map((id,index)=>({id,title:"会话"+index,project:"demo",days:[{...day,billing:index?
  [{...billing[0],model:'<img src="bad">'}]:billing}]}));
monitor.analytics.dashboardStats={at:Date.now(),sessions,allTime:true};
document.querySelector("nav").getBoundingClientRect=()=>({top:0,left:0,right:160,width:160,height:920});
document.querySelector("main").getBoundingClientRect=()=>({top:0,left:160,right:1260,width:1100,height:920});
const requests = [];
window.__codexUsageMonitorReadTurns = message=>requests.push(JSON.parse(message));
const testPage = {offset:0,total:22,rows:[{at:Date.now(),number:22,agentTokens:13000,tokens:120000,billing,averageSpeed:40.26}],
  unassigned:{tokens:19,agentTokens:19,billing:[{model:"other",input:15,cached:1,output:4,reasoning:null,requests:1}]}};
try {
  for (const name of ["usage-history.js","usage-pricing.cjs","usage-details.js","usage-dashboard.js"]) {
    window.eval(await readFile(new URL("../assets/"+name,import.meta.url),"utf8"));
  }
  window.__CODEX_USAGE_MONITOR_MODULES__.dashboard.mount();
  const dashboard=window.__CODEX_USAGE_DASHBOARD__;
  dashboard.show();
  const root=document.getElementById("codex-usage-dashboard-page").shadowRoot;
  const q=selector=>root.querySelector(selector);
  const row=id=>q(`[data-session="${id}"]`);
  assert.equal(requests.length,0);
  assert.equal(q(".turns"),null);
  assert.equal(q(".cost-overview").hidden,true);
  assert.equal(q("[data-cost-column]").hidden,true);
  assert.equal(row("alpha").cells.length,6);
  assert.equal(row("alpha").cells[3].textContent,"1");
  row("alpha").cells[1].click();
  assert.equal(requests[0].sessionId,"alpha");
  assert.equal(requests[0].to,today);
  assert.equal(row("alpha").querySelector(".expand").getAttribute("aria-expanded"),"true");
  row("beta").querySelector("button").click();
  assert.equal(dashboard.acceptTurns(requests[0].ticket,testPage),false);
  assert.equal(dashboard.acceptTurns(requests[1].ticket,{error:true}),true);
  q('[data-turn="retry"]').click();
  dashboard.acceptTurns(requests.at(-1).ticket,testPage);
  assert.match(q(".turns").textContent,/第 22 轮/);
  assert.match(q(".turns").textContent,/未归属/);
  assert.match(q(".turn-more").textContent,/40\.3 tok\/s/);
  assert.match(q(".turn-more").textContent,/普通输入 20,000 · 缓存 80,000 · 普通输出 8,000 · 推理 12,000/);
  assert.doesNotMatch(q(".turns").textContent,/¥/);
  q('[data-turn="next"]').click();
  assert.equal(requests.at(-1).offset,20);
  dashboard.acceptTurns(requests.at(-1).ticket,{...testPage,offset:20});
  assert.equal(q('[data-turn="next"]').disabled,true);
  q(".turn").open=true;
  q("[data-cost]").click();
  assert.equal(q(".turn").open,true,"a cost toggle preserves the open turn");
  assert.equal(q(".cost-overview").hidden,false);
  assert.match(q(".cost-summary").textContent,/仅已匹配部分/);
  assert.match(q(".cost-summary").textContent,/120,000 \/ 240,000/);
  assert.equal(q(".rates img"),null);
  assert.equal(row("alpha").cells[3].textContent,"¥6.65");
  assert.equal(row("beta").cells[3].textContent,"—");
  assert.match(q(".turns").textContent,/¥6\.65/);
  assert.equal(requests.length,4,"prices use the cached rows");
  q('[data-turn="close"]').click();
  assert.equal(q(".turns"),null);
  q("input.search").value="alpha";
  q("input.search").dispatchEvent(new window.Event("input"));
  assert.match(q(".cost-summary").textContent,/已覆盖全部用量/);
  row("alpha").click();
  const old=requests.at(-1);
  q('[data-range="1"]').click();
  assert.equal(dashboard.acceptTurns(old.ticket,testPage),false);
  row("alpha").click();
  assert.equal(requests.at(-1).from,today);
  q("[data-cost]").click();
  assert.equal(q(".cost-overview").hidden,true);
  dashboard.close();
  assert.equal(dashboard.acceptTurns(requests.at(-1).ticket,testPage),false);
} finally {
  window.__CODEX_USAGE_DASHBOARD__?.dispose();
  window.close();
}

const events=[], sent=[];
let binding, listener, resolveRead;
const entry={session:{
  on:(_,fn)=>{listener=fn},
  send:async (_,args)=>{binding=args.name},
  evaluate:async value=>{sent.push(value)},
},dashboard:{at:123,sessions,allTime:false}};
await registerTurnBinding(entry,()=>true,async options=>{
  events.push(options);
  if (events.length===1) await new Promise(resolve=>{resolveRead=resolve});
  return testPage;
});
const send=(ticket,options={})=>listener({name:binding,payload:JSON.stringify({ticket,sessionId:"alpha",from:today,to:today,offset:0,...options})});
const initial=send("one",{allTime:true,home:"ignored",limit:50000});
await send("two");
await send("three",{sessionId:"beta"});
resolveRead();
await initial;
assert.equal(events.length,2);
assert.deepEqual(events[0],{sessionId:"alpha",from:today,to:today,offset:0,limit:20,now:123,allTime:false});
assert.equal(sent.length,1);
assert.match(sent[0],/three/);
await send("invalid",{sessionId:"not-in-report"});
await send("negative",{offset:-20});
assert.equal(events.length,2);
console.log("PASS: on-demand session drill-down, paging, CNY equivalent, scope, closing and stale replies.");
