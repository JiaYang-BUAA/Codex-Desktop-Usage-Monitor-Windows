import { createHash } from "node:crypto";
import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { parseGenerationTiming, parseLocalTokenUsageEvent, parseLocalTokenContextEvent, turnAttribution } from "./usage-client.mjs";
import { addBilling, mergeBilling, reconcile, turnDetails } from "./usage/turns.mjs";

const THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RELEVANT = /"(?:session_meta|turn_context|task_started|turn_started|task_complete|turn_aborted|item_completed|token_usage_record|token_count|function_call|custom_tool_call)"/;
// Only the standard compact envelope identifies the event before decoding
// its body. Older logs omit ordinal. Other layouts use the full parser.
const EVENT_PREFIX = /^\{"timestamp":"[0-9T:.Z+-]+",(?:"ordinal":\d+,)?"type":"(?:(?:compacted|world_state)"|(?:response_item|event_msg)","payload":\{"type":"[a-z_]+")/;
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

// Codex appends renames to its local index. Read it once per snapshot so
// unchanged logs get new titles without ever falling back to message text.
async function sessionTitles(home, sessions) {
  const titles = new Map();
  if (!sessions.size) return titles;
  const file = path.join(home, "session_index.jsonl");
  try {
    if (!(await lstat(file)).isFile()) return titles;
    const handle = await open(file, "r");
    try {
      for await (const line of handle.readLines()) {
        let item;
        try { item = JSON.parse(line); } catch { continue; }
        const id = typeof item?.id === "string" && item.id.toLowerCase();
        if (!sessions.has(id) || typeof item.thread_name !== "string") continue;
        const name = item.thread_name.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
        if (name && !/\bsk-[a-z0-9_-]{8,}/i.test(name)) titles.set(id, name.slice(0, 240));
        else titles.delete(id);
      }
    } finally { await handle.close(); }
  } catch { /* The optional index may be missing or locked. Keep the IDs. */ }
  return titles;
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
    if (THREAD.test(ctx.agentParent) && ctx.agentParent !== state.id) state.agentParent = ctx.agentParent;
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
  const turn = label(p.turn_id ?? p.turnId, null)?.toLowerCase();
  const e = item.type === "event_msg" && p.type === "token_count" ? parseLocalTokenUsageEvent(line) : null;
  // A fork can open with its parent's last cumulative reading. Capture this
  // baseline even if the owner or the original turn belongs to the parent.
  const previous = state.previous;
  if (e?.totalTokens != null) {
    if (e.totalTokens < previous) state.epoch = (state.epoch ?? 0) + 1;
    state.previous = e.totalTokens;
  }
  if (owner && String(owner).toLowerCase() !== state.id) return;
  if (item.type === "event_msg" && p.type === "item_completed") {
    const timing = parseGenerationTiming(line);
    if (state.active && timing && turn && turn === state.turn) {
      state.events.push({ kind: "timing", at: timing.timestamp, turn, start: timing.start, message: timing.message });
    }
    return;
  }
  if (state.forkAt !== null && turn && uuidTime(turn, at) < state.forkAt) return;
  if (!state.active) {
    if (!turn || uuidTime(turn, at) < state.forkAt) return;
    state.active = true;
  }
  if (start || item.type === "turn_context") {
    const next = turn || (start ? "start-" + at : state.turn);
    if (next !== state.turn) state.model = "未记录模型";
    state.turn = next;
    state.project = projectName(p.cwd) ?? state.project;
    state.model = label(p.model, state.model);
    state.events.push({ kind: start ? "turn" : "context", at, key: next, turn: next, ...turnAttribution(p) });
    return;
  }
  const ownTurn = turn || state.turn;
  if (item.type === "event_msg" && ["task_complete", "turn_aborted"].includes(p.type)) {
    state.events.push({ kind: "end", at, turn: ownTurn, ...turnAttribution(p) });
    return;
  }
  if (e) {
    if (e.totalTokens !== null && e.totalTokens === previous) return;
    const key = state.agentParent && ownTurn !== "unknown" && e.totalTokens !== null
      ? `${ownTurn}:${state.epoch ?? 0}:${e.totalTokens}` : e.identity;
    state.events.push({ kind: "snapshot", key, at, turn: ownTurn,
      model: state.model, cumulative: e.totalTokens, total: e.tokens,
      input: e.inputTokens, cached: e.cachedInputTokens, output: e.outputTokens, reasoning: e.reasoningOutputTokens,
      ...turnAttribution(p) });
    return;
  }
  if (item.type === "token_usage_record") {
    const usage = p.usage;
    const total = count(usage?.total_tokens ?? usage?.totalTokens);
    if (total === null) return;
    const key = String(p.response_id || p.responseId || `${turn}:${at}:${total}`);
    state.events.push({ kind: "record", key, at, turn: ownTurn,
      model: label(p.model, ownTurn === state.turn ? state.model : "未记录模型"), total, input: count(usage.input_tokens ?? usage.inputTokens),
      cached: count(usage.cached_input_tokens ?? usage.cachedInputTokens),
      output: count(usage.output_tokens ?? usage.outputTokens),
      reasoning: count(usage.reasoning_output_tokens ?? usage.reasoningOutputTokens), ...turnAttribution(p) });
    return;
  }
  if (item.type === "response_item" && ["function_call", "custom_tool_call"].includes(p.type)) {
    const tool = label(p.name, "未命名工具");
    const key = p.call_id || p.id;
    state.events.push({ kind: "call", at, turn: ownTurn, tool, key: typeof key === "string" && key ? key : at + ":" + tool });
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
    // Ignore large tool results and images before joining split buffers.
    // Always parse an unfinished tail and preserve fork baseline detection.
    if (!partial && state.active && parts[0].length >= 256) {
      const prefix = EVENT_PREFIX.exec(parts[0].toString("latin1", 0, 128));
      if (prefix && !RELEVANT.test(prefix[0])) return true;
    }
    const line = (parts.length === 1 ? parts[0] : Buffer.concat(parts)).toString("utf8");
    const matches = RELEVANT.test(line);
    if (!partial && !matches) return true;
    let row;
    try { row = JSON.parse(line); } catch { return !partial; }
    if (row?.type && matches) consume(state, line, row);
    return true;
  };
  const buffer = Buffer.allocUnsafe(Math.min(size - start, 512 * 1024));
  const fileHandle = await open(file, "r");
  try {
    while (offset < size) {
      const { bytesRead } = await fileHandle.read(buffer, 0, Math.min(size - offset, buffer.length), offset);
      if (!bytesRead) throw new Error("Log changed during read");
      const chunk = buffer.subarray(0, bytesRead);
      for (let from = 0; from < bytesRead;) {
        const newline = chunk.indexOf(10, from);
        const end = newline < 0 ? bytesRead : newline;
        if (offset + end - lineStart > 4 * 1024 * 1024) oversized = true;
        if (!oversized) {
          const part = chunk.subarray(from, end);
          // Only a split line must survive the next read into this buffer.
          parts.push(newline < 0 && offset + end < size ? Buffer.from(part) : part);
        }
        if (newline < 0) break;
        finishLine(false);
        from = newline + 1;
        lineStart = offset + from;
        oversized = false;
        parts.length = 0;
      }
      offset += bytesRead;
    }
  } finally {
    await fileHandle.close();
  }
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

function emptyDay(date) {
  return { date, tokens: 0, input: 0, cached: 0, output: 0,
    partsKnown: true, hours: Array(24).fill(0), turns: 0, mainTurns: 0,
    tools: Object.create(null), models: Object.create(null), billing: new Map() };
}

function sortedDays(rows) {
  return [...rows.values()].map(d => ({ ...d, billing: [...d.billing.values()] }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function summarize(id, files, cutoff, now) {
  // Most sessions only have one log. Reuse their aggregated days until the
  // next append, local midnight or the next previously future-dated record.
  const single = files.length === 1 ? files[0] : null;
  const cached = single?.summary;
  if (cached?.cutoff === cutoff && now >= cached.at && now < cached.until) return cached.value;
  const rows = new Map(), starts = new Map();
  function day(at) {
    const d = new Date(at);
    const key = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");
    if (!rows.has(key)) rows.set(key, emptyDay(key));
    return rows.get(key);
  }
  const { until, turns } = reconcile(files, cutoff, now, e => {
    if (e.kind === "turn") {
      const row = day(e.at);
      row.turns++;
      row.mainTurns++;
      starts.set(e.turn, row.date);
    } else if (e.kind === "call") {
      const tools = day(e.at).tools;
      tools[e.tool] = (tools[e.tool] || 0) + 1;
    }
  });
  for (const [turn, batch] of turns) {
    let previousDate = starts.get(turn);
    for (const e of batch) {
      if (!e.total) continue;
      const row = day(e.at);
      if (turn !== "unknown" && previousDate !== row.date) {
        if (!previousDate) row.mainTurns++;
        else if (previousDate < row.date) {
          // Count this turn once if the selected range excludes its last
          // active day. No per-turn IDs are needed in the overview.
          row.continued ??= {};
          row.continued[previousDate] = (row.continued[previousDate] || 0) + 1;
        }
        previousDate = row.date;
      }
      addBilling(row.billing, e);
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
  const value = { id, project, days: sortedDays(rows) };
  if (single) single.summary = { cutoff, at: now, until, value };
  return value;
}

// Only explicit thread_spawn links identify agents. Ordinary forks and
// conversations sharing a title stay independent, even in restored logs.
function conversations(bySession) {
  const parents = new Map(), groups = new Map();
  for (const [id, files] of bySession) {
    const links = new Set(files.map(f => f.agentParent).filter(Boolean));
    if (links.size === 1) parents.set(id, links.values().next().value);
  }
  for (const id of bySession.keys()) {
    let root = id;
    const seen = new Set();
    while (bySession.has(parents.get(root))) {
      if (seen.has(root)) { root = id; break; }
      seen.add(root);
      root = parents.get(root);
    }
    if (!groups.has(root)) groups.set(root, []);
    if (root !== id) groups.get(root).push(id);
  }
  return groups;
}

// Merge after de-duplication, preserving individual counters and original
// dates. Never mutate the per-thread day objects cached by summarize().
function conversationDays(main, agents) {
  if (!agents.length) return main.days;
  const days = new Map();
  for (const session of [main, ...agents]) {
    for (const d of session.days) {
      if (!days.has(d.date)) days.set(d.date, { ...emptyDay(d.date), agentTokens: 0 });
      const row = days.get(d.date);
      if (session !== main) row.agentTokens += d.tokens;
      else {
        row.mainTurns = d.mainTurns;
        if (d.continued) row.continued = d.continued;
      }
      for (const item of d.billing) mergeBilling(row.billing, item);
      for (const key of ["tokens", "input", "cached", "output", "turns"]) row[key] += d[key];
      row.partsKnown &&= d.partsKnown;
      for (let h = 0; h < 24; h++) row.hours[h] += d.hours[h];
      for (const key of ["tools", "models"]) {
        for (const [name, n] of Object.entries(d[key])) row[key][name] = (row[key][name] || 0) + n;
      }
    }
  }
  return sortedDays(days);
}

// Only the worker keeps the session-to-file index and the last expanded
// conversation. A new snapshot invalidates both in one operation.
let indexView;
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
  const titles = await sessionTitles(home, bySession);
  const thread = id => summarize(id, bySession.get(id), cutoff, now);
  const groups = conversations(bySession);
  for (const [id, children] of groups) {
    const main = thread(id);
    const days = conversationDays(main, children.map(thread));
    if (days.length) result.sessions.push({ id, project: main.project, title: titles.get(id), days });
  }
  indexView = { bySession, groups, cutoff, now };
  result.sessions.sort((a, b) => a.id.localeCompare(b.id));
  return result;
}

function pageOfTurns({ sessionId, from, to, offset, limit }) {
  const { bySession, groups, cutoff, now } = indexView;
  const key = sessionId + ":" + from + ":" + to;
  if (!groups.has(sessionId)) return { total: 0, offset: 0, rows: [] };
  if (indexView.last?.key !== key) {
    const children = groups.get(sessionId).map(id => bySession.get(id));
    indexView.last = { key, ...turnDetails(bySession.get(sessionId), children, cutoff, now, from, to) };
  }
  const { rows, unassigned } = indexView.last;
  return { total: rows.length, offset, rows: rows.slice(offset, offset + limit), ...(unassigned && { unassigned }) };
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

export function dashboardSnapshot(options) {
  return readDashboard(options);
}

export function dashboardTurns({ sessionId, from, to, offset = 0, limit = 20, ...options } = {}) {
  const date = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value));
  if (typeof sessionId !== "string" || !THREAD.test(sessionId) || !date(from) || !date(to) || from > to
    || !Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return Promise.reject(new Error("Invalid turn selection"));
  }
  return readDashboard(options, { sessionId: sessionId.toLowerCase(), from, to, offset, limit });
}

async function readDashboard({
  home = process.env.CODEX_HOME || (process.env.USERPROFILE && path.join(process.env.USERPROFILE, ".codex")),
  now = Date.now(),
  allTime = false,
} = {}, detail) {
  if (!home) return detail ? { total: 0, offset: 0, rows: [] } : { at: now, skipped: 0, sessions: [], allTime };
  home = path.resolve(home);
  if (active && active.home !== home) disposeDashboard();
  if (!active) {
    const worker = new Worker(new URL(import.meta.url), { workerData: { dashboard: true, home } });
    const state = active = { worker, home };
    worker.on("message", ({ snapshot, turns }) => {
      if (state !== active) return;
      if (snapshot) state.snapshot = snapshot;
      state.resolve(turns || snapshot);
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
  const fresh = age >= 0 && age < SNAPSHOT_MS && (!allTime || snapshot.allTime)
    && new Date(now).toDateString() === new Date(snapshot.at).toDateString();
  if (fresh && !detail) return snapshot;
  clearTimeout(state.timer);
  state.worker.ref();
  state.pending = new Promise((resolve, reject) => {
    state.resolve = resolve;
    state.reject = reject;
    state.worker.postMessage({ now, allTime: allTime || snapshot?.allTime === true, scan: !fresh, detail });
  });
  return state.pending;
}

if (!isMainThread && workerData?.dashboard) {
  parentPort.on("message", async ({ now, allTime, scan, detail }) => {
    const snapshot = scan ? await collect(workerData.home, now, allTime) : null;
    parentPort.postMessage({ snapshot, turns: detail ? pageOfTurns(detail) : null });
  });
} else if (isMainThread && process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.stdout.write(JSON.stringify(await dashboardSnapshot()));
}
