import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import { parseLocalTokenUsageEvent, parseLocalTokenContextEvent } from "./usage-client.mjs";

const THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const safeName = (value, fallback = null) => typeof value === "string"
  && /^[\w.+:-]{1,80}$/.test(value) && !/^sk-/i.test(value) ? value : fallback;
const fields = ["total", "input", "cached", "output", "reasoning"];
const blank = () => Object.fromEntries(fields.map(k => [k, 0]));
function add(a, b) {
  for (const k of fields) a[k] = a[k] === null || b[k] === null ? null : count(a[k] + b[k]);
}
function increment(map, key, n = 1) { map.set(key, (map.get(key) || 0) + n); }
function rank(map) { return [...map].sort((a, b) => b[1] - a[1]); }

// Replayed turns have fresh log timestamps. Only version 7 UUIDs have a
// creation timestamp; parsing an arbitrary identifier can hide valid usage.
export function uuidTime(id, fallback) {
  return THREAD.test(id) && id[14] === "7" ? Number.parseInt(id.slice(0, 13).replace("-", ""), 16) : fallback;
}

export function parseUsageRecord(row, threadId) {
  if (row?.type !== "token_usage_record") return null;
  const p = row.payload;
  const at = Date.parse(row.timestamp);
  const owner = p?.thread_id ?? p?.threadId;
  if (!Number.isFinite(at) || (owner && String(owner).toLowerCase() !== String(threadId).toLowerCase())) return null;
  const usage = p?.usage;
  const total = count(usage?.total_tokens ?? usage?.totalTokens);
  if (total === null) return null;
  const turnId = safeName(p.turn_id ?? p.turnId);
  const key = String(p.response_id || p.responseId || `${turnId}:${at}:${total}`);
  return { key, at, turnId, model: safeName(p.model), total,
    input: count(usage.input_tokens ?? usage.inputTokens),
    cached: count(usage.cached_input_tokens ?? usage.cachedInputTokens),
    output: count(usage.output_tokens ?? usage.outputTokens),
    reasoning: count(usage.reasoning_output_tokens ?? usage.reasoningOutputTokens) };
}

// Both streams normally describe the same calls. Where a turn contains only
// some per-response records, pair totals first, then reserve unmatched slots
// for the remaining authoritative records. Never add the two streams together.
export function mergeTokenRecords(records, fallback) {
  if (!records.length) return fallback;
  if (records.length >= fallback.length) return records;
  const outstanding = new Map();
  for (const record of records) increment(outstanding, record.total);
  const rest = fallback.filter(record => {
    if (!outstanding.get(record.total)) return true;
    increment(outstanding, record.total, -1);
    return false;
  });
  return [...records, ...rest.slice(records.length - fallback.length)];
}

// Never keep raw lines in the cache. Limit memory even for large images and tool
// output. If the writer stopped midway through a line, retry from its byte offset.
const relevant = /"(?:session_meta|turn_context|task_started|turn_started|task_complete|turn_complete|turn_aborted|item_completed|token_usage_record|token_count|compacted|additional_tools|function_call|custom_tool_call|function_call_output|custom_tool_call_output)"/;
export async function readContextLines(file, start, size, consume, filter = relevant) {
  if (start >= size) return start;
  let offset = start, lineStart = start, parts = [], oversized = false;
  const finishLine = partial => {
    if (oversized) return !partial;
    const line = (parts.length === 1 ? parts[0] : Buffer.concat(parts)).toString("utf8");
    const matches = filter.test(line);
    if (!partial && !matches) return true;
    let row;
    try { row = JSON.parse(line); } catch { return !partial; }
    if (row?.type && matches) consume(line, row);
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
export async function logBoundary(file, end) {
  const handle = await fs.open(file, "r");
  try {
    const bytes = Buffer.alloc(Math.min(end, 128));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, end - bytes.length);
    if (bytesRead !== bytes.length) throw new Error("Log changed during read");
    return createHash("sha256").update(bytes).digest("hex");
  } finally { await handle.close(); }
}

const labels = { UserMessage:"用户消息", AgentMessage:"模型回复", Reasoning:"模型思考", CommandExecution:"命令执行", McpToolCall:"工具调用", Extension:"扩展调用", FileChange:"文件变更", ImageView:"图像查看", WebSearch:"搜索" };
function commandName(command) {
  const token = Array.isArray(command) ? command[0] : String(command || "").match(/^\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/)?.slice(1).find(Boolean);
  const name = path.win32.basename(String(token || "")).replace(/\.(exe|cmd|bat|ps1)$/i, "");
  return safeName(name, "其他命令");
}

export function analyzeContext(threadId) {
  const turns = new Map(), seenRecords = new Set(), seenFallback = new Set();
  const seenItems = new Set(), seenCalls = new Set(), seenResults = new Set(), seenContext = new Set();
  const items = new Map(), timing = new Map(), tools = new Map(), commands = new Map(), contextEvents = [];
  let active, model, previousTotal, forkAt, forkReady, headerSeen, wrongFile;
  let capacity = null, compactions = 0, additions = 0, skillReads = 0, updatedAt = null;

  function beginFile() {
    active = "unknown";
    model = "未记录";
    previousTotal = forkAt = null;
    forkReady = true;
    headerSeen = wrongFile = false;
  }
  beginFile();

  function turn(id = active) {
    if (!turns.has(id)) turns.set(id, { id, model, startedAt: null, completedAt: null,
      durationMs: null, firstTokenMs: null, records: [], fallback: [], tools: 0 });
    return turns.get(id);
  }

  function consume(line, row) {
    if (!row) {
      try { row = JSON.parse(line); } catch { return; }
    }
    if (!row || wrongFile) return;
    const p = row.payload || {}, at = Date.parse(row.timestamp);
    if (row.type === "session_meta") {
      if (headerSeen) return; // Later headers can be copied from ancestors.
      headerSeen = true;
      const ctx = parseLocalTokenContextEvent(line);
      if (ctx?.sessionId && ctx.sessionId !== threadId.toLowerCase()) {
        wrongFile = true;
        return;
      }
      if (ctx?.forked) {
        forkReady = false;
        forkAt = uuidTime(ctx.sessionId, ctx.timestamp);
      }
      capacity = count(p.context_window) ?? capacity;
      return;
    }
    if (!Number.isFinite(at)) return;
    const owner = p.thread_id ?? p.threadId;
    if (owner && String(owner).toLowerCase() !== threadId.toLowerCase()) return;
    const id = safeName(p.turn_id ?? p.turnId);
    const event = row.type === "event_msg" ? p.type : null;
    const start = event === "task_started" || event === "turn_started";
    const isContext = row.type === "turn_context";
    const isUsage = event === "token_count";
    const usage = isUsage ? parseLocalTokenUsageEvent(line) : null;
    // Establish the replay baseline before skipping copied usage. A new turn
    // can start with the last snapshot from the inherited parent.
    const previous = previousTotal;
    if (usage?.totalTokens != null && !seenFallback.has(usage.identity)) previousTotal = usage.totalTokens;
    if (forkAt !== null && id && uuidTime(id, at) < forkAt) return;
    if (!forkReady) {
      if (!id || !Number.isFinite(forkAt) || uuidTime(id, at) < forkAt) return;
      forkReady = true;
    }
    updatedAt = Math.max(updatedAt || 0, at);
    if (start || isContext) {
      active = id || (start ? "start-" + at : active);
      model = safeName(p.model, model);
      const t = turn();
      t.model = model;
      if (start) t.startedAt ??= at;
      capacity = count(p.model_context_window) ?? capacity;
      return;
    }
    if (row.type === "token_usage_record") {
      const record = parseUsageRecord(row, threadId);
      if (!record || seenRecords.has(record.key)) return;
      seenRecords.add(record.key);
      const t = turn(record.turnId || active);
      const { key, turnId, ...values } = record;
      if (record.model) t.model = record.model;
      t.records.push({ ...values, model: t.model });
      return;
    }
    if (isUsage) {
      capacity = count(p.info?.model_context_window ?? p.tokenUsage?.modelContextWindow) ?? capacity;
      if (!usage || seenFallback.has(usage.identity) || (usage.totalTokens !== null && usage.totalTokens === previous)) return;
      seenFallback.add(usage.identity);
      const t = turn(id || active);
      t.fallback.push({ at, model: t.model, total: usage.tokens, input: usage.inputTokens,
        cached: usage.cachedInputTokens, output: usage.outputTokens, reasoning: usage.reasoningOutputTokens });
      return;
    }
    if (["task_complete", "turn_complete", "turn_aborted"].includes(event)) {
      const t = turn(id || active);
      t.completedAt = at;
      t.durationMs = count(p.duration_ms ?? p.durationMs) ?? t.durationMs;
      t.firstTokenMs = count(p.time_to_first_token_ms ?? p.timeToFirstTokenMs) ?? t.firstTokenMs;
      return;
    }
    if (row.type === "compacted" || (row.type === "response_item" && p.type === "additional_tools")) {
      const compact = row.type === "compacted";
      const key = compact ? "c:" + (p.window_number ?? p.windowNumber ?? at) : "a:" + (p.id ?? at);
      if (seenContext.has(key)) return;
      seenContext.add(key);
      if (compact) compactions++; else additions++;
      contextEvents.push({ at, type: compact ? "上下文压缩" : "新增工具定义", turn: id || active });
      return;
    }
    if (row.type === "response_item") {
      const key = String(p.call_id || p.id || at + ":" + p.name);
      if (["function_call", "custom_tool_call"].includes(p.type)) {
        if (seenCalls.has(key)) return;
        seenCalls.add(key);
        increment(tools, safeName(p.name, "未命名工具"));
        turn(id || active).tools++;
        const args = typeof p.arguments === "string" ? p.arguments : typeof p.input === "string" ? p.input : "";
        if (/SKILL\.md/i.test(args) && /(Get-Content|cat\s|read_file|read_file_lines|type\s)/i.test(args)) skillReads++;
      }
      if (["function_call_output", "custom_tool_call_output"].includes(p.type) && !seenResults.has(key)) {
        seenResults.add(key);
        increment(items, "工具结果");
      }
      return;
    }
    if (event === "item_completed") {
      const it = p.item || {}, type = it.type;
      if (!type) return;
      const key = String(it.id || id + ":" + type + ":" + at);
      if (seenItems.has(key)) return;
      seenItems.add(key);
      const label = Object.hasOwn(labels, type) ? labels[type] : "其他事件";
      increment(items, label);
      const started = count(p.started_at_ms), ended = count(p.completed_at_ms);
      if (started !== null && ended !== null && ended >= started) increment(timing, label, ended - started);
      if (type === "CommandExecution") increment(commands, commandName(it.command));
    }
  }

  function finish() {
    const timeline = [], summaries = [], totals = blank(), models = new Map();
    let elapsed = 0, elapsedKnown = 0, firstToken = 0, firstTokenCount = 0, exact = 0, fallback = 0;
    for (const t of turns.values()) {
      const records = mergeTokenRecords(t.records, t.fallback);
      if (!records.length && t.startedAt === null && t.completedAt === null && t.tools === 0) continue;
      const total = blank();
      exact += t.records.length;
      fallback += records.length - t.records.length;
      for (const r of records) {
        add(total, r);
        add(totals, r);
        increment(models, r.model, r.total);
        timeline.push({ ...r, turn: t.id });
      }
      if (t.durationMs !== null) { elapsed += t.durationMs; elapsedKnown++; }
      if (t.firstTokenMs !== null) { firstToken += t.firstTokenMs; firstTokenCount++; }
      summaries.push({ id: t.id, model: t.model, startedAt: t.startedAt, completedAt: t.completedAt,
        durationMs: t.durationMs, firstTokenMs: t.firstTokenMs, requests: records.length, tools: t.tools, ...total });
    }
    timeline.sort((a,b) => a.at - b.at);
    summaries.sort((a,b) => (a.startedAt || a.completedAt || 0) - (b.startedAt || b.completedAt || 0));
    const last = timeline.at(-1);
    return { threadId, status: "ready", updatedAt, totals, turnCount: summaries.length, requestCount: timeline.length,
      exact, fallback, toolCount: seenCalls.size, skillReads, compactions, additions,
      elapsedMs: elapsedKnown ? elapsed : null, meanFirstTokenMs: firstTokenCount ? Math.round(firstToken / firstTokenCount) : null,
      capacity, lastInput: last?.input ?? null, lastModel: last?.model ?? model,
      items: rank(items), timing: rank(timing), tools: rank(tools), commands: rank(commands), models: rank(models),
      timeline: timeline.slice(-300), turns: summaries.slice(-100), contextEvents: contextEvents.slice(-100) };
  }
  return { consume, finish, beginFile, get wrongFile() { return wrongFile; } };
}

const cache = new Map(), pending = new Map();
const unavailable = threadId => ({ threadId, status: "unavailable", reason: "当前会话没有可读取的本机日志" });
async function locate(dir, pattern, result) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await locate(file, pattern, result);
    else if (entry.isFile() && pattern.test(entry.name)) result.push(file);
  }
}

// The injector supplies paths from LocalCodexTokenTracker, never from the UI.
// Standalone callers may omit them. Only a changed file set or rewritten log
// needs a full replay; regular updates consume the newly appended bytes.
export async function sessionContextSnapshot(threadId, home, knownFiles) {
  if (typeof threadId !== "string" || !THREAD.test(threadId)) return null;
  const id = threadId.toLowerCase();
  const base = home || process.env.CODEX_HOME || path.join(process.env.USERPROFILE || "", ".codex");
  const root = !home && process.env.CODEX_USAGE_SESSION_ROOT || path.join(base, "sessions");
  const roots = [root, path.join(base, "archived_sessions")].map(dir => path.resolve(dir));
  const key = roots.join("\0") + "\0" + id;
  if (pending.has(key)) return pending.get(key);
  const request = (async () => {
    const previous = cache.get(key);
    let paths = [], checkedAt = previous?.checkedAt ?? 0;
    if (knownFiles != null) {
      paths = [...new Set([knownFiles].flat().filter(file => typeof file === "string" && /\.jsonl$/i.test(file))
        .map(file => path.resolve(file)).filter(file => roots.some(dir => file.startsWith(dir + path.sep))))];
    } else if (previous && Date.now() - checkedAt < 15_000) {
      paths = previous.files.map(f => f.path);
    } else {
      const pattern = new RegExp(`(?:^|-)${id}(?:_[a-f0-9-]{36})?\\.jsonl$`, "i");
      for (const dir of roots) await locate(dir, pattern, paths);
      checkedAt = Date.now();
    }
    const files = [];
    for (const file of paths) {
      const info = await fs.lstat(file).catch(() => null);
      if (info?.isFile()) files.push({ path: file, size: info.size, mtime: info.mtimeMs, ino: info.ino, birth: info.birthtimeMs });
    }
    files.sort((a,b) => a.birth - b.birth || a.path.localeCompare(b.path));
    const previousFiles = previous?.files;
    let same = files.length === previousFiles?.length && files.every((file, index) => {
      const old = previousFiles[index];
      if (old.path !== file.path || old.ino !== file.ino || old.birth !== file.birth) return false;
      if (index === files.length - 1 && file.size > old.size) return true;
      return file.size === old.size && file.mtime === old.mtime;
    });
    if (same && files.at(-1)?.size === previousFiles.at(-1)?.size) {
      previous.checkedAt = checkedAt;
      return previous.value;
    }
    if (same) same = previous.boundary === await logBoundary(files.at(-1).path, previous.offset);
    const analyzer = same ? previous.analyzer : analyzeContext(id);
    let offset = same ? previous.offset : 0;
    for (const info of same ? files.slice(-1) : files) {
      if (!same) { analyzer.beginFile(); offset = 0; }
      offset = await readContextLines(info.path, offset, info.size, analyzer.consume);
      if (analyzer.wrongFile) {
        cache.delete(key);
        return unavailable(id);
      }
    }
    const value = files.length ? analyzer.finish() : unavailable(id);
    const boundary = files.length ? await logBoundary(files.at(-1).path, offset) : null;
    cache.delete(key);
    cache.set(key, { files, analyzer, offset, value, checkedAt, boundary });
    if (cache.size > 4) cache.delete(cache.keys().next().value);
    return value;
  })().catch(() => {
    cache.delete(key);
    return unavailable(id);
  }).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}
