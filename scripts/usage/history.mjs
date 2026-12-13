import { closeSync, openSync, readFileSync, writeFileSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const HOUR = 3600000;
const RETENTION = 31 * 24 * HOUR;
const MAX_BUCKETS = 800;
const MAX_EVENTS = 200000;
const MAX_QUOTA_SAMPLES = 10000;
const MINUTE = 60000;
const QUOTA_GAP = 10 * MINUTE;
const quotaInterval = (at, now) => at >= now - 48 * HOUR ? 5 * MINUTE : 15 * MINUTE;
const SAVE_INTERVAL = 30000;
const SAVE_ERROR = "历史记录保存失败，重启后可能丢失本次记录";
const CAPACITY_ERROR = "历史记录已达容量上限，部分新增 Token 暂未计入";
const validCount = (v) => Number.isSafeInteger(v) && v >= 0;
const percent = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null;

export function quotaWindowId(minutes) {
  if (minutes === 300) return "primaryRemaining";
  return minutes >= 6 * 1440 && minutes <= 8 * 1440 ? "secondaryRemaining" : null;
}

function stabilizeResets(sample, previous) {
  if (!previous) return sample;
  for (const key of ["primaryResetsAt", "secondaryResetsAt"]) {
    // Resets are Unix seconds. Compare with the last accepted time for each window.
    if (sample[key] !== previous[key] && sample[key] !== null && previous[key] !== null
      && Math.abs(sample[key] - previous[key]) <= 1) {
      sample = {...sample, [key]: previous[key]};
    }
  }
  return sample;
}

function sameQuota(a, b) {
  return a.primaryRemaining === b.primaryRemaining && a.secondaryRemaining === b.secondaryRemaining
    && a.primaryResetsAt === b.primaryResetsAt && a.secondaryResetsAt === b.secondaryResetsAt;
}

function appendQuota(samples, sample, continuous) {
  const previous = samples.at(-1);
  if (previous?.at === sample.at) return;
  // The timestamp alone suffices for short intervals. A sparse line needs proof
  // that every original observation on the interval was within the gap limit.
  let marker;
  if (previous && !continuous) marker = false;
  else if (previous && sample.at - previous.at > QUOTA_GAP) marker = true;
  if (sample.continuousFromPrevious !== marker) {
    sample = {...sample};
    if (marker === undefined) delete sample.continuousFromPrevious;
    else sample.continuousFromPrevious = marker;
  }
  samples.push(sample);
  if (samples.length > MAX_QUOTA_SAMPLES) samples.shift();
}

function compactQuotaSamples(samples, now) {
  const kept = [];
  let previous;
  for (const raw of samples) {
    if (raw.at < now - RETENTION || raw.at > now) continue;
    const sample = stabilizeResets(raw, previous);
    const continuous = sample.continuousFromPrevious ?? (previous && sample.at - previous.at <= QUOTA_GAP);
    if (previous && (!continuous || !sameQuota(previous, sample))) {
      appendQuota(kept, previous, true);
      appendQuota(kept, sample, continuous);
    } else if (!previous || sample.at - kept.at(-1).at >= quotaInterval(sample.at, now)) {
      appendQuota(kept, sample, true);
    }
    previous = sample;
  }
  if (previous) appendQuota(kept, previous, true);
  return kept;
}

// An hour is replaced as a unit. Replaying a completed migration or a failed
// rollover must never add its counts twice. Never archive the identity ledger.
export function mergeTokenArchive(filePath, incoming, now = Date.now(), {fillOnly = false} = {}) {
  const hours = new Map();
  function put(b, existing) {
    if (!b || !validCount(b.start) || b.start > 8640000000000000 || !validCount(b.totalTokens)
        || ["inputTokens","cachedInputTokens","outputTokens"].some(k => b[k] != null && !validCount(b[k]))
        || (b.inputTokens != null && b.cachedInputTokens > b.inputTokens)
        || (existing && hours.has(b.start))) throw new Error("Invalid archive hour");
    if (fillOnly && !existing && hours.has(b.start)) return;
    hours.set(b.start, {start:b.start, totalTokens:b.totalTokens, inputTokens:b.inputTokens ?? null,
      cachedInputTokens:b.cachedInputTokens ?? null, outputTokens:b.outputTokens ?? null});
  }
  try {
    if (statSync(filePath).size > 24*1024*1024) throw new Error("Archive too large");
    const data = JSON.parse(readFileSync(filePath,"utf8"));
    if (data.schemaVersion !== 1 || data.tokenScope !== "local" || !Array.isArray(data.tokenBuckets)
        || !validCount(data.updatedAt)) throw new Error("Invalid archive");
    for (const b of data.tokenBuckets) put(b,true);
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  for (const b of incoming) put(b,false);
  const tokenBuckets = [...hours.values()].sort((a,b) => a.start-b.start);
  const json = JSON.stringify({schemaVersion:1,tokenScope:"local",updatedAt:now,tokenBuckets});
  if (hours.size > 200000 || Buffer.byteLength(json) > 24*1024*1024) throw new Error("Archive too large");
  const temp = filePath + "." + process.pid + ".tmp";
  try {
    writeFileSync(temp,json,{flush:true});
    renameSync(temp,filePath);
  } finally { try { unlinkSync(temp); } catch {} }
  return tokenBuckets;
}

// Keep the same on-disk schema and atomic rename without materializing up to
// 200,000 Map entries, their JSON string and its UTF-8 buffer simultaneously.
function writeSnapshot(temp, snapshot, seen) {
  const fd = openSync(temp, "w");
  try {
    writeFileSync(fd, JSON.stringify(snapshot).slice(0, -1) + ',"seen":[');
    const batch = [];
    let separator = "";
    const flush = () => {
      writeFileSync(fd, separator + JSON.stringify(batch).slice(1, -1));
      separator = ",";
      batch.length = 0;
    };
    for (const pair of seen) {
      batch.push(pair);
      if (batch.length === 2048) flush();
    }
    if (batch.length) flush();
    writeFileSync(fd, "]}");
  } finally { closeSync(fd); }
}

// Stores aggregates and hashed event identities only, never conversation text.
export class UsageHistory {
  constructor({ filePath = null, now = () => Date.now() } = {}) {
    this.filePath = filePath;
    this.now = now;
    this.buckets = new Map();
    this.expired = new Map();
    this.seen = new Map();
    this.quotaSamples = [];
    this.quotaSnapshot = null;
    this.pendingQuota = null;
    this.updatedAt = null;
    this.error = null;
    this.dirty = false;
    this.lastSaveAttempt = null;
    this.cached = null;
    this.lastPrune = 0;
    if (filePath) {
      try {
        if (statSync(filePath).size > 24 * 1024 * 1024) throw new Error("oversize");
        const data = JSON.parse(readFileSync(filePath, "utf8"));
        if (data.schemaVersion !== 1) throw new Error("schema");
        if (!Array.isArray(data.tokenBuckets) || !Array.isArray(data.seen) || !Array.isArray(data.quotaSamples)
          || (data.tokenBuckets.length > 0 && data.seen.length === 0)) throw new Error("incomplete");
        if (data.tokenBuckets.length > MAX_BUCKETS || data.seen.length > MAX_EVENTS
          || data.quotaSamples.length > MAX_QUOTA_SAMPLES) throw new Error("capacity");
        // Load aggregates and their deduplication ledger together. A partial load
        // could replay an already counted event after a later entry fails validation.
        const buckets = new Map();
        const seen = new Map();
        for (const b of data.tokenBuckets) {
          if (!b || !Number.isFinite(b.start) || !validCount(b.totalTokens)) throw new Error("bucket");
          buckets.set(b.start, {
            start: b.start, totalTokens: b.totalTokens,
            inputTokens: validCount(b.inputTokens) ? b.inputTokens : null,
            cachedInputTokens: validCount(b.cachedInputTokens) ? b.cachedInputTokens : null,
            outputTokens: validCount(b.outputTokens) ? b.outputTokens : null,
          });
        }
        for (const pair of data.seen) {
          if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string"
            || !/^[a-f0-9]{32}$/.test(pair[0]) || !Number.isFinite(pair[1])) throw new Error("identity");
          seen.set(pair[0], pair[1]);
        }
        const quotaSamples = data.quotaSamples.map(s => {
          if (!s || !Number.isFinite(s.at)) throw new Error("quota sample");
          return {
            at: s.at, primaryRemaining: percent(s.primaryRemaining), secondaryRemaining: percent(s.secondaryRemaining),
            primaryResetsAt: Number.isFinite(s.primaryResetsAt) ? s.primaryResetsAt : null,
            secondaryResetsAt: Number.isFinite(s.secondaryResetsAt) ? s.secondaryResetsAt : null,
            ...(typeof s.continuousFromPrevious === "boolean" ? {continuousFromPrevious: s.continuousFromPrevious} : {}),
          };
        }).sort((a,b) => a.at-b.at);
        this.buckets = buckets;
        this.seen = seen;
        this.quotaSamples = quotaSamples;
        this.updatedAt = Number.isFinite(data.updatedAt) ? data.updatedAt : null;
      } catch (e) {
        if (e.code !== "ENOENT") this.error = "历史文件不可读，当前仅显示本次采集记录";
      }
    }
    this.prune(true);
  }
  changed(at = this.now()) { this.dirty = true; this.cached = null; this.updatedAt = at; }
  prune(force = false) {
    const now = this.now();
    if (!force && now - this.lastPrune < HOUR) return;
    this.lastPrune = now;
    const cutoff = now - RETENTION;
    for (const [key,b] of this.buckets) {
      // Only retire complete hours outside the accepted event window.
      if (b.start + HOUR <= cutoff || b.start > now + HOUR) {
        if (this.filePath && b.start < cutoff) this.expired.set(key,b);
        this.buckets.delete(key);
        this.changed();
      }
    }
    for (const [key,at] of this.seen) if (at < cutoff || at > now + HOUR) { this.seen.delete(key); this.changed(); }
    if (this.seen.size < MAX_EVENTS && this.error === CAPACITY_ERROR) { this.error = null; this.cached = null; }
    if (this.pendingQuota && (this.pendingQuota.at < cutoff || this.pendingQuota.at > now)) this.pendingQuota = null;
    const samples = compactQuotaSamples(this.quotaSamples, now);
    if (this.pendingQuota && !samples.length) {
      appendQuota(samples, this.pendingQuota, false);
      this.pendingQuota = null;
    }
    if (samples.length !== this.quotaSamples.length || samples.some((s,i) => s !== this.quotaSamples[i])) {
      this.quotaSamples = samples;
      this.quotaSnapshot = null;
      this.dirty = true;
      this.cached = null;
    }
  }
  recordToken(event, identity) {
    const now = this.now();
    this.prune();
    if (!Number.isFinite(event.timestamp) || event.timestamp < now - RETENTION || event.timestamp > now || !validCount(event.tokens) || !event.tokens) return false;
    const key = createHash("sha256").update(identity).digest("hex").slice(0,32);
    if (this.seen.has(key)) return false;
    if (this.seen.size >= MAX_EVENTS) { this.error = CAPACITY_ERROR; this.cached = null; return false; }
    const date = new Date(event.timestamp); date.setMinutes(0,0,0);
    const start = date.getTime();
    const bucket = this.buckets.get(start) || { start, totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
    if (!Number.isSafeInteger(bucket.totalTokens + event.tokens)) return false;
    bucket.totalTokens += event.tokens;
    for (const field of ["inputTokens", "cachedInputTokens", "outputTokens"]) {
      bucket[field] = validCount(bucket[field]) && validCount(event[field]) && Number.isSafeInteger(bucket[field] + event[field]) ? bucket[field] + event[field] : null;
    }
    this.buckets.set(start,bucket);
    this.seen.set(key,event.timestamp);
    this.changed(now);
    return true;
  }
  recordQuota(view) {
    const at = view?.quotaObservedAt;
    const now = this.now();
    if (!Number.isFinite(at) || at > now || at < now-RETENTION) return;
    this.prune();
    const lastKept = this.quotaSamples.at(-1);
    const previous = this.pendingQuota ?? lastKept;
    if (previous && at <= previous.at) return;
    const windows = Array.isArray(view.windows) ? view.windows : [];
    const main = windows.filter(w => !w.limitId || w.limitId === "codex");
    const primary = main.find(w => quotaWindowId(w.windowDurationMins) === "primaryRemaining");
    const secondary = main.find(w => quotaWindowId(w.windowDurationMins) === "secondaryRemaining");
    const sample = stabilizeResets({ at,
      primaryRemaining: view.planType === "pro" ? null : percent(primary?.remainingPercent),
      secondaryRemaining: percent(secondary?.remainingPercent),
      primaryResetsAt: Number.isFinite(primary?.resetsAt) ? primary.resetsAt : null,
      secondaryResetsAt: Number.isFinite(secondary?.resetsAt) ? secondary.resetsAt : null,
    }, previous);
    if (sample.primaryRemaining === null && sample.secondaryRemaining === null) return;
    const continuous = previous && at - previous.at <= QUOTA_GAP;
    const stable = continuous && sameQuota(previous, sample);
    if (stable && at - lastKept.at < quotaInterval(at, now)) {
      // Keep the last real observation available as the near edge of a change or gap.
      this.pendingQuota = sample;
      return;
    }
    if (!stable && this.pendingQuota) {
      appendQuota(this.quotaSamples, this.pendingQuota, true);
    }
    this.pendingQuota = null;
    appendQuota(this.quotaSamples, sample, continuous);
    this.quotaSnapshot = null;
    this.changed(at);
  }
  snapshot() {
    this.prune();
    return this.cached ||= { schemaVersion: 1, updatedAt: this.updatedAt, tokenScope: "local",
      tokenBuckets: [...this.buckets.values()].sort((a,b) => a.start-b.start).map(b => ({...b})),
      quotaSamples: this.quotaSnapshot ??= this.quotaSamples.slice(), error: this.error };
  }
  flush(force = false) {
    const now = this.now();
    if (force && this.pendingQuota) {
      const tail = this.pendingQuota;
      this.pendingQuota = null;
      if (tail.at >= now - RETENTION && tail.at <= now) {
        appendQuota(this.quotaSamples, tail, true);
        this.quotaSnapshot = null;
        this.changed(Math.max(tail.at, this.updatedAt ?? tail.at));
      }
    }
    if (!this.filePath || !this.dirty || (!force && this.lastSaveAttempt !== null
      && now >= this.lastSaveAttempt && now - this.lastSaveAttempt < SAVE_INTERVAL)) return;
    // Failed writes need the same throttle as successful ones, especially when
    // a quota callback and a local scan both try to save the full event ledger.
    this.lastSaveAttempt = now;
    const temp = `${this.filePath}.${process.pid}.tmp`;
    try {
      mkdirSync(path.dirname(this.filePath),{recursive:true});
      writeSnapshot(temp, this.snapshot(), this.seen);
      if (this.expired.size) {
        const {dir,name} = path.parse(this.filePath);
        mergeTokenArchive(path.join(dir,name + "-archive.json"),this.expired.values(),now);
        this.expired.clear();
      }
      renameSync(temp,this.filePath);
      this.dirty = false;
      if (this.error === SAVE_ERROR) { this.error = null; this.cached = null; }
    } catch { this.error = SAVE_ERROR; this.cached = null; }
    finally { try { unlinkSync(temp); } catch {} }
  }
}
