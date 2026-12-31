import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import newsLink from "../assets/usage-news-link.cjs";
import { UsageHistory, quotaWindowId } from "./usage/history.mjs";
import { ResetNotices } from "./usage/reset-notices.mjs";
import { CreditLedger, creditBalance, creditMetric } from "./usage/credits.mjs";
import {
  LOCAL_TOKEN_ACTIVE_SCAN_MS,
  LOCAL_TOKEN_IDLE_SCAN_MS,
  LOCAL_TOKEN_ACTIVE_WINDOW_MS,
  LOCAL_TOKEN_RECONCILE_MS,
  localTokenNextScanDelay,
  watchSessionLogs,
} from "./usage/scheduling.mjs";

const DEFAULT_REFRESH_MS = 120_000;
const LOCAL_TOKEN_COUNTER_SCHEMA_VERSION = 8;
// Large or long-offline sessions fall back to replaying logs on provider resolution.
const MAX_UNCLASSIFIED_EVENTS = 32768;
const LOCAL_TOKEN_READ_CHUNK_BYTES = 4 * 1024 * 1024;
const TOKEN_COUNT_MARKER = Buffer.from('"token_count"', "utf8");
const TOKEN_RECORD_MARKER = Buffer.from('"token_usage_record"', "utf8");
const TURN_CONTEXT_MARKER = Buffer.from('"turn_context"', "utf8");
const THREAD_SETTINGS_MARKER = Buffer.from('"thread_settings_applied"', "utf8");
const SESSION_META_MARKER = Buffer.from('"session_meta"', "utf8");
const CONTEXT_COMPACTED_MARKER = Buffer.from('"type":"compacted"', "utf8");
const TASK_COMPLETE_MARKER = Buffer.from('"task_complete"', "utf8");
const TASK_STARTED_MARKER = Buffer.from('"task_started"', "utf8");
const AGENT_MESSAGE_MARKER = Buffer.from('"AgentMessage"', "utf8");
const REASONING_MARKER = Buffer.from('"Reasoning"', "utf8");
// In very short replies a single buffered chunk and protocol tokens dominate the estimate.
const MIN_SPEED_SAMPLE_MS = 1000;
const RESPONSE_ITEM_MARKER = Buffer.from('"response_item"', "utf8");
const EXECUTION_ACTIVITY_WINDOW_MS = 5 * 60 * 1000;
const TURN_ABORTED_MARKER = Buffer.from('"turn_aborted"', "utf8");
const SESSION_STATUS_VALUES = new Set(["running", "completed", "quota-paused", "paused"]);
const LOCAL_QUOTA_LIVE_WINDOW_MS = 60_000;
const OFFICIAL_MODEL_PROVIDER_ID = "openai";
const REQUEST_TIMEOUT_MS = 12000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const RESET_FORECAST_URL = "https://codex.gussuriworks.com/api/current?locale=zh";
export const RESET_FORECAST_REFRESH_MS = 5 * 60 * 1000;
export const TIBO_ACTIVITY_REFRESH_MS = RESET_FORECAST_REFRESH_MS;

async function readLimitedResponseText(response, label, limit = MAX_RESPONSE_BYTES) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > limit) throw new Error(`${label} 响应过大`);
  if (!response.body?.getReader) {
    const body = new Uint8Array(await response.arrayBuffer());
    if (body.byteLength > limit) throw new Error(`${label} 响应过大`);
    return new TextDecoder().decode(body);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > limit) {
        await reader.cancel().catch(() => {});
        throw new Error(`${label} 响应过大`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

export function parseAppServerLine(line) {
  const text = String(line ?? "").trim();
  if (!text) return null;
  const value = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("App-server message must be a JSON object.");
  return value;
}

function clampPercent(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : null;
}

function labelWindow(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return "主";
  if (minutes >= 6 * 24 * 60 && minutes <= 8 * 24 * 60) return "7天";
  if (minutes % 60 === 0 && minutes < 24 * 60) return `${minutes / 60}小时`;
  if (minutes < 60) return `${minutes}m`;
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}天`;
  return `${Math.round(minutes / 60)}小时`;
}

function normalizeWindow(window, snapshot, position) {
  if (!window || typeof window !== "object") return null;
  const usedPercent = clampPercent(window.usedPercent);
  if (usedPercent === null) return null;
  const duration = Number.isFinite(Number(window.windowDurationMins)) ? Number(window.windowDurationMins) : null;
  const resetsAt = readTokenField(window, "resetsAt") || null;
  return {
    label: labelWindow(duration),
    remainingPercent: 100 - usedPercent,
    windowDurationMins: duration,
    resetsAt,
    limitId: typeof snapshot?.limitId === "string" ? snapshot.limitId : null,
    position,
  };
}

function windowsFromSnapshot(snapshot) {
  return [
    normalizeWindow(snapshot?.primary, snapshot, "primary"),
    normalizeWindow(snapshot?.secondary, snapshot, "secondary"),
  ].filter(Boolean);
}

function localStartOfDay(timestamp) {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function localDateKey(now) {
  const date = now instanceof Date ? now : new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function readTokenField(value, camelCase, snakeCase = camelCase) {
  const field = value?.[camelCase] ?? value?.[snakeCase];
  if (typeof field !== "number" && !(typeof field === "string" && field.trim())) return null;
  const number = Number(field);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function normalizeProviderId(value) {
  return typeof value === "string" && value.trim() ? value.trim().toLowerCase() : null;
}

function normalizeLocalId(value) {
  return typeof value === "string" && value.trim() ? value.trim().toLowerCase() : null;
}

// A reused agent can work on many different answers in the same conversation.
// Only carry the attribution IDs, never prompts or tool arguments.
export function turnAttribution(payload) {
  const link = payload.turn_attribution ?? payload.turnAttribution;
  const rootTurnId = normalizeLocalId(payload.root_turn_id ?? payload.rootTurnId ?? link?.root_turn_id ?? link?.rootTurnId);
  const parentTurnId = normalizeLocalId(link?.parent_turn_id ?? link?.parentTurnId ?? payload.parent_turn_id ?? payload.parentTurnId);
  return { ...(rootTurnId && { rootTurnId }), ...(parentTurnId && { parentTurnId }) };
}

export function conversationTokenDelta(current, previous) {
  if (!Number.isSafeInteger(current) || current < 0) return null;
  if (!Number.isSafeInteger(previous) || previous < 0) return current;
  return current >= previous ? current - previous : 0;
}

export function sessionTokenDelta(current, previous) {
  if (!Number.isSafeInteger(current) || current < 0) return null;
  if (!Number.isSafeInteger(previous) || previous < 0 || current < previous) return current;
  return current - previous;
}

function uuidV7Timestamp(value) {
  const compact = String(value ?? "").trim().toLowerCase().replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/.test(compact)) return null;
  const timestamp = Number.parseInt(compact.slice(0, 12), 16);
  return Number.isSafeInteger(timestamp) ? timestamp : null;
}

export function parseLocalTokenContextEvent(line) {
  const text = String(line ?? "");
  if (!text.includes('"turn_context"')
    && !text.includes('"thread_settings_applied"')
    && !text.includes('"session_meta"')) return null;
  let item;
  try { item = JSON.parse(text); } catch { return null; }
  const timestamp = Date.parse(String(item?.timestamp ?? ""));
  if (item?.type === "session_meta") {
    const payload = item?.payload;
    if (!payload || typeof payload !== "object") return null;
    const source = payload?.source;
    const spawn = source?.subagent?.thread_spawn;
    const agentParent = normalizeLocalId(spawn?.parent_thread_id);
    const parentThreadId = normalizeLocalId(payload.parent_thread_id) || normalizeLocalId(payload.forked_from_id);
    const agentName = spawn?.agent_nickname || payload.agent_nickname || spawn?.agent_role || payload.agent_role;
    return {
      kind: "session",
      timestamp: Number.isFinite(timestamp) ? timestamp : null,
      sessionId: normalizeLocalId(payload?.id ?? payload?.session_id),
      parentThreadId,
      ...(agentParent ? {
        agentParent,
        agentName: typeof agentName === "string" ? agentName.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 48) : "",
      } : {}),
      modelProvider: normalizeProviderId(payload?.model_provider ?? payload?.modelProvider),
      forked: Boolean(parentThreadId || (source && typeof source === "object" && source?.subagent)),
    };
  }
  if (item?.type === "turn_context") {
    const turnId = normalizeLocalId(item?.payload?.turn_id ?? item?.payload?.turnId);
    return turnId ? {
      kind: "turn",
      timestamp: Number.isFinite(timestamp) ? timestamp : null,
      turnId,
      ...turnAttribution(item.payload),
    } : null;
  }
  if (item?.type === "event_msg" && item?.payload?.type === "thread_settings_applied") {
    const settings = item?.payload?.thread_settings ?? item?.payload?.threadSettings;
    const modelProvider = normalizeProviderId(
      settings?.model_provider_id
      ?? settings?.modelProviderId
      ?? settings?.model_provider
      ?? settings?.modelProvider,
    );
    return modelProvider ? {
      kind: "settings",
      timestamp: Number.isFinite(timestamp) ? timestamp : null,
      modelProvider,
    } : null;
  }
  return null;
}

export function parseLocalContextCompactionEvent(line) {
  const text = String(line ?? "");
  if (!text.includes('"type":"compacted"')) return null;
  let item;
  try { item = JSON.parse(text); } catch { return null; }
  if (item?.type !== "compacted") return null;
  const windowNumber = Number(item?.payload?.window_number ?? item?.payload?.windowNumber);
  if (!Number.isSafeInteger(windowNumber) || windowNumber < 1) return null;
  const timestamp = Date.parse(String(item?.timestamp ?? ""));
  return {
    timestamp: Number.isFinite(timestamp) ? timestamp : null,
    windowNumber,
  };
}

export function parseUsageLimitResetAt(message, observedAt = Date.now()) {
  const text = String(message ?? "");
  const match = text.match(/try again at\s+(.+?)(?:\.(?:\s|$)|$)/i);
  if (!match) return null;
  const value = match[1].trim().replace(/(\d+)(?:st|nd|rd|th)\b/gi, "$1");
  const timeOnly = value.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (timeOnly) {
    const date = new Date(observedAt);
    if (!Number.isFinite(date.getTime())) return null;
    let hour = Number(timeOnly[1]) % 12;
    if (timeOnly[3].toUpperCase() === "PM") hour += 12;
    date.setHours(hour, Number(timeOnly[2]), 0, 0);
    if (date.getTime() <= Number(observedAt)) date.setDate(date.getDate() + 1);
    return date.getTime();
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseLocalQuotaExceededEvent(line) {
  return quotaExceededFromCompletion(parseLocalTaskCompleteEvent(line));
}

function quotaExceededFromCompletion(complete) {
  if (!complete || complete.errorInfo !== "usage_limit_exceeded") return null;
  const resetAt = parseUsageLimitResetAt(complete.errorMessage, complete.timestamp);
  return {
    timestamp: complete.timestamp,
    turnId: complete.turnId,
    resetAt,
    eventId: createHash("sha256").update(`${complete.turnId || "unknown"}:${complete.timestamp}:${resetAt || 0}`).digest("hex").slice(0, 32),
  };
}

export function parseLocalTaskCompleteEvent(line) {
  const text = String(line ?? "");
  if (!text.includes('"task_complete"')) return null;
  let item;
  try { item = JSON.parse(text); } catch { return null; }
  const payload = item?.payload;
  if (item?.type !== "event_msg" || payload?.type !== "task_complete") return null;
  const timestamp = Date.parse(String(item?.timestamp ?? ""));
  if (!Number.isFinite(timestamp)) return null;
  const turnId = normalizeLocalId(payload?.turn_id ?? payload?.turnId);
  return {
    timestamp,
    turnId,
    ...turnAttribution(payload),
    durationMs: Number.isSafeInteger(payload?.duration_ms) && payload.duration_ms >= 0 ? payload.duration_ms : null,
    firstTokenMs: Number.isSafeInteger(payload.time_to_first_token_ms) && payload.time_to_first_token_ms >= 0
      ? payload.time_to_first_token_ms : null,
    failed: payload.error != null,
    errorInfo: typeof payload?.error?.codex_error_info === "string" ? payload.error.codex_error_info : null,
    errorMessage: typeof payload?.error?.message === "string" ? payload.error.message : null,
  };
}

export function parseGenerationTiming(line) {
  if (!line.includes('"item_completed"') || !(line.includes('"AgentMessage"') || line.includes('"Reasoning"'))) return null;
  let row;
  try { row = JSON.parse(line); } catch { return null; }
  const p = row?.payload;
  if (row?.type !== "event_msg" || p?.type !== "item_completed") return null;
  const message = p.item?.type === "AgentMessage" && ["commentary", "final_answer"].includes(p.item.phase);
  if (!message && p.item?.type !== "Reasoning") return null;
  const turnId = normalizeLocalId(p.turn_id);
  const start = p.started_at_ms, end = p.completed_at_ms;
  if (!turnId || !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end < start) return null;
  // Never retain message content. The outer JSONL timestamp alone cannot measure streaming time.
  const content = p.content_token_count ?? p.item.content_token_count;
  return { threadId: normalizeLocalId(p.thread_id), turnId, timestamp: end, start, message,
    final: message && p.item.phase === "final_answer", content: message && Number.isSafeInteger(content) && content > 0 ? content : null };
}

export function parseLocalTaskStartedEvent(line) {
  const text = String(line ?? "");
  if (!text.includes('"task_started"')) return null;
  let item;
  try { item = JSON.parse(text); } catch { return null; }
  const timestamp = Date.parse(String(item?.timestamp ?? ""));
  if (item?.type !== "event_msg" || item?.payload?.type !== "task_started" || !Number.isFinite(timestamp)) return null;
  const turnId = normalizeLocalId(item.payload.turn_id ?? item.payload.turnId);
  return turnId ? { timestamp, turnId, ...turnAttribution(item.payload) } : null;
}

export function parseLocalTurnAbortedEvent(line) {
  const text = String(line ?? "");
  if (!text.includes('"turn_aborted"')) return null;
  let item;
  try { item = JSON.parse(text); } catch { return null; }
  const payload = item?.payload;
  if (item?.type !== "event_msg" || payload?.type !== "turn_aborted") return null;
  const timestamp = Date.parse(String(item?.timestamp ?? ""));
  if (!Number.isFinite(timestamp)) return null;
  return {
    timestamp,
    turnId: normalizeLocalId(payload?.turn_id ?? payload?.turnId),
    durationMs: Number.isSafeInteger(payload?.duration_ms) && payload.duration_ms >= 0 ? payload.duration_ms : null,
    reason: typeof payload?.reason === "string" ? payload.reason.slice(0, 64) : null,
  };
}

export function parseLocalTokenUsageEvent(line, expectedDate = null, observeCredits = null) {
  const text = String(line ?? "");
  if (!text.includes('"token_count"')) return null;
  let item;
  try { item = JSON.parse(text); } catch { return null; }
  const payload = item?.payload;
  if (payload?.type !== "token_count") return null;
  const timestamp = Date.parse(String(item?.timestamp ?? ""));
  if (!Number.isFinite(timestamp)) return null;
  const date = localDateKey(timestamp);
  if (expectedDate && date !== expectedDate) return null;
  const last = payload?.info?.last_token_usage ?? payload?.tokenUsage?.last ?? null;
  const tokens = readTokenField(last, "totalTokens", "total_tokens");
  const total = payload?.info?.total_token_usage ?? payload?.tokenUsage?.total ?? null;
  const totalTokens = readTokenField(total, "totalTokens", "total_tokens");
  // A balance-only token_count can supply the opening sample before any usage.
  observeCredits?.(timestamp, payload.rate_limits ?? payload.rateLimits, tokens, totalTokens);
  if (tokens === null) return null;
  const totalInputTokens = readTokenField(total, "inputTokens", "input_tokens");
  const totalCachedInputTokens = readTokenField(total, "cachedInputTokens", "cached_input_tokens");
  const inputTokens = readTokenField(last, "inputTokens", "input_tokens");
  const cachedInputTokens = readTokenField(last, "cachedInputTokens", "cached_input_tokens");
  return {
    date,
    timestamp,
    tokens,
    totalTokens,
    totalInputTokens,
    totalCachedInputTokens,
    inputTokens,
    cachedInputTokens,
    outputTokens: readTokenField(last, "outputTokens", "output_tokens"),
    reasoningOutputTokens: readTokenField(last, "reasoningOutputTokens", "reasoning_output_tokens"),
    identity: createHash("sha256").update(text).digest("hex").slice(0, 32),
  };
}

// Per-response records and legacy token_count usually describe the same calls.
// First pair matching totals, then keep only unpaired legacy calls.
export function mergeTokenRecords(records, fallback, field = "total") {
  if (!records.length) return fallback;
  if (records.length >= fallback.length) return records;
  const outstanding = new Map();
  for (const record of records) outstanding.set(record[field], (outstanding.get(record[field]) || 0) + 1);
  const rest = fallback.filter(record => {
    const n = outstanding.get(record[field]);
    if (!n) return true;
    outstanding.set(record[field], n - 1);
    return false;
  });
  return [...records, ...rest.slice(records.length - fallback.length)];
}

function parseResponseUsage(line) {
  let item;
  try { item = JSON.parse(line); } catch { return null; }
  if (item?.type !== "token_usage_record") return null;
  const p = item.payload;
  const timestamp = Date.parse(item.timestamp);
  const total = p?.usage?.total_tokens ?? p?.usage?.totalTokens;
  if (!Number.isFinite(timestamp) || !Number.isSafeInteger(total) || total < 0) return null;
  const turnId = normalizeLocalId(p.turn_id ?? p.turnId);
  return { timestamp, turnId, threadId: normalizeLocalId(p.thread_id ?? p.threadId), total,
    outputTokens: readTokenField(p.usage, "outputTokens", "output_tokens"),
    reasoningOutputTokens: readTokenField(p.usage, "reasoningOutputTokens", "reasoning_output_tokens"),
    key: String(p.response_id || p.responseId || `${turnId}:${timestamp}:${total}`) };
}

function resolveCodexHome() {
  return process.env.CODEX_HOME
    ? path.resolve(process.env.CODEX_HOME)
    : process.env.USERPROFILE
      ? path.join(process.env.USERPROFILE, ".codex")
      : null;
}

function resolveLocalTokenSessionRoot(explicit) {
  if (explicit) return path.resolve(explicit);
  const codexHome = resolveCodexHome();
  return codexHome ? path.join(codexHome, "sessions") : null;
}

function resolveAuthStatePath() {
  const codexHome = resolveCodexHome();
  return codexHome ? path.join(codexHome, "auth.json") : null;
}

function authStateRevision(filePath) {
  if (!filePath) return "unavailable";
  try {
    // Only inspect file metadata. Credentials remain owned by the Codex CLI.
    const stat = statSync(filePath, { bigint: true });
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  } catch (error) {
    if (error?.code === "ENOENT") return "missing";
    throw new Error("无法检查 Codex 登录状态是否变化", { cause: error });
  }
}

// Bind recovery to this confirmed subscription/login generation without
// opening credentials, persisting e-mail, or treating the plan as identity.
function resumeAccountKey(accountResponse, revision) {
  const account = accountResponse?.account;
  if (!["chatgpt", "chatgptauthtokens"].includes(String(account?.type || "").toLowerCase())) return null;
  const ids = [account.accountId, account.workspaceId, account.id].map(x => typeof x === "string" ? x.trim() : "");
  const email = typeof account.email === "string" ? account.email.trim().toLowerCase() : "";
  const marker = revision && !["missing", "unavailable"].includes(revision) ? revision : "";
  // A workspace can contain multiple users; one user may belong to several
  // workspaces. A login marker scopes an otherwise incomplete identity.
  const identified = ids[0] || ids[2] || (ids[1] && email);
  if (!identified && !marker) return null;
  const identity = identified ? ["account", ...ids, email] : ["login", marker, ids[1], email];
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

function firstLoginBoundary(revision, observedAt) {
  // Metadata is dev:ino:size:mtimeNs:ctimeNs. With no local marker, only
  // events observed after the first confirmed account read can be attributed.
  const match = /:(\d+):(\d+)$/.exec(revision || "");
  if (!match) return observedAt;
  const changedAt = Math.ceil(Math.max(Number(match[1]), Number(match[2])) / 1e6);
  return changedAt > 0 && changedAt <= observedAt ? changedAt : observedAt;
}

function buildResumeQuota(response, accountKey, observedAt) {
  if (!accountKey) return null;
  // Inspect the unmerged RPC response, never the UI's placeholders, rounded
  // percentages, sparse notifications, or legacy model-specific fallback.
  const s = response?.rateLimitsByLimitId?.codex ?? response?.rateLimits;
  if (!s || (s.limitId && s.limitId !== "codex")) return null;
  const windows = [];
  for (const w of [s.primary, s.secondary]) {
    if (!w) continue;
    const id = quotaWindowId(w.windowDurationMins);
    if (!id || windows.some(other => other.id === id) || !Number.isFinite(w.usedPercent)
      || w.usedPercent < 0 || w.usedPercent > 100) return null;
    windows.push({ id, remainingPercent: 100 - w.usedPercent,
      resetsAt: Number.isSafeInteger(w.resetsAt) && w.resetsAt > 0 ? w.resetsAt : null });
  }
  return windows.length ? { accountKey, observedAt, windows } : null;
}

function resolveLocalTokenCounterPath(explicit) {
  if (explicit) return path.resolve(explicit);
  return process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, "CodexUsageMonitor", "official-token-counter.json")
    : null;
}

function loadLocalTokenCounter(counterPath, date) {
  const empty = {
    todayTokens: 0,
    seenEvents: [],
    officialLifetimeTokens: null,
    officialLifetimeCheckpointAt: null,
    officialLifetimePendingTokens: 0,
    officialLifetimeSeenEvents: [],
    officialLast7DaysTokens: null,
    officialLast7DaysCheckpointAt: null,
    officialLast7DaysPendingTokens: 0,
    officialLast7DaysSeenEvents: [],
  };
  if (!counterPath || !existsSync(counterPath)) return empty;
  try {
    const value = JSON.parse(readFileSync(counterPath, "utf8"));
    if (![6, 7, LOCAL_TOKEN_COUNTER_SCHEMA_VERSION].includes(value?.schemaVersion)) return empty;
    const sameDate = value?.dailyDate === date;
    const todayTokens = sameDate && Number.isSafeInteger(value?.todayTokens) && value.todayTokens >= 0
      ? value.todayTokens
      : 0;
    const seenEvents = sameDate && Array.isArray(value?.seenEvents)
      ? value.seenEvents.filter((item) => typeof item === "string" && item.length > 0 && item.length <= 160)
      : [];
    const lifetime = value?.schemaVersion >= 7
      && value?.officialLifetime && typeof value.officialLifetime === "object"
      ? value.officialLifetime
      : null;
    const last7Days = value?.schemaVersion === LOCAL_TOKEN_COUNTER_SCHEMA_VERSION
      && value?.officialLast7Days && typeof value.officialLast7Days === "object"
      ? value.officialLast7Days
      : null;
    const officialLifetimeTokens = Number.isSafeInteger(lifetime?.baseTokens) && lifetime.baseTokens >= 0
      ? lifetime.baseTokens
      : null;
    const officialLifetimeCheckpointAt = officialLifetimeTokens !== null
      && Number.isFinite(Number(lifetime?.checkpointAt))
      && Number(lifetime.checkpointAt) >= 0
      ? Number(lifetime.checkpointAt)
      : null;
    const officialLifetimePendingTokens = officialLifetimeTokens !== null
      && Number.isSafeInteger(lifetime?.pendingTokens)
      && lifetime.pendingTokens >= 0
      ? lifetime.pendingTokens
      : 0;
    const officialLifetimeSeenEvents = officialLifetimeTokens !== null && Array.isArray(lifetime?.seenEvents)
      ? lifetime.seenEvents.filter((item) => typeof item === "string" && item.length > 0 && item.length <= 160)
      : [];
    const officialLast7DaysTokens = Number.isSafeInteger(last7Days?.baseTokens) && last7Days.baseTokens >= 0
      ? last7Days.baseTokens
      : null;
    const officialLast7DaysCheckpointAt = officialLast7DaysTokens !== null
      && Number.isFinite(Number(last7Days?.checkpointAt))
      && Number(last7Days.checkpointAt) >= 0
      ? Number(last7Days.checkpointAt)
      : null;
    const officialLast7DaysPendingTokens = officialLast7DaysTokens !== null
      && Number.isSafeInteger(last7Days?.pendingTokens)
      && last7Days.pendingTokens >= 0
      ? last7Days.pendingTokens
      : 0;
    const officialLast7DaysSeenEvents = officialLast7DaysTokens !== null && Array.isArray(last7Days?.seenEvents)
      ? last7Days.seenEvents.filter((item) => typeof item === "string" && item.length > 0 && item.length <= 160)
      : [];
    return {
      todayTokens,
      seenEvents,
      tokenAccountKey: typeof value.tokenAccountKey === "string" ? value.tokenAccountKey : null,
      creditReadings: value.creditReadings,
      officialLifetimeTokens,
      officialLifetimeCheckpointAt,
      officialLifetimePendingTokens,
      officialLifetimeSeenEvents,
      officialLast7DaysTokens,
      officialLast7DaysCheckpointAt,
      officialLast7DaysPendingTokens,
      officialLast7DaysSeenEvents,
    };
  } catch {
    return empty;
  }
}

function saveLocalTokenCounter(counterPath, date, todayTokens, seenEvents, officialLifetime, officialLast7Days, now, tokenAccountKey, creditReadings) {
  if (!counterPath || !Number.isSafeInteger(todayTokens) || todayTokens < 0) return;
  mkdirSync(path.dirname(counterPath), { recursive: true });
  const temporaryPath = `${counterPath}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify({
    schemaVersion: LOCAL_TOKEN_COUNTER_SCHEMA_VERSION,
    dailyDate: date,
    mode: "official-conversation-raw",
    todayTokens,
    tokenAccountKey: tokenAccountKey ?? null,
    creditReadings,
    seenEvents: [...seenEvents].sort(),
    officialLifetime: officialLifetime?.baseTokens === null || officialLifetime?.baseTokens === undefined
      ? null
      : {
          baseTokens: officialLifetime.baseTokens,
          checkpointAt: officialLifetime.checkpointAt,
          pendingTokens: officialLifetime.pendingTokens,
          seenEvents: [...officialLifetime.seenEvents].sort(),
        },
    officialLast7Days: officialLast7Days?.baseTokens === null || officialLast7Days?.baseTokens === undefined
      ? null
      : {
          baseTokens: officialLast7Days.baseTokens,
          checkpointAt: officialLast7Days.checkpointAt,
          pendingTokens: officialLast7Days.pendingTokens,
          seenEvents: [...officialLast7Days.seenEvents].sort(),
        },
    updatedAt: new Date(now).toISOString(),
  }, null, 2)}\n`, "utf8");
  renameSync(temporaryPath, counterPath);
}

function sessionThreadIdFromPath(filePath) {
  return path.basename(filePath).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i)?.[1]?.toLowerCase() || null;
}

// A resumed parent can have children in an older date directory. Read just
// the owning header once per file, never the copied headers in fork history.
function readSessionHeader(file, buffer) {
  const fd = openSync(file, "r");
  try {
    let used = 0;
    while (used < buffer.length) {
      const n = readSync(fd, buffer, used, Math.min(32768, buffer.length - used), used);
      if (!n) return null;
      const end = buffer.subarray(used, used + n).indexOf(10);
      if (end >= 0) {
        const header = parseLocalTokenContextEvent(buffer.toString("utf8", 0, used + end));
        return header?.kind === "session" ? header : {};
      }
      used += n;
    }
    return null;
  } finally { closeSync(fd); }
}

function indexSubagent(children, header) {
  const { agentParent, sessionId, agentName } = header;
  if (!agentParent || !sessionId || agentParent === sessionId) return;
  if (!children.has(agentParent)) children.set(agentParent, new Map());
  children.get(agentParent).set(sessionId, agentName);
}

function* descendants(children, roots) {
  const seen = new Set(roots);
  for (const parent of seen) {
    for (const [id, name] of children.get(parent) || []) {
      if (seen.has(id)) continue;
      seen.add(id);
      yield { id, name };
    }
  }
}

function discoverRecentSessionFiles(root, dayStart, trackedThreadIds, previousHeaders) {
  const headers = new Map(), children = new Map();
  const files = new Set();
  const directories = new Map();
  if (!root || !existsSync(root)) return { files: [], directories, headers, children };
  const buffer = Buffer.allocUnsafe(256 * 1024);
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop();
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
      directories.set(directory, { modifiedAt: statSync(directory).mtimeMs,
        names: entries.map(entry => entry.name).sort().join("\0") });
    } catch { continue; }
    for (const entry of entries) {
      const candidate = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(candidate);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".jsonl")) continue;
      try {
        const filenameThreadIds = entry.name.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [];
        const info = statSync(candidate);
        if (info.mtimeMs >= dayStart
          || filenameThreadIds.some((id) => trackedThreadIds.has(id.toLowerCase()))) files.add(candidate);
        const cached = previousHeaders?.get(candidate);
        if (!cached && !trackedThreadIds.size && !files.has(candidate)) continue;
        const header = cached?.birthtimeMs === info.birthtimeMs ? cached : readSessionHeader(candidate, buffer);
        if (header) {
          header.birthtimeMs = info.birthtimeMs;
          headers.set(candidate, header);
          indexSubagent(children, header);
        }
      } catch {}
    }
  }
  const tracked = new Set(trackedThreadIds);
  for (const { id } of descendants(children, trackedThreadIds)) tracked.add(id);
  for (const [file, header] of headers) {
    if (tracked.has(header.sessionId)) files.add(file);
  }
  return { files: [...files].sort(), directories, headers, children };
}

// Only a tracked conversation triggers full header discovery. Reuse that
// snapshot across polls, including when multiple windows share the tracker.
function weeklyAgentStarts(discovery, now, date) {
  const { headers, agentSummary: cached } = discovery;
  if (cached && cached.date === date && cached.size === headers.size
    && now >= cached.at && now < cached.next) return cached.value;
  // Both seven-day windows share six dates. Count the eight local dates
  // once, then drop the oldest date or today for the respective window.
  const first = new Date(now);
  first.setDate(first.getDate() - 7);
  first.setHours(0, 0, 0, 0);
  const starts = new Map();
  let known = false;
  for (const { sessionId, agentParent, timestamp } of headers.values()) {
    if (!sessionId) continue;
    known = true;
    if (!agentParent || agentParent === sessionId) continue;
    // A rotated log may have a much later header than the logical agent.
    const created = (sessionId.replaceAll("-", "")[12] === "7" ? uuidV7Timestamp(sessionId) : null) ?? timestamp;
    if (Number.isFinite(created) && created < (starts.get(sessionId) ?? Infinity)) starts.set(sessionId, created);
  }
  const daily = new Map();
  let next = Infinity;
  for (const at of starts.values()) {
    if (at < first.getTime()) continue;
    if (at > now) { next = Math.min(next, at); continue; }
    const day = localDateKey(at);
    daily.set(day, (daily.get(day) || 0) + 1);
  }
  const summarize = excluded => {
    let count = 0, days = 0, peak = 0;
    for (const [day, total] of daily) {
      if (day === excluded) continue;
      count += total;
      days++;
      peak = Math.max(peak, total);
    }
    return { count, days, peak };
  };
  const value = known ? { ...summarize(localDateKey(first)), previous: summarize(date) } : null;
  discovery.agentSummary = { date, size: headers.size, at: now, next, value };
  return value;
}

function sameAgentCounts(a, b) {
  return a?.count === b?.count && a?.days === b?.days && a?.peak === b?.peak;
}

function sessionDirectoriesChanged(discovery, root, now) {
  const { directories, files } = discovery;
  if (!directories.size) return Boolean(root && existsSync(root));
  const date = new Date(now);
  const recentPath = root && path.join(root, String(date.getFullYear()),
    String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0"));
  const watched = new Set([root, recentPath,
    recentPath && path.dirname(recentPath),
    root && path.join(root, String(date.getFullYear())), ...files.map(file => path.dirname(file))]);
  for (const [directory, { modifiedAt, names }] of directories) {
    try {
      if (statSync(directory).mtimeMs !== modifiedAt) return true;
      if (watched.has(directory) && readdirSync(directory).sort().join("\0") !== names) return true;
    } catch { return true; }
  }
  return false;
}

function readAppendedUsageLines(filePath, fileState, onLine) {
  let handle = null;
  let appendedBytes = 0;
  try {
    const { size, mtimeMs } = statSync(filePath);
    // Rollouts are appended. Do not reopen idle files or reread the same
    // unfinished line on every tick. A short read is retried on the next scan.
    if (size === fileState.offset || (size === fileState.partialSize && mtimeMs === fileState.partialMtime)) return 0;
    handle = openSync(filePath, "r");
    if (size < fileState.offset) fileState.offset = 0;
    let readPosition = fileState.offset;
    const initialPosition = readPosition;
    const pending = [];
    let pendingBytes = 0;
    while (readPosition < size) {
      const length = Math.min(LOCAL_TOKEN_READ_CHUNK_BYTES, size - readPosition);
      const chunk = Buffer.allocUnsafe(length);
      const bytesRead = readSync(handle, chunk, 0, length, readPosition);
      if (!bytesRead) break;
      readPosition += bytesRead;
      const current = chunk.subarray(0, bytesRead);
      let lineStart = 0;
      for (let index = current.indexOf(0x0A); index >= 0; index = current.indexOf(0x0A, lineStart)) {
        let line = current.subarray(lineStart, index);
        if (pendingBytes) {
          // Large tool outputs can span many chunks. Join once, at the newline.
          pending.push(line);
          line = Buffer.concat(pending, pendingBytes + line.length);
          pending.length = 0;
          pendingBytes = 0;
        }
        if (line.at(-1) === 0x0D) line = line.subarray(0, -1);
        if (line.indexOf(RESPONSE_ITEM_MARKER) >= 0
          || line.indexOf(TOKEN_COUNT_MARKER) >= 0
          || line.indexOf(TOKEN_RECORD_MARKER) >= 0
          || line.indexOf(TURN_CONTEXT_MARKER) >= 0
          || line.indexOf(THREAD_SETTINGS_MARKER) >= 0
          || line.indexOf(SESSION_META_MARKER) >= 0
          || line.indexOf(CONTEXT_COMPACTED_MARKER) >= 0
          || line.indexOf(TASK_COMPLETE_MARKER) >= 0
          || line.indexOf(TASK_STARTED_MARKER) >= 0
          || line.indexOf(AGENT_MESSAGE_MARKER) >= 0
          || line.indexOf(REASONING_MARKER) >= 0
          || line.indexOf(TURN_ABORTED_MARKER) >= 0) {
          onLine(line.toString("utf8"));
        }
        lineStart = index + 1;
      }
      if (lineStart < bytesRead) {
        pending.push(current.subarray(lineStart));
        pendingBytes += bytesRead - lineStart;
      }
    }
    fileState.offset = readPosition - pendingBytes;
    fileState.partialSize = pendingBytes && readPosition === size ? size : null;
    fileState.partialMtime = mtimeMs;
    appendedBytes = Math.max(0, readPosition - initialPosition);
  } finally {
    if (handle !== null) closeSync(handle);
  }
  return appendedBytes;
}

function emptyCacheUsage() {
  return { inputTokens: 0, cachedInputTokens: 0, incomplete: false };
}

// Merge raw counts, never percentages. Missing cache fields cannot be treated as misses.
function addCacheUsage(sum, usage) {
  const { inputTokens, cachedInputTokens } = usage || {};
  if (usage?.incomplete || !Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(cachedInputTokens)
    || cachedInputTokens < 0 || cachedInputTokens > inputTokens || !Number.isSafeInteger(sum.inputTokens + inputTokens)) {
    sum.incomplete = true;
    return;
  }
  sum.inputTokens += inputTokens;
  sum.cachedInputTokens += cachedInputTokens;
}

function cacheRate(usage) {
  return usage?.inputTokens > 0 ? 100 * usage.cachedInputTokens / usage.inputTokens : null;
}

function cacheBreakdown(main, agents, hasSubagents) {
  if (!main && !hasSubagents) return null;
  const total = { ...agents };
  addCacheUsage(total, main);
  return {
    hasSubagents,
    subagentRate: agents.incomplete ? null : cacheRate(agents),
    combinedRate: total.incomplete ? null : cacheRate(total),
    incomplete: total.incomplete,
  };
}

function linkedAgentTurn(scope, turnId, turn, events) {
  if (!scope) return false;
  if (turn.rootTurnId !== scope.id && !scope.linked.has(turn.parentTurnId)) {
    // An overlapping timestamp alone cannot identify which answer paid for a turn.
    if (!turn.rootTurnId && !turn.parentTurnId &&
        events.some(e => e.timestamp >= scope.start && e.timestamp <= scope.end)) scope.unattributed = true;
    return false;
  }
  if ((turn.startAt ?? turn.contextAt) > scope.end) return false;
  scope.linked.add(turnId);
  return true;
}

function peakAgentConcurrency(scope, turns) {
  const points = [];
  for (const [id, turn] of turns) {
    const from = turn.startAt ?? (turn.durationMs != null ? turn.endAt - turn.durationMs : null);
    const live = scope.live && !turn.ended && scope.end - turn.activityAt <= EXECUTION_ACTIVITY_WINDOW_MS;
    if (turn.incomplete || from == null || (turn.endAt == null && !live)) return null;
    const start = Math.max(from, scope.start ?? from);
    const end = Math.min(turn.endAt ?? scope.end, scope.end);
    if (end <= start) return null;
    points.push([start, 1, id], [end, -1, id]);
  }
  // End before start at the same timestamp. A reused agent counts only once.
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let peak = 0;
  const active = new Map();
  for (const [, delta, id] of points) {
    const count = (active.get(id) || 0) + delta;
    if (count) active.set(id, count);
    else active.delete(id);
    peak = Math.max(peak, active.size);
  }
  return peak || null;
}

// Match one response's tokens to its own generation intervals. The response
// record can precede tool execution, while the snapshot can arrive much later.
// Either closes the batch; neither timestamp is a start or an end of generation.
export function generationSamples(timing, records, snapshots, onShortBatch) {
  const samples = [];
  if (!timing?.length) return samples;
  let ranges = [], blocked = false, dispatched = false, timedReasoning = false;
  const reset = () => {
    ranges = [];
    blocked = dispatched = timedReasoning = false;
  };
  const ordered = [...timing, ...records, ...snapshots].sort((a, b) => a.timestamp - b.timestamp);
  for (const e of ordered) {
    if (e.start != null) {
      // An older tool request may have no usage at all. Never carry its
      // interval across a tool result into the next response.
      if (dispatched) reset();
      if (e.timestamp > e.start) {
        ranges.push([e.start, e.timestamp]);
        timedReasoning ||= !e.message;
      }
    } else if (e.call) {
      // Tool arguments are generated before the call is dispatched. A pure
      // call without a timed item has no reliable start, so omit the batch.
      const last = ranges.at(-1);
      if (!last || dispatched) blocked = true;
      else last[1] = e.timestamp;
    } else if (e.boundary) {
      dispatched = true;
    } else {
      // A legacy log can expose only the message interval, even when the
      // response also charged reasoning tokens. Do not time those as text.
      const tokens = e.outputTokens - (timedReasoning ? 0 : e.reasoningOutputTokens ?? 0);
      // A buffered message and its tool call may be logged milliseconds apart.
      // Reject the whole batch for speed only, before it can skew a later rate.
      if (!blocked && ranges.length && Number.isSafeInteger(tokens) && tokens > 0) {
        if (generationTime(ranges) >= MIN_SPEED_SAMPLE_MS) samples.push({ ranges, tokens, timestamp: e.timestamp });
        else onShortBatch?.();
      }
      reset();
    }
  }
  return samples;
}

// Only overlapping intervals belonging to the same Agent share a clock.
function generationTime(ranges) {
  let duration = 0, end = -Infinity;
  for (const [a, b] of ranges.sort((x, y) => x[0] - y[0])) {
    if (b > end) duration += b - Math.max(a, end);
    end = Math.max(end, b);
  }
  return duration;
}

export function outputRate(samples) {
  let tokens = 0;
  const ranges = [];
  for (const sample of samples) {
    tokens += sample.tokens;
    for (const range of sample.ranges) ranges.push(range);
  }
  const duration = generationTime(ranges);
  if (!duration || !Number.isSafeInteger(tokens)) return { tokens: null, durationMs: null, rate: null };
  return { tokens, durationMs: duration, rate: tokens * 1000 / duration };
}

// A cold read has no screen history. Use the last known stop (including
// entering a tool wait), not the order in which usage snapshots arrived.
function generationReading(turn, samples, rate, active, cutoff) {
  const at = samples.at(-1).ranges.at(-1)[1];
  const stop = turn?.waitingSince ?? turn?.endAt;
  return { at, rate, active, through: stop >= at && stop <= cutoff ? stop : at };
}

// A dimmed reading is for display only. Retain it across changes in tool
// status until a new sample arrives or a measured Agent becomes active.
function sumGenerating(readings, held) {
  let sum = 0, latest = 0, at = -Infinity, through = -Infinity;
  for (const reading of readings) {
    if (reading.active) sum += reading.rate;
    at = Math.max(at, reading.at);
    if (reading.through > through) { through = reading.through; latest = 0; }
    if (reading.through === through) latest += reading.rate;
  }
  if (!latest) return null;
  return { at, active: sum > 0, rate: sum || (held?.at === at ? held.rate : latest) };
}

function turnRates(turn, readings, mainSamples, mainRate, mainActive) {
  const subagents = sumGenerating(readings, turn?.lastRates?.subagents);
  if (mainRate > 0 && mainSamples.length) {
    readings.push(generationReading(turn, mainSamples, mainRate, mainActive, Infinity));
  }
  const combined = sumGenerating(readings, turn?.lastRates?.combined);
  if (turn) turn.lastRates = { combined, subagents };
  return { combinedRate: combined?.rate ?? null, subagentRate: subagents?.rate ?? null,
    combinedActive: Boolean(combined?.active), subagentActive: Boolean(subagents?.active) };
}

function liveTurnSpeeds(active, sample, now) {
  const durationMs = now - active.startAt;
  const main = outputRate(sample?.samples || []);
  // Usage is emitted in batches, not per streamed token. A usage timestamp
  // without a preceding assistant message only bounds the first-token time.
  const messageAt = sample?.firstMessageAt;
  const upperBound = sample?.firstUsageAt != null && (messageAt == null || sample.firstUsageAt < messageAt);
  const firstAt = upperBound ? sample.firstUsageAt : messageAt;
  const firstTokenLatencyMs = firstAt >= active.startAt && firstAt <= now ? firstAt - active.startAt : null;
  return {
    lastOutputSpeed: sample?.text?.rate ?? null,
    firstTokenLatencyMs,
    turnOutputSpeed: main.rate,
    liveSpeed: { durationMs, outputTokens: main.tokens, upperBound, waiting: firstTokenLatencyMs === null },
  };
}

function completedTurnSpeeds(completion, messages, turn, samples) {
  if (!completion || completion.failed) return {};
  const { firstTokenMs, durationMs } = completion;
  const answer = messages?.answer;
  const sampleMs = answer ? answer.timestamp - answer.start : 0;
  const last = turn.lastUsage;
  // Older logs do not report content_token_count. Only a matching final
  // answer can safely use the non-reasoning part of a legacy snapshot.
  const matched = sampleMs >= MIN_SPEED_SAMPLE_MS && (durationMs === null || sampleMs <= durationMs)
    && last && last.timestamp >= answer.timestamp && turn.previousUsageAt <= answer.start
    && Number.isSafeInteger(last.reasoningOutputTokens) && last.outputTokens > last.reasoningOutputTokens;
  return {
    completedSamples: samples,
    lastOutputSpeed: matched && !answer.content ? (last.outputTokens - last.reasoningOutputTokens) * 1000 / sampleMs
      : messages?.text?.rate ?? null,
    firstTokenLatencyMs: durationMs === null || firstTokenMs <= durationMs ? firstTokenMs : null,
    turnOutputSpeed: outputRate(samples).rate,
  };
}

export class LocalCodexTokenTracker {
  constructor({
    sessionRoot = resolveLocalTokenSessionRoot(process.env.CODEX_USAGE_SESSION_ROOT),
    counterPath = resolveLocalTokenCounterPath(process.env.CODEX_USAGE_OFFICIAL_COUNTER_PATH),
    scanIntervalMs = LOCAL_TOKEN_ACTIVE_SCAN_MS,
    idleScanIntervalMs = LOCAL_TOKEN_IDLE_SCAN_MS,
    activeWindowMs = LOCAL_TOKEN_ACTIVE_WINDOW_MS,
    watchImpl,
    officialModelProviders = null,
    history = null,
    now = () => Date.now(),
    onUpdate = () => {},
  } = {}) {
    this.sessionRoot = sessionRoot ? path.resolve(sessionRoot) : null;
    this.counterPath = counterPath ? path.resolve(counterPath) : null;
    this.history = history;
    this.scanIntervalMs = Math.max(500, Number(scanIntervalMs) || LOCAL_TOKEN_ACTIVE_SCAN_MS);
    this.idleScanIntervalMs = Math.max(1000, Number(idleScanIntervalMs) || LOCAL_TOKEN_IDLE_SCAN_MS);
    this.activeWindowMs = Math.max(this.scanIntervalMs, Number(activeWindowMs) || LOCAL_TOKEN_ACTIVE_WINDOW_MS);
    this.watchImpl = watchImpl;
    this.watcher = null;
    this.now = typeof now === "function" ? now : () => Date.now();
    this.onUpdate = onUpdate;
    this.timer = null;
    this.running = false;
    this.lastActivityAt = null;
    this.refreshing = null;
    this.fileStates = new Map();
    this.sessionDiscovery = null;
    this.seenEvents = new Set();
    this.threadLatest = new Map();
    this.threadExecutions = new Map();
    this.credits = new CreditLedger();
    this.turnCacheStats = new Map();
    this.officialModelProviders = new Set(
      Array.isArray(officialModelProviders)
        ? officialModelProviders.map((value) => String(value).trim().toLowerCase()).filter(Boolean)
        : [],
    );
    this.classificationReady = Array.isArray(officialModelProviders);
    this.currentThreadId = null;
    this.visibleThreadIds = new Set();
    this.visibleThreadSignature = "";
    this.autoResumeThreadIds = new Set();
    this.dailyDate = null;
    this.todayTokens = 0;
    this.officialLifetimeTokens = null;
    this.officialLifetimeCheckpointAt = null;
    this.officialLifetimePendingTokens = 0;
    this.officialLifetimeSeenEvents = new Set();
    this.officialLast7DaysTokens = null;
    this.officialLast7DaysCheckpointAt = null;
    this.officialLast7DaysPendingTokens = 0;
    this.officialLast7DaysSeenEvents = new Set();
    this.counterDirty = false;
    this.view = {
      status: "loading",
      dailyDate: null,
      todayTokens: null,
      last7DaysTokens: null,
      lifetimeTokens: null,
      currentThreadId: null,
      currentTaskTokens: null,
      subagents: [],
      lastTurnSubagents: [],
      lastTurnIncomplete: false,
      lastTurnTokens: null,
      currentStatus: null,
      executionTimeMs: null,
      executionTimeEstimated: false,
      executionTimeIncomplete: false,
      executionTimeRunning: false,
      executionTimeUpdatedAt: null,
      cacheHitRate: null,
      lastTurnCacheHitRate: null,
      cacheBreakdown: null,
      lastTurnCacheBreakdown: null,
      lastOutputSpeed: null,
      firstTokenLatencyMs: null,
      turnOutputSpeed: null,
      speedBreakdown: null,
      liveSpeed: null,
      contextCompactions: null,
      quotaExceeded: null,
      autoResumeTasks: {},
      fetchedAt: null,
      error: null,
    };
  }

  resetDate(now) {
    this.dailyDate = localDateKey(now);
    this.unclassified = this.classificationReady ? null : [];
    const saved = loadLocalTokenCounter(this.counterPath, this.dailyDate);
    this.tokenAccountKey = saved.tokenAccountKey ?? null;
    this.credits.reset(localStartOfDay(now), this.tokenAccountKey, saved.creditReadings, now);
    this.todayTokens = saved.todayTokens;
    this.seenEvents = new Set(saved.seenEvents);
    this.officialLifetimeTokens = saved.officialLifetimeTokens;
    this.officialLifetimeCheckpointAt = saved.officialLifetimeCheckpointAt;
    this.officialLifetimePendingTokens = saved.officialLifetimePendingTokens;
    this.officialLifetimeSeenEvents = new Set(saved.officialLifetimeSeenEvents);
    this.officialLast7DaysTokens = saved.officialLast7DaysTokens;
    this.officialLast7DaysCheckpointAt = saved.officialLast7DaysCheckpointAt;
    this.officialLast7DaysPendingTokens = saved.officialLast7DaysPendingTokens;
    this.officialLast7DaysSeenEvents = new Set(saved.officialLast7DaysSeenEvents);
    this.counterDirty = false;
    this.fileStates.clear();
    this.threadLatest.clear();
    this.threadExecutions.clear();
    this.turnCacheStats.clear();
  }

  officialProviderKey() {
    return [...this.officialModelProviders].sort().join(",");
  }

  currentTokens() {
    return this.todayTokens;
  }

  currentLifetimeTokens() {
    if (!Number.isSafeInteger(this.officialLifetimeTokens) || this.officialLifetimeTokens < 0) return null;
    const total = this.officialLifetimeTokens + this.officialLifetimePendingTokens;
    return Number.isSafeInteger(total) ? total : this.officialLifetimeTokens;
  }

  currentLast7DaysTokens() {
    if (!Number.isSafeInteger(this.officialLast7DaysTokens) || this.officialLast7DaysTokens < 0) return null;
    const total = this.officialLast7DaysTokens + this.officialLast7DaysPendingTokens;
    return Number.isSafeInteger(total) ? total : this.officialLast7DaysTokens;
  }

  saveCounter(now = this.now()) {
    if (this.dailyDate === null) this.resetDate(now);
    saveLocalTokenCounter(
      this.counterPath,
      this.dailyDate,
      this.todayTokens,
      this.seenEvents,
      {
        baseTokens: this.officialLifetimeTokens,
        checkpointAt: this.officialLifetimeCheckpointAt,
        pendingTokens: this.officialLifetimePendingTokens,
        seenEvents: this.officialLifetimeSeenEvents,
      },
      {
        baseTokens: this.officialLast7DaysTokens,
        checkpointAt: this.officialLast7DaysCheckpointAt,
        pendingTokens: this.officialLast7DaysPendingTokens,
        seenEvents: this.officialLast7DaysSeenEvents,
      },
      now,
      this.tokenAccountKey,
      this.credits.savedKey === this.tokenAccountKey ? this.credits.readings : undefined,
    );
    this.counterDirty = false;
  }

  emit(view) {
    view = { ...view, tokenAccountKey: this.tokenAccountKey ?? null };
    const sampledAt = view.fetchedAt ?? this.now();
    let active = view.executionTimeRunning;
    const visibleThreadSignature = JSON.stringify([...this.visibleThreadIds].map((threadId) => {
      const task = this.getThreadView(threadId, sampledAt);
      active ||= task.executionTimeRunning;
      // Completed tasks need no update merely because another scan took place.
      if (!task.executionTimeRunning) delete task.executionTimeUpdatedAt;
      return task;
    }));
    // A model or tool can run for longer than the idle scan threshold without
    // writing a batch. Keep the active cadence until completion or inactivity.
    if (active) this.lastActivityAt = sampledAt;
    const unchanged = this.view.status === view.status
      && this.creditsRevision === this.credits.revision
      && this.view.tokenAccountKey === view.tokenAccountKey
      && this.view.dailyDate === view.dailyDate
      && sameAgentCounts(this.view.weeklyAgents, view.weeklyAgents)
      && sameAgentCounts(this.view.weeklyAgents?.previous, view.weeklyAgents?.previous)
      && this.view.todayTokens === view.todayTokens
      && this.view.last7DaysTokens === view.last7DaysTokens
      && this.view.lifetimeTokens === view.lifetimeTokens
      && this.view.currentThreadId === view.currentThreadId
      && this.view.currentTaskTokens === view.currentTaskTokens
      && JSON.stringify(this.view.subagents) === JSON.stringify(view.subagents)
      && JSON.stringify(this.view.lastTurnSubagents) === JSON.stringify(view.lastTurnSubagents)
      && this.view.lastTurnIncomplete === view.lastTurnIncomplete
      && this.view.lastTurnTokens === view.lastTurnTokens
      && this.view.currentStatus === view.currentStatus
      && this.view.executionTimeMs === view.executionTimeMs
      && this.view.executionTimeEstimated === view.executionTimeEstimated
      && this.view.executionTimeIncomplete === view.executionTimeIncomplete
      && this.view.executionTimeRunning === view.executionTimeRunning
      && this.view.liveSpeed?.waitingForTool === view.liveSpeed?.waitingForTool
      && this.view.liveSpeed?.subagentActive === view.liveSpeed?.subagentActive
      && (!view.executionTimeRunning || this.view.executionTimeUpdatedAt === view.executionTimeUpdatedAt)
      && this.view.cacheHitRate === view.cacheHitRate
      && this.view.lastTurnCacheHitRate === view.lastTurnCacheHitRate
      && JSON.stringify(this.view.cacheBreakdown) === JSON.stringify(view.cacheBreakdown)
      && JSON.stringify(this.view.lastTurnCacheBreakdown) === JSON.stringify(view.lastTurnCacheBreakdown)
      && this.view.lastOutputSpeed === view.lastOutputSpeed
      && this.view.firstTokenLatencyMs === view.firstTokenLatencyMs
      && this.view.turnOutputSpeed === view.turnOutputSpeed
      && JSON.stringify(this.view.speedBreakdown) === JSON.stringify(view.speedBreakdown)
      && this.view.contextCompactions === view.contextCompactions
      && this.view.quotaExceeded?.eventId === view.quotaExceeded?.eventId
      && JSON.stringify(this.view.autoResumeTasks) === JSON.stringify(view.autoResumeTasks)
      && this.visibleThreadSignature === visibleThreadSignature
      && this.view.error === view.error;
    this.view = view;
    this.visibleThreadSignature = visibleThreadSignature;
    this.creditsRevision = this.credits.revision;
    if (!unchanged) this.onUpdate(view);
  }

  bindOfficialCredits(view, now = this.now()) {
    if (this.dailyDate !== localDateKey(now)) this.resetDate(now);
    const save = this.credits.bind(view);
    this.creditsRevision = this.credits.revision;
    const changed = view.resumeAccountKey !== this.tokenAccountKey;
    this.bindTokenAccount(view.resumeAccountKey, now);
    if (save && !changed) this.saveCounter(now);
  }

  bindTokenAccount(key, now = this.now()) {
    if (!key) return;
    if (this.dailyDate === null) this.resetDate(now);
    if (this.tokenAccountKey === key) return;
    this.tokenAccountKey = key;
    for (const scope of ["officialLifetime", "officialLast7Days"]) {
      this[scope+"Tokens"] = null;
      this[scope+"CheckpointAt"] = null;
      this[scope+"PendingTokens"] = 0;
      this[scope+"SeenEvents"].clear();
    }
    this.counterDirty = true;
    this.saveCounter(now);
    this.emit({ ...this.view, lifetimeTokens: null, last7DaysTokens: null });
  }

  setOfficialLifetimeTokens(value, observedAt = this.now()) {
    const normalized = Number(value);
    if (!Number.isSafeInteger(normalized) || normalized < 0) return false;
    const timestamp = Number.isFinite(Number(observedAt)) ? Number(observedAt) : this.now();
    if (this.dailyDate === null) this.resetDate(timestamp);
    if (normalized === this.officialLifetimeTokens) return false;
    this.officialLifetimeTokens = normalized;
    this.officialLifetimeCheckpointAt = timestamp;
    this.officialLifetimePendingTokens = 0;
    this.officialLifetimeSeenEvents.clear();
    this.counterDirty = true;
    this.saveCounter(timestamp);
    this.emit({
      ...this.view,
      lifetimeTokens: normalized,
      fetchedAt: timestamp,
    });
    return true;
  }

  setOfficialLast7DaysTokens(value, observedAt = this.now()) {
    const normalized = Number(value);
    if (!Number.isSafeInteger(normalized) || normalized < 0) return false;
    const timestamp = Number.isFinite(Number(observedAt)) ? Number(observedAt) : this.now();
    if (this.dailyDate === null) this.resetDate(timestamp);
    if (normalized === this.officialLast7DaysTokens) return false;
    this.officialLast7DaysTokens = normalized;
    this.officialLast7DaysCheckpointAt = timestamp;
    this.officialLast7DaysPendingTokens = 0;
    this.officialLast7DaysSeenEvents.clear();
    this.counterDirty = true;
    this.saveCounter(timestamp);
    this.emit({
      ...this.view,
      last7DaysTokens: normalized,
      fetchedAt: timestamp,
    });
    return true;
  }

  setCurrentThreadId(value) {
    const normalized = typeof value === "string"
      ? value.trim().toLowerCase().match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)?.[0] || null
      : null;
    if (normalized === this.currentThreadId) return false;
    this.currentThreadId = normalized;
    this.refresh().catch(() => {});
    return true;
  }

  setAutoResumeThreadIds(values) {
    const normalized = new Set((Array.isArray(values) ? values : [])
      .filter((value) => typeof value === "string")
      .map((value) => value.trim().toLowerCase())
      .filter((value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value))
      .sort());
    if ([...normalized].join(",") === [...this.autoResumeThreadIds].join(",")) return false;
    this.autoResumeThreadIds = normalized;
    this.refresh().catch(() => {});
    return true;
  }

  setVisibleThreadIds(values) {
    const normalized = new Set((Array.isArray(values) ? values : [])
      .filter((value) => typeof value === "string")
      .map((value) => value.trim().toLowerCase())
      .filter((value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value))
      .sort());
    if ([...normalized].join(",") === [...this.visibleThreadIds].join(",")) return false;
    this.visibleThreadIds = normalized;
    this.refresh().catch(() => {});
    return true;
  }

  getThreadView(value, now = this.now()) {
    const threadId = typeof value === "string"
      ? value.trim().toLowerCase().match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)?.[0] || null
      : null;
    const task = threadId ? this.threadLatest.get(threadId) : null;
    const { active, ...execution } = this.executionView(threadId, now);
    const tokens = this.taskTokenView(threadId, active);
    const speeds = active ? liveTurnSpeeds(active, tokens.live, now) : tokens;
    const mainSamples = (active ? tokens.live?.samples : tokens.completedSamples) || [];
    const { cache, lastCache, priorRates, pendingAgentAt, subagentActive, ...agents } =
      this.agentUsage(threadId, active, now, mainSamples, speeds.turnOutputSpeed, tokens);
    if (active) {
      speeds.liveSpeed.waitingForTool = active.waitingForTool;
      speeds.liveSpeed.subagentActive = Boolean(subagentActive);
    }
    // Restore display-only readings from this thread's completed turn, even
    // after a window switch. Never use them in the running turn's counters.
    const stats = this.turnCacheStats.get(threadId);
    const last = stats?.lastCompletion;
    // A whole short reply can finish before it supplies a single reliable
    // batch. Retain the last display separately from all measured values.
    const held = tokens.shortOnly && !last?.failed && !agents.speedBreakdown && !agents.lastTurnSubagents.length
      && !agents.lastTurnIncomplete ? stats?.heldRates : null;
    if (!active && stats && !held) {
      const combined = agents.speedBreakdown ? agents.speedBreakdown.combinedRate : tokens.turnOutputSpeed;
      stats.heldRates = last && !last.failed && combined > 0
        ? { previousSpeed: tokens.turnOutputSpeed, previousCombinedSpeed: combined } : null;
    }
    if (active && last && !last.failed && last.turnId !== active.id && last.timestamp <= active.startAt) {
      const live = speeds.liveSpeed;
      if (held && !mainSamples.length && !agents.speedBreakdown) Object.assign(live, held);
      if (speeds.lastOutputSpeed == null && tokens.lastOutputSpeed > 0) live.previousTextSpeed = tokens.lastOutputSpeed;
      if (!mainSamples.length && tokens.turnOutputSpeed > 0) live.previousSpeed = tokens.turnOutputSpeed;
      const parts = agents.speedBreakdown;
      if (priorRates && (!parts || parts.agentCount != null)) {
        if (!mainSamples.length && !parts?.combinedRate && priorRates.combinedRate) live.previousCombinedSpeed = priorRates.combinedRate;
        // An agent started after this turn's first measurement must not
        // revive the previous turn's subagent reading.
        const waiting = !mainSamples.length || pendingAgentAt <= mainSamples[0].timestamp;
        if (waiting && !parts?.subagentRate && priorRates.subagentRate) live.previousSubagentSpeed = priorRates.subagentRate;
      }
    }
    return {
      currentThreadId: threadId,
      sessionCredits: this.credits.session(threadId, this.officialModelProviders, this.threadExecutions),
      currentTaskTokens: tokens.tokens,
      ...agents,
      lastTurnTokens: tokens.lastTokens,
      lastTurnCacheHitRate: tokens.lastCache?.incomplete ? null : cacheRate(tokens.lastCache),
      lastTurnCacheBreakdown: cacheBreakdown(tokens.lastCache, lastCache, agents.lastTurnSubagents.length > 0 || agents.lastTurnIncomplete),
      lastOutputSpeed: speeds.lastOutputSpeed ?? null,
      firstTokenLatencyMs: speeds.firstTokenLatencyMs ?? null,
      turnOutputSpeed: speeds.turnOutputSpeed ?? null,
      retainedRates: active ? null : held ?? null,
      liveSpeed: speeds.liveSpeed ?? null,
      currentStatus: SESSION_STATUS_VALUES.has(task?.currentStatus) ? task.currentStatus : null,
      ...execution,
      cacheHitRate: cacheRate(tokens.cache),
      cacheBreakdown: cacheBreakdown(tokens.cache, cache, agents.subagents.length > 0),
      contextCompactions: task?.contextCompactions ?? (threadId ? 0 : null),
      quotaExceeded: task?.quotaExceeded ?? null,
    };
  }

  agentUsage(threadId, active, now, mainSamples, mainRate, tokens) {
    const result = { subagents: [], lastTurnSubagents: [], lastTurnIncomplete: false,
      cache: emptyCacheUsage(), lastCache: emptyCacheUsage(), priorRates: { combinedRate: tokens.turnOutputSpeed }, speedBreakdown: null };
    if (!threadId || !this.sessionDiscovery?.children.has(threadId)) return result;
    const last = this.turnCacheStats.get(threadId)?.lastCompletion;
    const turn = last && this.threadExecutions.get(threadId)?.get(last.turnId);
    const start = turn?.startAt ?? (last?.durationMs != null ? last.timestamp - last.durationMs : turn?.contextAt);
    const previous = last && { id: last.turnId, start, end: last.timestamp, linked: new Set([last.turnId]) };
    // Keep the previous answer's token/cache attribution while sampling the live turn.
    const speed = active ? { id: active.id, start: active.startAt, end: now, live: true, linked: new Set([active.id]) } : previous;
    const intervals = [], currentRates = [], previousRates = [];
    let agentCount = 0, missingTiming = false;
    // Parents precede descendants, so parent-only attribution also works for
    // a nested agent, or when the user opens a child in its own window.
    for (const { id, name } of descendants(this.sessionDiscovery.children, [threadId])) {
      const stats = this.turnCacheStats.get(id);
      const child = stats?.dirty ? this.taskTokenView(id) : stats?.view;
      result.subagents.push({ name, tokens: child?.tokens ?? null });
      addCacheUsage(result.cache, child?.cache);
      if (!speed) continue;
      let matched = false, participating = false, sum = null;
      for (const [turnId, childTurn] of this.threadExecutions.get(id) || []) {
        const events = child?.usageByTurn?.get(turnId) || [];
        const inLast = linkedAgentTurn(previous, turnId, childTurn, events);
        const inSpeed = active ? linkedAgentTurn(speed, turnId, childTurn, events) : inLast;
        if (!inLast && !inSpeed) continue;
        matched ||= inLast;
        const samples = (child?.samplesByTurn?.get(turnId) || [])
          .filter(sample => sample.timestamp <= (inSpeed ? speed.end : previous.end));
        const rate = samples.length ? outputRate(samples).rate : null;
        if (active && inLast && rate) previousRates.push(generationReading(childTurn, samples, rate, false, previous.end));
        if (inSpeed) {
          participating = true;
          intervals.push([id, childTurn]);
          if (!childTurn.ended) result.pendingAgentAt = Math.min(result.pendingAgentAt ?? Infinity,
            childTurn.startAt ?? childTurn.contextAt ?? Infinity);
          const generating = active && !childTurn.ended && !childTurn.pendingTools?.size
            && childTurn.activityAt <= now && now - childTurn.activityAt <= EXECUTION_ACTIVITY_WINDOW_MS;
          if (rate) currentRates.push(generationReading(childTurn, samples, rate, generating, speed.end));
          else missingTiming = true;
        }
        let sampledLast = false;
        for (const event of events) {
          if (inLast && event.timestamp <= previous.end) {
            sum = (sum ?? 0) + event.tokens;
            addCacheUsage(result.lastCache, event);
            sampledLast = true;
          }
        }
        if (inLast && !sampledLast) result.lastTurnIncomplete = true;
      }
      if (matched) result.lastTurnSubagents.push({ name, tokens: sum });
      if (participating) agentCount++;
    }
    if (previous?.unattributed) {
      result.lastTurnIncomplete = true;
      result.priorRates = null;
    } else if (active && previousRates.length) {
      result.priorRates = turnRates(turn, previousRates, tokens.completedSamples || [], tokens.turnOutputSpeed, false);
    }
    if (result.lastTurnIncomplete) result.lastCache.incomplete = true;
    if (agentCount || speed?.unattributed) {
      const peakConcurrency = speed.unattributed ? null : peakAgentConcurrency(speed, intervals);
      const rates = speed.unattributed ? null : turnRates(this.threadExecutions.get(threadId)?.get(speed.id),
        currentRates, mainSamples, mainRate, active && !active.waitingForTool);
      result.subagentActive = rates?.subagentActive;
      result.speedBreakdown = { combinedRate: rates?.combinedRate ?? null, subagentRate: rates?.subagentRate ?? null,
        combinedActive: Boolean(rates?.combinedActive),
        agentCount: speed.unattributed ? null : agentCount, peakConcurrency,
        incomplete: missingTiming || !rates?.combinedRate || peakConcurrency == null || !mainSamples.length };
    }
    return result;
  }

  autoResumeTasks() {
    const tasks = {};
    for (const threadId of this.autoResumeThreadIds) {
      const latest = this.threadLatest.get(threadId);
      if (!latest) continue;
      // Provider classification is required before treating a billing error as
      // subscription exhaustion. Keep unknown status unknown until it resolves.
      const officialQuota = this.classificationReady
        && this.officialModelProviders.has(latest.quotaProvider);
      tasks[threadId] = {
        quotaExceeded: officialQuota && latest.currentStatus === "quota-paused" ? latest.quotaExceeded : null,
        currentStatus: latest.currentStatus === "quota-paused" && !officialQuota
          ? null : SESSION_STATUS_VALUES.has(latest.currentStatus) ? latest.currentStatus : null,
        timestamp: Number.isFinite(latest.timestamp) ? latest.timestamp : null,
        turnId: typeof latest.turnId === "string" ? latest.turnId : null,
      };
    }
    return tasks;
  }

  recordProviderUsage(event, identity, modelProvider, delta) {
    const officialUsage = delta > 0 && this.officialModelProviders.has(modelProvider);
    if (officialUsage) this.history?.recordToken(event, identity);
    if (officialUsage
      && Number.isSafeInteger(this.officialLifetimeTokens)
      && Number.isFinite(this.officialLifetimeCheckpointAt)
      && event.timestamp > this.officialLifetimeCheckpointAt
      && !this.officialLifetimeSeenEvents.has(identity)) {
      const nextPendingTokens = this.officialLifetimePendingTokens + delta;
      if (Number.isSafeInteger(nextPendingTokens)) {
        this.officialLifetimePendingTokens = nextPendingTokens;
        this.officialLifetimeSeenEvents.add(identity);
        this.counterDirty = true;
      }
    }
    if (officialUsage
      && Number.isSafeInteger(this.officialLast7DaysTokens)
      && Number.isFinite(this.officialLast7DaysCheckpointAt)
      && event.timestamp > this.officialLast7DaysCheckpointAt
      && !this.officialLast7DaysSeenEvents.has(identity)) {
      const nextPendingTokens = this.officialLast7DaysPendingTokens + delta;
      if (Number.isSafeInteger(nextPendingTokens)) {
        this.officialLast7DaysPendingTokens = nextPendingTokens;
        this.officialLast7DaysSeenEvents.add(identity);
        this.counterDirty = true;
      }
    }
    if (event.date !== this.dailyDate || this.seenEvents.has(identity)) return;
    this.seenEvents.add(identity);
    this.counterDirty = true;
    if (!officialUsage) return;
    const nextTodayTokens = this.todayTokens + delta;
    if (Number.isSafeInteger(nextTodayTokens)) this.todayTokens = nextTodayTokens;
  }

  setOfficialModelProviders(values) {
    const normalized = new Set(
      Array.isArray(values)
        ? values.map((value) => String(value).trim().toLowerCase()).filter(Boolean)
        : [],
    );
    const wasReady = this.classificationReady;
    const previousKey = this.officialProviderKey();
    const nextKey = [...normalized].sort().join(",");
    this.classificationReady = true;
    if (wasReady && nextKey === previousKey) return false;
    this.officialModelProviders = normalized;
    if (this.dailyDate === null) this.resetDate(this.now());
    else if (wasReady || !this.unclassified) {
      this.fileStates.clear();
      this.threadLatest.clear();
      this.threadExecutions.clear();
      this.turnCacheStats.clear();
    }
    this.refresh().catch(() => {});
    return true;
  }

  observeExecution(state, event, kind) {
    const executionThreadId = state.executionThreadId || state.threadId;
    if (!executionThreadId || !Number.isFinite(event.timestamp)) return;
    const turnId = event.turnId || state.currentTurnId;
    if (!turnId) return;
    // A fork can have sparse logs containing only its own completion record.
    // Use the turn identity, not a replayed outer timestamp, to exclude ancestry.
    if (state.executionForked) {
      const turnTimestamp = uuidV7Timestamp(turnId);
      if (!Number.isFinite(turnTimestamp) || !Number.isFinite(state.executionSessionTimestamp)
        || turnTimestamp < state.executionSessionTimestamp) return;
    }
    let turns = this.threadExecutions.get(executionThreadId);
    if (!turns) this.threadExecutions.set(executionThreadId, turns = new Map());
    let turn = turns.get(turnId);
    if (!turn) {
      // A later round proves the earlier unclosed one is no longer executing.
      // Its last observed activity is a lower bound, not the next prompt time.
      for (const earlier of turns.values()) {
        if (!earlier.ended && earlier.activityAt < event.timestamp) {
          earlier.ended = true;
          earlier.pendingTools = null;
          earlier.endAt = earlier.activityAt;
          earlier.incomplete = true;
        }
      }
      turns.set(turnId, turn = { startAt: null, endAt: null, activityAt: event.timestamp, durationMs: null, ended: false, incomplete: false });
    }
    turn.activityAt = Math.max(turn.activityAt, event.timestamp);
    // Display only. Calls may run in parallel, and a late usage snapshot
    // doesn't mean that a tool has returned. Never keep tool inputs or results.
    if (event.tool && !turn.ended) {
      if (event.tool === "call") (turn.pendingTools ??= new Set()).add(event.callId);
      else turn.pendingTools?.delete(event.callId);
      turn.waitingSince = turn.pendingTools?.size ? turn.waitingSince ?? event.timestamp : null;
    }
    if (event.rootTurnId) turn.rootTurnId = event.rootTurnId;
    if (event.parentTurnId) turn.parentTurnId = event.parentTurnId;
    if (kind === "context") turn.contextAt ??= event.timestamp;
    if (kind === "start" && turn.startAt === null) turn.startAt = event.timestamp;
    if (kind === "complete" || kind === "abort") {
      turn.pendingTools = null;
      turn.ended = true;
      if (turn.endAt === null) turn.endAt = event.timestamp;
      if (Number.isSafeInteger(event.durationMs) && event.durationMs >= 0) {
        turn.durationMs = event.durationMs;
        turn.incomplete = false;
      }
    }
  }

  executionView(threadId, now) {
    const turns = this.threadExecutions.get(threadId);
    let total = 0;
    let known = false;
    let estimated = false;
    let incomplete = !turns?.size;
    let active = null;
    for (const [id, turn] of turns || []) {
      if (turn.durationMs !== null) {
        total += turn.durationMs;
        known = true;
        continue;
      }
      if (turn.startAt === null) { incomplete = true; continue; }
      const live = !turn.ended && now >= turn.activityAt && now - turn.activityAt <= EXECUTION_ACTIVITY_WINDOW_MS;
      const endAt = turn.ended ? turn.endAt : live ? now : turn.activityAt;
      const duration = endAt - turn.startAt;
      if (Number.isSafeInteger(duration) && duration >= 0) {
        total += duration;
        known = true;
        estimated = true;
        if (live && (!active || active.startAt < turn.startAt)) {
          active = { id, startAt: turn.startAt, waitingForTool: Boolean(turn.pendingTools?.size) };
        }
      } else incomplete = true;
      incomplete ||= turn.incomplete || (!turn.ended && !live) || (turn.ended && duration === 0);
    }
    return {
      executionTimeMs: known && Number.isSafeInteger(total) ? total : null,
      executionTimeEstimated: estimated,
      executionTimeIncomplete: incomplete,
      active,
      executionTimeRunning: Boolean(active),
      executionTimeUpdatedAt: new Date(now).toISOString(),
    };
  }

  observeTurnStats(state, event, kind) {
    const threadId = state.executionThreadId || state.threadId;
    const activeTurn = state.currentTurnId;
    const turnId = event.turnId || activeTurn;
    if (!threadId || (event.threadId && event.threadId !== threadId)) return;
    if (state.executionForked && (uuidV7Timestamp(turnId) ?? event.timestamp) < state.executionSessionTimestamp) return;
    const stats = this.turnCacheStats.get(threadId) || { events: new Map(), messages: new Map(), lastCompletion: null };
    if (state.agentParent) stats.agent = true;
    if (kind === "complete") {
      if (!turnId || (activeTurn && activeTurn !== turnId) || event.timestamp < stats.lastCompletion?.timestamp) return;
      const { timestamp, durationMs, firstTokenMs, failed } = event;
      stats.lastCompletion = { turnId, timestamp, durationMs, firstTokenMs, failed };
    } else if (kind === "timing") {
      if (!turnId || (activeTurn && turnId !== activeTurn) || !Number.isFinite(event.timestamp)) return;
      const messages = stats.messages.get(turnId) || { timing: [] };
      messages.timing.push(event.start == null ? event
        : { start: event.start, timestamp: event.timestamp, message: event.message });
      if (event.message) {
        messages.firstAt = Math.min(messages.firstAt ?? event.start, event.start);
        if (event.final && (!messages.answer || event.timestamp >= messages.answer.timestamp)) messages.answer = event;
        const ms = event.timestamp - event.start;
        if (event.content && ms >= MIN_SPEED_SAMPLE_MS && (!messages.text || event.timestamp >= messages.text.timestamp)) {
          messages.text = { timestamp: event.timestamp, rate: event.content * 1000 / ms };
        }
      }
      stats.messages.set(turnId, messages);
    } else if (kind === "record") {
      // Response IDs survive rollout rotation. Retain only timing and counts.
      stats.responseIds ??= new Set();
      if (stats.responseIds.has(event.key)) return;
      stats.responseIds.add(event.key);
      stats.records ??= new Map();
      if (!stats.records.has(turnId)) stats.records.set(turnId, []);
      stats.records.get(turnId).push({ tokens: event.total, timestamp: event.timestamp,
        outputTokens: event.outputTokens, reasoningOutputTokens: event.reasoningOutputTokens });
    } else {
      // A rotated child rollout can replay a whole sequence with new outer
      // timestamps. Match snapshots by the child's own turn and counter epoch.
      const key = state.agentParent && turnId && event.totalTokens !== null
        ? `${turnId}:${state.totalEpoch}:${event.totalTokens}` : event.identity;
      // Keep the original time when restored logs replay an earlier snapshot.
      const prior = stats.events.get(key);
      if (!stats.agent || !prior || event.timestamp < prior.timestamp) {
        // Map iteration follows insertion order. Restores can insert older
        // events or move a snapshot's timestamp without moving its slot.
        if (prior ? event.timestamp !== prior.timestamp : event.timestamp < stats.lastUsageAt) stats.unordered = true;
        if (!prior) stats.lastUsageAt = event.timestamp;
        stats.events.set(key, { ...event, turnId });
      }
    }
    stats.dirty = true;
    this.turnCacheStats.set(threadId, stats);
  }

  taskTokenView(threadId, active) {
    const stats = this.turnCacheStats.get(threadId);
    if (!stats) return { tokens: null, cache: null, lastTokens: null, lastCache: null };
    if (!stats.dirty && stats.activeId === active?.id) return stats.view;
    let previousTotal = null, tokens = 0;
    const cache = emptyCacheUsage(), lastCache = emptyCacheUsage();
    const last = stats.lastCompletion;
    const usageByTurn = new Map();
    const messages = stats.messages.get(active?.id);
    const live = active ? { firstMessageAt: messages?.firstAt, text: messages?.text } : null;
    const turn = { tokens: 0, lastUsage: null, previousUsageAt: 0 };
    // Consecutive snapshots generally share a turn. Look the bucket up
    // again only on a transition, including a return to an earlier turn.
    let currentId, bucket, hasRecords;
    const events = stats.events.values();
    for (const event of stats.unordered ? [...events].sort((a, b) => a.timestamp - b.timestamp) : events) {
      if (event.totalTokens !== null && event.totalTokens === previousTotal) continue;
      if (event.totalTokens !== null) previousTotal = event.totalTokens;
      if (!bucket || currentId !== event.turnId) {
        currentId = event.turnId;
        bucket = usageByTurn.get(currentId);
        if (!bucket) usageByTurn.set(currentId, bucket = []);
        hasRecords = stats.records?.has(currentId);
      }
      if (!hasRecords) tokens += event.tokens;
      bucket.push(event);
      addCacheUsage(cache, event);
      if (active && event.turnId === active.id && event.timestamp >= active.startAt && event.outputTokens > 0)
        live.firstUsageAt ??= event.timestamp;
      if (!last || event.turnId !== last.turnId || event.timestamp > last.timestamp) continue;
      turn.tokens += event.tokens;
      turn.previousUsageAt = turn.lastUsage?.timestamp ?? 0;
      turn.lastUsage = event;
      addCacheUsage(lastCache, event);
    }
    // Compaction can consume tokens without a new snapshot. Reconcile the
    // cumulative total independently of timing, per-turn and provider counters.
    for (const [id, records] of stats.records || []) {
      for (const row of mergeTokenRecords(records, usageByTurn.get(id) || [], "tokens")) tokens += row.tokens;
    }
    const samplesByTurn = new Map();
    let shortBatch = false;
    for (const [id, m] of stats.messages) {
      if (!stats.agent && id !== last?.turnId && id !== active?.id) continue;
      samplesByTurn.set(id, generationSamples(m.timing, stats.records?.get(id) || [], usageByTurn.get(id) || [],
        id === last?.turnId ? () => { shortBatch = true; } : null));
    }
    if (live) live.samples = samplesByTurn.get(active.id) || [];
    const completed = (samplesByTurn.get(last?.turnId) || []).filter(s => s.timestamp <= last.timestamp);
    stats.view = { tokens: (stats.events.size || stats.records?.size) && Number.isSafeInteger(tokens) ? tokens : null,
      cache: stats.events.size ? cache : null,
      usageByTurn: stats.agent ? usageByTurn : null,
      samplesByTurn: stats.agent ? samplesByTurn : null,
      lastTokens: turn.lastUsage ? turn.tokens : null,
      lastCache: turn.lastUsage ? lastCache : null,
      live, shortOnly: shortBatch && !completed.length,
      ...completedTurnSpeeds(last, stats.messages.get(last?.turnId), turn, completed) };
    stats.activeId = active?.id;
    stats.dirty = false;
    return stats.view;
  }

  async refresh(changedFiles) {
    if (this.refreshing) return this.refreshing;
    this.refreshing = Promise.resolve().then(() => {
      const now = this.now();
      const date = localDateKey(now);
      if (date !== this.dailyDate) {
        this.resetDate(now);
        changedFiles = null;
      }
      // The first CLI response often arrives after the initial log scan.
      // Classify that scan against the resolved providers without reading it again.
      if (this.classificationReady && this.unclassified) {
        for (const { event, identity, modelProvider, delta } of this.unclassified) {
          this.recordProviderUsage(event, identity, modelProvider, delta);
        }
        this.unclassified = null;
      }
      const dayStart = localStartOfDay(now);
      const checkpoints = [this.officialLifetimeCheckpointAt, this.officialLast7DaysCheckpointAt]
        .filter((value) => Number.isFinite(value));
      const scanStart = checkpoints.length ? Math.min(dayStart, ...checkpoints) : dayStart;
      const trackedThreadIds = new Set([...this.autoResumeThreadIds, ...this.visibleThreadIds]);
      if (this.currentThreadId) trackedThreadIds.add(this.currentThreadId);
      const discoveryKey = `${scanStart}:${[...trackedThreadIds].sort().join(",")}`;
      // Normal appends touch only known rollouts. Preserve discovery order for
      // rotations, and keep the independent full scan for missed OS events.
      const discovery = this.sessionDiscovery;
      let files;
      if (changedFiles && discovery?.key === discoveryKey) {
        files = discovery.files.filter(file => changedFiles.has(file));
        if (files.length !== changedFiles.size) changedFiles = null;
      }
      if (!discovery || discovery.key !== discoveryKey || changedFiles === null
        || (!changedFiles && (now - discovery.at >= LOCAL_TOKEN_RECONCILE_MS
          || sessionDirectoriesChanged(discovery, this.sessionRoot, now)))) {
        this.sessionDiscovery = { ...discoverRecentSessionFiles(this.sessionRoot, scanStart, trackedThreadIds, discovery?.headers),
          key: discoveryKey, at: now };
        files = this.sessionDiscovery.files;
      }
      files ??= discovery.files;
      let activityDetected = false;
      for (const filePath of files) {
        const state = this.fileStates.get(filePath) || {
          offset: 0,
          threadId: sessionThreadIdFromPath(filePath),
          executionThreadId: null,
          executionForked: false,
          executionSessionTimestamp: null,
          logicalSessionId: null,
          fallbackProvider: null,
          currentProvider: null,
          currentTurnId: null,
          currentStatus: null,
          contextCompactions: 0,
          lastTotalTokens: null,
          totalEpoch: 0,
          fileMetaSeen: false,
          forked: false,
          forkReady: true,
          forkSessionTimestamp: null,
          quotaExceeded: null,
          quotaProvider: null,
          initialized: false,
        };
        try {
          const appendedBytes = readAppendedUsageLines(filePath, state, (line) => {
            if (line.includes('"token_usage_record"')) {
              const record = parseResponseUsage(line);
              if (record) {
                if (record.timestamp <= now && (!state.forked || state.forkReady || record.turnId)) {
                  this.observeTurnStats(state, record, "record");
                }
                return;
              }
            }
            const context = parseLocalTokenContextEvent(line);
            if (context) {
              if (context.kind === "session") {
                // Rotated files can end in a runtime UUID different from the
                // conversation ID. Only the first session header owns timing;
                // copied ancestor metadata must never change that identity.
                if (!state.executionThreadId && context.sessionId) {
                  // The first scan may have caught an empty or partial header.
                  if (!this.sessionDiscovery.headers.has(filePath)) {
                    indexSubagent(this.sessionDiscovery.children, context);
                    this.sessionDiscovery.headers.set(filePath, { ...context, birthtimeMs: statSync(filePath).birthtimeMs });
                  }
                  state.agentParent = context.agentParent;
                  state.executionThreadId = context.sessionId;
                  state.threadId = context.sessionId;
                  state.executionForked = context.forked;
                  state.executionSessionTimestamp = uuidV7Timestamp(context.sessionId) ?? context.timestamp;
                }
                if (context.modelProvider) {
                  state.fallbackProvider = context.modelProvider;
                  if (!state.currentProvider) state.currentProvider = context.modelProvider;
                }
                if (context.sessionId) state.logicalSessionId = context.sessionId;
                if (!state.fileMetaSeen && (!state.threadId || context.sessionId === state.threadId)) {
                  state.fileMetaSeen = true;
                  state.forked = context.forked;
                  state.forkReady = !context.forked;
                  state.forkSessionTimestamp = uuidV7Timestamp(context.sessionId) ?? context.timestamp;
                }
              } else if (context.kind === "settings") {
                state.currentProvider = context.modelProvider || state.fallbackProvider;
              }
              if (context.kind !== "turn") return;
            }
            // A manual turn can start well before turn_context is written.
            // Retire the previous quota wait and attribute early usage to this turn.
            const start = context || parseLocalTaskStartedEvent(line);
            if (start) {
              state.currentTurnId = start.turnId;
              state.currentStatus = "running";
              state.quotaExceeded = null;
              state.quotaProvider = null;
              if (state.forked && !state.forkReady) {
                const turnTimestamp = uuidV7Timestamp(start.turnId) ?? start.timestamp;
                if (Number.isFinite(turnTimestamp) && Number.isFinite(state.forkSessionTimestamp)
                  && turnTimestamp >= state.forkSessionTimestamp) state.forkReady = true;
              }
              this.observeExecution(state, start, context ? "context" : "start");
              if (state.threadId) {
                const previous = this.threadLatest.get(state.threadId) || {};
                if (!Number.isFinite(previous.timestamp) || Number(start.timestamp) >= previous.timestamp) {
                  this.threadLatest.set(state.threadId, {
                    ...previous, timestamp: Number(start.timestamp), turnId: start.turnId,
                    currentStatus: "running", quotaExceeded: null, quotaProvider: null,
                  });
                }
              }
              return;
            }
            const turnAborted = parseLocalTurnAbortedEvent(line);
            if (turnAborted) {
              this.observeExecution(state, turnAborted, "abort");
              state.currentStatus = "paused";
              state.quotaExceeded = null;
              state.quotaProvider = null;
              if (state.threadId) {
                const previous = this.threadLatest.get(state.threadId) || {};
                if (!Number.isFinite(Number(previous.timestamp)) || turnAborted.timestamp >= Number(previous.timestamp)) {
                  this.threadLatest.set(state.threadId, {
                    ...previous,
                    timestamp: turnAborted.timestamp,
                    turnId: turnAborted.turnId || state.currentTurnId,
                    currentStatus: state.currentStatus,
                    quotaExceeded: null,
                    quotaProvider: null,
                  });
                }
              }
              return;
            }
            const message = parseGenerationTiming(line);
            if (message) {
              this.observeTurnStats(state, message, "timing");
              return;
            }
            const taskComplete = parseLocalTaskCompleteEvent(line);
            if (taskComplete) {
              this.observeTurnStats(state, taskComplete, "complete");
              this.observeExecution(state, taskComplete, "complete");
              const quotaExceeded = quotaExceededFromCompletion(taskComplete);
              state.quotaExceeded = quotaExceeded
                ? {
                    ...quotaExceeded,
                    observedLive: state.initialized || quotaExceeded.timestamp >= now - LOCAL_QUOTA_LIVE_WINDOW_MS,
                  }
                : null;
              state.quotaProvider = quotaExceeded && state.forkReady
                ? state.currentProvider || state.fallbackProvider : null;
              state.currentStatus = quotaExceeded ? "quota-paused" : "completed";
              if (state.threadId) {
                const previous = this.threadLatest.get(state.threadId) || {};
                if (!Number.isFinite(Number(previous.timestamp)) || taskComplete.timestamp >= Number(previous.timestamp)) {
                  this.threadLatest.set(state.threadId, {
                    ...previous,
                    timestamp: taskComplete.timestamp,
                    turnId: taskComplete.turnId || state.currentTurnId,
                    currentStatus: state.currentStatus,
                    quotaExceeded: state.quotaExceeded,
                    quotaProvider: state.quotaProvider,
                  });
                }
              }
              return;
            }
            const compaction = parseLocalContextCompactionEvent(line);
            if (compaction) {
              state.contextCompactions = Math.max(state.contextCompactions, compaction.windowNumber);
              if (state.threadId) {
                const previous = this.threadLatest.get(state.threadId) || {};
                this.threadLatest.set(state.threadId, {
                  ...previous,
                  timestamp: Math.max(Number(previous.timestamp) || 0, Number(compaction.timestamp) || 0),
                  contextCompactions: state.contextCompactions,
                });
              }
              return;
            }
            const event = parseLocalTokenUsageEvent(line, null, (at, snapshot, tokens, total) => {
              if (at > now || (state.forked && !state.forkReady)) return;
              const provider = state.currentProvider || state.fallbackProvider;
              if (this.classificationReady && !this.officialModelProviders.has(provider)) return;
              const used = (tokens > 0 || total > 0) && (total === null || total !== state.lastTotalTokens);
              this.credits.observe(provider, state.threadId, at, snapshot, used);
            });
            if (!event) {
              // Tool calls/results and assistant progress keep a long-running
              // round live even when no new turn_context/token_count is emitted.
              if (line.includes('"response_item"')) {
                try {
                  const item = JSON.parse(line);
                  const payload = item?.payload;
                  const tool = ["function_call", "custom_tool_call", "function_call_output", "custom_tool_call_output"].includes(payload?.type);
                  if (item?.type === "response_item" && tool) {
                    const boundary = payload.type.endsWith("_output");
                    this.observeTurnStats(state, { timestamp: Date.parse(item.timestamp), call: !boundary, boundary }, "timing");
                  }
                  const executionActivity = payload?.type === "message" ? payload.role === "assistant"
                    : ["reasoning", "function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output",
                      "local_shell_call", "web_search_call", "image_generation_call", "computer_call", "computer_call_output"].includes(payload?.type);
                  if (item?.type === "response_item" && executionActivity) this.observeExecution(state, {
                    timestamp: Date.parse(String(item.timestamp ?? "")), turnId: state.currentTurnId,
                    tool: tool ? (payload.type.endsWith("_output") ? "result" : "call") : null,
                    callId: payload.call_id,
                  }, "activity");
                } catch {}
              }
              return;
            }
            this.observeExecution(state, { timestamp: event.timestamp, turnId: state.currentTurnId }, "activity");
            const previousTotalTokens = state.lastTotalTokens;
            const totalChanged = event.totalTokens === null || event.totalTokens !== previousTotalTokens;
            if (event.totalTokens !== null
              && Number.isSafeInteger(previousTotalTokens)
              && event.totalTokens < previousTotalTokens) {
              state.totalEpoch += 1;
            }
            if (event.totalTokens !== null) state.lastTotalTokens = event.totalTokens;
            const delta = totalChanged ? event.tokens : 0;
            // Side chats can replay the parent's last snapshot before their
            // first turn. Keep its baseline above, but don't bill the fork.
            if (totalChanged && state.forkReady) this.observeTurnStats(state, event, "usage");
            if (state.threadId && (!this.threadLatest.has(state.threadId) || event.timestamp >= this.threadLatest.get(state.threadId).timestamp)) {
              this.threadLatest.set(state.threadId, {
                timestamp: event.timestamp,
                turnId: state.currentTurnId,
                currentStatus: state.currentStatus,
                contextCompactions: state.contextCompactions,
                quotaExceeded: state.quotaExceeded,
                quotaProvider: state.quotaProvider,
              });
            }
            if (state.forked && !state.forkReady) return;
            const identityScope = state.currentTurnId || state.logicalSessionId || state.threadId || "unknown";
            const identity = event.totalTokens === null
              ? `${identityScope}:last:${event.tokens}:${event.identity}`
              : `${identityScope}:epoch:${state.totalEpoch}:total:${event.totalTokens}`;
            const modelProvider = state.currentProvider || state.fallbackProvider;
            if (this.classificationReady) {
              this.recordProviderUsage(event, identity, modelProvider, delta);
            } else if (this.unclassified) {
              // Retain token metadata only, never log text or tool results.
              if (this.unclassified.length < MAX_UNCLASSIFIED_EVENTS) {
                this.unclassified.push({ event, identity, modelProvider, delta });
              } else this.unclassified = null;
            }
          });
          state.initialized = true;
          if (appendedBytes > 0) activityDetected = true;
          this.fileStates.set(filePath, state);
        } catch {}
      }
      const todayTokens = this.currentTokens();
      if (activityDetected) this.lastActivityAt = now;
      const last7DaysTokens = this.currentLast7DaysTokens();
      const lifetimeTokens = this.currentLifetimeTokens();
      if (this.counterDirty) {
        this.saveCounter(now);
      }
      this.history?.flush();
      const available = Boolean(this.sessionRoot && existsSync(this.sessionRoot));
      this.emit({
        status: available ? "ready" : todayTokens > 0 ? "stale" : "unavailable",
        dailyDate: this.dailyDate,
        weeklyAgents: available && trackedThreadIds.size ? weeklyAgentStarts(this.sessionDiscovery, now, date) : null,
        todayTokens: available || todayTokens > 0 ? todayTokens : null,
        last7DaysTokens,
        lifetimeTokens,
        ...this.getThreadView(this.currentThreadId, now),
        autoResumeTasks: this.autoResumeTasks(),
        fetchedAt: now,
        error: available ? null : "未找到本机 Codex 任务记录",
      });
      return this.view;
    }).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  async start() {
    this.running = true;
    this.watchLogs();
    await this.refresh();
    this.scheduleNextScan();
    return this.view;
  }

  watchLogs() {
    if (!this.running || !this.sessionRoot || this.watcher) return;
    this.watcher = watchSessionLogs(this.sessionRoot,
      files => this.refresh(files).catch(() => {}),
      () => {
        this.watcher = null;
        clearTimeout(this.timer);
        this.timer = null;
        this.scheduleNextScan();
      }, this.watchImpl);
  }

  scheduleNextScan() {
    if (!this.running || this.timer) return;
    const delay = this.watcher ? LOCAL_TOKEN_RECONCILE_MS : localTokenNextScanDelay({
      now: this.now(),
      lastActivityAt: this.lastActivityAt,
      activeScanMs: this.scanIntervalMs,
      idleScanMs: this.idleScanIntervalMs,
      activeWindowMs: this.activeWindowMs,
    });
    this.timer = setTimeout(() => {
      this.timer = null;
      this.watchLogs();
      this.refresh().catch(() => {}).finally(() => this.scheduleNextScan());
    }, delay);
    this.timer.unref?.();
  }

  async stop() {
    this.running = false;
    this.watcher?.close();
    this.watcher = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.refreshing?.catch(() => {});
  }
}

function subscriptionStats(limits, usage, now = Date.now()) {
  const resets = limits?.rateLimitResetCredits;
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  // Detail rows may be capped or absent. Only the service knows the total.
  const freeResetCount = count(resets?.availableCount);
  let freeResetExpiresAt = null;
  if (freeResetCount > 0 && Array.isArray(resets.credits)) {
    for (const credit of resets.credits) {
      const expiry = credit?.expiresAt;
      if (credit?.status !== "available" || !Number.isSafeInteger(expiry) || expiry * 1000 <= Number(now)
          || !Number.isFinite(new Date(expiry * 1000).getTime())) continue;
      if (freeResetExpiresAt === null || expiry < freeResetExpiresAt) freeResetExpiresAt = expiry;
    }
  }
  return {
    freeResetCount, freeResetExpiresAt,
    currentStreakDays: count(usage?.summary?.currentStreakDays),
    longestStreakDays: count(usage?.summary?.longestStreakDays),
  };
}

export function normalizeUsageView(rateLimitResponse, tokenUsageResponse, now = new Date(), accountResponse = null) {
  const mainPool = rateLimitResponse?.rateLimitsByLimitId?.codex ?? rateLimitResponse?.rateLimits;
  const planTypeValue = rateLimitResponse?.rateLimitsByLimitId?.codex?.planType
    ?? rateLimitResponse?.rateLimits?.planType ?? accountResponse?.account?.planType;
  const planType = typeof planTypeValue === "string" ? planTypeValue.trim().toLowerCase() : null;
  const windows = [];
  const seen = new Set();
  // The keyed snapshots are authoritative; the legacy snapshot may refer to
  // the last model-specific notification rather than the subscription pool.
  const snapshots = Object.entries(rateLimitResponse?.rateLimitsByLimitId || {})
    .filter(([, snapshot]) => snapshot && typeof snapshot === "object")
    .map(([limitId, snapshot]) => ({ ...snapshot, limitId }));
  snapshots.push(rateLimitResponse?.rateLimits);
  for (const snapshot of snapshots) {
    for (const item of windowsFromSnapshot(snapshot)) {
      const key = `${item.limitId || ""}:${item.position}:${item.windowDurationMins || ""}`;
      if (!seen.has(key)) {
        seen.add(key);
        windows.push(item);
      }
    }
  }

  const buckets = Array.isArray(tokenUsageResponse?.dailyUsageBuckets) ? tokenUsageResponse.dailyUsageBuckets : null;
  const todayKey = localDateKey(now);
  const todayBucket = buckets?.find((item) => item?.startDate === todayKey);
  const todayTokens = readTokenField(todayBucket, "tokens");
  const bucketByDate = new Map((buckets || [])
    .filter((item) => typeof item?.startDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.startDate))
    .map((item) => [item.startDate, item]));
  const last7DaysBuckets = Array.from({ length: 7 }, (_, offset) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    return bucketByDate.get(localDateKey(date)) || null;
  }).filter(Boolean);
  const weekCounts = last7DaysBuckets.map(item => readTokenField(item, "tokens"));
  const last7DaysTokens = weekCounts.length && weekCounts.every(Number.isSafeInteger)
    ? weekCounts.reduce((total, count) => total + count, 0)
    : null;
  const latestUsageDate = buckets
    ?.map((item) => typeof item?.startDate === "string" ? item.startDate : null)
    .filter((value) => value && /^\d{4}-\d{2}-\d{2}$/.test(value))
    .sort()
    .at(-1) || null;
  const tokenUsageAvailable = Boolean(tokenUsageResponse && typeof tokenUsageResponse === "object");
  const tokenUsageNotice = tokenUsageAvailable && !todayBucket
    ? `官方接口暂无 ${todayKey} 的 Token 数据${latestUsageDate ? `，最新数据截至 ${latestUsageDate}` : ""}`
    : null;
  const lifetimeTokens = readTokenField(tokenUsageResponse?.summary, "lifetimeTokens", "lifetime_tokens");
  return {
    status: windows.length || todayTokens !== null ? "ready" : "unavailable",
    planType,
    ...subscriptionStats(rateLimitResponse, tokenUsageResponse, now),
    creditsBalance: creditBalance(mainPool),
    creditsUnlimited: (!mainPool?.limitId || mainPool.limitId === "codex") && mainPool?.credits?.unlimited === true,
    windows: windows.map(({ position, ...item }) => item),
    todayTokens,
    last7DaysTokens,
    tokenUsageAvailable,
    latestUsageDate,
    lifetimeTokens,
    fetchedAt: Date.now(),
    error: tokenUsageNotice,
  };
}

export function officialModelProvidersFromAccount(accountResponse, configResponse) {
  const accountType = String(accountResponse?.account?.type || "").trim().toLowerCase();
  if (!["chatgpt", "chatgptauthtokens", "personalaccesstoken"].includes(accountType)) return [];
  const config = configResponse?.config && typeof configResponse.config === "object"
    ? configResponse.config
    : configResponse && typeof configResponse === "object" ? configResponse : {};
  const configuredProviders = config?.model_providers && typeof config.model_providers === "object"
    ? config.model_providers
    : config?.modelProviders && typeof config.modelProviders === "object" ? config.modelProviders : {};
  const providers = new Set([OFFICIAL_MODEL_PROVIDER_ID]);
  for (const [id, provider] of Object.entries(configuredProviders)) {
    const requiresOpenaiAuth = provider?.requires_openai_auth ?? provider?.requiresOpenaiAuth;
    if (requiresOpenaiAuth === true && String(id).trim()) providers.add(String(id).trim().toLowerCase());
  }
  return [...providers].sort();
}

function officialModelProviderResolutionReady(accountResponse, configResponse) {
  return Boolean(
    accountResponse && typeof accountResponse === "object"
    && configResponse && typeof configResponse === "object",
  );
}

export function mergeOfficialLocalUsage(officialView, localView, now = new Date()) {
  const todayKey = localDateKey(now);
  const taskUsage = {
    autoResumeTasks: localView?.autoResumeTasks && typeof localView.autoResumeTasks === "object"
      ? localView.autoResumeTasks : {},
    currentThreadId: typeof localView?.currentThreadId === "string" ? localView.currentThreadId : null,
    currentTaskTokens: Number.isSafeInteger(localView?.currentTaskTokens) && localView.currentTaskTokens >= 0 ? localView.currentTaskTokens : null,
    subagents: Array.isArray(localView?.subagents) ? localView.subagents : [],
    lastTurnSubagents: Array.isArray(localView?.lastTurnSubagents) ? localView.lastTurnSubagents : [],
    lastTurnIncomplete: localView?.lastTurnIncomplete === true,
    cacheBreakdown: localView?.cacheBreakdown ?? null,
    lastTurnCacheBreakdown: localView?.lastTurnCacheBreakdown ?? null,
    lastTurnTokens: Number.isSafeInteger(localView?.lastTurnTokens) && localView.lastTurnTokens >= 0 ? localView.lastTurnTokens : null,
    lastTurnCacheHitRate: Number.isFinite(localView?.lastTurnCacheHitRate)
      ? Math.max(0, Math.min(100, localView.lastTurnCacheHitRate)) : null,
    lastOutputSpeed: Number.isFinite(localView?.lastOutputSpeed) && localView.lastOutputSpeed > 0 ? localView.lastOutputSpeed : null,
    firstTokenLatencyMs: Number.isSafeInteger(localView?.firstTokenLatencyMs) && localView.firstTokenLatencyMs >= 0
      ? localView.firstTokenLatencyMs : null,
    turnOutputSpeed: Number.isFinite(localView?.turnOutputSpeed) && localView.turnOutputSpeed > 0 ? localView.turnOutputSpeed : null,
    speedBreakdown: localView?.speedBreakdown ?? null,
    retainedRates: localView?.retainedRates ?? null,
    liveSpeed: localView?.executionTimeRunning === true ? localView.liveSpeed ?? null : null,
    currentStatus: SESSION_STATUS_VALUES.has(localView?.currentStatus) ? localView.currentStatus : null,
    executionTimeMs: Number.isSafeInteger(localView?.executionTimeMs) && localView.executionTimeMs >= 0 ? localView.executionTimeMs : null,
    executionTimeEstimated: localView?.executionTimeEstimated === true,
    executionTimeIncomplete: localView?.executionTimeIncomplete === true,
    executionTimeRunning: localView?.executionTimeRunning === true,
    executionTimeUpdatedAt: typeof localView?.executionTimeUpdatedAt === "string" && Number.isFinite(Date.parse(localView.executionTimeUpdatedAt))
      ? localView.executionTimeUpdatedAt : null,
    cacheHitRate: localView?.cacheHitRate !== null && localView?.cacheHitRate !== undefined
      && Number.isFinite(Number(localView.cacheHitRate))
      ? Math.max(0, Math.min(100, Number(localView.cacheHitRate)))
      : null,
    contextCompactions: Number.isSafeInteger(localView?.contextCompactions) && localView.contextCompactions >= 0 ? localView.contextCompactions : null,
    quotaExceeded: localView?.quotaExceeded && typeof localView.quotaExceeded === "object"
      ? {
          eventId: String(localView.quotaExceeded.eventId || "").slice(0, 32),
          turnId: typeof localView.quotaExceeded.turnId === "string" ? localView.quotaExceeded.turnId : null,
          timestamp: Number(localView.quotaExceeded.timestamp) || null,
          resetAt: Number(localView.quotaExceeded.resetAt) || null,
          observedLive: localView.quotaExceeded.observedLive === true,
        }
      : null,
  };
  const localToday = localView?.dailyDate === todayKey
    && Number.isSafeInteger(localView?.todayTokens)
    && localView.todayTokens >= 0
    ? localView.todayTokens
    : null;
  const allowLocalBase = !Object.hasOwn(officialView || {}, "resumeAccountKey")
    || Boolean(officialView.resumeAccountKey && localView?.tokenAccountKey === officialView.resumeAccountKey);
  const localLifetime = allowLocalBase && Number.isSafeInteger(localView?.lifetimeTokens)
    && localView.lifetimeTokens >= 0
    ? localView.lifetimeTokens
    : null;
  const localLast7Days = allowLocalBase && Number.isSafeInteger(localView?.last7DaysTokens)
    && localView.last7DaysTokens >= 0
    ? localView.last7DaysTokens
    : null;
  return {
    ...officialView,
    ...taskUsage,
    todayTokens: localToday,
    last7DaysTokens: localLast7Days ?? officialView?.last7DaysTokens ?? null,
    lifetimeTokens: localLifetime ?? officialView?.lifetimeTokens ?? null,
    tokenUsageAvailable: true,
    todayTokenScope: localToday === null ? null : "local-official-conversations",
    localTodayTokens: localToday,
    error: localView?.error || officialView?.error || null,
  };
}

function formatMetricTokens(value) {
  if (!Number.isFinite(Number(value))) return "--";
  const number = Math.max(0, Number(value));
  if (number >= 100000000) return `${(number / 100000000).toFixed(2)}亿`;
  if (number >= 10000) return `${Math.round(number / 10000)}万`;
  return String(Math.round(number));
}

function formatExactMetricTokens(value) {
  if (!Number.isFinite(Number(value))) return "--";
  return String(Math.round(Math.max(0, Number(value)))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatMetricReset(timestamp) {
  if (!Number.isFinite(Number(timestamp)) || Number(timestamp) <= 0) return "重置时间未知";
  const date = new Date(Number(timestamp) * 1000);
  if (!Number.isFinite(date.getTime())) return "重置时间未知";
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function toOfficialUsageSource(view, now = Date.now()) {
  // Display only the main subscription pool; model-specific pools (e.g. Spark)
  // must not fill a missing main window. Keep raw windows for quota consumers.
  const availableWindows = (Array.isArray(view?.windows) ? view.windows : [])
    .filter((item) => !item?.limitId || item.limitId === "codex");
  const isPro = String(view?.planType || "").trim().toLowerCase() === "pro";
  const metrics = [];
  const officialWindows = [
    {
      id: "primaryRemaining",
      label: "5小时",
      item: isPro ? null : availableWindows.find((item) => quotaWindowId(item.windowDurationMins) === "primaryRemaining") || null,
      defaultVisible: true,
    },
    {
      id: "secondaryRemaining",
      label: "7天",
      item: availableWindows.find((item) => quotaWindowId(item.windowDurationMins) === "secondaryRemaining") || null,
      defaultVisible: false,
    },
  ];
  for (const { id, label, item, defaultVisible } of officialWindows) {
    const remainingValue = item?.remainingPercent === null || item?.remainingPercent === undefined
      ? "--"
      : `${Math.round(item.remainingPercent)}%`;
    metrics.push({
      id,
      label: `${label}剩余`,
      display: `${label} ${remainingValue}`,
      detail: `${label}剩余：${remainingValue}`,
      value: remainingValue,
      resetsAt: Number.isFinite(Number(item?.resetsAt)) && Number(item.resetsAt) > 0
        ? Number(item.resetsAt)
        : null,
      defaultVisible,
    });
  }
  const resetAt = metrics.find(metric => metric.resetsAt > 0)?.resetsAt;
  const resetValue = resetAt ? formatMetricReset(resetAt) : "--";
  metrics.push({
    id: "primaryReset",
    label: "重置时间",
    display: `重置 ${resetValue}`,
    detail: `当前可用周期重置：${resetValue}`,
    value: resetValue,
    defaultVisible: false,
  });
  const addCount = (id, label, unit) => {
    const count = view?.[id];
    const value = Number.isSafeInteger(count) && count >= 0 ? String(count) : "--";
    metrics.push({ id, label, value, display: `${label} ${value}${value === "--" ? "" : unit}`, defaultVisible: false });
  };
  addCount("freeResetCount", "免费重置次数", "次");
  const expiry = view?.freeResetExpiresAt;
  const expiryValue = view?.freeResetCount > 0 && expiry * 1000 > now ? formatMetricReset(expiry) : "--";
  metrics.push({
    id: "freeResetExpiresAt", label: "免费重置到期", value: expiryValue,
    display: `免费重置到期 ${expiryValue}`, defaultVisible: false,
  });
  if (view?.tokenUsageAvailable || (view?.todayTokens !== null && view?.todayTokens !== undefined)) {
    const todayValue = view?.todayTokens === null || view?.todayTokens === undefined
      ? "--"
      : formatMetricTokens(view.todayTokens);
    metrics.push({
      id: "todayTokens",
      label: "今日 Token",
      display: `今日 ${view?.todayTokens === null || view?.todayTokens === undefined ? "--" : formatMetricTokens(view.todayTokens)}`,
      detail: `今日 Token：${todayValue}`,
      value: todayValue,
      defaultVisible: true,
    });
  }
  if (view?.last7DaysTokens !== null && view?.last7DaysTokens !== undefined) {
    const last7DaysValue = formatMetricTokens(view.last7DaysTokens);
    metrics.push({
      id: "last7DaysTokens",
      label: "近7天 Token",
      display: `近7天 ${last7DaysValue}`,
      detail: `近7天 Token：${last7DaysValue}`,
      value: last7DaysValue,
      defaultVisible: false,
    });
  }
  if (view?.lifetimeTokens !== null && view?.lifetimeTokens !== undefined) {
    metrics.push({
      id: "lifetimeTokens",
      label: "累计 token",
      display: `累计 ${formatMetricTokens(view.lifetimeTokens)}`,
      detail: `累计 token：${formatMetricTokens(view.lifetimeTokens)}`,
      value: formatMetricTokens(view.lifetimeTokens),
      defaultVisible: false,
    });
  }
  addCount("currentStreakDays", "当前连续使用天数", "天");
  addCount("longestStreakDays", "历史最长连续使用天数", "天");
  metrics.push({ ...creditMetric("creditsBalance", "剩余 Credits", view?.creditsBalance),
    balanceObservedAt: view?.balanceObservedAt ?? null });
  metrics.push(creditMetric("todayCredits", "今日消耗 Credits",
    view?.todayCredits ?? view?.dailyNet, view?.todayCredits == null));
  return {
    id: "official",
    label: "官方订阅",
    accountType: "subscription",
    status: view?.status || "unavailable",
    error: view?.error || null,
    fetchedAt: view?.fetchedAt || null,
    metrics,
  };
}

function sessionTokenMetrics(view) {
  const valid = value => Number.isSafeInteger(value) && value >= 0;
  const metric = (id, label, compact, count, incomplete = false) => {
    const value = valid(count) ? formatMetricTokens(count) + (incomplete ? "+" : "") : "--";
    return { id, label, display: compact + " " + value, value, detail: label + " " + value,
      exactTokens: valid(count) ? count : null, incomplete, defaultVisible: id === "currentTaskTokens" };
  };
  // Aggregate only for display. Session counters, the provider totals and
  // cache hit rates continue to use the original, deduplicated log events.
  const combined = (id, label, compact, main, agents, partial = false) => {
    agents = Array.isArray(agents) ? agents : [];
    const known = agents.filter(agent => valid(agent.tokens));
    const subtotal = known.reduce((sum, agent) => sum + agent.tokens, 0);
    const count = valid(main) || known.length ? (valid(main) ? main : 0) + subtotal : null;
    const incomplete = partial || known.length < agents.length || (agents.length > 0 && !valid(main));
    return { ...metric(id, label, compact, count, incomplete), agents,
      mainTokens: valid(main) ? main : null,
      subagentTokens: valid(subtotal) && (known.length || (!agents.length && !partial)) ? subtotal : null };
  };
  const current = combined("currentTaskTokens", "当前会话累计 Token", "会话", view?.currentTaskTokens, view?.subagents);
  const rows = [current];
  const { agents, mainTokens, subagentTokens } = current;
  if (agents.length) {
    rows.push(
      metric("mainThreadTokens", "仅主会话 Token", "主会话", mainTokens),
      { id: "subagentCount", label: "子 Agent 数量", value: String(agents.length),
        display: "子 Agent " + agents.length, defaultVisible: false },
      { ...metric("subagentTokens", "子 Agent 累计 Token", "子用量", subagentTokens,
        agents.some(agent => !valid(agent.tokens))), agents },
    );
  }
  rows.push(combined("lastTurnTokens", "上次回答消耗 Token", "上次回答",
    view?.lastTurnTokens, view?.lastTurnSubagents, view?.lastTurnIncomplete));
  return rows;
}

export function toSessionUsageSource(view, now = Date.now()) {
  const durationMs = Number.isSafeInteger(view?.executionTimeMs) && view.executionTimeMs >= 0 ? view.executionTimeMs : null;
  const seconds = durationMs === null ? 0 : Math.floor(durationMs / 1000);
  const durationValue = durationMs === null ? "--" : `${seconds >= 3600 ? `${Math.floor(seconds / 3600)}时` : ""}${seconds >= 60 ? `${Math.floor(seconds / 60) % 60}分` : ""}${seconds % 60}秒${view?.executionTimeIncomplete ? "+" : ""}`;
  const cacheHitValue = view?.cacheHitRate !== null && view?.cacheHitRate !== undefined
    && Number.isFinite(Number(view.cacheHitRate))
    ? `${Number(Number(view.cacheHitRate).toFixed(1))}%`
    : "--";
  const compactionValue = view?.contextCompactions === null || view?.contextCompactions === undefined
    ? "--"
    : String(Math.max(0, Math.round(Number(view.contextCompactions))));
  const ready = typeof view?.currentThreadId === "string" && view.currentThreadId.length > 0;
  const live = ready && view.executionTimeRunning ? view.liveSpeed : null;
  const timing = live ? {
    running: true, durationMs: live.durationMs, sampledAt: view.executionTimeUpdatedAt || new Date(now).toISOString(),
  } : {};
  const outputSpeed = ready && Number.isFinite(view.lastOutputSpeed) && view.lastOutputSpeed > 0
    ? `${view.lastOutputSpeed.toFixed(1)} tok/s` : "--";
  const latency = live?.waiting ? `…${(live.durationMs / 1000).toFixed(1)}s`
    : live?.upperBound ? `${(Math.ceil(view.firstTokenLatencyMs / 100) / 10).toFixed(1)}s`
    : ready && Number.isSafeInteger(view.firstTokenLatencyMs) && view.firstTokenLatencyMs >= 0
      ? `${(view.firstTokenLatencyMs / 1000).toFixed(1)}s` : "--";
  const turnSpeed = ready && Number.isFinite(view.turnOutputSpeed) && view.turnOutputSpeed > 0
    ? `${view.turnOutputSpeed.toFixed(1)} tok/s` : "--";
  return {
    id: "session",
    label: "本会话",
    accountType: "session",
    status: ready ? "ready" : "unavailable",
    error: ready ? null : "未识别当前会话",
    fetchedAt: view?.fetchedAt || now,
    metrics: [
      ...sessionTokenMetrics(view),
      creditMetric("sessionCredits", "本会话消耗 Credits", ready ? view?.sessionCredits : null),
      {
        id: "cacheHitRate",
        cacheBreakdown: view?.cacheBreakdown ?? null,
        label: "总缓存命中率",
        display: `总缓存 ${cacheHitValue}`,
        detail: `总缓存命中率：${cacheHitValue}`,
        value: cacheHitValue,
        defaultVisible: false,
      },
      {
        id: "lastTurnCacheHitRate",
        cacheBreakdown: view?.lastTurnCacheBreakdown ?? null,
        label: "上次回答缓存命中率",
        value: Number.isFinite(view?.lastTurnCacheHitRate) ? `${Number(view.lastTurnCacheHitRate.toFixed(1))}%` : "--",
        display: `上次缓存 ${Number.isFinite(view?.lastTurnCacheHitRate) ? `${Number(view.lastTurnCacheHitRate.toFixed(1))}%` : "--"}`,
        detail: "最近一次已完成回答的缓存输入 Token / 输入 Token；生成中保留上次完成值。",
        defaultVisible: false,
      },
      {
        id: "lastOutputSpeed",
        ...timing,
        waitingForTool: Boolean(live?.waitingForTool),
        ...(live?.previousTextSpeed > 0 && { previousSpeed: live.previousTextSpeed }),
        label: "正文输出速度",
        value: outputSpeed,
        display: `正文 ${outputSpeed}`,
        defaultVisible: false,
      },
      {
        id: "firstTokenLatency",
        ...timing,
        waiting: live?.waiting === true,
        upperBound: live?.upperBound === true,
        label: "首字延迟",
        value: latency,
        display: `首字 ${latency}`,
        defaultVisible: false,
      },
      {
        id: "turnOutputSpeed",
        ...timing,
        ...(!live && ready && view.retainedRates ? { ...view.retainedRates, retained: true } : {}),
        waitingForTool: Boolean(live?.waitingForTool),
        subagentActive: Boolean(live?.subagentActive),
        ...(live?.previousSpeed > 0 && { previousSpeed: live.previousSpeed }),
        ...(live?.previousCombinedSpeed > 0 && { previousCombinedSpeed: live.previousCombinedSpeed }),
        ...(live?.previousSubagentSpeed > 0 && { previousSubagentSpeed: live.previousSubagentSpeed }),
        speedBreakdown: ready ? view.speedBreakdown ?? null : null,
        outputTokens: live?.outputTokens ?? null,
        label: "输出速度",
        value: turnSpeed,
        display: `输出 ${turnSpeed}`,
        defaultVisible: false,
      },
      {
        id: "contextCompactions",
        label: "自动压缩上下文次数",
        display: `压缩 ${compactionValue}`,
        detail: `自动压缩上下文次数：${compactionValue}`,
        value: compactionValue,
        defaultVisible: false,
      },
      {
        id: "executionTime",
        statusCode: ready && SESSION_STATUS_VALUES.has(view.currentStatus) ? view.currentStatus : null,
        label: "执行总耗时",
        display: `耗时 ${durationValue}`,
        detail: `执行总耗时：${durationValue}；${view?.executionTimeEstimated ? "含估算时间，" : ""}+ 表示历史记录不完整。`,
        value: durationValue,
        durationMs,
        estimated: view?.executionTimeEstimated === true,
        incomplete: view?.executionTimeIncomplete === true,
        running: view?.executionTimeRunning === true,
        sampledAt: view?.executionTimeUpdatedAt || new Date(now).toISOString(),
        defaultVisible: false,
      },
      {
        id: "autoResume",
        label: "额度恢复续跑",
        display: "续跑 --",
        detail: "额度恢复续跑：--",
        value: "--",
        defaultVisible: false,
      },
    ],
  };
}

function saveJsonFile(filePath, value) {
  if (!filePath || !value) return;
  mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporaryPath, filePath);
}

const resetForecastMetric = (id, label, hours, probability = null) => {
  const value = probability === null ? "--" : `${(probability * 100).toFixed(1)}%`;
  return {
    id,
    label,
    value,
    display: `${hours}h ${value}`,
    detail: "社区统计预测，并非 OpenAI 官方数据",
    defaultVisible: false,
  };
};

const FORECAST_CACHE_MS = 24 * 3600000;
const normalizeTiboActivity = (value, { now, refreshMs, previous = null, force = false }) => {
  if (previous && !force && Number(previous.nextRefreshAt) > now) return previous;
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : null;
  const text = typeof source?.text === "string" ? source.text.trim().slice(0, 25000) : "";
  const createdAt = Date.parse(String(source?.createdAt || ""));
  const sourceUrl = String(source?.sourceUrl || "").trim();
  const validUrl = /^https:\/\/(?:www\.)?x\.com\/thsottiaux\/status\/\d{6,24}$/i.test(sourceUrl);
  if (!text || !Number.isFinite(createdAt) || !validUrl) {
    return previous && now - previous.fetchedAt < FORECAST_CACHE_MS
      ? { ...previous, stale: true, nextRefreshAt: now + refreshMs } : null;
  }
  return {
    text,
    createdAt,
    sourceUrl,
    fetchedAt: now,
    nextRefreshAt: now + refreshMs,
  };
};

export function normalizeResetForecastView(payload, {
  now = Date.now(),
  refreshMs = RESET_FORECAST_REFRESH_MS,
  tiboRefreshMs = TIBO_ACTIVITY_REFRESH_MS,
  previous = null,
  force = false,
} = {}) {
  const viewModel = payload?.viewModel;
  const valid = payload?.schemaVersion === "public-v1" && viewModel && typeof viewModel === "object";
  const probabilities = valid
    ? [viewModel.probability12h, viewModel.probability24h, viewModel.probability48h, viewModel.probability72h]
      .map(value => typeof value === "string" && value.trim() ? Number(value) : value)
    : [];
  const probabilitiesValid = probabilities.length === 4
    && probabilities.every(value => Number.isFinite(value) && value >= 0 && value <= 1);
  if (!valid || !probabilitiesValid) {
    if (Number.isFinite(previous?.fetchedAt) && previous.metrics?.length) {
      return { ...previous, status: "stale", error: "重置概率预测接口暂不可用，显示上次数据", nextRefreshAt: now + refreshMs };
    }
    return {
      id: "reset-forecast",
      label: "重置概率预测（仅供参考）",
      accountType: "forecast",
      status: "unavailable",
      error: "重置概率预测接口暂不可用",
      fetchedAt: null,
      nextRefreshAt: now + refreshMs,
      metrics: [
        resetForecastMetric("probability12h", "12小时内", 12),
        resetForecastMetric("probability24h", "24小时内", 24),
        resetForecastMetric("probability48h", "48小时内", 48),
        resetForecastMetric("probability72h", "72小时内", 72),
      ],
    };
  }
  const stale = payload?.dataHealth?.stale === true || payload?.dataHealth?.overall === "stale";
  return {
    id: "reset-forecast",
    label: "重置概率预测（仅供参考）",
    accountType: "forecast",
    status: stale ? "stale" : "ready",
    error: stale ? "社区预测数据已过期" : null,
    fetchedAt: now,
    nextRefreshAt: now + refreshMs,
    resetMethod: viewModel.activeWindow?.active === true && viewModel.activeWindow?.kind === "official"
      && ["banked", "forced"].includes(viewModel.activeWindow.noticeKind)
      ? viewModel.activeWindow.noticeKind : "unknown",
    latestActivity: normalizeTiboActivity(payload?.latestTiboActivity, {
      now,
      refreshMs: tiboRefreshMs,
      previous: previous?.latestActivity,
      force,
    }),
    metrics: [
      resetForecastMetric("probability12h", "12小时内", 12, probabilities[0]),
      resetForecastMetric("probability24h", "24小时内", 24, probabilities[1]),
      resetForecastMetric("probability48h", "48小时内", 48, probabilities[2]),
      resetForecastMetric("probability72h", "72小时内", 72, probabilities[3]),
    ],
  };
}

// Reuse the public schema validator on disk reads. Keep only the four
// probabilities, the announcement kind and the last validated public post.
function readForecastCache(file, now) {
  if (!file) return null;
  try {
    if (statSync(file).size > 128 * 1024) return null;
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (!Number.isFinite(data.fetchedAt) || data.fetchedAt > now || now - data.fetchedAt >= FORECAST_CACHE_MS) return null;
    const view = normalizeResetForecastView(data, { now: data.fetchedAt });
    if (view.status === "unavailable") return null;
    const post = view.latestActivity;
    if (post) {
      const at = data.latestTiboActivity.fetchedAt;
      view.latestActivity = Number.isFinite(at) && at <= data.fetchedAt && now - at < FORECAST_CACHE_MS
        ? { ...post, fetchedAt: at, stale: true } : null;
    }
    return { ...view, status: "stale", error: "正在更新，显示上次数据", nextRefreshAt: 0 };
  } catch { return null; }
}

function saveForecastCache(file, view, raw) {
  if (!file) return;
  const { fetchedAt, resetMethod, latestActivity: post } = view;
  const viewModel = Object.fromEntries(view.metrics.map(({ id }) => [id, Number(raw[id])]));
  if (resetMethod !== "unknown") viewModel.activeWindow = { active: true, kind: "official", noticeKind: resetMethod };
  try {
    saveJsonFile(file, { schemaVersion: "public-v1", fetchedAt, viewModel,
      latestTiboActivity: post && { text: post.text, createdAt: new Date(post.createdAt).toISOString(),
        sourceUrl: post.sourceUrl, fetchedAt: post.fetchedAt } });
  } catch { /* The live feed also works without a writable cache. */ }
}

async function fetchResetJson(fetchImpl, url, signal, limit) {
  const response = await fetchImpl(url, {
    method: "GET", credentials: "omit", redirect: "error", headers: { Accept: "application/json" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  if (!response?.ok) {
    const retry = response?.headers?.get?.("retry-after");
    const retryAt = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
    throw Object.assign(Error("Reset feed unavailable"), { retryAt: Number.isFinite(retryAt) ? retryAt : null });
  }
  const type = response.headers.get("content-type");
  if (type && !/^application\/json\b/i.test(type)) throw Error("Invalid reset feed");
  return JSON.parse(await readLimitedResponseText(response, "重置预测与预告", limit));
}

export class ResetForecastClient {
  constructor({
    fetchImpl = globalThis.fetch,
    cachePath = null,
    refreshMs = RESET_FORECAST_REFRESH_MS,
    tiboRefreshMs = TIBO_ACTIVITY_REFRESH_MS,
    managed = false,
    onUpdate = () => {},
    now = Date.now,
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.refreshMs = refreshMs;
    this.tiboRefreshMs = tiboRefreshMs;
    this.managed = managed;
    this.onUpdate = onUpdate;
    this.now = now;
    this.cachePath = cachePath;
    this.view = readForecastCache(cachePath, this.now()) ||
      { ...normalizeResetForecastView(null, { now: this.now(), refreshMs, tiboRefreshMs }), status: "loading", error: null, nextRefreshAt: 0 };
    this.timer = null;
    this.refreshing = null;
    this.stopped = true;
  }

  emit(view) {
    this.view = view;
    this.onUpdate(view);
  }

  async refresh({ force = false } = {}) {
    if (this.refreshing) return this.refreshing;
    if (!force && Number(this.view.nextRefreshAt) > this.now()) return this.view;
    const controller = this.controller = new AbortController();
    this.refreshing = Promise.resolve().then(async () => {
      if (controller.signal.aborted) return this.view;
      let next;
      try {
        const payload = await fetchResetJson(this.fetchImpl, RESET_FORECAST_URL, controller.signal);
        if (controller.signal.aborted) return this.view;
        next = normalizeResetForecastView(payload, {
          now: this.now(),
          refreshMs: this.refreshMs,
          tiboRefreshMs: this.tiboRefreshMs,
          previous: { latestActivity: this.view.latestActivity },
          force,
        });
        if (next.status === "unavailable") throw new Error(next.error);
        saveForecastCache(this.cachePath, next, payload.viewModel);
      } catch {
        if (controller.signal.aborted) return this.view;
        const now = this.now();
        next = normalizeResetForecastView(null, {
          now,
          refreshMs: this.refreshMs,
          tiboRefreshMs: this.tiboRefreshMs,
          previous: now - this.view.fetchedAt < FORECAST_CACHE_MS ? this.view : null,
        });
        if (next.latestActivity && now - next.latestActivity.fetchedAt >= FORECAST_CACHE_MS) next.latestActivity = null;
      }
      this.controller = this.refreshing = null;
      this.emit(next);
      return this.view;
    });
    return this.refreshing;
  }

  async start() {
    if (!this.stopped) return this.view;
    this.stopped = false;
    await this.refresh({ force: true });
    if (!this.managed && !this.stopped) {
      this.timer = setInterval(() => this.refresh().catch(() => {}), this.refreshMs);
      this.timer.unref?.();
    }
    return this.view;
  }

  async stop() {
    this.stopped = true;
    this.controller?.abort();
    this.controller = this.refreshing = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

const NEWS_ENDPOINT = "https://daily.ai225.com/api/v1/daily/latest.json";
const NEWS_BACKUP = "https://60s.viki.moe/v3/ai-news";
const NEWS_CACHE_VERSION = 3;
const AIHOT = "https://aihot.news/api/v1/";
const hotCategories = { "ai-models": "AI 模型", "ai-products": "AI 产品", industry: "行业动态", paper: "论文", tip: "教程", opinion: "观点" };
const NEWS_INTERVAL = 8 * 60 * 60 * 1000;
const NEWS_RETRY_MS = [15, 60, 240].map(minutes => minutes * 60000);
// The 08:00 Beijing edition boundary coincides with midnight UTC.
const nextEdition = now => now - now % 86400000 + 86400000;
const newsCheck = (now, failures, provider) => provider === "AIHOT" && !failures
  ? Math.min(now + 7200000, nextEdition(now) + 60000) : now + (NEWS_RETRY_MS[failures - 1] ?? NEWS_INTERVAL);
// The publisher groups items by Beijing date, independent of the Windows time zone.
const newsDay = time => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
const newsField = (value, limit) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
function headlines(rows, date) {
  const items = new Map();
  for (const row of rows) {
    if (!row || (row.date && row.date !== date)) continue;
    const title = newsField(row.title, 160);
    if (!title) continue;
    const importance = Number.isFinite(row.importance) ? row.importance : null;
    const previous = items.get(title);
    if (previous && (previous.importance ?? -Infinity) >= (importance ?? -Infinity)) continue;
    const summary = newsField(row.summary, 600), category = newsField(row.category, 40);
    const reason = newsField(row.reason, 400);
    items.set(title, { title, source: newsField(row.source, 100), url: newsLink(row.url), ...(reason && { reason }),
      ...(summary && { summary }), ...(category && { category }), ...(importance != null && { importance }) });
  }
  // Stable sorting preserves the publisher's order for ties and unranked feeds.
  return [...items.values()].sort((a, b) => (b.importance ?? -Infinity) - (a.importance ?? -Infinity));
}

function hotHeadlines(report, selected) {
  const seen = new Set(), rows = [];
  function add(entry, category) {
    const title = newsField(entry?.title, 160);
    if (!title) return;
    const links = entry.links;
    const keys = [entry.id, links?.original, links?.aihot, title].filter(key => typeof key === "string" && key);
    if (keys.some(key => seen.has(key))) return;
    for (const key of keys) seen.add(key);
    rows.push({ title, source: entry.source?.name, summary: entry.summary, reason: entry.reason,
      category, importance: entry.score, url: newsLink(links?.original) || links?.aihot });
  }
  for (const item of selected) add(item, hotCategories[item?.category]);
  for (const section of report.sections ?? []) for (const item of section?.items ?? []) add(item, section.label);
  for (const item of report.flashes ?? []) add(item, "快讯");
  for (const item of report.highlights ?? []) add(item, "精选");
  return headlines(rows, report.date);
}

const TOPIC_INTERVAL = 300000;
const TOPIC_MAX_AGE = 86400000;
function topicRows(data, previous = []) {
  if (data?.schemaVersion !== 1 || !Array.isArray(data.items) || !data.items.length || data.items.length > 10) throw Error("Invalid hot topics");
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
  const ids = new Set();
  const rows = data.items.map(item => {
    const id = newsField(item.storyPublicId, 96) || newsField(item.id, 96);
    const title = newsField(item.title, 160);
    if (!id || !title || ids.has(id)) throw Error("Invalid topic");
    ids.add(id);
    const at = Date.parse(item.latestAt);
    return { id, title, rank: item.rank, url: newsLink(item.links?.original) || newsLink(item.links?.aihot),
      source: newsField(item.source?.name, 100), sourceCount: count(item.sourceCount),
      signalCount: count(item.signalCount), participantCount: count(item.participantCount),
      sourceNames: Array.isArray(item.sourceNames) ? item.sourceNames.slice(0, 20).map(name => newsField(name, 100)).filter(Boolean) : [],
      latestAt: Number.isFinite(at) ? at : null };
  }).sort((a,b) => a.rank - b.rank);
  const same = rows.length === previous.length && rows.every((row, i) => row.id === previous[i].id);
  for (const [i, row] of rows.entries()) {
    if (row.rank !== i + 1) throw Error("Invalid rank");
    const old = previous.find(item => item.id === row.id);
    row.change = same ? old.change : !previous.length ? null : old ? old.rank - row.rank : "new";
  }
  return rows;
}

// One shared feed per background process. No account or conversation data is used.
export class DailyNewsClient {
  constructor({ fetchImpl = globalThis.fetch, now = Date.now, onUpdate = () => {}, cachePath = null, topicsPath = null } = {}) {
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.onUpdate = onUpdate;
    this.cachePath = cachePath;
    this.view = { date: "", items: [], stale: false };
    this.hot = {};
    this.topicsPath = topicsPath;
    this.topicCache = {};
    this.topics = { items: [], checkedAt: null, stale: false };
    if (topicsPath) try {
      if (statSync(topicsPath).size <= 256 * 1024) {
        const saved = JSON.parse(readFileSync(topicsPath, "utf8"));
        if (Number.isFinite(saved.at) && saved.at <= now() && saved.at > now() - TOPIC_MAX_AGE) {
          if (Number.isFinite(saved.checkedAt) && saved.checkedAt > now() - TOPIC_MAX_AGE && saved.checkedAt <= saved.at) {
            const items = topicRows(saved.topics.data);
            for (const row of items) {
              const delta = saved.changes?.[row.rank - 1];
              if (delta === "new" || Number.isInteger(delta) && Math.abs(delta) < 10) row.change = delta;
            }
            this.topics = { items, checkedAt: saved.checkedAt, stale: !!saved.failed || now() >= saved.at + TOPIC_INTERVAL };
          } else {
            this.topics.stale = true;
            delete saved.topics;
          }
          this.topicCache = saved;
        }
      }
    } catch { /* Ignore missing or malformed rankings. */ }
    this.failures = 0;
    this.nextCheck = 0;
    if (!cachePath) return;
    try {
      if (statSync(cachePath).size > 512 * 1024) return;
      const { version, date, items, checkedAt, stale, failures, provider, hot } = JSON.parse(readFileSync(cachePath, "utf8"));
      if (!Array.isArray(items) || !Number.isFinite(checkedAt) || checkedAt > now()) return;
      if (items.length && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > newsDay(now()) || date < newsDay(now() - 7 * 86400000))) return;
      // Show older editions during migration, but start the new primary immediately.
      if (version === NEWS_CACHE_VERSION) {
        if (hot && typeof hot === "object" && !Array.isArray(hot)) this.hot = hot;
        if (Number.isInteger(failures) && failures > 0) this.failures = Math.min(failures, NEWS_RETRY_MS.length + 1);
        if (items.length || !stale || this.failures) this.nextCheck = newsCheck(checkedAt, this.failures, provider);
      }
      this.view = { date: items.length ? date : "", items: headlines(items, date), provider: ["AIHOT", "AI225"].includes(provider) ? provider : "60s",
        stale: !!stale || now() >= this.nextCheck };
    } catch { /* Missing or damaged cache. */ }
  }

  async request(endpoint, signal, key, cache = this.hot) {
    const now = this.now(), cached = key && cache[key];
    if (cached && now < cached.until) return cached.data;
    if (key && (now < this.hot.blocked || now < this.topicCache.blocked)) throw Error("AIHOT cooling down");
    const headers = { Accept: "application/json" };
    if (cached?.etag && cached.data) headers["If-None-Match"] = cached.etag;
    const response = await this.fetchImpl(endpoint, {
      method: "GET", headers, credentials: "omit", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    const ttl = response.headers.get("cache-control")?.matchAll(/\b(?:s-maxage|max-age)=(\d+)/gi);
    const until = now + Math.max(60, ...Array.from(ttl ?? [], m => Number(m[1]))) * 1000;
    if (response.status === 304 && cached?.data) {
      cached.until = until;
      return cached.data;
    }
    if (key && !response.ok) {
      const retry = response.headers.get("retry-after");
      const delay = Number.isFinite(+retry) ? +retry * 1000 : Date.parse(retry) - now;
      if (key !== "topics" || retry || [429, 566, 567].includes(response.status)) {
        this.hot.blocked = Math.max(this.hot.blocked || 0, until, now + (delay || 0), [566, 567].includes(response.status) ? now + 3600000 : 0);
      }
    }
    if (!response.ok) throw Object.assign(Error("News unavailable"), { status: response.status });
    if (!/^application\/json\b/i.test(response.headers.get("content-type") || "")) throw Error("Invalid news type");
    const data = JSON.parse(await readLimitedResponseText(response, "AI 日报", 128 * 1024));
    if (key) {
      if (data?.schemaVersion !== 1 || !(key === "daily" ? data.report?.date : Array.isArray(data.items))) throw Error("Invalid AIHOT data");
      cache[key] = { data, etag: response.headers.get("etag"), until };
    }
    return data;
  }

  refreshTopics(force = false) {
    const now = this.now(), cache = this.topicCache;
    if (this.topicController || now < cache.topics?.until ||
        (cache.at != null && now < cache.at + (force ? 60000 : TOPIC_INTERVAL))) return;
    return this.readTopics(now, cache);
  }

  async readTopics(now, cache) {
    const controller = this.topicController = new AbortController();
    this.onUpdate(this.view);
    const pending = { topics: cache.topics };
    try {
      const data = await this.request(AIHOT + "hot-topics", controller.signal, "topics", pending);
      if (controller.signal.aborted) return;
      const previous = now - this.topics.checkedAt <= TOPIC_MAX_AGE ? this.topics.items : [];
      const rows = topicRows(data, previous);
      const items = JSON.stringify(rows) === JSON.stringify(previous) ? previous : rows;
      this.topics = { items, checkedAt: now, stale: false };
      cache.topics = pending.topics;
      cache.changes = items.map(row => row.change);
      cache.checkedAt = now;
    } catch {
      if (controller.signal.aborted) return;
      if (now - this.topics.checkedAt > TOPIC_MAX_AGE) {
        this.topics = { items: [], checkedAt: null };
        delete cache.topics;
      }
      this.topics.stale = true;
    }
    this.topicController = null;
    cache.at = now;
    cache.failed = this.topics.stale;
    cache.blocked = Math.max(this.hot.blocked || 0, cache.blocked || 0);
    try { saveJsonFile(this.topicsPath, cache); } catch { /* In-memory fallback. */ }
    this.onUpdate(this.view);
  }

  async readHot(signal, now) {
    const issue = new Date(now).toISOString().slice(0, 10);
    const { report } = await this.request(AIHOT + "dailies/latest", signal, "daily");
    if (report.date !== issue || !hotHeadlines(report, []).length || signal.aborted) return null;
    this.hot.daily.until = Math.max(this.hot.daily.until, nextEdition(now));
    const recent = await this.request(AIHOT + "items?mode=selected&window=24h&limit=100", signal, "selected").catch(() => null);
    const items = hotHeadlines(report, Array.isArray(recent?.items) ? recent.items : []);
    return { date: issue, items, provider: "AIHOT" };
  }

  async read(provider, signal, date) {
    const primary = provider === "AI225";
    const endpoint = primary ? NEWS_ENDPOINT : date ? NEWS_BACKUP + "?date=" + date : NEWS_BACKUP;
    const data = await this.request(endpoint, signal);
    const rows = primary ? data?.items : data?.news;
    if (!Array.isArray(rows) || !/^\d{4}-\d{2}-\d{2}$/.test(data.date) || (date && data.date !== date)
      || (primary && data.api_version !== "v1")) throw Error("Invalid news");
    return { date: data.date, items: headlines(rows, data.date), provider };
  }

  async refresh({ force = false } = {}) {
    const now = this.now();
    if (this.controller || (!force && now < this.nextCheck)) return;
    const controller = this.controller = new AbortController();
    const today = newsDay(now);
    const yesterday = newsDay(now - 86400000);
    const oldest = newsDay(now - 7 * 86400000);
    let next = this.view;
    if (next.date && (next.date < oldest || next.date > today)) next = { date: "", items: [] };
    let primary = await this.readHot(controller.signal, now).catch(() => null);
    if (this.controller !== controller) return;
    if (!primary) primary = await this.read("AI225", controller.signal).catch(() => null);
    if (primary && (primary.date > today || primary.date < oldest)) primary = null;
    let failed = !primary;
    if (primary?.items.length && primary.date >= next.date) next = primary;
    if (!controller.signal.aborted && primary?.provider !== "AIHOT" && (!primary?.items.length || primary.date !== today)) {
      // AI225 publishes "latest" rather than a requested date. Prefer today's
      // backup over yesterday's edition, without rolling back a newer cache.
      let limited = false;
      const backup = await this.read("60s", controller.signal, today).catch(error => {
        limited = error.status === 429 || error.status === 403;
        return null;
      });
      if (backup?.items.length) {
        next = backup;
        failed = false;
      } else {
        if (!backup) failed = true;
        if (!controller.signal.aborted && !limited && next.date < yesterday) {
          const fallback = await this.read("60s", controller.signal).catch(() => null);
          if (fallback?.date !== yesterday) failed = true;
          else if (fallback.items.length) next = fallback;
        }
      }
    }
    if (this.controller !== controller) return;
    this.controller = null;
    this.failures = failed ? Math.min(this.failures + 1, NEWS_RETRY_MS.length + 1) : 0;
    this.view = { ...next, provider: next.provider || "60s", stale: failed || Boolean(next.date && next.date < yesterday) };
    this.nextCheck = newsCheck(now, this.failures, this.view.provider);
    if (this.cachePath) {
      try { saveJsonFile(this.cachePath, { version: NEWS_CACHE_VERSION, ...this.view, hot: this.hot, checkedAt: now, failures: this.failures }); } catch { /* In-memory fallback. */ }
    }
    this.onUpdate(this.view);
  }

  stop() {
    this.topicController?.abort();
    this.topicController = null;
    this.controller?.abort();
    this.controller = null;
  }
}

export class CombinedUsageClient {
  constructor({ command = resolveCodexExecutable(), getResumeWaits, forecastFetch = globalThis.fetch, newsFetch = globalThis.fetch, onUpdate = () => {} } = {}) {
    this.onUpdate = onUpdate;
    this.history = new UsageHistory({ filePath: process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "CodexUsageMonitor", "usage-history.json") : null });
    this.feedTimer = null;
    this.officialView = { status: "loading", windows: [], todayTokens: null, last7DaysTokens: null, lifetimeTokens: null, fetchedAt: null, error: null, resumeAccountKey: null, resumeQuota: null };
    this.localOfficialView = { status: "loading", dailyDate: null, todayTokens: null, last7DaysTokens: null, lifetimeTokens: null, cacheHitRate: null, fetchedAt: null, error: null };
    this.feedRequests = { news: 0, forecast: 0 };
    this.localOfficial = new LocalCodexTokenTracker({
      history: this.history,
      onUpdate: (view) => { this.localOfficialView = view; this.emit(); },
    });
    this.official = new UsageClient({
      command,
      getResumeWaits,
      onUpdate: (view) => {
        this.officialView = view;
        this.history.recordQuota(view);
        this.history.flush();
        this.localOfficial.bindOfficialCredits(view);
        if (view.resumeAccountKey && Number.isSafeInteger(view?.lifetimeTokens) && view.lifetimeTokens >= 0) {
          this.localOfficial.setOfficialLifetimeTokens(view.lifetimeTokens, view.tokenUsageFetchedAt ?? view.fetchedAt);
        }
        if (view.resumeAccountKey && Number.isSafeInteger(view?.last7DaysTokens) && view.last7DaysTokens >= 0) {
          this.localOfficial.setOfficialLast7DaysTokens(view.last7DaysTokens, view.tokenUsageFetchedAt ?? view.fetchedAt);
        }
        if (view?.officialModelProvidersResolved) {
          this.localOfficial.setOfficialModelProviders(view?.officialModelProviders);
        }
        this.emit();
      },
    });
    this.dailyNews = new DailyNewsClient({
      fetchImpl: newsFetch, onUpdate: () => this.emit({ feedsOnly: true }),
      cachePath: process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "CodexUsageMonitor", "ai-daily.json") : null,
      topicsPath: process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "CodexUsageMonitor", "ai-hot-topics.json") : null,
    });
    this.forecast = new ResetForecastClient({
      fetchImpl: forecastFetch, managed: true, onUpdate: () => this.emit({ feedsOnly: true }),
      cachePath: process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "CodexUsageMonitor", "reset-forecast.json") : null,
    });
    this.notices = new ResetNotices({
      request: (url, signal, limit) => fetchResetJson(forecastFetch, url, signal, limit),
      onUpdate: () => this.emit({ feedsOnly: true }),
    });
  }

  checkTopics(force = false) {
    this.dailyNews.refreshTopics(force)?.catch(() => {});
  }

  refreshFeed(kind) {
    const feed = kind === "news" ? this.dailyNews : kind === "forecast" ? this.forecast : null;
    const now = Date.now();
    if (!feed || feed.controller || now - this.feedRequests[kind] < 10000) return;
    this.feedRequests[kind] = now;
    if (kind === "forecast") this.notices?.refresh()?.catch(() => {});
    feed.refresh({ force: true }).catch(() => {});
    this.emit({ feedsOnly: true });
  }

  emit({ feedsOnly = false } = {}) {
    const officialView = mergeOfficialLocalUsage(this.officialView, this.localOfficialView, new Date());
    const tracker = this.localOfficial;
    const { creditsBalance, balanceObservedAt, todayCredits, dailyNet } = tracker.credits.summary(tracker.officialModelProviders);
    officialView.creditsBalance = creditsBalance;
    officialView.balanceObservedAt = balanceObservedAt;
    officialView.todayCredits = todayCredits;
    officialView.dailyNet = dailyNet;
    officialView.sessionCredits = tracker.credits.session(officialView.currentThreadId, tracker.officialModelProviders, tracker.threadExecutions);
    this.onUpdate({
      ...officialView,
      schemaVersion: 2,
      usageHistory: this.history?.snapshot() || null,
      weeklyAgents: this.localOfficialView?.weeklyAgents ?? null,
      sources: {
        session: toSessionUsageSource(officialView),
        official: toOfficialUsageSource(officialView),
        "reset-forecast": { ...this.forecast?.view, ...this.notices?.summary(this.forecast?.view),
          refreshing: !!this.forecast?.controller || !!this.notices?.controller,
          hotTopics: { ...this.dailyNews?.topics, refreshing: !!this.dailyNews?.topicController },
          dailyNews: { ...this.dailyNews?.view, refreshing: !!this.dailyNews?.controller } },
      },
    }, { feedsOnly });
  }

  setCurrentThreadId(value) {
    return this.localOfficial.setCurrentThreadId(value);
  }

  setVisibleThreadIds(values) {
    return this.localOfficial.setVisibleThreadIds(values);
  }

  usageForThread(baseUsage, threadId) {
    if (!baseUsage) return baseUsage;
    const sampledAt = this.localOfficial.view.fetchedAt ?? Date.now();
    const usage = {
      ...baseUsage,
      ...this.localOfficial.getThreadView(threadId, sampledAt),
    };
    return {
      ...usage,
      sources: {
        ...baseUsage.sources,
        session: toSessionUsageSource({ ...usage, fetchedAt: sampledAt }, sampledAt),
      },
    };
  }

  setAutoResumeThreadIds(values) {
    return this.localOfficial.setAutoResumeThreadIds(values);
  }

  checkSubscription() {
    if (this.official.stopped || Date.now() - this.official.lastCheckAt < 30_000) return;
    return this.official.refresh();
  }

  syncResumeWaits() {
    this.official.syncResumeWaits();
  }

  async start() {
    if (this.feedTimer) return;
    // Feed clients enforce their own due times. UI and quota events must
    // never cause extra news, forecast or reset-notice requests.
    this.feedTimer = setInterval(() => {
      this.dailyNews.refresh().catch(() => {});
      this.notices.refresh()?.catch(() => {});
      this.forecast.refresh().catch(() => {});
    }, 60_000);
    this.feedTimer.unref?.();
    this.dailyNews.refresh().catch(() => {});
    this.notices.refresh()?.catch(() => {});
    await Promise.all([this.official.start(), this.localOfficial.start(), this.forecast.start()]);
  }

  async stop() {
    clearInterval(this.feedTimer);
    this.feedTimer = null;
    this.dailyNews.stop();
    this.notices.stop();
    await Promise.all([this.official.stop(), this.localOfficial.stop(), this.forecast.stop()]);
    this.history?.flush(true);
  }
}

export function mergeRateLimitSnapshot(previous, patch) {
  if (!previous || typeof previous !== "object") return patch && typeof patch === "object" ? { ...patch } : previous;
  if (!patch || typeof patch !== "object") return { ...previous };
  const merged = { ...previous };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) continue;
    if (["primary", "secondary", "credits", "individualLimit"].includes(key) && typeof value === "object") {
      merged[key] = { ...(previous[key] || {}), ...value };
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

export function resolveCodexExecutable(explicitPath = process.env.CODEX_USAGE_CODEX_PATH) {
  const candidates = [
    explicitPath,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs", "OpenAI Codex CLI", "codex.exe") : null,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs", "OpenAI Codex CLI", "codex") : null,
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) || "codex";
}

export class AppServerRpc {
  constructor({ command, requestTimeoutMs = REQUEST_TIMEOUT_MS, onNotification = () => {}, onExit = () => {},
    experimentalApi = false, environment = process.env, cwd } = {}) {
    this.command = command;
    this.requestTimeoutMs = requestTimeoutMs;
    this.experimentalApi = experimentalApi;
    this.environment = environment;
    this.cwd = cwd;
    this.onNotification = onNotification;
    this.onExit = onExit;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBuffer = "";
    this.lastStderr = "";
    this.stopping = false;
  }

  async start() {
    if (this.child && this.child.exitCode === null) return;
    this.stopping = false;
    const child = spawn(this.command, ["app-server", "--listen", "stdio://"], {
      env: this.environment,
      cwd: this.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
    });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => this.handleStdout(chunk));
    child.stderr.on("data", (chunk) => {
      const lines = String(chunk).trim().split(/\r?\n/).filter(Boolean);
      if (lines.length) this.lastStderr = lines.at(-1).slice(0, 300);
    });
    child.stdin.on("error", (error) => this.failAll(error));
    child.on("error", (error) => this.failAll(error));
    child.on("exit", (code, signal) => {
      const detail = this.lastStderr || `app-server exited (${code ?? signal ?? "unknown"})`;
      const error = new Error(detail);
      this.failAll(error);
      this.child = null;
      if (!this.stopping) this.onExit(error);
    });

    await this.request("initialize", {
      clientInfo: { name: "codex-usage-monitor", title: "Codex Usage Monitor", version: "3.8.0" },
      capabilities: { optOutNotificationMethods: [], ...(this.experimentalApi ? { experimentalApi: true } : {}) },
    });
    this.notify("initialized");
  }

  handleStdout(chunk) {
    this.stdoutBuffer += String(chunk);
    while (true) {
      const newline = this.stdoutBuffer.indexOf("\n");
      if (newline < 0) break;
      const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/, "");
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (!line.trim()) continue;
      let message;
      try { message = parseAppServerLine(line); } catch { continue; }
      this.handleMessage(message);
    }
  }

  handleMessage(message) {
    if (Object.prototype.hasOwnProperty.call(message, "id")) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(new Error(message.error.message || "App-server request failed."));
      else waiter.resolve(message.result);
      return;
    }
    if (typeof message.method === "string") this.onNotification(message.method, message.params || {});
  }

  request(method, params) {
    if (!this.child?.stdin?.writable) return Promise.reject(new Error("App-server is not connected."));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(new Error(`${method} timed out after ${this.requestTimeoutMs} ms`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const message = params === undefined ? { id, method } : { id, method, params };
      try {
        this.child.stdin.write(`${JSON.stringify(message)}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method, params) {
    if (!this.child?.stdin?.writable) return false;
    const message = params === undefined ? { method } : { method, params };
    try {
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  failAll(error) {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }

  async stop() {
    this.stopping = true;
    const child = this.child;
    this.child = null;
    this.failAll(new Error("App-server stopped."));
    if (!child || child.exitCode !== null) return;
    try { child.stdin.end(); } catch {}
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      child.once("exit", finish);
      const timer = setTimeout(() => {
        try { child.kill(); } catch {}
        finish();
      }, 750);
    });
  }
}

export class UsageClient {
  constructor({ command = resolveCodexExecutable(), refreshMs = DEFAULT_REFRESH_MS, getResumeWaits = () => [], onUpdate = () => {}, authStatePath = resolveAuthStatePath() } = {}) {
    this.command = command;
    this.refreshMs = refreshMs;
    this.getResumeWaits = getResumeWaits;
    this.lastCheckAt = 0;
    this.noticeCheckAt = 0;
    this.onUpdate = onUpdate;
    this.rpc = null;
    this.authStatePath = authStatePath;
    this.authRevision = undefined;
    this.lastConfirmedAccountKey = undefined;
    this.resumeAccountSince = null;
    this.pollQuotaUpdates = null;
    this.stopGeneration = 0;
    this.timer = null;
    this.refreshing = null;
    this.rateLimits = null;
    this.tokenUsage = null;
    this.accountSnapshot = null;
    this.configSnapshot = null;
    this.view = {
      status: "loading",
      windows: [],
      todayTokens: null,
      last7DaysTokens: null,
      lifetimeTokens: null,
      officialModelProviders: [],
      resumeAccountKey: null,
      resumeAccountSince: null,
      resumeQuota: null,
      officialModelProvidersResolved: false,
      fetchedAt: null,
      error: null,
    };
    this.stopped = true;
  }

  emit(view) {
    this.view = view;
    this.onUpdate(view);
  }

  clearAccountUsage() {
    this.rateLimits = null;
    this.tokenUsage = null;
    this.accountSnapshot = null;
    this.configSnapshot = null;
    this.emit({
      ...this.view, status: "loading", windows: [], planType: null,
      ...subscriptionStats(null, null),
      creditsBalance: null, creditsObservedAt: null, creditsUnlimited: false,
      todayTokens: null, last7DaysTokens: null, lifetimeTokens: null,
      resumeAccountKey: null, resumeAccountSince: null, resumeQuota: null,
      tokenUsageAvailable: false, latestUsageDate: null, tokenUsageFetchedAt: null,
      quotaObservedAt: null, fetchedAt: null, error: null,
      officialModelProviders: [], officialModelProvidersResolved: false,
    });
  }

  async ensureConnected() {
    const stopGeneration = this.stopGeneration;
    const revision = authStateRevision(this.authStatePath);
    if (this.authRevision !== undefined && this.authRevision !== revision) {
      const previous = this.rpc;
      this.rpc = null;
      this.clearAccountUsage();
      if (previous) await previous.stop();
      if (this.stopGeneration !== stopGeneration) throw new Error("Codex 用量查询已停止");
    }
    this.authRevision = revision;
    if (this.rpc) return this.rpc;
    const rpc = new AppServerRpc({
      command: this.command,
      onNotification: (method, params) => {
        if (this.rpc !== rpc || method !== "account/rateLimits/updated") return;
        try {
          if (authStateRevision(this.authStatePath) === this.authRevision) this.handleNotification(method, params);
        } catch { /* The next poll reports a metadata read failure. */ }
      },
      onExit: (error) => {
        if (this.rpc !== rpc) return;
        this.rpc = null;
        this.emitFailure(error);
      },
    });
    this.rpc = rpc;
    try {
      await rpc.start();
      return rpc;
    } catch (error) {
      if (this.rpc === rpc) this.rpc = null;
      await rpc.stop().catch(() => {});
      throw error;
    }
  }

  handleNotification(method, params) {
    if (method !== "account/rateLimits/updated" || !params?.rateLimits) return;
    const byId = { ...(this.rateLimits?.rateLimitsByLimitId || {}) };
    const legacy = this.rateLimits?.rateLimits;
    if (legacy) {
      const legacyId = legacy.limitId || "codex";
      byId[legacyId] = mergeRateLimitSnapshot(legacy, byId[legacyId]);
    }
    const limitId = params.rateLimits.limitId || "codex";
    if (this.pollQuotaUpdates) {
      this.pollQuotaUpdates.set(limitId, mergeRateLimitSnapshot(this.pollQuotaUpdates.get(limitId), params.rateLimits));
    }
    // Sparse notifications must only inherit fields from their own quota pool.
    const rateLimits = mergeRateLimitSnapshot(byId[limitId], { ...params.rateLimits, limitId });
    // A changed main-pool window can warrant a fresh read. Neither the
    // notification nor any fields inherited from a previous read authorize
    // a send. Ignore identical echoes and patches for model-specific pools.
    if (limitId === "codex" && ["primary", "secondary"].some(slot =>
      ["usedPercent", "resetsAt"].some(key => rateLimits[slot]?.[key] !== byId[limitId]?.[slot]?.[key]))) {
      this.noticeCheckAt ||= Date.now() + 250;
      this.syncResumeWaits();
    }
    byId[limitId] = rateLimits;
    this.rateLimits = { ...(this.rateLimits || {}), rateLimits, rateLimitsByLimitId: Object.keys(byId).length ? byId : null };
    this.emit({
      ...normalizeUsageView(this.rateLimits, this.tokenUsage, new Date(), this.accountSnapshot),
      creditsObservedAt: limitId === "codex" && creditBalance(params.rateLimits) !== null ? Date.now() : null,
      resumeAccountKey: this.view.resumeAccountKey,
      resumeAccountSince: this.view.resumeAccountSince,
      resumeQuota: null,
      ...(limitId !== "codex" ? { status: this.view.status, fetchedAt: this.view.fetchedAt, error: this.view.error } : {}),
      tokenUsageFetchedAt: this.view.tokenUsageFetchedAt ?? null,
      quotaObservedAt: (!params.rateLimits.limitId || params.rateLimits.limitId === "codex")
        && (params.rateLimits.primary || params.rateLimits.secondary) ? Date.now() : null,
      officialModelProviders: officialModelProvidersFromAccount(this.accountSnapshot, this.configSnapshot),
      officialModelProvidersResolved: officialModelProviderResolutionReady(this.accountSnapshot, this.configSnapshot),
    });
  }

  emitFailure(error) {
    const hasData = this.view.windows?.length || this.view.todayTokens !== null;
    this.emit({
      ...this.view,
      status: hasData ? "stale" : "error",
      creditsObservedAt: null,
      resumeQuota: null,
      quotaObservedAt: null,
      error: error?.message || "Codex 用量暂时不可用",
    });
  }

  // Share one timer across all windows and pending threads. Recompute it
  // when a wait is created, retried or cancelled, without pushing the next
  // reconciliation further into the future on every local log event.
  syncResumeWaits() {
    if (this.stopped || this.refreshing) return;
    const last = this.lastCheckAt;
    let due = Math.min(last + this.refreshMs, this.startupRetryAt ?? Infinity);
    for (const wait of this.getResumeWaits()) {
      if (wait.reason === "desktop-send-unconfirmed"
          || (wait.accountKey && this.view.resumeAccountKey && wait.accountKey !== this.view.resumeAccountKey)) continue;
      for (const at of [wait.nextAttemptAt, wait.resetAt, this.noticeCheckAt]) {
        if (at > last) due = Math.min(due, Math.max(at, last + 10_000));
      }
    }
    if (this.timer && this.dueAt === due) return;
    clearTimeout(this.timer);
    this.dueAt = due;
    this.timer = setTimeout(() => this.refresh().catch(() => {}), Math.max(0, due - Date.now()));
    this.timer.unref?.();
  }

  async refresh() {
    if (this.refreshing) return this.refreshing;
    clearTimeout(this.timer);
    this.timer = null;
    const firstRead = !this.lastCheckAt;
    this.lastCheckAt = Date.now();
    this.noticeCheckAt = 0;
    this.refreshing = (async () => {
      try {
        const rpc = await this.ensureConnected();
        const readStartedAt = Date.now();
        const updates = this.pollQuotaUpdates = new Map();
        const [limitsResult, usageResult, accountResult, configResult] = await Promise.allSettled([
          rpc.request("account/rateLimits/read"),
          rpc.request("account/usage/read"),
          rpc.request("account/read", { refreshToken: false }),
          rpc.request("config/read", {}),
        ]);
        if (authStateRevision(this.authStatePath) !== this.authRevision) {
          this.clearAccountUsage();
          throw new Error("Codex 登录状态已变化，等待重新读取用量");
        }
        const accountKey = accountResult.status === "fulfilled"
          ? resumeAccountKey(accountResult.value, this.authRevision) : null;
        if (accountResult.status === "fulfilled" && accountKey !== this.lastConfirmedAccountKey) {
          this.resumeAccountSince = accountKey
            ? (this.lastConfirmedAccountKey === undefined ? firstLoginBoundary(this.authRevision, readStartedAt) : readStartedAt)
            : null;
          this.lastConfirmedAccountKey = accountKey;
        }
        const accountChanged = this.view.resumeAccountKey && accountResult.status === "fulfilled"
          && this.view.resumeAccountKey !== accountKey;
        if (accountChanged) {
          this.clearAccountUsage();
        }
        // Only a newer main-pool notice supersedes the subscription read.
        // Keep concurrent model-specific patches separate from resume authorization.
        const freshQuotaRead = limitsResult.status === "fulfilled" && !updates.has("codex");
        if (freshQuotaRead) {
          this.rateLimits = limitsResult.value;
          if (updates.size && !accountChanged) {
            const byId = { ...this.rateLimits?.rateLimitsByLimitId };
            const legacy = this.rateLimits?.rateLimits;
            if (legacy) byId[legacy.limitId || "codex"] ??= legacy;
            for (const [id, patch] of updates) byId[id] = mergeRateLimitSnapshot(byId[id], patch);
            this.rateLimits = { ...this.rateLimits, rateLimitsByLimitId: byId };
          }
        }
        // A concurrent quota notification supersedes the window, not the reset inventory.
        if (!freshQuotaRead && limitsResult.status === "fulfilled" && this.rateLimits) {
          this.rateLimits = { ...this.rateLimits, rateLimitResetCredits: limitsResult.value?.rateLimitResetCredits ?? null };
        }
        if (usageResult.status === "fulfilled") this.tokenUsage = usageResult.value;
        if (accountResult.status === "fulfilled") this.accountSnapshot = accountResult.value;
        if (configResult.status === "fulfilled") this.configSnapshot = configResult.value;
        if (limitsResult.status === "rejected" && usageResult.status === "rejected") throw limitsResult.reason;
        this.emit({
          ...normalizeUsageView(this.rateLimits, this.tokenUsage, new Date(), this.accountSnapshot),
          creditsObservedAt: freshQuotaRead && accountResult.status === "fulfilled" ? Date.now() : null,
          resumeAccountKey: accountResult.status === "fulfilled" ? accountKey : this.view.resumeAccountKey,
          resumeAccountSince: accountResult.status === "fulfilled" ? this.resumeAccountSince : this.view.resumeAccountSince,
          resumeQuota: freshQuotaRead
            ? buildResumeQuota(limitsResult.value, accountKey, readStartedAt) : null,
          tokenUsageFetchedAt: usageResult.status === "fulfilled" ? Date.now() : this.view.tokenUsageFetchedAt ?? null,
          ...(limitsResult.status === "rejected" ? {
            status: this.rateLimits ? "stale" : "error",
            fetchedAt: this.view.fetchedAt,
            error: limitsResult.reason?.message || "Codex 额度暂时不可用",
          } : {}),
          quotaObservedAt: freshQuotaRead ? Date.now() : null,
          officialModelProviders: officialModelProvidersFromAccount(this.accountSnapshot, this.configSnapshot),
          officialModelProvidersResolved: officialModelProviderResolutionReady(this.accountSnapshot, this.configSnapshot),
        });
      } catch (error) {
        if (this.rpc) {
          await this.rpc.stop().catch(() => {});
          this.rpc = null;
        }
        this.emitFailure(error);
      } finally {
        // Give a cold CLI one early retry without repeatedly polling an offline service.
        this.startupRetryAt = firstRead && this.view.status === "error" ? Date.now() + 10_000 : null;
        this.pollQuotaUpdates = null;
        this.refreshing = null;
        this.syncResumeWaits();
      }
    })();
    return this.refreshing;
  }

  async start() {
    if (!this.stopped) return this.view;
    this.stopped = false;
    this.emit({ ...this.view, status: "loading", error: null });
    await this.refresh();
    return this.view;
  }

  async stop() {
    this.stopped = true;
    this.stopGeneration += 1;
    clearTimeout(this.timer);
    this.timer = null;
    const rpc = this.rpc;
    this.rpc = null;
    if (rpc) await rpc.stop();
  }
}
