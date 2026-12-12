import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const family = "OpenAI.Codex_2p2nqsd0c76g0";
const script = fileURLToPath(new URL("./recover-desktop.ps1", import.meta.url));

// A new desktop may replay old update records. Only accept the original,
// timestamp-matched handoff from the process that just lost its connection.
export function handoffTime(text, lostAt, version) {
  for (const line of text.split(/\r?\n/)) {
    const stamp = /^(\S+) info \[windows-updater\] Windows update attempt /.exec(line);
    if (!stamp) continue;
    const fields = Object.fromEntries(line.slice(stamp[0].length).split(" ").map(pair => pair.split("=")));
    const at = Number(fields.handoffAtMs);
    if (fields.family === family && fields.from === version && fields.trigger === "user" &&
        fields.outcome === "handoff" && fields.source === "store" && Number.isSafeInteger(at) &&
        Math.abs(Date.parse(stamp[1]) - at) < 2000 && at <= lostAt + 2000 && lostAt - at <= 60000) return at;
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
        const at = handoffTime(tail.toString("utf8", 0, bytesRead), lostAt, desktop.version);
        if (at) return at;
      } catch { /* The desktop can still be releasing its log handle. */ }
      finally { await file?.close(); }
    }
  }
  return null;
}

export function createDesktopRecovery(port, { local = process.env.LOCALAPPDATA, now = Date.now,
  spawnImpl = spawn, probe = recentHandoff } = {}) {
  let connected = false, loss = null, attempts = 0, pending = false, lastHandoff = 0;
  return {
    async observe(missingSince, sessions) {
      if (missingSince === null) {
        if (sessions) connected = true;
        loss = null;
        attempts = 0;
        return;
      }
      if (!local || !connected || sessions || pending || attempts >= 3 ||
          now() - missingSince < [3000, 8000, 16000][attempts]) return;
      loss = missingSince;
      attempts++;
      pending = true;
      try {
        const state = JSON.parse((await fs.readFile(path.join(local, "CodexUsageMonitor", "state.json"), "utf8")).replace(/^\uFEFF/, ""));
        if (state.injectorPid !== process.pid || state.port !== port || !state.desktop) return;
        const at = await probe(local, state.desktop, missingSince);
        if (!at || at <= lastHandoff || loss !== missingSince) return;
        lastHandoff = at;
        const child = spawnImpl(process.env.CODEX_USAGE_POWERSHELL_PATH || "pwsh.exe",
          ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
            "-MonitorId", String(process.pid), "-DesktopId", String(state.desktop.processId),
            "-HandoffMs", String(at), "-Port", String(port)],
          { windowsHide: true, detached: true, stdio: "ignore" });
        child.on("error", () => console.error("[usage-monitor] Desktop recovery could not start"));
        child.unref();
      } catch { /* Missing or superseded state must not initiate a launch. */ }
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
