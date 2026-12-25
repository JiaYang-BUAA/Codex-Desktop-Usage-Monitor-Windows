// The tracker owns deduplication and turn attribution. Never retain prompt or tool text here.
export function modelName(value) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 128) : null;
}

function addRow(map, usage) {
  const model = usage.model || "未知模型";
  let row = map.get(model);
  if (!row) {
    row = { model, input: 0, cached: 0, output: 0, reasoning: 0, requests: 0 };
    map.set(model, row);
  }
  const input = usage.inputTokens ?? (usage.outputTokens == null ? null : usage.tokens - usage.outputTokens);
  const output = usage.outputTokens ?? (input == null ? null : usage.tokens - input);
  const cached = usage.cachedInputTokens;
  const reasoning = usage.reasoningOutputTokens;
  row.requests++;
  if (input == null || output == null || input < 0 || output < 0 || input + output !== usage.tokens) {
    // Older counters sometimes carry only the total. Do not silently charge these as input.
    row.incomplete = true;
    row.unclassified = (row.unclassified ?? 0) + usage.tokens;
    return;
  }
  row.input += input;
  row.output += output;
  if ((cached == null && input > 0) || (reasoning == null && output > 0)
    || cached > input || reasoning > output) row.incomplete = true;
  if (cached <= input) row.cached += cached ?? 0;
  if (reasoning <= output) row.reasoning += reasoning ?? 0;
}

// Only borrow classifications when the total identifies exactly one compatible pair in this turn.
function fillCategories(records, snapshots) {
  const keys = ["inputTokens", "cachedInputTokens", "outputTokens", "reasoningOutputTokens"];
  if (!snapshots.length || !records.some(row => keys.some(key => row[key] == null))) return records;
  const unique = rows => {
    const index = new Map();
    for (const row of rows) index.set(row.tokens, index.has(row.tokens) ? null : row);
    return index;
  };
  const requests = unique(records), fallback = unique(snapshots);
  return records.map(row => {
    const match = fallback.get(row.tokens);
    if (!match || !requests.get(row.tokens) || (match.model && row.model && row.model !== match.model)) return row;
    if (keys.some(key => row[key] != null && match[key] != null && row[key] !== match[key])) return row;
    const merged = { ...row };
    for (const key of keys) merged[key] ??= match[key];
    return merged;
  });
}

// Keep the full aggregate even when the per-turn details have fallen out of the window.
// Legacy snapshots and modern records are paired with the same rule as the upstream meter.
export function buildTurnLedger(turns, snapshots, records, mergeRecords, activeId, index) {
  const ids = new Set([...(turns?.keys() || []), ...snapshots.keys(), ...(records?.keys() || [])]);
  if (!ids.size) return null;
  const time = id => {
    const turn = turns?.get(id);
    return turn?.startAt ?? turn?.contextAt ?? records?.get(id)?.[0]?.timestamp
      ?? snapshots.get(id)?.[0]?.timestamp ?? turn?.activityAt ?? 0;
  };
  const ordered = [...ids].filter(Boolean).sort((a, b) => time(a) - time(b));
  const history = [];
  const total = new Map();
  const firstRecent = Math.max(0, ordered.length - 20);
  let number = 0;
  for (const id of [null, ...ordered]) {
    // A snapshot without a turn ID contributes to totals only.
    if (id) number++;
    const rows = number > firstRecent ? new Map() : null;
    const fallback = snapshots.get(id) || [];
    const batch = mergeRecords(fillCategories(records?.get(id) || [], fallback), fallback, "tokens");
    // Internal only: retain references to reconciled child events, never send raw events to the panel.
    if (index && id) index.numbers.set(id, number);
    if (index?.batches) index.batches.set(id, batch);
    for (const usage of batch) {
      addRow(total, usage);
      if (rows) addRow(rows, usage);
    }
    if (rows) history.unshift({ number, rows: [...rows.values()] });
  }
  return {
    number, running: Boolean(activeId && activeId === ordered.at(-1)),
    current: history[0]?.rows || [], total: [...total.values()], history,
  };
}

// The upstream traversal visits each descendant once, parents first. Keep each
// thread's own ledger immutable so opening a child in another window won't add it twice.
export function familyLedger(main, turns, outputRate) {
  const base = main.turnLedger;
  const numbers = main.ledgerIndex?.numbers ?? new Map();
  const owners = new Map(numbers);
  const linkedTurn = event => numbers.get(event.rootTurnId) ?? owners.get(event.parentTurnId);
  const recent = new Map();
  const children = new Map();
  let unassigned = 0;
  let generated = 0, milliseconds = 0;
  function sample(samples) {
    const { tokens, durationMs } = outputRate(samples);
    if (durationMs > 0) {
      generated += tokens;
      milliseconds += durationMs;
    }
  }
  const latest = base?.number ?? 0;
  const currentId = [...numbers.keys()].at(-1);
  if (currentId) sample(main.samplesByTurn?.get(currentId) || []);
  const endTimes = new Map();
  for (const [id, number] of numbers) endTimes.set(number, turns?.get(id)?.endAt ?? Infinity);
  return {
    add(child, childTurns) {
      // A child can relay a parent id to its own children even without usage.
      for (const [id, turn] of childTurns || []) {
        const owner = linkedTurn(turn);
        if (owner) owners.set(id, owner);
      }
      const samples = [];
      for (const [id, batch] of child?.ledgerIndex?.batches || []) {
        let owner = owners.get(id);
        // Some rollouts link the child only in a response record.
        if (id && !owner) {
          for (const event of batch) {
            owner = linkedTurn(event);
            if (owner) {
              owners.set(id, owner);
              break;
            }
          }
        }
        for (const event of batch) {
          addRow(children, event);
          // Without a child turn ID there is no shared owner for the batch.
          const turn = id ? owner : linkedTurn(event);
          if (!turn || event.timestamp > endTimes.get(turn)) {
            unassigned += event.tokens;
          } else if (turn > latest - 20) {
            if (!recent.has(turn)) recent.set(turn, new Map());
            addRow(recent.get(turn), event);
          }
        }
        if (owner && owner === latest) {
          const end = endTimes.get(owner);
          for (const item of child.samplesByTurn?.get(id) || []) {
            if (item.timestamp <= end) samples.push(item);
          }
        }
      }
      // Merge overlapping intervals within one agent, never across agents.
      if (samples.length) sample(samples);
    },
    finish() {
      if (!base && !children.size) return null;
      const result = { ...base };
      if (children.size) {
        const history = (base?.history || []).map(({ number, rows }) => ({
          number, rows: [...rows, ...(recent.get(number)?.values() || [])],
        }));
        result.number = latest;
        result.history = history;
        result.current = history[0]?.rows || [];
        result.childTotal = [...children.values()];
        result.childCurrent = [...(recent.get(latest)?.values() || [])];
        result.total = [...(base?.total || []), ...result.childTotal];
        result.unassigned = unassigned;
      }
      if (milliseconds) result.averageSpeed = generated * 1000 / milliseconds;
      return result;
    },
  };
}
