import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeContext, sessionContextSnapshot, readContextLines, uuidTime } from "../scripts/session-context.mjs";
const id="12345678-abcd-1234-abcd-123456789abc", a=analyzeContext(id), now=Date.now();
const event=(type,payload,offset=0)=>a.consume(JSON.stringify({type,payload,timestamp:new Date(now+offset).toISOString()}));
const tokens={total_tokens:120,input_tokens:100,cached_input_tokens:80,output_tokens:20,reasoning_output_tokens:5};
event("session_meta",{id,context_window:1000});
event("event_msg",{type:"task_started",turn_id:"one",model_context_window:1000});
event("turn_context",{turn_id:"one",model:"example"});
event("event_msg",{type:"token_count",info:{last_token_usage:tokens,total_token_usage:tokens,model_context_window:1000}});
event("token_usage_record",{thread_id:id,turn_id:"one",response_id:"r1",usage:tokens,model:"example"},1);
event("token_usage_record",{thread_id:id,turn_id:"one",response_id:"r1",usage:tokens,model:"example"},2);
event("response_item",{type:"function_call",name:"exec",call_id:"c1"},3);
event("event_msg",{type:"item_completed",turn_id:"one",started_at_ms:now,completed_at_ms:now+500,item:{type:"CommandExecution",id:"c1",command:"pwsh -File private.ps1"}},500);
event("event_msg",{type:"task_complete",turn_id:"one",duration_ms:1000,time_to_first_token_ms:120},1000);
event("event_msg",{type:"task_started",turn_id:"two"},1100);
event("turn_context",{turn_id:"two",model:"legacy"},1100);
event("event_msg",{type:"token_count",info:{last_token_usage:tokens,total_token_usage:{...tokens,total_tokens:240},model_context_window:1000}},1200);
event("event_msg",{type:"token_count",info:{last_token_usage:tokens,total_token_usage:{...tokens,total_tokens:240},model_context_window:1000}},1201);
event("compacted",{window_number:2},1300);
const s=a.finish();
assert.equal(s.requestCount,2);assert.equal(s.exact,1);assert.equal(s.fallback,1);assert.equal(s.totals.total,240);assert.equal(s.totals.cached,160);assert.equal(s.toolCount,1);assert.equal(s.capacity,1000);assert.equal(s.lastInput,100);assert.equal(s.elapsedMs,1000);assert.equal(s.compactions,1);assert.equal(s.commands[0][0],"pwsh");assert.ok(!JSON.stringify(s).includes("private.ps1"));

const uuidAt = stamp => {
  const n = stamp.toString(16).padStart(12, "0");
  return n.slice(0, 8) + "-" + n.slice(8) + "-7000-8000-000000000001";
};
const child = uuidAt(now), own = uuidAt(now + 1), inherited = uuidAt(now - 1);
assert.equal(uuidTime(child, null), now);
assert.equal(uuidTime(id, 10), 10);
const line = (type, payload, time = now + 2) => JSON.stringify({ type, payload, timestamp: new Date(time).toISOString() });
const fork = analyzeContext(child);
const send = (type, p, time) => fork.consume(line(type, p, time));
const snapshot = (total, last, time) => send("event_msg", {
  type: "token_count", info: { last_token_usage: { total_tokens: last }, total_token_usage: { total_tokens: total } }
}, time);
send("session_meta", { id: child, parent_thread_id: id });
send("session_meta", { id });
send("turn_context", { turn_id: inherited, model: "parent" });
send("token_usage_record", { thread_id: child, turn_id: inherited, usage: tokens });
send("response_item", { type: "function_call", name: "parentOnly" });
snapshot(120, 120, now + 2);
send("event_msg", { type: "turn_started", turn_id: own });
send("turn_context", { turn_id: own, model: "child" });
snapshot(120, 120, now + 3); // Copied parent snapshot after the new turn starts.
snapshot(150, 30, now + 4);
send("token_usage_record", { thread_id: id, turn_id: own, usage: tokens });
send("token_usage_record", { threadId: child, turnId: own, responseId: "privateResponse", usage: { totalTokens: 30 } });
snapshot(170, 20, now + 5);
snapshot(150, 30, now + 4); // Replayed snapshot must not reset the baseline.
snapshot(170, 20, now + 6);
for (let i = 0; i < 2; i++) {
  send("response_item", { type: "custom_tool_call", call_id: "privateCall", name: "read_file", input: "Get-Content privateFolder/SKILL.md" });
  send("response_item", { type: "custom_tool_call_output", call_id: "privateCall", output: "privateOutput" });
  send("event_msg", { type: "item_completed", turn_id: own, item: {
    type: "CommandExecution", id: "privateCall", command: ["C:\\privateFolder\\pwsh.exe", "privateArg"] } });
  send("compacted", { window_number: 1 });
  send("response_item", { type: "additional_tools", id: "tool-definition" });
}
send("event_msg", { type: "turn_complete", turn_id: own, duration_ms: 0, time_to_first_token_ms: 0 });
const result = fork.finish();
assert.equal(result.turnCount, 1);
assert.equal(result.requestCount, 2);
assert.equal(result.exact, 1);
assert.equal(result.fallback, 1);
assert.equal(result.totals.total, 50);
assert.equal(result.totals.cached, null);
assert.equal(result.meanFirstTokenMs, 0);
assert.equal(result.elapsedMs, 0);
assert.equal(result.toolCount, 1);
assert.equal(result.skillReads, 1);
assert.equal(result.additions, 1);
assert.equal(result.compactions, 1);
assert.deepEqual(result.commands, [["pwsh", 1]]);
assert.deepEqual(result.items, [["工具结果", 1], ["命令执行", 1]]);
assert.doesNotMatch(JSON.stringify(result), /private|parent/);

const home = await fs.mkdtemp(path.join(path.dirname(fileURLToPath(import.meta.url)), ".context-fixture-"));
try {
  const root = path.join(home, "sessions");
  const archived = path.join(home, "archived_sessions");
  await fs.mkdir(root);
  await fs.mkdir(archived);
  const file = path.join(root, "rollout-" + id + ".jsonl");
  const extra = path.join(archived, "rollout-" + id + "_" + child + ".jsonl");
  const header = line("session_meta", { id }) + "\r\n";
  const record = n => line("token_usage_record", {
    thread_id: id, turn_id: own, response_id: "response" + n, usage: tokens, ignored: "测试"
  });
  const prefix = header + record(1) + "\n";
  const next = Buffer.from(record(2));
  const split = next.indexOf("测") + 1;
  await fs.writeFile(file, Buffer.concat([Buffer.from(prefix), next.subarray(0, split)]));
  assert.equal((await sessionContextSnapshot(id, home, [])).status, "unavailable");
  assert.equal(await sessionContextSnapshot("not-a-uuid", home), null);
  const first = await sessionContextSnapshot(id, home, file);
  assert.equal(first.requestCount, 1);
  assert.equal(await sessionContextSnapshot(id, home, [file, file]), first);
  assert.equal(await readContextLines(file, 0, (await fs.stat(file)).size, () => {}), Buffer.byteLength(prefix));
  await fs.appendFile(file, next.subarray(split));
  const second = await sessionContextSnapshot(id, home, [file]);
  assert.equal(second.requestCount, 2);
  assert.equal(second.totals.total, 240);
  await fs.appendFile(file, "\n" + record(3) + "\n");
  assert.equal((await sessionContextSnapshot(id, home, file)).requestCount, 3);
  const rows = [];
  await readContextLines(file, 0, (await fs.stat(file)).size, (text, row) => rows.push(row.type), /"session_meta"/);
  assert.deepEqual(rows, ["session_meta"]);
  await fs.writeFile(file, header + record(4) + "\n" + " ".repeat(2048) + "\n");
  assert.equal((await sessionContextSnapshot(id, home, file)).requestCount, 1);
  await fs.writeFile(file, header + record(1) + "\n");
  await fs.writeFile(extra, header + record(1) + "\n" + record(2) + "\n");
  const full = await sessionContextSnapshot(id, home);
  assert.equal(full.requestCount, 2);
  assert.equal((await sessionContextSnapshot(child, home, file)).status, "unavailable");
  assert.equal((await sessionContextSnapshot(id, home, path.join(home, "outside.jsonl"))).status, "unavailable");
} finally {
  await fs.rm(home, { force: true, recursive: true });
}
console.log("PASS: context metrics, replay isolation, partial records, deduplication, privacy and incremental log updates");
