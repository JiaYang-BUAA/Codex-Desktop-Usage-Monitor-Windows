import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CombinedUsageClient } from "./usage-client.mjs";
import { dashboardSnapshot, dashboardTurns, disposeDashboard } from "./dashboard-stats.mjs";
import { createUiSettingsStore, MAX_UI_SETTINGS_BYTES, mergeUiSettingsEdit } from "./ui-settings.mjs";
import { createAutoUpdater } from "./auto-updater.mjs";
import { createDesktopRecovery } from "./desktop-recovery.mjs";
import { AutoResumeController, createAutoResumeStateStore } from "./auto-resume.mjs";
import { createDesktopQueueWake, createDesktopResumeSender, resolveDesktopQueueCli } from "./desktop-request.mjs";
import { isMainCodexRendererTarget, syncWindowThread } from "./current-thread.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const usageAssets = [
  "usage-news-link.cjs",
  "usage-constants.js",
  "usage-i18n.js",
  "usage-placement.js",
  "usage-history.js",
  "usage-pricing.cjs",
  "usage-details.js",
  "usage-dashboard.js",
  "usage-inject.js",
].map((name) => path.join(root, "assets", name));
const HOST_ID = "codex-usage-monitor";
const STATE_KEY = "__CODEX_USAGE_MONITOR_STATE__";
const PERSISTED_SETTINGS_KEY = "__CODEX_USAGE_MONITOR_PERSISTED_SETTINGS__";
const SETTINGS_BINDING = "__codexUsageMonitorSaveSettings";
const CONFIGURATION_KEY = "__CODEX_USAGE_MONITOR_CONFIGURATION__";
const CONFIGURATION_BINDING = "__codexUsageMonitorConfigureSource";
const MAX_CONFIGURATION_BYTES = 131072;
const TARGET_ABSENCE_EXIT_MS = 180000;
const POLL_GAP_MS = 15000;

function logRecovery(message) {
  console.log(`[usage-monitor] ${new Date().toISOString()} ${message}`);
}

function parseArgs(argv) {
  const options = {
    port: 9335,
    mode: "watch",
    timeoutMs: 30000,
    screenshot: null,
    monitorOnly: false,
    expectedPid: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--port") options.port = Number(argv[++i]);
    else if (arg === "--once") options.mode = "once";
    else if (arg === "--watch") options.mode = "watch";
    else if (arg === "--verify") options.mode = "verify";
    else if (arg === "--remove") options.mode = "remove";
    else if (arg === "--monitor-only") options.monitorOnly = true;
    else if (arg === "--expected-pid") options.expectedPid = Number(argv[++i]);
    else if (arg === "--timeout-ms") options.timeoutMs = Number(argv[++i]);
    else if (arg === "--screenshot") options.screenshot = path.resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) throw new Error(`Invalid port: ${options.port}`);
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 250 || options.timeoutMs > 120000) throw new Error(`Invalid timeout: ${options.timeoutMs}`);
  if (options.expectedPid !== null && (!Number.isSafeInteger(options.expectedPid) || options.expectedPid <= 0)) throw new Error("Invalid expected monitor PID.");
  return options;
}

export class CdpSession {
  constructor(target, commandTimeoutMs) {
    this.target = target;
    this.commandTimeoutMs = commandTimeoutMs;
    this.ws = new WebSocket(target.webSocketDebuggerUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  async open() {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP WebSocket open timed out after ${this.commandTimeoutMs} ms`)), this.commandTimeoutMs);
      this.ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener("error", (error) => { clearTimeout(timer); reject(error); }, { once: true });
    });
    this.ws.addEventListener("message", (event) => this.onMessage(event));
    this.ws.addEventListener("close", () => {
      this.closed = true;
      for (const waiter of this.pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error("CDP socket closed"));
      }
      this.pending.clear();
    });
    await this.send("Runtime.enable");
    await this.send("Page.enable");
    return this;
  }

  onMessage(event) {
    let message;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    if (message.id) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(new Error(`${message.error.message} (${message.error.code})`));
      else waiter.resolve(message.result);
      return;
    }
    for (const listener of this.listeners.get(message.method) ?? []) listener(message.params ?? {});
  }

  on(method, listener) {
    const listeners = this.listeners.get(method) ?? [];
    listeners.push(listener);
    this.listeners.set(method, listeners);
  }

  send(method, params = {}, timeoutMs = this.commandTimeoutMs) {
    if (this.closed) return Promise.reject(new Error("CDP session is closed"));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        const error = new Error(`${method} timed out after ${timeoutMs} ms`);
        error.code = "CDP_COMMAND_TIMEOUT";
        reject(error);
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async evaluate(expression, timeoutMs = this.commandTimeoutMs) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: false,
    }, timeoutMs);
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`Renderer evaluation failed: ${detail}`);
    }
    return result.result?.value;
  }

  async close() {
    const alreadyClosed = this.closed || this.ws.readyState === WebSocket.CLOSED;
    this.closed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("CDP session is closed"));
    }
    this.pending.clear();
    if (alreadyClosed) return;
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.closed = true;
        resolve();
      };
      const timer = setTimeout(finish, 500);
      this.ws.addEventListener("close", finish, { once: true });
      if (this.ws.readyState !== WebSocket.CLOSING) {
        try { this.ws.close(); } catch { finish(); }
      }
    });
  }
}

function isValidDebuggerSocket(value, port) {
  try {
    const url = new URL(value);
    return url.protocol === "ws:"
      && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname.toLowerCase())
      && Number(url.port) === port
      && !url.username
      && !url.password;
  } catch {
    return false;
  }
}

async function getTargets(port) {
  return (await getTargetStatus(port)).targets;
}

async function getTargetStatus(port) {
  for (const host of ["127.0.0.1", "[::1]", "localhost"]) {
    try {
      const response = await fetch(`http://${host}:${port}/json/list`, { redirect: "error", signal: AbortSignal.timeout(1000) });
      if (!response.ok) continue;
      const targets = await response.json();
      if (!Array.isArray(targets)) continue;
      return { reachable: true, targets: targets.filter((item) => item?.type === "page"
        && String(item.url).startsWith("app://")
        && isValidDebuggerSocket(item.webSocketDebuggerUrl, port)) };
    } catch {}
  }
  return { reachable: false, targets: [] };
}

// A responsive desktop can legitimately have no Composer while restoring tasks
// or showing ordinary ChatGPT chat. Only sustained endpoint loss ends the watch.
export function nextEndpointLoss(previous, reachable, now, graceMs = TARGET_ABSENCE_EXIT_MS, lastPollAt = now) {
  // Count observed downtime only. Sleep, hibernation and clock corrections
  // can otherwise consume the entire grace period between two polls.
  const interrupted = now < lastPollAt || now - lastPollAt >= POLL_GAP_MS;
  const missingSince = reachable ? null : interrupted ? now : previous ?? now;
  return { missingSince, shouldExit: missingSince !== null && now - missingSince >= graceMs };
}

export function backendHeartbeatExpression(pid, now = Date.now()) {
  return `(() => {
    const entries = window.__CODEX_USAGE_MONITOR_BACKENDS__ ||= {};
    const previous = entries[${JSON.stringify(String(pid))}];
    for (const [key, value] of Object.entries(entries)) if (!value || ${now} - value.at > 60000) delete entries[key];
    const state = window[${JSON.stringify(STATE_KEY)}];
    const rendererReady = typeof state?.updateUsage === "function";
    const value = { pid: ${pid}, at: ${now}, rendererReady, phase: document.getElementById(${JSON.stringify(HOST_ID)}) ? "connected" : "waiting-composer" };
    const open = state?.analyticsView?.() === "dashboardStats";
    const snapshot = open && state.analytics?.dashboardStats;
    value.analyticsOpenedAt = open ? document.getElementById("codex-usage-dashboard-page")?.dataset.openedAt : null;
    value.analyticsAllTime = open && state.analyticsAllTime?.() === true;
    value.analyticsReady = Boolean(snapshot && !snapshot.error && (!value.analyticsAllTime || snapshot.allTime));
    // Consume each feed request once. No URL or other renderer data is forwarded.
    if (state?.refreshForecast === true) { value.refreshForecast = true; state.refreshForecast = false; }
    if (state?.refreshNews === true) { value.refreshNews = true; state.refreshNews = false; }
    if (state?.topicsOpen?.() === true) value.topicsOpen = true;
    if (state?.refreshTopics === true) { value.refreshTopics = true; state.refreshTopics = false; }
    entries[${JSON.stringify(String(pid))}] = value;
    window.__CODEX_USAGE_MONITOR_BACKEND__ = value;
    if (rendererReady && previous && (${now} < previous.at || ${now} - previous.at >= ${POLL_GAP_MS})) {
      window.dispatchEvent(new Event("codex-usage-monitor-wake"));
    }
    return value;
  })()`;
}

// Each opening owns its request. Switching to a longer range must not wait
// for a recent-only refresh or accept its result after the switch.
export async function refreshAnalytics(entry, heartbeat, isCurrent, read = dashboardSnapshot) {
  const openedAt = heartbeat?.analyticsOpenedAt;
  if (!openedAt) {
    entry.analytics = null;
    entry.dashboard = null;
    return;
  }
  const allTime = heartbeat.analyticsAllTime === true;
  if (entry.analytics?.openedAt !== openedAt || entry.analytics.allTime !== allTime) {
    entry.analytics = { openedAt, allTime };
  }
  const request = entry.analytics;
  if (request.pending || request.next > Date.now()) return;
  request.pending = true;
  try {
    const data = await read({ allTime }).catch(() => ({ error: true, sessions: [], allTime }));
    if (!isCurrent() || entry.analytics !== request || (allTime && !data.allTime)) return;
    if (request.last === data && heartbeat.analyticsReady) return;
    entry.dashboard = data;
    const accepted = await entry.session.evaluate(`(() => {
      const state = window[${JSON.stringify(STATE_KEY)}];
      if (state?.analyticsView?.() !== "dashboardStats" ||
          document.getElementById("codex-usage-dashboard-page")?.dataset.openedAt !== ${JSON.stringify(openedAt)} ||
          Boolean(state.analyticsAllTime?.()) !== ${allTime}) return false;
      state.analytics.dashboardStats = ${JSON.stringify(data)};
      window.__CODEX_USAGE_DASHBOARD__?.sync?.();
      return true;
    })()`);
    if (accepted) request.last = data;
  } catch {
    // A navigation may have detached this renderer. Retry on a later heartbeat.
  } finally {
    request.pending = false;
    request.next = Date.now() + 5000;
  }
}

// A click only selects a visible conversation and a slice of the current
// snapshot. Never accept filesystem paths or an archive-scan flag from a page.
export async function registerTurnBinding(entry, isCurrent, read = dashboardTurns) {
  const binding = "__codexUsageMonitorReadTurns";
  const { session } = entry;
  let busy = false, latest;
  session.on("Runtime.bindingCalled", async ({ name, payload }) => {
    if (name !== binding || !isCurrent() || typeof payload !== "string" || payload.length > 512) return;
    let value;
    try { value = JSON.parse(payload); } catch { return; }
    if (!value || typeof value.ticket !== "string" || !/^[\w.-]{1,80}$/.test(value.ticket)) return;
    latest = value;
    if (busy) return;
    busy = true;
    try {
      while (latest && isCurrent()) {
        const { ticket, sessionId, from, to, offset } = latest;
        latest = null;
        const snapshot = entry.dashboard;
        const date = /^\d{4}-\d{2}-\d{2}$/;
        let result = { error: true };
        if (typeof sessionId === "string" && snapshot?.sessions?.some(row => row.id === sessionId)
            && typeof from === "string" && typeof to === "string" && date.test(from) && date.test(to) && from <= to
            && Number.isSafeInteger(offset) && offset >= 0) {
          try {
            result = await read({ sessionId, from, to, offset, limit: 20, now: snapshot.at, allTime: snapshot.allTime === true });
          } catch { /* Report a recoverable row error without disclosing a path. */ }
        }
        if (!latest && isCurrent()) {
          await session.evaluate(`window.__CODEX_USAGE_DASHBOARD__?.acceptTurns?.(${JSON.stringify(ticket)},${JSON.stringify(result)})`).catch(() => {});
        }
      }
    } finally { busy = false; }
  });
  await session.send("Runtime.addBinding", { name: binding });
}

export function backendVerificationExpression(expectedPid = null, now = Date.now()) {
  return `(() => {
    const expectedPid = ${JSON.stringify(expectedPid)};
    const value = expectedPid === null ? window.__CODEX_USAGE_MONITOR_BACKEND__ : window.__CODEX_USAGE_MONITOR_BACKENDS__?.[String(expectedPid)];
    const age = typeof value?.at === "number" ? ${now} - value.at : null;
    return { backendRunning: Boolean(value && Number.isSafeInteger(value.pid) && value.pid > 0 && (expectedPid === null || value.pid === expectedPid) && age !== null && age >= 0 && age <= 15000 && ["connected", "waiting-composer"].includes(value.phase)),
      pid: value?.pid || null, phase: value?.phase || null, heartbeatAgeMs: age,
      installed: Boolean(document.getElementById(${JSON.stringify(HOST_ID)})?.shadowRoot) };
  })()`;
}

async function waitForTargets(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const targets = await getTargets(port);
    if (targets.length) return targets;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`No Codex renderer target on local port ${port} within ${timeoutMs} ms.`);
}

function isMonitorTarget(target) {
  return isMainCodexRendererTarget(target);
}

async function readUsagePayload() {
  return (await Promise.all(usageAssets.map((asset) => fs.readFile(asset, "utf8")))).join("\n");
}

async function pathExists(targetPath) {
  try { return (await fs.stat(targetPath)).isFile(); } catch { return false; }
}

async function readConfigurationSummary() {
  const stateRoot = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "CodexUsageMonitor") : null;
  const summary = {
    account: { configured: false, baseUrl: "https://www.cctq.ai", userId: "", baselineConfigured: false, initialTokens: "0" },
    provider: { configured: false },
  };
  if (!stateRoot) return summary;
  const accountConfigPath = path.join(stateRoot, "account.json");
  const accountSecretPath = path.join(stateRoot, "account-token.dpapi");
  const accountCounterPath = path.join(stateRoot, "account-token-counter.json");
  const providerConfigPath = path.join(stateRoot, "provider.json");
  const providerSecretPath = path.join(stateRoot, "api-key.dpapi");
  try {
    const value = JSON.parse(await fs.readFile(accountConfigPath, "utf8"));
    if (value?.schemaVersion === 1) {
      summary.account = {
        configured: await pathExists(accountSecretPath),
        baseUrl: typeof value.baseUrl === "string" ? value.baseUrl : summary.account.baseUrl,
        userId: typeof value.userId === "string" ? value.userId : "",
        baselineConfigured: false,
        initialTokens: "0",
      };
    }
  } catch {}
  try {
    const text = await fs.readFile(accountCounterPath, "utf8");
    const initialTokens = text.match(/"initialTokens"\s*:\s*(\d+)/)?.[1];
    summary.account.baselineConfigured = /"baselineConfigured"\s*:\s*true/i.test(text) && Boolean(initialTokens);
    if (initialTokens) summary.account.initialTokens = initialTokens;
  } catch {}
  try {
    const value = JSON.parse(await fs.readFile(providerConfigPath, "utf8"));
    if (value?.schemaVersion === 1) summary.provider = { ...value, configured: await pathExists(providerSecretPath) };
  } catch {}
  return summary;
}

// Each window has one transfer in flight. While waiting for its acknowledgement
// a newer snapshot supersedes earlier ones, including their reinjection fallback.
export async function sendUsage(session, value) {
  const request = Symbol();
  session.latestUsageRequest = request;
  if (session.sendingUsage) {
    await session.sendingUsage.catch(() => {});
    if (session.latestUsageRequest !== request) return true;
  }
  session.sendingUsage = transmitUsage(session, value, request);
  try {
    const updated = await session.sendingUsage;
    return session.latestUsageRequest !== request || updated;
  } finally {
    session.sendingUsage = null;
  }
}

// UsageHistory.snapshot() returns the same immutable object until a chart
// changes. Only reuse it after this renderer acknowledged a full transfer.
let historySequence = 0;
async function transmitUsage(session, value, request) {
  const history = value.usageHistory;
  const cache = session.historyCache;
  const forecast = value.sources?.["reset-forecast"];
  const feeds = { dailyNews: forecast?.dailyNews?.items, hotTopics: forecast?.hotTopics?.items };
  // Token changes are much more frequent than quota samples. Reuse the
  // immutable quota series separately, only in the renderer that acknowledged it.
  if (history && cache && Array.isArray(history.quotaSamples)
      && cache.snapshot.quotaSamples === history.quotaSamples) {
    const { usageHistory, ...delta } = value;
    // Send status changes without retransmitting either list on every token update.
    const reuse = Object.keys(feeds).filter(key => feeds[key]?.length && cache.feeds?.[key] === feeds[key]);
    if (reuse.length) {
      const patch = { ...forecast };
      for (const key of reuse) patch[key] = { ...forecast[key], items: undefined };
      delta.sources = { ...value.sources, "reset-forecast": patch };
    }
    const same = cache.snapshot === history;
    const { quotaSamples, ...rest } = history;
    const nextKey = same ? cache.key : `${process.pid}:${++historySequence}`;
    const result = await session.evaluate(`(() => {
      const state = window[${JSON.stringify(STATE_KEY)}];
      if (state?.historyKey !== ${JSON.stringify(cache.key)} || !state.usage?.usageHistory) return null;
      const previous = state.usage.usageHistory;
      const delta = ${JSON.stringify(delta)};
      for (const key of ${JSON.stringify(reuse)}) {
        const items = state.usage.sources?.["reset-forecast"]?.[key]?.items;
        if (!items?.length) return null;
        delta.sources["reset-forecast"][key].items = items;
      }
      delta.usageHistory = ${same ? "previous" : `{ ...${JSON.stringify(rest)}, quotaSamples: previous.quotaSamples }`};
      const updated = state.updateUsage(delta);
      if (updated) state.historyKey = ${JSON.stringify(nextKey)};
      return updated;
    })()`);
    if (result) session.historyCache = { key: nextKey, snapshot: history, feeds };
    if (result !== null) return result;
    // A reload lost the renderer cache. Never replay an old update over a newer one.
    if (session.latestUsageRequest !== request) return true;
  }
  const key = `${process.pid}:${++historySequence}`;
  session.historyCache = null;
  const updated = await session.evaluate(`(() => {
    const state = window[${JSON.stringify(STATE_KEY)}];
    if (typeof state?.updateUsage !== "function") return false;
    const result = state.updateUsage(${JSON.stringify(value)});
    if (result) state.historyKey = ${JSON.stringify(key)};
    return result;
  })()`);
  if (updated && history) session.historyCache = { key, snapshot: history, feeds };
  return updated;
}

function removeExpression() {
  return `(() => { let removed = false; try { if (window[${JSON.stringify(STATE_KEY)}]?.cleanup?.()) removed = true; } catch {} document.getElementById(${JSON.stringify(HOST_ID)})?.remove(); return removed; })()`;
}

function settingsSeedExpression(value) {
  return `(() => { const value = ${JSON.stringify(value)}; if (value && typeof value === "object") window[${JSON.stringify(PERSISTED_SETTINGS_KEY)}] = value; else delete window[${JSON.stringify(PERSISTED_SETTINGS_KEY)}]; return true; })()`;
}

function settingsApplyExpression(value, ack) {
  return `(() => window[${JSON.stringify(STATE_KEY)}]?.applySettings?.(${JSON.stringify(value)}, ${JSON.stringify(ack || null)}) || false)()`;
}

function configurationSeedExpression(value) {
  return `(() => { window[${JSON.stringify(CONFIGURATION_KEY)}] = ${JSON.stringify(value)}; return true; })()`;
}

function configurationResultExpression(requestId, result) {
  return `(() => window[${JSON.stringify(STATE_KEY)}]?.configurationResult?.(${JSON.stringify(requestId)}, ${JSON.stringify(result)}) || false)()`;
}

function readSettingsExpression() {
  return `(() => window[${JSON.stringify(STATE_KEY)}]?.getSettings?.() || null)()`;
}

async function registerSettingsBinding(session, settingsStore, onSettingsChanged = null) {
  session.on("Runtime.bindingCalled", ({ name, payload }) => {
    if (name !== SETTINGS_BINDING || typeof payload !== "string" || Buffer.byteLength(payload, "utf8") > MAX_UI_SETTINGS_BYTES) return;
    let value;
    try { value = JSON.parse(payload); } catch { return; }
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const edit = value.edit;
    if (edit && (typeof edit.writer !== "string" || edit.writer.length > 80 || !Number.isSafeInteger(edit.seq) || edit.seq < 1)) return;
    const ack = edit ? { writer: edit.writer, seq: edit.seq } : null;
    session.settingsAck = ack;
    const notifyFailure = (reason) => {
      if (session.settingsAck !== ack) return;
      session.settingsAck = { ...ack, error: reason };
      session.evaluate(settingsApplyExpression(settingsStore.current, session.settingsAck)).catch(() => {});
    };
    try {
      const merged = mergeUiSettingsEdit(settingsStore.current, value, edit);
      const write = settingsStore.save(merged);
      const changed = onSettingsChanged?.(settingsStore.current);
      Promise.all([write, changed]).catch((error) => {
        notifyFailure("settingsSaveFailed");
        console.error(`[usage-monitor] UI settings update failed: ${error.message}`);
      });
    } catch (error) {
      if (error instanceof RangeError && error.message === "autoResumeCapacity") notifyFailure("autoResumeCapacity");
      else console.error(`[usage-monitor] UI settings merge failed: ${error.message}`);
    }
  });
  await session.send("Runtime.addBinding", { name: SETTINGS_BINDING });
}

function runPanelConfiguration(request) {
  const powerShell = process.env.CODEX_USAGE_POWERSHELL_PATH || "pwsh.exe";
  const script = path.join(root, "scripts", "configure-from-panel.ps1");
  return new Promise((resolve) => {
    const child = spawn(powerShell, ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let outputTooLarge = false;
    const collect = (target, chunk) => {
      const next = target + String(chunk);
      if (Buffer.byteLength(next, "utf8") > MAX_CONFIGURATION_BYTES) outputTooLarge = true;
      return outputTooLarge ? target : next;
    };
    child.stdout.on("data", (chunk) => { stdout = collect(stdout, chunk); });
    child.stderr.on("data", (chunk) => { stderr = collect(stderr, chunk); });
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, 120000);
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ ok: false, message: "无法启动本机配置服务。" });
    });
    child.on("close", () => {
      clearTimeout(timer);
      if (outputTooLarge) { resolve({ ok: false, message: "配置服务返回内容过大。" }); return; }
      const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      try {
        const result = JSON.parse(lines.at(-1) || "");
        resolve(result && typeof result === "object" ? result : { ok: false, message: "配置服务返回无效。" });
      } catch {
        resolve({ ok: false, message: stderr.trim() ? "配置服务执行失败。" : "配置服务没有返回结果。" });
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(request));
  });
}

function startMonitorReplacement(port, configuredType) {
  const powerShell = process.env.CODEX_USAGE_POWERSHELL_PATH || "pwsh.exe";
  const script = path.join(root, "scripts", "start-monitor.ps1");
  const env = { ...process.env };
  const replaced = configuredType === "api-key"
    ? ["CODEX_USAGE_API_KEY", "CODEX_USAGE_PROVIDER_CONFIG_PATH", "CODEX_USAGE_PROVIDER_CONFIG_SNAPSHOT", "CODEX_USAGE_DISABLE_PERSISTED_PROVIDER"]
    : ["CODEX_USAGE_ACCOUNT_TOKEN", "CODEX_USAGE_ACCOUNT_USER_ID", "CODEX_USAGE_ACCOUNT_BASE_URL", "CODEX_USAGE_DISABLE_PERSISTED_ACCOUNT"];
  for (const key of replaced) delete env[key];
  try {
    const child = spawn(powerShell, ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-Port", String(port), "-Replace"], {
      detached: true, windowsHide: true, stdio: "ignore", env,
    });
    child.unref();
  } catch {}
}

async function registerConfigurationBinding(session, port) {
  session.on("Runtime.bindingCalled", ({ name, payload }) => {
    if (name !== CONFIGURATION_BINDING || typeof payload !== "string" || Buffer.byteLength(payload, "utf8") > MAX_CONFIGURATION_BYTES) return;
    let request;
    try { request = JSON.parse(payload); } catch { return; }
    const requestId = typeof request?.requestId === "string" ? request.requestId : "";
    if (!/^[a-z0-9-]{8,64}$/.test(requestId) || !["api-account", "api-key"].includes(request?.type)) return;
    runPanelConfiguration(request).then(async (result) => {
      await session.evaluate(configurationResultExpression(requestId, result)).catch(() => {});
      if (result?.ok) setTimeout(() => startMonitorReplacement(port, request.type), 750);
    }).catch(() => {});
  });
  await session.send("Runtime.addBinding", { name: CONFIGURATION_BINDING });
}

async function installRenderer(session, settingsStore) {
  // Read the current asset for every renderer load so an updated package is never replaced by stale source.
  if (settingsStore) await session.evaluate(settingsSeedExpression(settingsStore.current));
  await session.evaluate(configurationSeedExpression(await readConfigurationSummary()));
  const result = await session.evaluate(await readUsagePayload());
  if (settingsStore && !settingsStore.current) {
    const rendererSettings = await session.evaluate(readSettingsExpression());
    if (rendererSettings && !settingsStore.current) await settingsStore.save(rendererSettings);
  }
  return result || { installed: false, mode: "monitor-only", anchoredToApproval: false };
}

// A page load, usage update and heartbeat may all discover the same lost renderer.
async function applyMonitor(session, usage, settingsStore) {
  session.installing ??= installRenderer(session, settingsStore).finally(() => { session.installing = null; });
  const result = await session.installing;
  if (usage) await sendUsage(session, usage);
  return result;
}

async function updateMonitor(session, usage, settingsStore) {
  if (session.installing) return applyMonitor(session, usage, settingsStore);
  const updated = await sendUsage(session, usage);
  return updated ? updated : applyMonitor(session, usage, settingsStore);
}

async function removeFromSession(session) {
  return session.evaluate(removeExpression());
}

async function verifySession(session) {
  return session.evaluate(`(() => { const host = document.getElementById(${JSON.stringify(HOST_ID)}); const health = window[${JSON.stringify(STATE_KEY)}]?.diagnose?.() || null; return { installed: Boolean(host?.shadowRoot), anchor: host?.dataset?.anchor || null, status: host?.dataset?.status || null, strategy: host?.dataset?.placementStrategy || health?.strategy || null, reason: health?.reason || null }; })()`);
}

async function capture(session, targetPath) {
  const result = await session.send("Page.captureScreenshot", { format: "png" });
  await fs.writeFile(targetPath, Buffer.from(result.data, "base64"));
}

async function closeSessions(sessions) {
  await Promise.all([...sessions.values()].map(({ session }) => session.close().catch(() => {})));
  sessions.clear();
}

export async function runOnce(options) {
  const deadline = Date.now() + options.timeoutMs;
  const targets = await waitForTargets(options.port, options.timeoutMs);
  const settingsStore = ["remove", "verify"].includes(options.mode) ? null : await createUiSettingsStore();
  const inspectTarget = async (target) => {
    if (!isMonitorTarget(target)) return { targetId: target.id, auxiliary: true, skipped: true };
    const verifying = options.mode === "verify";
    const timeoutMs = verifying ? Math.max(1, deadline - Date.now()) : options.timeoutMs;
    let session;
    let timer;
    try {
      session = new CdpSession(target, Math.min(timeoutMs, 10000));
      // The launcher gives the whole probe one deadline, not one per CDP command.
      if (verifying) timer = setTimeout(() => session.close().catch(() => {}), timeoutMs);
      await session.open();
      if (verifying) {
        // Never inject or overwrite settings/data in a health probe. A leftover
        // panel is not proof that the newly launched background process is alive.
        return { targetId: target.id, verified: await session.evaluate(backendVerificationExpression(options.expectedPid)) };
      }
      if (options.mode === "remove") return { targetId: target.id, removed: await removeFromSession(session) };
      await registerSettingsBinding(session, settingsStore);
      const applied = await applyMonitor(session, null, settingsStore);
      if (options.screenshot) await capture(session, options.screenshot);
      const verified = await verifySession(session);
      return { targetId: target.id, title: target.title, applied, verified };
    } catch (error) {
      if (!verifying) throw error;
      return { targetId: target.id, verified: { backendRunning: false }, error: error.message || "CDP probe failed" };
    } finally {
      clearTimeout(timer);
      await session?.close();
    }
  };
  const results = [];
  if (options.mode === "verify") {
    results.push(...await Promise.all(targets.map(inspectTarget)));
  } else {
    for (const target of targets) results.push(await inspectTarget(target));
  }
  const monitorResults = results.filter((item) => !item.auxiliary);
  const verified = options.mode === "verify"
    ? monitorResults.length > 0 && monitorResults.some((item) => item.verified?.backendRunning)
    : true;
  console.log(JSON.stringify({ mode: options.mode, monitorOnly: true, port: options.port, verified, targets: results }, null, 2));
  if (settingsStore) await settingsStore.flush();
  if (options.mode === "verify" && !verified) process.exitCode = 1;
}

export function usageForWindow(usageClient, baseUsage, threadId, autoResumeController, sideThreadIds = []) {
  if (!baseUsage) return null;
  const usage = {
    ...usageClient.usageForThread(baseUsage, threadId),
    autoResume: autoResumeController.statusForThread(threadId),
  };
  // Quotas, sources and history are shared by the window. Only transfer the
  // session-specific part for each side chat in the same renderer update.
  if (sideThreadIds.length) usage.sideChats = sideThreadIds.map(id => ({
    currentThreadId: id,
    session: usageClient.usageForThread(baseUsage, id).sources.session,
    autoResume: autoResumeController.statusForThread(id),
  }));
  return usage;
}

// A slow renderer must not block the next tick for its peers or accumulate
// additional CDP requests for itself while its previous poll is outstanding.
export function pollMonitorWindows(targets, inFlight, poll) {
  for (const target of targets) {
    if (inFlight.has(target.id)) continue;
    inFlight.add(target.id);
    poll(target).catch((error) => console.error(`[usage-monitor] target poll failed: ${error.message}`))
      .finally(() => inFlight.delete(target.id));
  }
}

// Only consecutive heartbeat timeouts indicate a half-open socket. A failed
// content update or a navigation destroying the old context must not count.
export async function pollWindowHealth(entry, now = Date.now()) {
  const { session } = entry;
  try {
    const result = await syncWindowThread(session, entry, backendHeartbeatExpression(process.pid, now));
    entry.heartbeatTimeouts = 0;
    entry.lastHeartbeatAt = now;
    return result;
  } catch (error) {
    if (error.code === "CDP_COMMAND_TIMEOUT" && !session.closed) {
      entry.heartbeatTimeouts = (entry.heartbeatTimeouts ?? 0) + 1;
      if (entry.heartbeatTimeouts >= 2) {
        logRecovery("heartbeat-timeout reconnecting");
        await session.close();
      }
    } else {
      entry.heartbeatTimeouts = 0;
    }
    throw error;
  }
}

async function runWatch(options) {
  const sessions = new Map();
  const inFlight = new Set();
  let activeIds = new Set();
  const settingsStore = await createUiSettingsStore();
  const autoResumeStore = await createAutoResumeStateStore();
  const autoUpdater = createAutoUpdater({ root, port: options.port, settingsStore });
  const recovery = createDesktopRecovery(options.port);
  let usageClient = null;
  let latestBaseUsage = null;
  let stopping = false;
  let targetsMissingSince = null;
  let lastPollAt = Date.now();
  let usageStartPromise = Promise.resolve();
  let nextPendingCheckAt = 0;
  let lastPendingPromotionAt = 0;
  const promotePendingStartup = async () => {
    if (Date.now() < nextPendingCheckAt || !process.env.LOCALAPPDATA) return;
    nextPendingCheckAt = Date.now() + 5000;
    try {
      const statePath = path.join(process.env.LOCALAPPDATA, "CodexUsageMonitor", "state.json");
      const state = JSON.parse((await fs.readFile(statePath, "utf8")).replace(/^\uFEFF/, ""));
      if (state.injectorPid !== process.pid || state.startupPhase !== "waiting-ui" || Date.now() - lastPendingPromotionAt < 30000) return;
      lastPendingPromotionAt = Date.now();
      const child = spawn(process.env.CODEX_USAGE_POWERSHELL_PATH || "pwsh.exe",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "scripts", "start-monitor.ps1"), "-Port", String(options.port)],
        { windowsHide: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
    } catch {}
  };
  const publishUsage = () => {
    if (!latestBaseUsage) return;
    for (const entry of sessions.values()) {
      updateMonitor(entry.session, usageForEntry(entry), settingsStore).catch((error) => console.error(`[usage-monitor] update failed: ${error.message}`));
    }
  };
  const autoResumeController = new AutoResumeController({
    store: autoResumeStore,
    onStatusChange: publishUsage,
    sendContinue: createDesktopResumeSender({ sessions, resolveQueueCli: () => resolveDesktopQueueCli(options.port) }),
    wakeQueued: createDesktopQueueWake({ sessions }),
  });
  usageClient = new CombinedUsageClient({
    refreshMs: settingsStore.current?.refreshEvery30Seconds ? 30000 : 60000,
    onUpdate: (usage, { feedsOnly = false } = {}) => {
      latestBaseUsage = usage;
      publishUsage();
      if (feedsOnly) return;
      autoResumeController.observeUsage(usage).catch((error) => console.error(`[usage-monitor] auto-resume failed: ${error.message}`));
    },
  });

  const usageForEntry = (entry) => usageForWindow(usageClient, latestBaseUsage, entry.threadId, autoResumeController, entry.sideThreadIds);
  const updateVisibleThreads = () => {
    if (!stopping) usageClient.setVisibleThreadIds([...sessions.values()].flatMap(entry => [entry.threadId, ...entry.sideThreadIds]));
  };
  const syncEntryThread = async (entry) => {
    const selection = await pollWindowHealth(entry);
    if (stopping || sessions.get(entry.target.id) !== entry) return;
    await promotePendingStartup();
    if (selection.changed) updateVisibleThreads();
    if (selection.heartbeat?.refreshForecast === true) usageClient.refreshFeed("forecast");
    if (selection.heartbeat?.refreshNews === true) usageClient.refreshFeed("news");
    if (selection.heartbeat?.topicsOpen || selection.heartbeat?.refreshTopics) {
      usageClient.checkTopics(selection.heartbeat.refreshTopics === true);
    }
    void refreshAnalytics(entry, selection.heartbeat,
      () => !stopping && sessions.get(entry.target.id) === entry);
    // A missing host is normal on Dot and documents. Only restore a missing
    // renderer script, including when a reload kept the same thread ID.
    if (selection.heartbeat?.rendererReady === false) {
      const result = await applyMonitor(entry.session, usageForEntry(entry), settingsStore);
      logRecovery(`renderer-restored mounted=${Boolean(result.installed)}`);
    } else if (selection.changed && latestBaseUsage) {
      await updateMonitor(entry.session, usageForEntry(entry), settingsStore);
    }
  };

  const pollTarget = async (target) => {
    const previous = sessions.get(target.id);
    if (previous && !previous.session.closed) {
      try {
        await syncEntryThread(previous);
      } catch {
        // close() may finish before the transport emits its close event.
        if (previous.session.closed && sessions.get(target.id) === previous) {
          sessions.delete(target.id);
          updateVisibleThreads();
        }
      }
      return;
    }
    if (previous) sessions.delete(target.id);
    const session = new CdpSession(target, 10000);
    try {
      await session.open();
      if (stopping || !activeIds.has(target.id)) return session.close();
      const entry = { session, target, threadId: null, sideThreadIds: [] };
      sessions.set(target.id, entry);
      session.ws.addEventListener("close", () => {
        if (sessions.get(target.id)?.session === session) {
          sessions.delete(target.id);
          logRecovery("window-disconnected");
          updateVisibleThreads();
        }
      }, { once: true });
      session.on("Page.loadEventFired", () => {
        if (!stopping && sessions.get(target.id) === entry) {
          pollMonitorWindows([target], inFlight, pollTarget);
        }
      });
      await registerSettingsBinding(session, settingsStore, async (value) => {
        const resumeChange = autoResumeController.settingsChanged(value);
        autoUpdater.settingsChanged(value);
        usageClient.setRefreshInterval(value?.refreshEvery30Seconds ? 30000 : 60000);
        usageClient.setAutoResumeThreadIds(Object.entries(value?.autoResumeThreads || {}).filter(([, config]) => config?.enabled === true).map(([id]) => id));
        await Promise.all([resumeChange, Promise.allSettled([...sessions.values()].map((entry) =>
          entry.session.evaluate(settingsApplyExpression(value, entry.session.settingsAck))))]);
      });
      await registerConfigurationBinding(session, options.port);
      await registerTurnBinding(entry, () => !stopping && sessions.get(target.id) === entry);
      await applyMonitor(session, usageForEntry(entry), settingsStore);
      autoUpdater.settingsChanged(settingsStore.current);
      usageClient.setRefreshInterval(settingsStore.current?.refreshEvery30Seconds ? 30000 : 60000);
      usageClient.setAutoResumeThreadIds(Object.entries(settingsStore.current?.autoResumeThreads || {}).filter(([, config]) => config?.enabled === true).map(([id]) => id));
      await autoResumeController.settingsChanged(settingsStore.current);
      await syncEntryThread(entry);
      if (sessions.get(target.id) === entry) logRecovery("window-connected");
    } catch (error) {
      if (sessions.get(target.id)?.session === session) {
        sessions.delete(target.id);
        updateVisibleThreads();
      }
      await session.close().catch(() => {});
      throw error;
    }
  };

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    disposeDashboard();
    await usageStartPromise.catch(() => {});
    autoUpdater.stop();
    await autoResumeController.stop().catch(() => {});
    await usageClient.stop().catch(() => {});
    await settingsStore.flush().catch(() => {});
    await closeSessions(sessions);
  };
  process.once("SIGINT", () => { stop().finally(() => process.exit(0)); });
  process.once("SIGTERM", () => { stop().finally(() => process.exit(0)); });

  try {
    // Inject the monitor as soon as the renderer appears. The first account usage
    // request can take several seconds and must not delay the UI.
    usageStartPromise = usageClient.start().catch((error) => {
      console.error(`[usage-monitor] initial usage refresh failed: ${error.message}`);
    });
    autoUpdater.start();
    while (!stopping) {
      const { targets, reachable } = await getTargetStatus(options.port);
      const monitorTargets = targets.filter(isMonitorTarget);
      const now = Date.now();
      const gap = now - lastPollAt;
      if (gap >= POLL_GAP_MS || gap < 0) logRecovery(`poll-gap ms=${gap}`);
      // A working renderer round-trip also proves the desktop is still alive
      // if its HTTP target list happens to be unavailable.
      const alive = reachable || [...sessions.values()].some(({ session, lastHeartbeatAt }) =>
        !session.closed && lastHeartbeatAt <= now && now - lastHeartbeatAt < POLL_GAP_MS);
      const endpointLoss = nextEndpointLoss(targetsMissingSince, alive, now, TARGET_ABSENCE_EXIT_MS, lastPollAt);
      lastPollAt = now;
      if (targetsMissingSince === null && !alive) logRecovery("endpoint-lost");
      if (targetsMissingSince !== null && alive) logRecovery("endpoint-recovered");
      targetsMissingSince = endpointLoss.missingSince;
      recovery.observe(targetsMissingSince, sessions.size);
      if (endpointLoss.shouldExit) {
        console.log(`[usage-monitor] Codex endpoint unreachable for ${TARGET_ABSENCE_EXIT_MS} ms; exiting`);
        break;
      }
      // A failed /json/list request alone doesn't mean existing sockets died.
      if (reachable) activeIds = new Set(monitorTargets.map((target) => target.id));
      for (const [id, entry] of sessions) {
        if (!activeIds.has(id)) {
          sessions.delete(id);
          entry.session.close().catch(() => {});
          updateVisibleThreads();
        }
      }
      if (!stopping) pollMonitorWindows(reachable ? monitorTargets : [...sessions.values()].map((entry) => entry.target), inFlight, pollTarget);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } finally {
    await stop();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.mode === "watch") await runWatch(options);
  else await runOnce(options);
  return options.mode;
}

function scheduleOneShotExit(code) {
  // A real Electron CDP endpoint can occasionally keep the WebSocket handle alive
  // after close(). One-shot probes must still release the PowerShell startup mutex.
  setTimeout(() => process.exit(code), 50);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then((mode) => {
  if (mode !== "watch") scheduleOneShotExit(process.exitCode ?? 0);
}).catch((error) => {
  console.error(`[usage-monitor] ${error.message}`);
  scheduleOneShotExit(1);
});
