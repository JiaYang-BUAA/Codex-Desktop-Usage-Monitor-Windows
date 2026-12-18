import { readdir, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import { parseLocalTokenUsageEvent, parseLocalTokenContextEvent } from "./usage-client.mjs";

const DAY = 86400000;
const cache = new Map();
let snapshot = null, refreshed = 0, pending = null;
const dateKey = at => {
  const d = new Date(at);
  return [d.getFullYear(), d.getMonth()+1, d.getDate()].map((n,i)=>String(n).padStart(i?2:4,"0")).join("-");
};
async function files(dir) {
  const result = [];
  for (const entry of await readdir(dir,{withFileTypes:true}).catch(()=>[])) {
    const file = path.join(dir,entry.name);
    if(entry.isDirectory()) result.push(...await files(file));
    else if(entry.isFile() && entry.name.endsWith(".jsonl")) result.push(file);
  }
  return result;
}
async function scan(file, cutoff) {
  const rows = new Map(), seen = new Set();
  let id = path.basename(file), project = "未指定项目", model = "未记录模型", previous = null, forkAt = null, forkReady = true;
  const turnIds = new Set(), toolIds = new Set();
  const reader = createInterface({input:createReadStream(file,{encoding:"utf8"}),crlfDelay:Infinity});
  for await (const line of reader) {
    if (!/"(?:session_meta|turn_context|token_count|function_call|custom_tool_call|task_started|turn_started)"/.test(line)) continue;
    let item; try {item=JSON.parse(line);} catch {continue;}
    const p=item.payload ?? {}, at=Date.parse(item.timestamp);
    if(item.type==="session_meta") {
      const context=parseLocalTokenContextEvent(line);
      if(context?.forked){forkAt=context.timestamp;forkReady=false;}
      id=String(p.id??id).slice(0,100);
      if(typeof p.cwd==="string") project=path.basename(p.cwd.replace(/[\\/]+$/,"")) || "未指定项目";
    }
    if(item.type==="turn_context") {
      const turnTime = Number.parseInt(String(p.turn_id||"").replace(/-/g, "").slice(0,12),16);
      if(!forkReady && (Number.isFinite(turnTime)?turnTime:at)>=forkAt)forkReady=true;
      if(typeof p.model==="string") model=p.model.slice(0,80);
      if(typeof p.cwd==="string") project=path.basename(p.cwd.replace(/[\\/]+$/,"")) || project;
    }
    if(!Number.isFinite(at)) continue;
    const event=parseLocalTokenUsageEvent(line);
    let delta=0;
    if(event) {
      if(seen.has(event.identity)) continue;
      seen.add(event.identity);
      delta=event.totalTokens===null || event.totalTokens!==previous ? event.tokens : 0;
      if(event.totalTokens!==null) previous=event.totalTokens;
    }
    if(!forkReady || at<cutoff || at>Date.now()+60000) continue;
    const key=dateKey(at);
    const row=rows.get(key)??{date:key,tokens:0,input:0,cached:0,output:0,partsKnown:true,hours:Array(24).fill(0),turns:0,tools:Object.create(null),models:Object.create(null)};
    if(event && Number.isFinite(delta) && delta>0) {
      row.tokens+=delta;
      row.hours[new Date(at).getHours()]+=delta;
      if([event.inputTokens,event.cachedInputTokens,event.outputTokens].every(Number.isFinite)){
        row.input+=event.inputTokens;row.cached+=event.cachedInputTokens;row.output+=event.outputTokens;
      }else row.partsKnown=false;
      row.models[model]=(row.models[model]||0)+delta;
    }
    if(item.type==="event_msg" && ["task_started","turn_started"].includes(p.type)) {
      const turn=String(p.turn_id??at);
      if(!turnIds.has(turn)){turnIds.add(turn);row.turns++;}
    }
    if(item.type==="response_item" && ["function_call","custom_tool_call"].includes(p.type)) {
      const tool=String(p.name||"未命名工具").slice(0,80);
      const call=String(p.call_id??(at+":"+tool));if(toolIds.has(call))continue;toolIds.add(call);
      if(!["__proto__","constructor","prototype"].includes(tool)) row.tools[tool]=(row.tools[tool]||0)+1;
    }
    rows.set(key,row);
  }
  return {id,project,days:[...rows.values()]};
}
async function collect() {
  const home=process.env.CODEX_HOME || path.join(process.env.USERPROFILE||"",".codex");
  const now=Date.now(), cutoff=now-32*DAY;
  const all=await Promise.all([files(path.join(home,"sessions")),files(path.join(home,"archived_sessions"))]);
  const sessions=new Map(), present=new Set();
  let skipped=0;
  for(const file of all.flat()) {
    try {
      const info=await stat(file);
      if(info.mtimeMs<cutoff) continue;
      present.add(file);
      let entry=cache.get(file);
      if(!entry || entry.size!==info.size || entry.mtime!==info.mtimeMs) {
        entry={size:info.size,mtime:info.mtimeMs,value:await scan(file,cutoff)};
        cache.set(file,entry);
      }
      const old=sessions.get(entry.value.id);
      if(!old || old.mtime<entry.mtime) sessions.set(entry.value.id,entry);
    } catch {skipped++;}
  }
  for(const file of cache.keys()) if(!present.has(file)) cache.delete(file);
  return {at:now,skipped,sessions:[...sessions.values()].map(e=>e.value)};
}
export async function dashboardSnapshot() {
  if(snapshot && Date.now()-refreshed<45000) return snapshot;
  if(!pending) pending=collect().then(v=>{snapshot=v;refreshed=Date.now();return v;}).finally(()=>{pending=null;});
  return pending;
}
if(process.argv[1] && path.basename(process.argv[1])==="dashboard-stats.mjs") {
  const data=await dashboardSnapshot();
  process.stdout.write(JSON.stringify(data));
}
