import { watch } from "node:fs";
import path from "node:path";

// Windows reports several changes for one append. A fixed window (not a
// trailing debounce) also bounds the delay while several agents stream.
const BATCH_MS = 250;
export const LOCAL_TOKEN_RECONCILE_MS = 30_000;

export function watchSessionLogs(root, onBatch, onUnavailable, watchImpl = watch) {
  let watcher;
  try {
    watcher = watchImpl(root, { recursive: true, persistent: false });
  } catch {
    return null;
  }

  let pending = new Set();
  let timer = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    watcher.close();
  };
  const lost = () => {
    if (closed) return;
    close();
    onUnavailable();
  };
  watcher.on("error", lost);
  watcher.on("close", lost);
  watcher.on("change", (kind, filename) => {
    if (closed) return;
    if (filename && !/\.jsonl$/i.test(filename) && kind !== "rename") return;
    // A missing filename, a rename or a large burst invalidates the inventory.
    // Filenames are hints only. Never open paths supplied by the watcher.
    if (!filename || kind === "rename" || pending?.size >= 128) pending = null;
    else pending?.add(path.join(root, filename));
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const batch = pending;
      pending = new Set();
      onBatch(batch);
    }, BATCH_MS);
    timer.unref?.();
  });
  return { close };
}

export const LOCAL_TOKEN_ACTIVE_SCAN_MS = 2000;
export const LOCAL_TOKEN_IDLE_SCAN_MS = 12000;
export const LOCAL_TOKEN_ACTIVE_WINDOW_MS = 15000;

export function localTokenNextScanDelay({
  now,
  lastActivityAt,
  activeScanMs = LOCAL_TOKEN_ACTIVE_SCAN_MS,
  idleScanMs = LOCAL_TOKEN_IDLE_SCAN_MS,
  activeWindowMs = LOCAL_TOKEN_ACTIVE_WINDOW_MS,
}) {
  const active = Number.isFinite(lastActivityAt) && now - lastActivityAt <= activeWindowMs;
  return active ? Math.max(500, activeScanMs) : Math.max(1000, idleScanMs);
}
