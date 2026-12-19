import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dashboardSnapshot, disposeDashboard } from "../scripts/dashboard-stats.mjs";
const window={};
vm.runInNewContext(await fs.readFile(new URL("../assets/usage-dashboard.js", import.meta.url),"utf8"),{window});
const now=new Date(2026,11,18,12).getTime();
const rows=[{date:"2026-12-18",tokens:120,input:100,cached:80,output:20,partsKnown:true,hours:[120,...Array(23).fill(0)],turns:1,tools:{exec:2},models:{test:120}},{date:"2026-12-10",tokens:30,input:20,cached:5,output:10,partsKnown:true,hours:[30,...Array(23).fill(0)],turns:1,tools:{exec:1},models:{test:30}}];
const summarize=window.__CODEX_USAGE_MONITOR_MODULES__.dashboard.summarize;
const input={dashboardStats:{sessions:[{id:"1",project:"AFDX",days:rows}]}};
const today=summarize(input,1,now),monthly=summarize(input,30,now);
assert.equal(today.total,120);assert.equal(today.cached,80);assert.equal(today.calls,2);assert.equal(today.sessions.length,1);
assert.equal(monthly.total,150);assert.equal(monthly.daily.reduce((n,r)=>n+r.total,0),monthly.sessions.reduce((n,r)=>n+r.tokens,0));assert.equal(monthly.models[0][1],150);
assert.equal(summarize({usageHistory:{tokenBuckets:[{start:now-1000,totalTokens:21,inputTokens:20,cachedInputTokens:10,outputTokens:1}]}},1,now).total,21);
console.log("PASS: date filter, project/session totals, token composition and history fallback");

const home = await fs.mkdtemp(fileURLToPath(new URL("./.dashboard-test-", import.meta.url)));
try {
  const log = path.join(home, "sessions", "2025", "01", "02");
  const archive = path.join(home, "archived_sessions");
  await fs.mkdir(log, { recursive: true });
  await fs.mkdir(archive, { recursive: true });
  const clock = new Date();
  clock.setHours(12, 0, 0, 0);
  const base = clock.getTime();
  function uuid(at) {
    const hex = at.toString(16).padStart(12, "0");
    return hex.slice(0, 8) + "-" + hex.slice(8) + "-7000-8000-123456789abc";
  }
  const parent = uuid(base - 100), first = uuid(base - 90), second = uuid(base - 50);
  const child = uuid(base + 10), own = uuid(base + 30);
  const event = (offset, type, payload) =>
    JSON.stringify({ timestamp: new Date(base + offset).toISOString(), type, payload }) + "\n";
  const header = (id, extra = {}) => event(-100, "session_meta", { id, cwd: "C:\\private-folder\\alpha", ...extra });
  const start = (at, turn_id) => event(at, "event_msg", { type: "task_started", turn_id });
  const ctx = (at, turn_id) => event(at, "turn_context", { turn_id, model: "legacy" });
  const usage = n => ({ total_tokens: n, input_tokens: n - 2, cached_input_tokens: n - 3, output_tokens: 2 });
  const snapshot = (at, n, cumulative) => event(at, "event_msg", { type: "token_count",
    info: { last_token_usage: usage(n), total_token_usage: { total_tokens: cumulative } } });
  const record = (at, thread_id, turn_id, response_id, n) =>
    event(at, "token_usage_record", { thread_id, turn_id, response_id, model: "modern", usage: usage(n) });
  const call = (at, call_id, name) => event(at, "response_item",
    { type: "custom_tool_call", call_id, name, input: "private-arguments" });
  const primary = path.join(log, "rollout-main.jsonl");
  const restored = path.join(archive, "rollout-resumed.jsonl");
  const forked = path.join(log, "rollout-child.jsonl");
  const common = header(parent) + start(-90, first) + ctx(-89, first) + call(-87, "tool-1", "exec")
    + snapshot(-80, 100, 100) + record(-79, parent, first, "r1", 100);
  await fs.writeFile(primary, common + record(-78, parent, first, "r1", 100)
    + snapshot(-77, 100, 100) + snapshot(-65, 40, 140)
    + event(-64, "response_item", { type: "message", content: "private-message" })
    + event(-63, "event_msg", { type: "turn_started", turn_id: first })
    + event(-62, "event_msg", { type: "user_message", text: "private-message" }));
  await fs.writeFile(restored, common + start(-50, second) + ctx(-49, second)
    + call(-48, "tool-1", "exec") + call(-45, "tool-2", "write")
    + snapshot(-40, 20, 160) + snapshot(-35, 20, 160));
  await fs.writeFile(forked, header(child, { source: { subagent: { role: "worker" } } })
    + header(parent) + start(11, first) + ctx(12, first) + call(13, "copied", "private-copy")
    + snapshot(14, 100, 100) + record(15, parent, first, "r1", 100)
    + start(30, own) + ctx(31, own) + snapshot(32, 100, 100)
    + record(33, child, own, "r2", 30) + call(34, "tool-3", "exec"));
  await fs.writeFile(path.join(archive, "not-a-session.jsonl"),
    header("private-invalid-id") + snapshot(-1, 900, 900));
  const outside = path.join(home, "not-sessions");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "unrelated.jsonl"), header(uuid(base + 5)) + snapshot(10, 9999, 9999));
  await fs.symlink(outside, path.join(log, "linked"), process.platform === "win32" ? "junction" : "dir");
  const query = (step = 0) => dashboardSnapshot({ home, now: base + 1000 + step * 46_000 });
  const [a, b] = await Promise.all([query(), query()]);
  assert.equal(a, b, "concurrent calls share one result");
  assert.equal(await query(), a, "repeated reads reuse the snapshot");
  assert.equal(a.skipped, 0);
  assert.equal(a.sessions.length, 2);
  assert.ok(!JSON.stringify(a).includes("private-"), "no path, bodies, arguments or inherited tool calls");
  const dayOf = (data, id) => data.sessions.find(s => s.id === id)?.days[0];
  const d = dayOf(a, parent);
  assert.deepEqual([d.tokens, d.turns, d.input, d.cached, d.output], [160, 2, 154, 151, 6]);
  assert.equal(d.hours.reduce((sum, n) => sum + n, 0), d.tokens);
  assert.deepEqual(d.tools, { exec: 1, write: 1 });
  assert.deepEqual(d.models, { legacy: 60, modern: 100 });
  assert.equal(dayOf(a, child).tokens, 30);
  assert.equal(dayOf(a, child).turns, 1);
  assert.equal(a.sessions[0].project, "alpha");
  const summary = summarize({ dashboardStats: a }, 1, a.at);
  assert.deepEqual([summary.total, summary.calls, summary.turns], [190, 3, 3]);
  assert.equal(summary.projects[0][1], 190);
  assert.equal(summary.models.reduce((sum, [, n]) => sum + n, 0), 190);

  const extra = snapshot(200, 15, 175);
  await fs.appendFile(restored, extra.slice(0, -8));
  assert.equal(dayOf(await query(1), parent).tokens, 160, "an incomplete tail is not counted");
  await fs.appendFile(restored, extra.slice(-8));
  assert.equal(dayOf(await query(2), parent).tokens, 175, "the completed tail is counted once");
  await fs.appendFile(restored, snapshot(201, 15, 175));
  assert.equal(dayOf(await query(3), parent).tokens, 175, "repeated cumulative notifications do not add usage");
  await fs.writeFile(forked, header(child) + start(30, own) + ctx(31, own)
    + event(32, "event_msg", { type: "token_count", info: { last_token_usage: { total_tokens: 13 } } })
    + call(33, "new", "__proto__") + call(34, "other", "C:\\private-folder\\script.ps1")
    + "invalid JSON\n");
  const replacement = await query(4);
  assert.equal(dayOf(replacement, child).tokens, 13, "truncated logs replace the old index");
  assert.equal(dayOf(replacement, child).partsKnown, false);
  assert.ok(!JSON.stringify(replacement).includes("private-"));
  await fs.unlink(restored);
  assert.equal(dayOf(await query(5), parent).tokens, 140, "removed logs do not persist in totals");
  const cutoff = new Date(base);
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - 29);
  const boundary = cutoff.getTime() - base;
  const edge = uuid(base - 9);
  await fs.writeFile(path.join(archive, "date-boundary.jsonl"), header(edge)
    + snapshot(boundary - 1, 400, 400) + snapshot(boundary, 10, 410)
    + snapshot(500_000, 20, 430) + call(41, "private-key", "sk-invalidkey")
    + event(42, "event_msg", { type: "token_count", thread_id: parent,
      info: { last_token_usage: usage(800), total_token_usage: usage(800) } }));
  const limited = await query(6);
  assert.equal(dayOf(limited, edge).tokens, 10, "30 calendar days by local date, excluding future and foreign records");
  assert.ok(!JSON.stringify(limited).includes("sk-invalidkey"));
  assert.equal(summarize({ dashboardStats: limited }, 30, limited.at).total, 163);
  await disposeDashboard();
  const cancelled = assert.rejects(query(7), /cancelled/);
  await disposeDashboard();
  await cancelled;
  assert.equal(dayOf(await query(8), parent).tokens, 140, "a cancelled worker can restart");
  console.log("PASS: dashboard worker, resumed logs, forks, usage records, incremental reads and privacy");
} finally {
  await disposeDashboard();
  await fs.rm(home, { recursive: true, force: true });
}
