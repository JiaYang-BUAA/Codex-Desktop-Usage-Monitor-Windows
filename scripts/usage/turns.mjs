// Adapted from Zaltana86's turn ledger (PR #26). Only numeric usage,
// attribution IDs and timings are retained, never user messages or tool text.
import { generationSamples, mergeTokenRecords, outputRate } from "../usage-client.mjs";

const categories = ["input", "cached", "output", "reasoning"];

// Borrow categories only when the total identifies one compatible pair.
// Do not combine two equal-sized responses or guess a missing classification.
function fillCategories(records, snapshots) {
  if (!snapshots.length || !records.some(row => categories.some(key => row[key] == null))) return records;
  const unique = rows => {
    const index = new Map();
    for (const row of rows) index.set(row.total, index.has(row.total) ? null : row);
    return index;
  };
  const requests = unique(records), fallback = unique(snapshots);
  return records.map(row => {
    const match = fallback.get(row.total);
    if (!match || !requests.get(row.total) || (row.model !== match.model
      && row.model !== "未记录模型" && match.model !== "未记录模型")) return row;
    if (categories.some(key => row[key] != null && match[key] != null && row[key] !== match[key])) return row;
    const merged = { ...row };
    for (const key of categories) merged[key] ??= match[key];
    return merged;
  });
}

// Use exactly the same event selection for the overview and the drill-down.
// De-duplicate first across resumed files, then reconcile per-response records
// with snapshots, and only then apply the dashboard's selected calendar range.
export function reconcile(files, cutoff, now, visit, details = false) {
  const turns = new Map(), seen = new Set();
  const events = (files.length === 1 ? files[0].events : files.flatMap(file => file.events)).sort((a, b) => a.at - b.at);
  let previous = null, until = Infinity;
  for (const e of events) {
    if (e.at > now) { until = e.at; break; }
    if (e.kind === "timing" || e.kind === "context" || e.kind === "end") {
      if (details) visit(e);
      continue;
    }
    if (e.at < cutoff) {
      if (details && (e.kind === "turn" || e.rootTurnId || e.parentTurnId)) visit(e);
      continue;
    }
    const key = e.kind + ":" + e.key;
    if (seen.has(key)) continue;
    seen.add(key);
    if (e.kind === "turn" || e.kind === "call") {
      visit(e);
      continue;
    }
    if (details && (e.rootTurnId || e.parentTurnId)) visit(e);
    if (e.kind === "snapshot" && e.cumulative !== null) {
      if (previous === e.cumulative) continue;
      previous = e.cumulative;
    }
    if (!turns.has(e.turn)) turns.set(e.turn, { records: [], fallback: [] });
    const group = turns.get(e.turn);
    (e.kind === "record" ? group.records : group.fallback).push(e);
  }
  for (const [id, { records, fallback }] of turns) {
    const batch = mergeTokenRecords(fillCategories(records, fallback), fallback);
    // Unpaired snapshots are appended after records by mergeTokenRecords.
    if (records.length && batch.length > records.length) batch.sort((a, b) => a.at - b.at);
    turns.set(id, batch);
  }
  return { turns, until };
}

function billingRow(map, model, long, incomplete) {
  // A partially classified response cannot invalidate another response at
  // the same model and rate. Preserve the known subtotal at every level.
  const key = (incomplete ? "partial:" : "full:") + (long ? "long:" : "short:") + model;
  if (!map.has(key)) map.set(key, { model, long, input: 0, cached: 0, output: 0, reasoning: 0, requests: 0,
    ...(incomplete && { incomplete: true }) });
  return map.get(key);
}

export function addBilling(map, event) {
  const { total, cached, reasoning } = event;
  const input = event.input ?? (event.output == null ? null : total - event.output);
  const output = event.output ?? (input == null ? null : total - input);
  // Long-context rates apply to the whole request including cached input,
  // never to the sum of a day, a thread or even a turn.
  const unknown = input == null || output == null || input < 0 || output < 0 || input + output !== total;
  const incomplete = unknown || cached > input || (cached == null && input > 0);
  const row = billingRow(map, event.model, input > 272000, incomplete);
  row.requests++;
  if (unknown) {
    row.unclassified = (row.unclassified || 0) + total;
    return;
  }
  row.input += input;
  row.output += output;
  if (!incomplete) row.cached += cached ?? 0;
  // Unknown reasoning does not change the price of the combined output.
  if (reasoning > output || (reasoning == null && output)) row.reasoning = null;
  else if (row.reasoning != null) row.reasoning += reasoning ?? 0;
}

export function mergeBilling(map, item) {
  const row = billingRow(map, item.model, item.long, item.incomplete);
  for (const key of ["input", "cached", "output", "requests"]) row[key] += item[key];
  row.reasoning = row.reasoning == null || item.reasoning == null ? null : row.reasoning + item.reasoning;
  if (item.unclassified) row.unclassified = (row.unclassified || 0) + item.unclassified;
}

function threadTurns(files, cutoff, now) {
  const metadata = new Map();
  function turn(id) {
    if (!metadata.has(id)) metadata.set(id, {});
    return metadata.get(id);
  }
  const { turns } = reconcile(files, cutoff, now, e => {
    if (e.turn === "unknown") return;
    const t = turn(e.turn);
    if (e.rootTurnId) t.rootTurnId = e.rootTurnId;
    if (e.parentTurnId) t.parentTurnId = e.parentTurnId;
    if (e.kind === "turn") t.start ??= e.at;
    if (e.kind === "context") t.context ??= e.at;
    if (e.kind === "end") t.end ??= e.at;
    if (e.kind === "timing") (t.timing ??= []).push({ timestamp: e.at, start: e.start, message: e.message });
    if (e.kind === "call") {
      // The next generated item starts afresh after dispatch. No tool results
      // need to be loaded just to identify the boundary.
      (t.timing ??= []).push({ timestamp: e.at, call: true }, { timestamp: e.at, boundary: true });
    }
  }, true);
  for (const [id, batch] of turns) turn(id).batch = batch;
  return { id: files[0].id, parent: files.find(f => f.agentParent)?.agentParent, metadata };
}

const blank = () => ({ tokens: 0, agentTokens: 0, billing: new Map() });
const format = row => ({ tokens: row.tokens, agentTokens: row.agentTokens, billing: [...row.billing.values()] });

export function turnDetails(files, children, cutoff, now, from, to) {
  const first = new Date(from + "T00:00:00").getTime();
  const end = new Date(to + "T00:00:00");
  end.setDate(end.getDate() + 1);
  const last = end.getTime();
  const inRange = at => at >= first && at < last && at >= cutoff && at <= now;
  const main = threadTurns(files, cutoff, now);
  const agents = new Map(children.map(files => {
    const thread = threadTurns(files, cutoff, now);
    return [thread.id, thread];
  }));
  // Resolve through the actual parent thread, independent of file order.
  // A turn ID in an unrelated sibling never establishes ownership.
  function owner(thread, event) {
    while (event) {
      if (event.rootTurnId) return main.metadata.get(event.rootTurnId);
      if (!event.parentTurnId) break;
      if (thread.parent === main.id) return main.metadata.get(event.parentTurnId);
      thread = agents.get(thread.parent);
      if (!thread) break;
      event = thread.metadata.get(event.parentTurnId);
    }
  }
  const unassigned = blank();
  const rows = new Map();
  function rowFor(turn) {
    if (!turn || turn === main.metadata.get("unknown")) return unassigned;
    if (!rows.has(turn)) rows.set(turn, { ...blank(), at: turn.start ?? turn.context, generated: 0, ms: 0 });
    return rows.get(turn);
  }
  for (const thread of [main, ...agents.values()]) {
    const agent = thread !== main;
    const samples = new Map();
    for (const [id, turn] of thread.metadata) {
      const root = agent ? owner(thread, turn) : turn;
      if (!agent && inRange(turn.start)) rowFor(turn);
      if (!turn.batch) continue;
      const timed = turn.timing?.length ? [] : null;
      for (const event of turn.batch) {
        // Even excluded requests close their preceding timing batch. A turn
        // spanning local midnight must not borrow the previous day's time.
        const sample = timed && { timestamp: event.at };
        if (sample) timed.push(sample);
        if (!inRange(event.at) || !event.total) continue;
        // ID-less events can point to different root turns within one batch.
        let target = agent && (event.rootTurnId || event.parentTurnId || id === "unknown") ? owner(thread, event) : root;
        if (agent && event.at > target?.end) target = null;
        const row = rowFor(target);
        row.at ??= event.at;
        row.tokens += event.total;
        if (agent) row.agentTokens += event.total;
        addBilling(row.billing, event);
        if (sample && target === root && row !== unassigned) {
          sample.outputTokens = event.output;
          sample.reasoningOutputTokens = event.reasoning;
        }
      }
      if (!timed?.length) continue;
      const batch = generationSamples(turn.timing, timed, []).filter(s => s.ranges.every(([start]) => inRange(start)));
      if (!batch.length) continue;
      const row = rows.get(root);
      if (!samples.has(row)) samples.set(row, []);
      samples.get(row).push(...batch);
    }
    // Merge overlapping intervals within a single Agent, then weight each
    // Agent by its measured generation time (not elapsed wall time).
    for (const [row, items] of samples) {
      const { tokens, durationMs } = outputRate(items);
      if (durationMs) { row.generated += tokens; row.ms += durationMs; }
    }
  }
  const ordered = [...rows.values()].sort((a, b) => a.at - b.at);
  return { rows: ordered.map((row, i) => ({ number: i + 1, at: row.at, ...format(row),
    averageSpeed: row.ms ? row.generated * 1000 / row.ms : null })).reverse(),
    unassigned: unassigned.tokens ? format(unassigned) : null };
}
