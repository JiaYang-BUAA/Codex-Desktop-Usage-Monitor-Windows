import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import { parseLocalTokenUsageEvent, parseLocalTokenContextEvent } from "./usage-client.mjs";

const THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
function usage(v) {
  if (!v || count(v.total_tokens) === null) return null;
  return { total: v.total_tokens, input: count(v.input_tokens), cached: count(v.cached_input_tokens),
    output: count(v.output_tokens), reasoning: count(v.reasoning_output_tokens) };
}
const fields = ["total", "input", "cached", "output", "reasoning"];
const blank = () => Object.fromEntries(fields.map(k => [k,0]));
function add(a,b) { for(const k of fields) a[k] = a[k]===null || b[k]===null ? null : a[k]+b[k]; }
function increment(map,key,n=1) { map.set(key,(map.get(key)||0)+n); }
function rank(map) { return [...map].sort((a,b)=>b[1]-a[1]); }
function duration(p) {
  if (Number.isFinite(p.started_at_ms) && Number.isFinite(p.completed_at_ms) && p.completed_at_ms >= p.started_at_ms)
    return p.completed_at_ms - p.started_at_ms;
  return null;
}
const labels = { UserMessage:"用户消息", AgentMessage:"模型回复", Reasoning:"模型思考", CommandExecution:"命令执行", McpToolCall:"工具调用", Extension:"扩展调用", FileChange:"文件变更", ImageView:"图像查看", WebSearch:"搜索" };
const commandName = command => {
  const text = Array.isArray(command) ? String(command[0] || "") : String(command || "");
  const token = text.match(/^\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/);
  const name = path.win32.basename(token?.[1] || token?.[2] || token?.[3] || "").replace(/\.(exe|cmd|bat|ps1)$/i,"");
  return /^[\w.+-]{1,48}$/.test(name) ? name : "其他命令";
};

export function analyzeContext(threadId){
  const turns=new Map(), seenRecords=new Set(), seenFallback=new Set(), seenItems=new Set(), seenCalls=new Set();
  const items=new Map(), timing=new Map(), tools=new Map(), commands=new Map(), contextEvents=[];
  let active="unknown", model="未记录", previousTotal=null, capacity=null, compactions=0, additions=0, skillReads=0, forkAt=null, forkReady=true, updatedAt=null;
  function turn(id=active){
    if(!turns.has(id))turns.set(id,{id,model,startedAt:null,completedAt:null,durationMs:null,firstTokenMs:null,records:[],fallback:[],tools:0});
    return turns.get(id);
  }
  function pushRecord(list,record){list.push(record);}
  function consume(line){
    let row;try{row=JSON.parse(line);}catch{return;}
    const p=row.payload??{}, at=Date.parse(row.timestamp);
    if(row.type==="session_meta"){
      const ctx=parseLocalTokenContextEvent(line);
      if(ctx?.forked){forkReady=false;forkAt=ctx.timestamp;}
      capacity=count(p.context_window)??capacity;
      return;
    }
    if(row.type==="turn_context"){
      const id=String(p.turn_id||active);
      const stamp=Number.parseInt(id.replace(/-/g,"").slice(0,12),16);
      if(!forkReady && (Number.isFinite(stamp)?stamp:at)>=forkAt)forkReady=true;
      active=id; model=typeof p.model==="string"?p.model.slice(0,80):model;
      if(forkReady)turn().model=model;
      return;
    }
    if(row.type==="event_msg"&&p.type==="task_started"){
      active=String(p.turn_id||active);
      const stamp=Number.parseInt(active.replace(/-/g,"").slice(0,12),16);
      if(!forkReady && (Number.isFinite(stamp)?stamp:at)>=forkAt)forkReady=true;
      if(forkReady){const t=turn();t.startedAt=Number.isFinite(at)?at:null;capacity=count(p.model_context_window)??capacity;}
      return;
    }
    if(!forkReady||!Number.isFinite(at))return;
    updatedAt=Math.max(updatedAt||0,at);
    if(row.type==="token_usage_record"){
      if(typeof p.thread_id==="string"&&p.thread_id.toLowerCase()!==threadId.toLowerCase())return;
      const u=usage(p.usage);if(!u)return;
      const id=String(p.response_id??(p.turn_id+":"+at+":"+u.total));
      if(seenRecords.has(id))return;seenRecords.add(id);
      const t=turn(String(p.turn_id||active));
      pushRecord(t.records,{at,model:String(p.model||t.model||model).slice(0,80),...u});
      return;
    }
    if(row.type==="event_msg"&&p.type==="token_count"){
      const e=parseLocalTokenUsageEvent(line);if(!e)return;
      capacity=count(p.info?.model_context_window)??capacity;
      if(seenFallback.has(e.identity)||e.totalTokens!==null&&e.totalTokens===previousTotal)return;
      seenFallback.add(e.identity);if(e.totalTokens!==null)previousTotal=e.totalTokens;
      pushRecord(turn().fallback,{at,model:turn().model,total:e.tokens,input:e.inputTokens,cached:e.cachedInputTokens,output:e.outputTokens,reasoning:e.reasoningOutputTokens});
      return;
    }
    if(row.type==="event_msg"&&["task_complete","turn_aborted"].includes(p.type)){
      const t=turn(String(p.turn_id||active));t.completedAt=at;t.durationMs=count(p.duration_ms);t.firstTokenMs=count(p.time_to_first_token_ms);return;
    }
    if(row.type==="compacted"){
      compactions++;contextEvents.push({at,type:"上下文压缩",turn:active});return;
    }
    if(row.type==="response_item"){
      if(p.type==="additional_tools"){additions++;contextEvents.push({at,type:"新增工具定义",turn:active});return;}
      if(["function_call","custom_tool_call"].includes(p.type)){
        const key=String(p.call_id||p.id||at+":"+p.name);
        if(seenCalls.has(key))return;seenCalls.add(key);
        increment(tools,String(p.name||"未命名工具").slice(0,80));turn().tools++;
        // Only store a count for explicitly identifiable SKILL.md reads, never the argument string.
        const args=typeof p.arguments==="string"?p.arguments:typeof p.input==="string"?p.input:"";
        if(/SKILL\.md/i.test(args)&&/(Get-Content|cat\s|read_file|read_file_lines|type\s)/i.test(args))skillReads++;
      }
      if(["function_call_output","custom_tool_call_output"].includes(p.type))increment(items,"工具结果");
      return;
    }
    if(row.type==="event_msg"&&p.type==="item_completed"){
      const it=p.item??{},type=String(it.type||"");
      if(!type)return;
      const id=String(it.id||p.turn_id+":"+type+":"+at);
      if(seenItems.has(id))return;seenItems.add(id);
      const label=labels[type]||"其他事件";increment(items,label);
      const ms=duration(p);if(ms!==null)increment(timing,label,ms);
      if(type==="CommandExecution")increment(commands,commandName(it.command));
    }
  }
  function finish(){
    const timeline=[], summaries=[], totals=blank(), models=new Map();
    let elapsed=0, elapsedKnown=0, firstToken=0, firstTokenCount=0, exact=0, fallback=0;
    for(const t of turns.values()){
      // Modern logs record authoritative usage per response. Token-count records
      // are a fallback for turns from older versions, never added on top.
      const records=t.records.length?t.records:t.fallback;
      if(!records.length&&t.startedAt===null&&t.completedAt===null&&t.tools===0)continue;
      const total=blank();
      if(t.records.length)exact+=records.length;else fallback+=records.length;
      for(const r of records){add(total,r);add(totals,r);increment(models,r.model,r.total);timeline.push({...r,turn:t.id});}
      if(t.durationMs!==null){elapsed+=t.durationMs;elapsedKnown++;}
      if(t.firstTokenMs!==null){firstToken+=t.firstTokenMs;firstTokenCount++;}
      summaries.push({id:t.id,model:t.model,startedAt:t.startedAt,completedAt:t.completedAt,durationMs:t.durationMs,firstTokenMs:t.firstTokenMs,requests:records.length,tools:t.tools,...total});
    }
    timeline.sort((a,b)=>a.at-b.at);
    summaries.sort((a,b)=>(a.startedAt||a.completedAt||0)-(b.startedAt||b.completedAt||0));
    const last=timeline.at(-1)||null;
    return {threadId,status:"ready",updatedAt,totals,turnCount:summaries.length,requestCount:timeline.length,exact,fallback,toolCount:seenCalls.size,skillReads,compactions,additions,elapsedMs:elapsedKnown?elapsed:null,meanFirstTokenMs:firstTokenCount?Math.round(firstToken/firstTokenCount):null,capacity,lastInput:last?.input??null,lastModel:last?.model??model,items:rank(items),timing:rank(timing),tools:rank(tools),commands:rank(commands),models:rank(models),timeline:timeline.slice(-300),turns:summaries.slice(-100),contextEvents:contextEvents.slice(-100)};
  }
  return {consume,finish};
}
async function locate(dir,thread){
  for(const entry of await fs.readdir(dir,{withFileTypes:true}).catch(()=>[])){
    const file=path.join(dir,entry.name);
    if(entry.isDirectory()){const match=await locate(file,thread);if(match)return match;}
    else if(entry.isFile()&&entry.name.toLowerCase().endsWith(".jsonl")&&entry.name.toLowerCase().includes(thread))return file;
  }
  return null;
}
const cache=new Map(), pending=new Map();
export async function sessionContextSnapshot(threadId,home=process.env.CODEX_HOME||path.join(process.env.USERPROFILE||"",".codex")){
  if(!THREAD.test(String(threadId)))return null;
  const id=threadId.toLowerCase(),key=home+"\0"+id;
  if(pending.has(key))return pending.get(key);
  const request=(async()=>{
    const previous=cache.get(key);
    if(previous&&Date.now()-previous.checkedAt<15000)return previous.value;
    let file=previous?.file;
    if(!file||!await fs.stat(file).catch(()=>null))file=await locate(path.join(home,"sessions"),id)||await locate(path.join(home,"archived_sessions"),id);
    if(!file){const value={threadId:id,status:"unavailable",reason:"当前会话没有可读取的本机日志"};cache.set(key,{file:null,checkedAt:Date.now(),value});if(cache.size>12)cache.delete(cache.keys().next().value);return value;}
    const info=await fs.stat(file);
    if(previous?.file===file&&previous.size===info.size&&previous.mtime===info.mtimeMs){previous.checkedAt=Date.now();return previous.value;}
    const analyzer=analyzeContext(id);
    const reader=createInterface({input:createReadStream(file,{encoding:"utf8"}),crlfDelay:Infinity});
    for await(const line of reader)analyzer.consume(line);
    const value=analyzer.finish();
    cache.delete(key);cache.set(key,{file,size:info.size,mtime:info.mtimeMs,checkedAt:Date.now(),value});
    if(cache.size>12)cache.delete(cache.keys().next().value);
    return value;
  })().catch(()=>({threadId:id,status:"unavailable",reason:"当前会话日志暂时不可读"})).finally(()=>pending.delete(key));
  pending.set(key,request);return request;
}
