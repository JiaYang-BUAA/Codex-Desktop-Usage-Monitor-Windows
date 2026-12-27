import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dashboardSnapshot, dashboardTurns, disposeDashboard } from "../scripts/dashboard-stats.mjs";
const window={};
vm.runInNewContext(await fs.readFile(new URL("../assets/usage-dashboard.js", import.meta.url),"utf8"),{window});
const now=new Date(2026,11,18,12).getTime();
const rows=[{date:"2026-12-18",tokens:120,input:100,cached:80,output:20,partsKnown:true,hours:[120,...Array(23).fill(0)],turns:1,tools:{exec:2},models:{test:120}},{date:"2026-12-10",tokens:30,input:20,cached:5,output:10,partsKnown:true,hours:[30,...Array(23).fill(0)],turns:1,tools:{exec:1},models:{test:30}}];
const summarize=window.__CODEX_USAGE_MONITOR_MODULES__.dashboard.summarize;
const input={dashboardStats:{sessions:[{id:"1",project:"AFDX",days:rows}]}};
const today=summarize(input,1,now),monthly=summarize(input,30,now);
assert.equal(today.total,120);assert.equal(today.cached,80);assert.equal(today.calls,2);assert.equal(today.sessions.length,1);
assert.equal(monthly.total,150);assert.equal(monthly.daily.reduce((n,r)=>n+r.total,0),monthly.sessions.reduce((n,r)=>n+r.tokens,0));assert.equal(monthly.models[0][1],150);
assert.equal(monthly.byProject.get("AFDX").get("test"),150);
for(const [models,missing] of [[{mini:40},80],[{mini:200},120],[undefined,120]]){
  const sample=summarize({dashboardStats:{sessions:[{project:"demo",days:[{...rows[0],models}]}]}},1,now);
  assert.equal(sample.byProject.get("demo").get("未识别模型"),missing);
  assert.equal(sample.models.reduce((sum,[,n])=>sum+n,0),sample.total,"unknown model usage never inflates totals");
}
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
  const index = path.join(home, "session_index.jsonl");
  const title = (id, thread_name) => JSON.stringify({ id, thread_name, unrelated: "private-field" }) + "\n";
  await fs.writeFile(index, title(parent, "旧名") + "invalid JSON\n" + title(parent.toUpperCase(), "  Monitor\n测试  ")
    + title(uuid(base + 5), "private-outside") + title(child, "sk-invalidkey") + '{"id":');
  const query = (step = 0) => dashboardSnapshot({ home, now: base + 1000 + step * 46_000 });
  const [a, b] = await Promise.all([query(), query()]);
  assert.equal(a, b, "concurrent calls share one result");
  assert.equal(await query(), a, "repeated reads reuse the snapshot");
  assert.equal(a.skipped, 0);
  assert.equal(a.sessions.length, 2);
  assert.equal(a.sessions.find(s => s.id === parent).title, "Monitor 测试");
  assert.equal(a.sessions.find(s => s.id === child).title, undefined, "no secret-like or inherited title");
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
  assert.equal(summary.sessions.find(s => s.id === parent).title, "Monitor 测试");
  assert.deepEqual([summary.total, summary.calls, summary.turns], [190, 3, 3]);
  assert.equal(summary.projects[0][1], 190);
  assert.equal(summary.models.reduce((sum, [, n]) => sum + n, 0), 190);
  const detail = (snapshot, sessionId, options = {}) => dashboardTurns({
    home, sessionId, now: snapshot.at, allTime: snapshot.allTime,
    from: d.date, to: d.date, ...options,
  });
  const beforeExpand = JSON.stringify(a);
  const original = await detail(a, parent);
  assert.equal(original.total, 2);
  assert.equal(d.mainTurns, 2);
  assert.equal(original.unassigned, undefined);
  assert.deepEqual(original.rows.map(r => [r.number, r.tokens]), [[2, 20], [1, 140]]);
  assert.equal(original.rows[1].billing.length, 2, "one turn can contain more than one model");
  assert.equal(original.rows[1].averageSpeed, null, "no fake speed from the wall clock");
  assert.equal(original.rows[1].billing[0].reasoning, null, "older logs have no reasoning split");
  assert.equal(original.rows[1].billing[0].incomplete, undefined, "reasoning is part of output");
  assert.equal(dayOf(a, child).billing[0].input, 28, "copied fork usage is excluded");
  assert.equal((await detail(a, child)).rows[0].tokens, 30);
  assert.ok(!JSON.stringify(original).includes("private-"));
  assert.ok(!JSON.stringify(original).includes(first), "no internal turn IDs sent to the renderer");
  assert.equal(JSON.stringify(await query()), beforeExpand, "expanding a session cannot change the snapshot");
  await assert.rejects(detail(a, "../other"), /Invalid turn/);
  await assert.rejects(detail(a, parent, { from: "bogus" }), /Invalid turn/);
  await assert.rejects(detail(a, parent, { offset: -1 }), /Invalid turn/);
  await assert.rejects(detail(a, parent, { limit: 200 }), /Invalid turn/);

  const extra = snapshot(200, 15, 175);
  await fs.appendFile(index, "\n" + title(child, "独立测试"));
  await fs.appendFile(restored, extra.slice(0, -8));
  const renamed = await query(1);
  assert.equal(renamed.sessions.find(s => s.id === child).title, "独立测试", "rename an unchanged log");
  assert.equal(dayOf(renamed, parent).tokens, 160, "an incomplete tail is not counted");
  await fs.unlink(index);
  await fs.appendFile(restored, extra.slice(-8));
  const unnamed = await query(2);
  assert.ok(unnamed.sessions.every(s => !s.title), "missing index leaves IDs without stale names");
  assert.equal(unnamed.skipped, 0);
  assert.equal(dayOf(unnamed, parent).tokens, 175, "the completed tail is counted once");
  assert.equal((await detail(unnamed, parent)).rows[0].tokens, 35, "append invalidates the expanded page");
  await fs.appendFile(restored, snapshot(201, 15, 175));
  assert.equal(dayOf(await query(3), parent).tokens, 175, "repeated cumulative notifications do not add usage");
  await fs.writeFile(forked, header(child) + start(30, own) + ctx(31, own)
    + event(32, "event_msg", { type: "token_count", info: { last_token_usage: { total_tokens: 13 } } })
    + call(33, "new", "__proto__") + call(34, "other", "C:\\private-folder\\script.ps1")
    + "invalid JSON\n");
  const replacement = await query(4);
  assert.equal(dayOf(replacement, child).tokens, 13, "truncated logs replace the old index");
  assert.equal(dayOf(replacement, child).partsKnown, false);
  const unknown = (await detail(replacement, child)).rows[0].billing[0];
  assert.equal(unknown.unclassified, 13);
  assert.equal(unknown.incomplete, true, "total-only records are not silently priced as inputs");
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
  // These changes run milliseconds apart on Windows, unlike the simulated clock.
  const dirTime = new Date(base - 86_400_000);
  await fs.utimes(archive, dirTime, dirTime);
  await fs.utimes(log, dirTime, dirTime);
  const limited = await query(6);
  assert.equal(limited.allTime, false);
  assert.equal(dayOf(limited, edge).tokens, 10, "30 calendar days by local date, excluding future and foreign records");
  assert.ok(!JSON.stringify(limited).includes("sk-invalidkey"));
  assert.equal(summarize({ dashboardStats: limited }, 30, limited.at).total, 163);
  await disposeDashboard();
  const cancelled = assert.rejects(query(7), /cancelled/);
  await disposeDashboard();
  await cancelled;
  assert.equal(dayOf(await query(8), parent).tokens, 140, "a cancelled worker can restart");
  console.log("PASS: dashboard worker, resumed logs, forks, usage records, incremental reads and privacy");

  // An old archive outside even a 365-day filter, plus a duplicate saved
  // under a different filename. Both the file times and event times are old.
  const ancient = new Date(base);
  ancient.setFullYear(ancient.getFullYear() - 2);
  const offset = ancient.getTime() - base;
  const oldId = uuid(ancient.getTime()), oldTurn = uuid(ancient.getTime() + 1);
  const past = event(offset, "session_meta", { id: oldId, cwd: "C:\\private-folder\\omega" })
    + start(offset + 1, oldTurn) + call(offset + 2, "tool-old", "read_file")
    + snapshot(offset + 3, 81, 81) + record(offset + 4, oldId, oldTurn, "past", 81);
  for (const dir of [archive, log]) {
    const file = path.join(dir, "prior.jsonl");
    await fs.writeFile(file, past);
    await fs.utimes(file, ancient, ancient);
    await fs.utimes(dir, dirTime, dirTime);
  }
  const all = step => dashboardSnapshot({ home, now: base + 1000 + step * 46_000, allTime: true });
  const [recent, history, concurrent] = await Promise.all([query(9), all(9), all(9)]);
  assert.equal(dayOf(recent, oldId), undefined, "the initial scan skips inactive old archives");
  assert.equal(recent.allTime, false);
  assert.equal(history.allTime, true);
  assert.equal(history, concurrent, "concurrent upgrades share a single expanded scan");
  assert.equal(history, await query(9), "a smaller range can use the full snapshot");
  const old = dayOf(history, oldId);
  assert.deepEqual([old.tokens, old.turns, old.tools.read_file], [81, 1, 1]);
  assert.equal(history.sessions.find(s => s.id === oldId).project, "omega");
  const oldPage = await detail(history, oldId, { from: old.date, to: old.date });
  assert.equal(oldPage.rows[0].tokens, 81);
  assert.equal((await detail(history, oldId)).total, 0, "the selected local date is respected for old archives");
  assert.ok(!JSON.stringify(history).includes("private-"));
  const totalFor = (data, id) => data.sessions.find(s => s.id === id).days.reduce((sum, d) => sum + d.tokens, 0);
  assert.equal(totalFor(history, edge), 410, "restores pre-cutoff events from an already indexed file");
  assert.equal(summarize({ dashboardStats: history }, 30, history.at).total, 163);
  assert.equal((await query(10)).allTime, true, "refreshing a narrower view keeps the complete index");
  assert.equal(totalFor(await all(11), edge), 430, "future events enter the totals when their time arrives");

  const next = new Date(base);
  next.setHours(24, 0, 0, 0);
  const before = await dashboardSnapshot({ home, now: next.getTime() - 1, allTime: true });
  const after = await dashboardSnapshot({ home, now: next.getTime() });
  assert.notEqual(before, after, "a snapshot must not survive local midnight even inside the 45-second TTL");
  assert.equal(after.allTime, true);
  assert.equal(totalFor(after, edge), 430);
  assert.equal(dayOf(after, oldId).tokens, 81);
  await disposeDashboard();
  const fresh = await dashboardSnapshot({ home, now: next.getTime() });
  assert.equal(fresh.allTime, false);
  assert.equal(totalFor(fresh, edge), 20, "30-day range rolls forward on a new local day");
  assert.equal(totalFor(await dashboardSnapshot({ home, now: next.getTime(), allTime: true }), edge), 430);
  // A resumed archive can be saved without a final newline, or rewritten in
  // place with a larger file. Test both UTF-8 tail recovery and boundary checks.
  const file = path.join(archive, "prior.jsonl");
  const tail = Buffer.from(record(offset + 5, oldId, oldTurn, "测试", 18).trimEnd());
  const split = tail.indexOf("测") + 1;
  const refresh = n => dashboardSnapshot({ home, now: next.getTime() + n * 46_000, allTime: true });
  await fs.appendFile(file, tail.subarray(0, split));
  assert.equal(totalFor(await refresh(1), oldId), 81);
  await fs.appendFile(file, tail.subarray(split));
  assert.equal(totalFor(await refresh(2), oldId), 99);
  await fs.writeFile(file, past + record(offset + 6, oldId, oldTurn, "replacement", 12) + " ".repeat(1024) + "\n");
  assert.equal(totalFor(await refresh(3), oldId), 93);
  console.log("PASS: all-time archive coverage, concurrent range expansion and local midnight rollover");

  // Rollouts with explicit agent links are one conversation; matching titles
  // and ordinary user forks alone never establish an agent relationship.
  const root = uuid(base + 1000), agent = uuid(base + 1100), nested = uuid(base + 1200);
  const separate = uuid(base + 1300), cycle1 = uuid(base + 1400), cycle2 = uuid(base + 1500);
  const spawn = id => ({ source: { subagent: { thread_spawn: { parent_thread_id: id } } } });
  const agentTurn = uuid(base + 1800), nestedTurn = uuid(base + 1900);
  const write = (id, extra, body) => fs.writeFile(path.join(log, id + ".jsonl"), header(id, extra) + body);
  await write(root, {}, start(1600, uuid(base + 1600)) + snapshot(1650, 100, 100));
  await write(agent, spawn(root), start(1800, agentTurn) + snapshot(1810, 20, 20)
    + snapshot(1820, 30, 50) + call(1825, "child", "read"));
  await fs.writeFile(path.join(archive, "replayed-agent.jsonl"), header(agent, spawn(root))
    + start(1800, agentTurn) + snapshot(1830, 20, 20) + snapshot(1840, 30, 50));
  await write(nested, spawn(agent), start(1900, nestedTurn) + snapshot(1910, 40, 40)
    + record(1920, nested, nestedTurn, "nested", 40) + record(1930, nested, nestedTurn, "compact", 5)
    + call(1940, "nested", "read"));
  await write(separate, { forked_from_id: root }, start(2000, uuid(base + 2000)) + snapshot(2010, 10, 10));
  await write(cycle1, spawn(cycle2), start(2100, uuid(base + 2100)) + snapshot(2110, 7, 7));
  await write(cycle2, spawn(cycle1), start(2200, uuid(base + 2200)) + snapshot(2210, 9, 9));
  await fs.writeFile(index, title(root, "同名") + title(separate, "同名") + title(agent, "private-agent"));
  const grouped = await refresh(4);
  const merged = dayOf(grouped, root);
  assert.deepEqual([merged.tokens, merged.agentTokens, merged.turns, merged.tools.read], [195, 95, 3, 2]);
  assert.deepEqual([merged.input, merged.cached, merged.output], [185, 180, 10]);
  assert.equal(merged.hours.reduce((sum, n) => sum + n, 0), 195);
  assert.equal(Object.values(merged.models).reduce((sum, n) => sum + n, 0), 195);
  assert.equal(grouped.sessions.filter(s => s.title === "同名").length, 2);
  assert.equal(dayOf(grouped, separate).tokens, 10);
  assert.equal(dayOf(grouped, agent), undefined);
  assert.equal(dayOf(grouped, nested), undefined);
  assert.equal(merged.mainTurns, 1, "do not count spawned task starts as user questions");
  const loose = await detail(grouped, root);
  assert.equal(loose.total, 1);
  assert.equal(loose.rows[0].tokens, 100);
  assert.equal(loose.unassigned.tokens, 95, "a matching thread alone is not a turn association");
  assert.equal(loose.unassigned.agentTokens, 95);
  assert.equal(loose.rows[0].tokens + loose.unassigned.tokens, merged.tokens);
  assert.equal((await detail(grouped, agent)).total, 0);
  assert.equal(dayOf(grouped, cycle1).tokens + dayOf(grouped, cycle2).tokens, 16);
  assert.equal(dayOf(await refresh(5), root).tokens, 195, "refresh cannot compound cached totals");
  await fs.appendFile(path.join(log, nested + ".jsonl"), record(next.getTime() - base + 1, nested, nestedTurn, "later", 25));
  const later = await refresh(6);
  const current = summarize({dashboardStats:later}, 1, later.at);
  const currentRoot = current.sessions.find(s => s.id === root);
  assert.deepEqual([currentRoot.tokens, currentRoot.agentTokens], [25,25], "agent-only day stays with the root");
  assert.equal(current.total, current.sessions.reduce((n,s) => n + s.tokens,0));
  assert.equal(totalFor(later, root), 220);
  console.log("PASS: named conversations combine nested agents once, preserving per-day usage and separate forks");
  // Large tool results may contain nested event names. They must not
  // produce calls or usage. A genuine marker can straddle chunk boundaries.
  const streamed = uuid(base + 4000), streamTurn = uuid(base + 4010);
  const streamFile = path.join(log, "chunked.jsonl");
  const blob = (ordinal, type, body) => JSON.stringify({
    timestamp: new Date(base + 4100).toISOString(), ...(ordinal && {ordinal}), type, payload: body,
  }) + "\r\n";
  const nestedCall = { type: "function_call", name: "ignored", call_id: "fake" };
  const firstLines = header(streamed) + start(4010, streamTurn)
    + blob(1, "response_item", { type: "function_call_output", output: "测".repeat(50000), nestedCall })
    + blob(null, "event_msg", { type: "item_completed", text: "0".repeat(4096), nestedCall })
    + blob(2, "compacted", { replacement_history: [nestedCall], text: "0".repeat(2048) });
  const odd = { timestamp: new Date(base + 4200).toISOString(),
    payload: { usage: usage(41), turn_id: streamTurn, response_id: "real", padding: "" }, type: "token_usage_record" };
  const markerAt = JSON.stringify(odd).lastIndexOf('"token_usage_record"');
  odd.payload.padding = "x".repeat(512 * 1024 - 5 - Buffer.byteLength(firstLines) - markerAt);
  const tooBig = blob(3, "response_item", {type:"function_call", name:"over_limit", arguments:"x".repeat(4 * 1024 * 1024)});
  const tailStart = '{"timestamp":"' + new Date(base + 4300).toISOString() + '","ordinal":4,';
  await fs.writeFile(streamFile, firstLines + JSON.stringify(odd) + "\n" + tooBig
    + call(4250, "real-call", "exec") + tailStart);
  await disposeDashboard();
  const checkStream = async (step, expected) => {
    const snapshot = await refresh(step);
    assert.equal(snapshot.skipped, 0);
    const data = dayOf(snapshot, streamed);
    assert.deepEqual([data.tokens, data.turns, data.tools], [expected, 1, {exec:1}]);
  };
  await checkStream(7, 41);
  await fs.appendFile(streamFile, '"type":"token_usage_record","payload":{"response_id":"tail","usage":{"total_tokens":17}}}');
  await checkStream(8, 58);
  await fs.appendFile(streamFile, "\r\n" + record(4400, streamed, streamTurn, "after", 13));
  await checkStream(9, 71);
  console.log("PASS: chunk boundaries, oversized lines, reordered records and incomplete tails");

  const main = uuid(base + 5000), worker = uuid(base + 5100), nestedWorker = uuid(base + 5200);
  const rootTurn = uuid(base + 5300), workerTurn = uuid(base + 5400), leafTurn = uuid(base + 5500);
  const idRecord = (at, id, turn_id, response_id, usage, attrs = {}) =>
    event(at, "token_usage_record", { thread_id: id, turn_id, response_id, model: "alpha", usage, ...attrs });
  const used = (input, cached = 0, output = 0, reasoning = 0) => ({
    total_tokens: input + output, input_tokens: input, cached_input_tokens: cached,
    output_tokens: output, reasoning_output_tokens: reasoning,
  });
  const timed = (at, start, turn_id) => event(at, "event_msg", {
    type: "item_completed", turn_id, item: { type: "AgentMessage", phase: "commentary", text: "private-words" },
    started_at_ms: base + start, completed_at_ms: base + at,
  });
  const stop = (at, turn_id) => event(at, "event_msg", { type: "task_complete", turn_id });
  const nextDay = next.getTime() - base;
  await write(main, {}, start(5300, rootTurn) + event(5310, "turn_context", { turn_id: rootTurn, model: "alpha" })
    + timed(7400, 5400, rootTurn)
    + idRecord(7401, main, rootTurn, "standard", used(272000, 200000, 200, 10))
    + idRecord(7402, main, rootTurn, "large", used(272001, 200000))
    + idRecord(7403, main, rootTurn, "large", used(272001, 200000))
    + stop(8000, rootTurn));
  await write(worker, spawn(main), start(5400, workerTurn) + event(5410, "turn_context", {
    turn_id: workerTurn, model: "alpha", turn_attribution: { parent_turn_id: rootTurn } })
    + timed(6500, 5500, workerTurn)
    + idRecord(6510, worker, workerTurn, "worker", used(30, 10, 60, 10))
    + idRecord(8010, worker, workerTurn, "late", used(7))
    + idRecord(nextDay + 40, worker, workerTurn, "tomorrow", used(9)));
  await write(nestedWorker, spawn(worker), start(5500, leafTurn)
    + idRecord(7100, nestedWorker, leafTurn, "leaf", used(15), { parent_turn_id: workerTurn }));
  const turnSnapshot = await refresh(10);
  const dayMain = dayOf(turnSnapshot, main);
  const selectedTurn = await detail(turnSnapshot, main);
  const combined = selectedTurn.rows[0];
  assert.equal(selectedTurn.total, 1);
  assert.equal(combined.at, base + 5300);
  assert.equal(combined.agentTokens, 105);
  assert.equal(combined.tokens, 272200 + 272001 + 105);
  assert.equal(selectedTurn.unassigned.tokens, 7, "activity after the parent ends is not a part of that turn");
  assert.equal(dayMain.tokens, combined.tokens + 7);
  assert.equal(dayMain.agentTokens, 112);
  assert.equal(combined.averageSpeed, (190 + 50) * 1000 / 3000, "weight each Agent by actual generation time");
  assert.deepEqual(dayMain.billing.map(r => [r.long, r.input, r.cached, r.output, r.reasoning, r.requests]), [
    [false, 272052, 200010, 260, 20, 4], [true, 272001, 200000, 0, 0, 1],
  ]);
  assert.equal(combined.billing.find(r => !r.long).input, 272045);
  assert.ok(!JSON.stringify(selectedTurn).includes("private-"));
  assert.equal((await detail(turnSnapshot, main, { to: dayOf(turnSnapshot, main).date })).unassigned.tokens, 7);
  const tomorrow = turnSnapshot.sessions.find(s => s.id === main).days.at(-1).date;
  const agentOnly = await detail(turnSnapshot, main, { from: tomorrow, to: tomorrow });
  assert.equal(agentOnly.total, 0);
  assert.equal(agentOnly.unassigned.tokens, 9);
  assert.equal((await detail(turnSnapshot, main, { to: tomorrow })).unassigned.tokens, 16);

  const mixed = uuid(base + 8200), same = uuid(base + 8210);
  await write(mixed, {}, start(8210, same) + event(8211, "turn_context", { turn_id: same, model: "alpha" })
    + idRecord(8220, mixed, same, "a", { total_tokens: 30, output_tokens: 2 }) + snapshot(8221, 30, 30)
    + idRecord(8230, mixed, same, "b", { total_tokens: 20, output_tokens: 2 }) + snapshot(8231, 20, 50)
    + idRecord(8240, mixed, same, "c", { total_tokens: 20, output_tokens: 2 }) + snapshot(8241, 20, 70));
  const midnight = uuid(base + 8500), overnight = uuid(base + 8510);
  await write(midnight, {}, start(8510, overnight)
    + timed(nextDay - 2000, nextDay - 6000, overnight)
    + idRecord(nextDay - 1900, midnight, overnight, "before", used(10, 0, 120))
    + timed(nextDay + 2000, nextDay + 1000, overnight)
    + idRecord(nextDay + 2100, midnight, overnight, "after", used(10, 0, 70)));
  const paging = uuid(base + 9000);
  const text = Array.from({ length: 25 }, (_, i) => {
    const at = 9100 + 10 * i, id = uuid(base + at);
    return start(at, id) + idRecord(at + 1, paging, id, "p" + i, used(12, 7, 5, 2));
  }).join("");
  await write(paging, {}, text + start(9800, uuid(base + 9800)));
  const pages = await refresh(11);
  const partial = dayOf(pages, mixed).billing;
  assert.deepEqual(partial.map(r => [r.incomplete ?? false, r.input, r.cached, r.output, r.requests]), [
    [false, 28, 27, 2, 1], [true, 36, 0, 4, 2],
  ], "one unique compatible snapshot can fill a record; ambiguous rows cannot hide a valid subtotal");
  assert.deepEqual((await detail(pages, mixed)).rows[0].billing, partial);
  const todayOnly = await detail(pages, midnight, { from: tomorrow, to: tomorrow });
  const spanning = pages.sessions.find(s => s.id === midnight).days;
  assert.deepEqual(spanning.map(d => d.mainTurns), [1, 0]);
  assert.deepEqual(spanning[1].continued, { [d.date]: 1 });
  assert.equal(todayOnly.rows[0].tokens, 80);
  assert.equal(todayOnly.rows[0].averageSpeed, 70, "the previous day's generation time is excluded");
  const entire = await detail(pages, midnight, { to: tomorrow });
  assert.equal(entire.rows[0].tokens, 210);
  assert.equal(entire.rows[0].averageSpeed, 38, "an overnight turn has exactly one generation total");
  assert.equal(entire.total, 1);
  const [page1, page2, otherPage] = await Promise.all([
    detail(pages, paging), detail(pages, paging, { offset: 20 }), detail(pages, main),
  ]);
  assert.equal(page1.total, 26, "retain a started question with no usage so far");
  assert.equal(page1.rows[0].tokens, 0);
  assert.equal(page1.rows.length, 20);
  assert.deepEqual(page2.rows.map(r => r.number), [6, 5, 4, 3, 2, 1]);
  assert.equal(otherPage.rows[0].tokens, combined.tokens);
  assert.equal([...page1.rows, ...page2.rows].reduce((a, b) => a + b.tokens, 0), dayOf(pages, paging).tokens);
  assert.ok(!JSON.stringify(pages).includes("averageSpeed"), "the initial payload does not include per-turn rows");
  const cancel = assert.rejects(detail(pages, paging), /cancelled/);
  await disposeDashboard();
  await cancel;
  assert.equal((await detail(pages, paging)).total, 26, "worker can recover after idle disposal");
  console.log("PASS: paged per-turn details, attribution, weighted speed, rate tiers, privacy and exact daily reconciliation");
} finally {
  await disposeDashboard();
  await fs.rm(home, { recursive: true, force: true });
}
