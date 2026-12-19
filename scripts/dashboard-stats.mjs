import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { parseLocalTokenUsageEvent, parseLocalTokenContextEvent } from "./usage-client.mjs";

const THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RELEVANT = /"(?:session_meta|turn_context|task_started|turn_started|token_usage_record|token_count|function_call|custom_tool_call)"/;
const WINDOW_DAYS = 30;
const SNAPSHOT_MS = 45_000;
const IDLE_MS = 75_000;
const cache = new Map();
const directories = new Map();
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;

// A replay can have fresh event timestamps. Only v7 IDs encode the original time.
function uuidTime(id, fallback) {
  return THREAD.test(id) && id[14] === "7" ? Number.parseInt(id.slice(0, 13).replace("-", ""), 16) : fallback;
}

// Per-response records and legacy token_count usually describe the same calls.
// First pair matching totals, then keep only unpaired legacy calls.
function mergeTokenRecords(records, fallback) {
  if (!records.length) return fallback;
  if (records.length >= fallback.length) return records;
  const outstanding = new Map();
  for (const record of records) outstanding.set(record.total, (outstanding.get(record.total) || 0) + 1);
  const rest = fallback.filter(record => {
    const n = outstanding.get(record.total);
    if (!n) return true;
    outstanding.set(record.total, n - 1);
    return false;
  });
  return [...records, ...rest.slice(records.length - fallback.length)];
}

function label(value, fallback) {
  if (typeof value !== "string" || !/^[\p{L}\p{N}_.:+-]{1,80}$/u.test(value) || /^sk-/i.test(value)
    || ["__proto__", "constructor", "prototype"].includes(value)) return fallback;
  return value;
}

function projectName(cwd) {
  if (typeof cwd !== "string" || !path.win32.isAbsolute(cwd)) return null;
  const last = path.win32.basename(cwd);
  return !last || /[\x00-\x1f]/.test(last) || /^sk-/i.test(last) ? null : last.slice(0, 100);
}

// Keep the directory listing until its contents change. A resumed session can
// append to a log in an old directory without changing the directory timestamp.
async function listFiles(dir, files, visited, stats) {
  try {
    const info = await lstat(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    visited.add(dir);
    let entry = directories.get(dir);
    // Discover newly restored archives on the first all-time request even on
    // file systems where rapid directory changes have identical timestamps.
    if (!entry || entry.mtime !== info.mtimeMs || (stats.allTime && !entry.allTime)) {
      entry = { mtime: info.mtimeMs, allTime: stats.allTime, names: await readdir(dir, { withFileTypes: true }) };
      directories.set(dir, entry);
    }
    for (const item of entry.names) {
      if (item.isDirectory()) await listFiles(path.join(dir, item.name), files, visited, stats);
      else if (item.isFile() && /\.jsonl$/i.test(item.name)) files.push(path.join(dir, item.name));
    }
  } catch (err) {
    if (err.code !== "ENOENT") stats.skipped++;
  }
}

function consume(state, line, item) {
  const p = item.payload ?? {};
  if (item.type === "session_meta") {
    if (state.header) return;
    state.header = true;
    const ctx = parseLocalTokenContextEvent(line);
    if (!THREAD.test(ctx?.sessionId)) return;
    state.id = ctx.sessionId;
    state.project = projectName(p.cwd);
    state.forkAt = ctx.forked ? uuidTime(state.id, ctx.timestamp ?? Infinity) : null;
    state.active = !ctx.forked;
    return;
  }
  if (!state.id) return;
  const at = Date.parse(item.timestamp);
  if (!Number.isFinite(at)) return;
  const start = item.type === "event_msg" && ["task_started", "turn_started"].includes(p.type);
  const owner = p.thread_id ?? p.threadId;
  const turn = label(p.turn_id ?? p.turnId, null);
  const e = item.type === "event_msg" && p.type === "token_count" ? parseLocalTokenUsageEvent(line) : null;
  // A fork can open with its parent's last cumulative reading. Capture this
  // baseline even if the owner or the original turn belongs to the parent.
  const previous = state.previous;
  if (e?.totalTokens != null) state.previous = e.totalTokens;
  if (owner && String(owner).toLowerCase() !== state.id) return;
  if (state.forkAt !== null && turn && uuidTime(turn, at) < state.forkAt) return;
  if (!state.active) {
    if (!turn || uuidTime(turn, at) < state.forkAt) return;
    state.active = true;
  }
  if (start || item.type === "turn_context") {
    state.turn = turn || (start ? "start-" + at : state.turn);
    state.project = projectName(p.cwd) ?? state.project;
    state.model = label(p.model, state.model);
  }
  if (e) {
    if (e.totalTokens !== null && e.totalTokens === previous) return;
    state.events.push({ kind: "snapshot", key: e.identity, at, turn: turn || state.turn,
      model: state.model, cumulative: e.totalTokens, total: e.tokens,
      input: e.inputTokens, cached: e.cachedInputTokens, output: e.outputTokens });
    return;
  }
  if (item.type === "token_usage_record") {
    const usage = p.usage;
    const total = count(usage?.total_tokens ?? usage?.totalTokens);
    if (total === null) return;
    const key = String(p.response_id || p.responseId || `${turn}:${at}:${total}`);
    state.events.push({ kind: "record", key, at, turn: turn || state.turn,
      model: label(p.model, state.model), total, input: count(usage.input_tokens ?? usage.inputTokens),
      cached: count(usage.cached_input_tokens ?? usage.cachedInputTokens),
      output: count(usage.output_tokens ?? usage.outputTokens) });
    return;
  }
  if (start) {
    state.events.push({ kind: "turn", at, key: turn || String(at) });
  } else if (item.type === "response_item" && ["function_call", "custom_tool_call"].includes(p.type)) {
    const tool = label(p.name, "未命名工具");
    const key = p.call_id || p.id;
    state.events.push({ kind: "call", at, tool, key: typeof key === "string" && key ? key : at + ":" + tool });
  }
}

// Never keep raw lines in the cache. Limit memory even for large images and tool
// output. If the writer stopped midway through a line, retry from its byte offset.
async function readLog(file, state, size) {
  const start = state.offset;
  if (start >= size) return start;
  let offset = start, lineStart = start, parts = [], oversized = false;
  const finishLine = partial => {
    if (oversized) return !partial;
    const line = (parts.length === 1 ? parts[0] : Buffer.concat(parts)).toString("utf8");
    const matches = RELEVANT.test(line);
    if (!partial && !matches) return true;
    let row;
    try { row = JSON.parse(line); } catch { return !partial; }
    if (row?.type && matches) consume(state, line, row);
    return true;
  };
  const stream = createReadStream(file, { start, end: size - 1, highWaterMark: 128 * 1024 });
  for await (const chunk of stream) {
    let from = 0;
    while (from < chunk.length) {
      const newline = chunk.indexOf(10, from);
      const end = newline < 0 ? chunk.length : newline;
      if (offset + end - lineStart > 4 * 1024 * 1024) oversized = true;
      if (!oversized) parts.push(chunk.subarray(from, end));
      if (newline < 0) break;
      finishLine(false);
      from = newline + 1;
      lineStart = offset + from;
      oversized = false;
      parts = [];
    }
    offset += chunk.length;
  }
  if (offset !== size) throw new Error("Log changed during read");
  return lineStart === offset || finishLine(true) ? offset : lineStart;
}

// A growing file may have been rewritten in place. Compare a small boundary
// before appending to an existing index. These bytes stay local to the reader.
async function logBoundary(file, end) {
  const handle = await open(file, "r");
  try {
    const bytes = Buffer.alloc(Math.min(end, 128));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, end - bytes.length);
    if (bytesRead !== bytes.length) throw new Error("Log changed during read");
    return createHash("sha256").update(bytes).digest("hex");
  } finally { await handle.close(); }
}

async function scan(file, cutoff) {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.mtimeMs < cutoff || !info.size) return null;
  const old = cache.get(file);
  const same = old && old.ino === info.ino && old.birth === info.birthtimeMs;
  if (same && old.size === info.size && old.mtime === info.mtimeMs) return old;
  const extend = same && info.size > old.size && old.boundary === await logBoundary(file, old.offset);
  const state = extend ? old : { offset: 0, events: [], model: "未记录模型", turn: "unknown" };
  state.summary = null;
  // Keep all events from files we already have to read. A resumed session can
  // span the cutoff, and expanding the range must not rescan a multi-GB log.
  state.offset = await readLog(file, state, info.size);
  state.boundary = await logBoundary(file, state.offset);
  Object.assign(state, { size: info.size, mtime: info.mtimeMs, ino: info.ino, birth: info.birthtimeMs });
  cache.set(file, state);
  return state;
}

function summarize(id, files, cutoff, now) {
  // Most sessions only have one log. Reuse their aggregated days until the
  // next append, local midnight or the next previously future-dated record.
  const single = files.length === 1 ? files[0] : null;
  const cached = single?.summary;
  if (cached?.cutoff === cutoff && now >= cached.at && now < cached.until) return cached.value;
  const rows = new Map(), turns = new Map(), seen = new Set();
  function day(at) {
    const d = new Date(at);
    const key = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");
    if (!rows.has(key)) rows.set(key, { date: key, tokens: 0, input: 0, cached: 0, output: 0,
      partsKnown: true, hours: Array(24).fill(0), turns: 0, tools: Object.create(null), models: Object.create(null) });
    return rows.get(key);
  }
  // Resume and archive files can contain both overlapping and disjoint history.
  // Merge by the first session_meta ID, then de-duplicate across all segments.
  const events = (single ? single.events : files.flatMap(file => file.events)).sort((a, b) => a.at - b.at);
  let previous = null, until = Infinity;
  for (const e of events) {
    if (e.at < cutoff) continue;
    if (e.at > now) { until = e.at; break; }
    const key = e.kind + ":" + e.key;
    if (seen.has(key)) continue;
    seen.add(key);
    if (e.kind === "turn") day(e.at).turns++;
    else if (e.kind === "call") {
      const tools = day(e.at).tools;
      tools[e.tool] = (tools[e.tool] || 0) + 1;
    } else {
      if (e.kind === "snapshot" && e.cumulative !== null) {
        if (previous === e.cumulative) continue;
        previous = e.cumulative;
      }
      if (!turns.has(e.turn)) turns.set(e.turn, { records: [], fallback: [] });
      const t = turns.get(e.turn);
      (e.kind === "record" ? t.records : t.fallback).push(e);
    }
  }
  for (const { records, fallback } of turns.values()) {
    for (const e of mergeTokenRecords(records, fallback)) {
      if (!e.total) continue;
      const row = day(e.at);
      row.tokens += e.total;
      row.hours[new Date(e.at).getHours()] += e.total;
      row.models[e.model] = (row.models[e.model] || 0) + e.total;
      if ([e.input, e.cached, e.output].every(Number.isSafeInteger) && e.cached <= e.input) {
        row.input += e.input;
        row.cached += e.cached;
        row.output += e.output;
      } else row.partsKnown = false;
    }
  }
  const project = files.sort((a, b) => b.mtime - a.mtime).find(f => f.project)?.project || "未指定项目";
  const value = { id, project, days: [...rows.values()].sort((a, b) => a.date.localeCompare(b.date)) };
  if (single) single.summary = { cutoff, at: now, until, value };
  return value;
}

async function collect(home, now, allTime) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - WINDOW_DAYS + 1);
  const cutoff = allTime ? -Infinity : start.getTime();
  const files = [], visited = new Set(), bySession = new Map();
  const result = { at: now, skipped: 0, sessions: [], allTime };
  for (const root of ["sessions", "archived_sessions"]) {
    await listFiles(path.join(home, root), files, visited, result);
  }
  for (const dir of directories.keys()) if (!visited.has(dir)) directories.delete(dir);
  const current = new Set(files);
  for (const file of cache.keys()) if (!current.has(file)) cache.delete(file);
  // Bound simultaneous reads when many multi-megabyte sessions change together.
  let index = 0;
  async function next() {
    while (index < files.length) {
      const file = files[index++];
      try {
        const state = await scan(file, cutoff);
        if (!state) cache.delete(file);
        if (!state?.id) continue;
        if (!bySession.has(state.id)) bySession.set(state.id, []);
        bySession.get(state.id).push(state);
      } catch {
        cache.delete(file);
        result.skipped++;
      }
    }
  }
  await Promise.all([next(), next(), next()]);
  for (const [id, entries] of bySession) {
    const session = summarize(id, entries, cutoff, now);
    if (session.days.length) result.sessions.push(session);
  }
  result.sessions.sort((a, b) => a.id.localeCompare(b.id));
  return result;
}

let active = null;

export function disposeDashboard() {
  const state = active;
  if (!state) return;
  active = null;
  clearTimeout(state.timer);
  state.reject?.(new Error("Dashboard scan cancelled"));
  return state.worker.terminate();
}

export async function dashboardSnapshot({
  home = process.env.CODEX_HOME || (process.env.USERPROFILE && path.join(process.env.USERPROFILE, ".codex")),
  now = Date.now(),
  allTime = false,
} = {}) {
  if (!home) return { at: now, skipped: 0, sessions: [], allTime };
  home = path.resolve(home);
  if (active && active.home !== home) disposeDashboard();
  if (!active) {
    const worker = new Worker(new URL(import.meta.url), { workerData: { dashboard: true, home } });
    const state = active = { worker, home };
    worker.on("message", data => {
      if (state !== active) return;
      state.snapshot = data;
      state.resolve(data);
      state.pending = state.resolve = state.reject = null;
      worker.unref();
      state.timer = setTimeout(disposeDashboard, IDLE_MS).unref();
    });
    const failed = () => {
      if (state !== active) return;
      state.reject?.(new Error("Dashboard worker stopped"));
      state.reject = null;
      disposeDashboard();
    };
    worker.on("error", failed);
    worker.on("exit", failed);
  }
  const state = active;
  // Multiple windows share a worker. If a 30-day scan is in progress, wait for
  // it before expanding the index, and share a single expansion among callers.
  while (state.pending) {
    await state.pending;
    if (state !== active) throw new Error("Dashboard scan cancelled");
  }
  const snapshot = state.snapshot;
  const age = now - snapshot?.at;
  if (age >= 0 && age < SNAPSHOT_MS && (!allTime || snapshot.allTime) &&
      new Date(now).toDateString() === new Date(snapshot.at).toDateString()) return snapshot;
  clearTimeout(state.timer);
  state.worker.ref();
  state.pending = new Promise((resolve, reject) => {
    state.resolve = resolve;
    state.reject = reject;
    state.worker.postMessage({ now, allTime: allTime || snapshot?.allTime === true });
  });
  return state.pending;
}

if (!isMainThread && workerData?.dashboard) {
  parentPort.on("message", async ({ now, allTime }) => parentPort.postMessage(await collect(workerData.home, now, allTime)));
} else if (isMainThread && process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.stdout.write(JSON.stringify(await dashboardSnapshot()));
}
