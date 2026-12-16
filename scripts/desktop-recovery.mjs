import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const family = "OpenAI.Codex_2p2nqsd0c76g0";
const script = fileURLToPath(new URL("./recover-desktop.ps1", import.meta.url));

// A new desktop may replay old update records. Only accept the original,
// timestamp-matched handoff from the process that just lost its connection.
export function parseHandoff(text, lostAt, version) {
  for (const line of text.split(/\r?\n/)) {
    const stamp = /^(\S+) info \[windows-updater\] Windows update attempt /.exec(line);
    if (!stamp) continue;
    const fields = Object.fromEntries(line.slice(stamp[0].length).split(" ").map(pair => pair.split("=")));
    const at = Number(fields.handoffAtMs);
    if (fields.family === family && fields.from === version && ["user", "idle"].includes(fields.trigger) &&
        fields.outcome === "handoff" && fields.source === "store" && Number.isSafeInteger(at) &&
        Math.abs(Date.parse(stamp[1]) - at) < 2000 && at <= lostAt + 2000 && lostAt - at <= 60000) {
      const attemptId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(fields.attemptId) ? fields.attemptId : null;
      return { at, attemptId, trigger: fields.trigger };
    }
  }
  return null;
}

export async function recentHandoff(local, desktop, lostAt) {
  if (!Number.isSafeInteger(desktop?.processId) || !/^\d+\.\d+\.\d+\.\d+$/.test(desktop.version)) return null;
  const logs = path.join(local, "Packages", family, "LocalCache", "Local", "Codex", "Logs");
  // Desktop logs rotate at midnight. Check both sides of the handoff in UTC and local time.
  const days = new Set();
  for (const t of [lostAt - 60000, lostAt + 2000]) {
    const d = new Date(t);
    days.add(d.toISOString().slice(0, 10));
    days.add(new Date(t - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10));
  }
  for (const day of days) {
    const dir = path.join(logs, ...day.split("-"));
    for (const name of await fs.readdir(dir).catch(() => [])) {
      if (!name.startsWith("codex-desktop-") || !name.includes("-" + desktop.processId + "-t0-") || !name.endsWith(".log")) continue;
      let file;
      try {
        file = await fs.open(path.join(dir, name), "r");
        const info = await file.stat();
        if (info.mtimeMs < lostAt - 60000) continue;
        const tail = Buffer.alloc(Math.min(info.size, 65536));
        const { bytesRead } = await file.read(tail, 0, tail.length, info.size - tail.length);
        const handoff = parseHandoff(tail.toString("utf8", 0, bytesRead), lostAt, desktop.version);
        if (handoff) return handoff;
      } catch { /* The desktop can still be releasing its log handle. */ }
      finally { await file?.close(); }
    }
  }
  return null;
}

export function createDesktopRecovery(port, { local = process.env.LOCALAPPDATA, now = Date.now,
  spawnImpl = spawn, probe = recentHandoff } = {}) {
  const delays = [3000, 8000, 16000, 30000];
  let connected = false, reconnecting = false, loss = null, attempts = 0, pending = false, lastHandoff = 0;
  const log = (status) => fs.appendFile(path.join(local, "CodexUsageMonitor", "desktop-recovery.log"),
    `${new Date().toISOString()} monitor=${process.pid} port=${port} ${status}\n`).catch(() => {});
  // Keep the hidden worker attached. Detached pwsh can exit without running the script.
  const startWorker = (args) => spawnImpl(process.env.CODEX_USAGE_POWERSHELL_PATH || "pwsh.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
      "-MonitorId", String(process.pid), ...args, "-Port", String(port)],
    { windowsHide: true, stdio: "ignore" });
  return {
    async observe(missingSince, sessions) {
      if (connected && !sessions) reconnecting = true;
      if (missingSince === null) {
        loss = null;
        attempts = 0;
        if (!sessions) return;
        connected = true;
        if (reconnecting && local) {
          reconnecting = false;
          try {
            const child = startWorker(["-RefreshIdentity"]);
            child.on("error", () => { void log("identity-worker-error"); });
            child.unref();
          } catch { await log("identity-worker-error"); }
        }
        return;
      }
      if (!local || !connected || pending || attempts >= delays.length) return;
      if (sessions || now() - missingSince < delays[attempts]) return;
      loss = missingSince;
      const attempt = ++attempts;
      pending = true;
      try {
        const state = JSON.parse((await fs.readFile(path.join(local, "CodexUsageMonitor", "state.json"), "utf8")).replace(/^\uFEFF/, ""));
        if (state.injectorPid !== process.pid || state.port !== port) return await log("superseded");
        if (!state.desktop) return await log(`probe=${attempt} missing-desktop`);
        const handoff = await probe(local, state.desktop, missingSince);
        if (loss !== missingSince) return;
        if (!handoff) {
          if (attempt === delays.length) await log(`desktop=${state.desktop.processId} no-matching-handoff`);
          return;
        }
        const { at, attemptId, trigger } = handoff;
        if (at <= lastHandoff) { attempts = delays.length; return; }
        const child = startWorker(["-DesktopId", String(state.desktop.processId),
          ...(attemptId ? ["-AttemptId", attemptId] : []),
          ...(trigger === "user" && attemptId ? ["-UserUpdate"] : []), "-HandoffMs", String(at)]);
        lastHandoff = at;
        child.on("error", (error) => {
          // Only a failed spawn is safe to retry. Never replay a cancelled restart.
          if (!child.pid && lastHandoff === at) lastHandoff = 0;
          void log(`worker-error handoff=${at} code=${error.code || "unknown"}`);
        });
        child.on("exit", (code) => {
          if (code !== 0) void log(`worker-exit handoff=${at} code=${code}`);
        });
        child.unref();
        await log(`worker-requested desktop=${state.desktop.processId} handoff=${at} probe=${attempt}`);
      } catch (error) {
        await log(`probe=${attempt} failed code=${error.code || error.name}`);
      }
      finally { pending = false; }
    },
  };
}

// Read activity metadata only. Old crashed desktops leave historical inProgress
// rows behind; a new task or a queued message blocks the extra restart.
export async function desktopIdle(home, handoffMs) {
  if (!Number.isSafeInteger(handoffMs) || handoffMs <= 0) return false;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const read = (file, sql, ...args) => {
      const db = new DatabaseSync(path.join(home, file), { readOnly: true });
      try { return db.prepare(sql).get(...args); } finally { db.close(); }
    };
    const activity = read("thread_history_1.sqlite",
      "SELECT max(started_at) AS latest, max(CASE WHEN status NOT IN ('completed','failed','interrupted') THEN started_at END) AS active FROM thread_turns");
    const cutoff = Math.floor(handoffMs / 1000);
    return Number.isSafeInteger(activity.latest) && activity.latest < cutoff &&
      (activity.active === null || activity.active < cutoff - 3600) &&
      !read("queue_1.sqlite", "SELECT 1 FROM queued_items LIMIT 1");
  } catch { return false; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const home = process.env.CODEX_HOME || path.join(process.env.USERPROFILE, ".codex");
  process.exitCode = (await desktopIdle(home, Number(process.argv[2]))) ? 0 : 1;
}
