// Offline importer. Reads only local rollout files, never overwrites monitor state.
import { createReadStream } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { mergeTokenArchive } from "./history.mjs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as zlib from "node:zlib";
import { pipeline } from "node:stream/promises";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { parseLocalTaskStartedEvent, parseLocalTokenContextEvent, parseLocalTokenUsageEvent } from "../usage-client.mjs";

const counts = () => ({ files: 0, compressed: 0, failed: 0, malformed: 0, unknownProvider: 0,
  excludedProvider: 0, inherited: 0, repeated: 0, duplicate: 0, counted: 0 });

function createdAt(id, fallback) {
  const hex = id?.replaceAll("-", "");
  return /^[0-9a-f]{12}7[0-9a-f]{19}$/i.test(hex) ? parseInt(hex.slice(0, 12), 16) : fallback;
}

// The monitor counts last_token_usage once per changed cumulative total. Keep the
// same epoch and turn identities when replaying copied and rotated transcripts.
function fileParser(diagnostics, emit) {
  let session, provider, turn, previous = null, epoch = 0, forkTime = null, ready = true;
  return line => {
    const context = parseLocalTokenContextEvent(line);
    if (context?.kind === "session") {
      if (!session) {
        provider = context.modelProvider;
        ready = !context.forked;
        forkTime = createdAt(context.sessionId, context.timestamp);
      }
      session = context.sessionId || session;
      return;
    }
    if (context?.kind === "settings") {
      provider = context.modelProvider;
      return;
    }
    const start = context || parseLocalTaskStartedEvent(line);
    if (start) {
      turn = start.turnId;
      const when = createdAt(turn, start.timestamp);
      if (!ready && Number.isFinite(when) && Number.isFinite(forkTime) && when >= forkTime) ready = true;
      return;
    }
    const event = parseLocalTokenUsageEvent(line);
    if (!event) {
      try { JSON.parse(line); } catch { diagnostics.malformed++; }
      return;
    }
    if (event.totalTokens !== null) {
      if (event.totalTokens === previous) { diagnostics.repeated++; return; }
      if (previous !== null && event.totalTokens < previous) epoch++;
      previous = event.totalTokens;
    }
    if (!ready) { diagnostics.inherited++; return; }
    if (!provider) { diagnostics.unknownProvider++; return; }
    if (provider !== "openai") { diagnostics.excludedProvider++; return; }
    if (!event.tokens) return;
    const scope = turn || session;
    const key = scope && event.totalTokens !== null
      ? `${scope}:epoch:${epoch}:total:${event.totalTokens}`
      : `${scope || "unknown"}:last:${event.tokens}:${event.identity}`;
    emit([key, event.timestamp, event.tokens, event.inputTokens, event.cachedInputTokens, event.outputTokens]);
  };
}

// Skip bulky assistant/tool records before UTF-8 decoding. Retain only the
// current relevant line across chunk boundaries, never a full transcript.
async function readFileEvents(file, diagnostics, emit) {
  const compressed = /\.zst$/i.test(file);
  diagnostics.files++;
  if (compressed) diagnostics.compressed++;
  const parse = fileParser(diagnostics, emit);
  const source = createReadStream(file, { highWaterMark: 256 * 1024 });
  const streams = compressed ? [source, zlib.createZstdDecompress({chunkSize: 256 * 1024})] : [source];
  await pipeline(...streams, async input => {
    let parts = [], length = 0, skipping = false;
    for await (const chunk of input) {
      for (let off = 0; off < chunk.length;) {
        const newline = chunk.indexOf(10, off);
        const end = newline === -1 ? chunk.length : newline;
        const part = chunk.subarray(off, end);
        if (!skipping) {
          if (!parts.length && (part.length >= 512 || newline !== -1)) {
            const head = part.toString("latin1", 0, 512);
            skipping = !/"(?:session_meta|turn_context|thread_settings_applied|task_started|token_count)"/.test(head);
          }
          if (!skipping) {
            parts.push(part);
            length += part.length;
            if (length > 32 * 1024 * 1024) { skipping = true; diagnostics.malformed++; }
          }
        }
        if (newline === -1) break;
        if (!skipping && length) {
          const bytes = parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
          parse(bytes.toString("utf8").replace(/^\uFEFF|\r$/g, ""));
        }
        parts = []; length = 0; skipping = false;
        off = end + 1;
      }
    }
    if (!skipping && length) parse(Buffer.concat(parts, length).toString("utf8"));
  });
}

async function scan(files, emit) {
  const diagnostics = counts();
  for (const file of files) {
    try { await readFileEvents(file, diagnostics, emit); }
    catch { diagnostics.failed++; }
  }
  return diagnostics;
}

if (!isMainThread && workerData?.backfill) {
  let batch = [];
  const diagnostics = await scan(workerData.files, event => {
    batch.push(event);
    if (batch.length >= 1024) { parentPort.postMessage({ batch }); batch = []; }
  });
  parentPort.postMessage({ batch, diagnostics });
}

export async function backfill({ home = process.env.CODEX_HOME || path.join(homedir(), ".codex"),
  parallel = 4, now = Date.now() } = {}) {
  const files = [];
  for (const name of ["sessions", "archived_sessions"]) {
    const root = path.join(home, name);
    let entries;
    try { entries = await readdir(root, { recursive: true, withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    for (const entry of entries) {
      if (entry.isFile() && /^rollout-.*\.jsonl(?:\.zst)?$/i.test(entry.name))
        files.push(path.join(entry.parentPath, entry.name));
    }
  }
  if (!zlib.createZstdDecompress && files.some(file => /\.zst$/i.test(file)))
    throw new Error("A Node.js runtime with native Zstandard support is required for compressed sessions.");
  const buckets = new Map(), seen = new Map(), diagnostics = counts();
  function add(row) {
    const [key, time] = row;
    if (time > now || time < 0) return;
    // A copied record may be re-stamped. Prefer its earliest occurrence
    // independently of which worker completed first.
    const previous = seen.get(key);
    if (previous) {
      diagnostics.duplicate++;
      if (previous[1] < time || (previous[1] === time && String(previous) <= String(row))) return;
    }
    seen.set(key, row);
  }
  function aggregate([, time, tokens, input, cached, output]) {
    diagnostics.counted++;
    const date = new Date(time);
    const start = time - (date.getMinutes() * 60000 + date.getSeconds() * 1000 + date.getMilliseconds());
    const bucket = buckets.get(start) || { start, totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
    bucket.totalTokens += tokens;
    for (const [field, value] of [["inputTokens", input], ["cachedInputTokens", cached], ["outputTokens", output]])
      bucket[field] = bucket[field] === null || value === null ? null : bucket[field] + value;
    buckets.set(start, bucket);
  }
  function merge(stats) {
    for (const name of Object.keys(stats)) diagnostics[name] += stats[name];
  }
  const size = Math.min(Math.max(1, Math.floor(parallel)), files.length, 4);
  if (size < 2) merge(await scan(files, add));
  else await Promise.all(Array.from({length: size}, (_, index) => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { backfill: true, files: files.filter((_, i) => i % size === index) }
    });
    worker.on("message", msg => {
      for (const row of msg.batch) add(row);
      if (msg.diagnostics) merge(msg.diagnostics);
    });
    worker.on("error", reject);
    worker.on("exit", code => code ? reject(new Error("Scan worker failed")) : resolve());
  })));
  for (const row of seen.values()) aggregate(row);
  return {schemaVersion: 1, updatedAt: now, tokenScope: "local", diagnostics,
    tokenBuckets: [...buckets.values()].sort((a,b) => a.start - b.start)};
}

// Import only closed hours. A subsequent scan can fill gaps but cannot
// replace a previously saved monitor hour with a partial transcript.
export async function seedArchive(folder, result, { now = Date.now(), extra = [] } = {}) {
  if (result?.diagnostics?.failed || !Array.isArray(result?.tokenBuckets)) throw new Error("Incomplete scan");
  const cutoff = new Date(now).setMinutes(0,0,0);
  const hours = new Map(result.tokenBuckets.filter(b => b.start < cutoff).map(b => [b.start,b]));
  const backups = (await readdir(folder,{withFileTypes:true})).filter(e => e.isFile()
    && /^usage-history\.before-[\d.]+\.json$/.test(e.name)).map(e => path.join(folder,e.name));
  const snapshots = [];
  for (const file of new Set([...backups,...extra,path.join(folder,"usage-history.json")])) {
    const snapshot = JSON.parse(await readFile(file,"utf8"));
    if (snapshot.schemaVersion !== 1 || !Array.isArray(snapshot.tokenBuckets)) throw new Error("Invalid history");
    snapshots.push(snapshot);
  }
  for (const snapshot of snapshots.sort((a,b) => a.updatedAt-b.updatedAt)) {
    for (const b of snapshot.tokenBuckets) if (b.start < cutoff) hours.set(b.start,b);
  }
  return mergeTokenArchive(path.join(folder,"usage-history-archive.json"),hours.values(),now,{fillOnly:true});
}

if (isMainThread && process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const file = process.argv[2];
  if (!file) throw new Error("Specify a new aggregate output file");
  const result = await backfill();
  if (file === "--archive") {
    const hours = await seedArchive(path.join(process.env.LOCALAPPDATA,"CodexUsageMonitor"),result);
    console.log(JSON.stringify({archiveHours:hours.length}));
  } else await writeFile(file, JSON.stringify(result), {flag: "wx"});
  console.log(JSON.stringify({ ...result.diagnostics, hours: result.tokenBuckets.length,
    total: result.tokenBuckets.reduce((n,b) => n+b.totalTokens, 0) }));
}
