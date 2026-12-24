const MAX_OPENING_AGE_MS = 5 * 60_000;

// Credits are decimal account balances, unrelated to the free reset inventory.
// Keep them as decimal strings across IPC and JSON. Subtract only at a common
// scale so that 1.2 - 1.1 does not acquire a floating point tail.
function decimal(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  if (!/^\d{1,36}(?:\.\d{1,24})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const digits = fraction.replace(/0+$/, "");
  return BigInt(whole).toString() + (digits ? "." + digits : "");
}

function subtract(a, b) {
  const scale = Math.max(a.split(".")[1]?.length || 0, b.split(".")[1]?.length || 0);
  const units = (s) => {
    const [whole, fraction = ""] = s.split(".");
    return BigInt(whole + fraction.padEnd(scale, "0"));
  };
  const difference = units(a) - units(b);
  if (difference < 0n) return null;
  const digits = String(difference).padStart(scale + 1, "0");
  return scale ? decimal(digits.slice(0, -scale) + "." + digits.slice(-scale)) : digits;
}

export function creditBalance(snapshot) {
  const id = snapshot?.limitId ?? snapshot?.limit_id;
  if ((id && id !== "codex") || snapshot?.credits?.unlimited === true) return null;
  return decimal(snapshot?.credits?.balance);
}

function twoDecimals(amount) {
  const [whole, fraction = ""] = amount.split(".");
  // decimal() already stripped trailing zeroes. Don't turn a small debit into zero.
  if (whole === "0" && fraction.startsWith("00")) return "<0.01";
  const digits = fraction.padEnd(3, "0");
  const cents = BigInt(whole + digits.slice(0, 2)) + (digits[2] >= "5" ? 1n : 0n);
  return String(cents / 100n) + "." + String(cents % 100n).padStart(2, "0");
}

export function creditMetric(id, label, value, estimated = false) {
  const exactCredits = decimal(value);
  const [whole, fraction] = (exactCredits === null ? "--" : twoDecimals(exactCredits)).split(".");
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction ? "." + fraction : "");
  return { id, label, value: formatted, display: `${label} ${formatted}`, exactCredits,
    estimated: estimated && exactCredits !== null, defaultVisible: false };
}

// Keep the first and most recent observation of a plateau. Replaying the same
// log line cannot add spend. The original logs are read by the existing token
// tracker; only the day's official RPC readings need a restart checkpoint.
function append(points, at, balance, used) {
  const last = points.at(-1);
  if (last?.at === at && last.balance === balance) return false;
  if (last?.at < at && last.balance === balance && points.at(-2)?.balance === balance) points.pop();
  points.push({ at, balance, used });
  return true;
}

export class CreditLedger {
  constructor() {
    this.local = new Map();
    this.readings = [];
    this.revision = 0;
  }

  reset(dayStart, savedKey, readings, now) {
    this.dayStart = dayStart;
    this.since = Math.max(dayStart, this.since ?? dayStart);
    this.local.clear();
    this.readings = [];
    this.savedKey = savedKey;
    if (savedKey && Array.isArray(readings)) {
      for (const item of readings) {
        const amount = decimal(item?.balance);
        if (amount !== null && Number.isSafeInteger(item.at) && item.at >= dayStart && item.at <= now) {
          append(this.readings, item.at, amount);
        }
      }
    }
    this.revision++;
  }

  bind({ resumeAccountKey: key, resumeAccountSince: since, creditsObservedAt: at, creditsBalance, creditsUnlimited }) {
    if (!key || !Number.isFinite(since)) {
      this.key = null;
      this.revision++;
      return false;
    }
    if (key !== this.savedKey) {
      this.readings = [];
      this.savedKey = key;
    }
    this.key = key;
    this.unlimited = creditsUnlimited === true;
    this.since = Math.max(since, this.dayStart);
    // A new login can resolve to the same account hash. A checkpoint before
    // the confirmed login boundary cannot establish its opening balance.
    if (this.readings.some(p => p.at < this.since)) {
      this.readings = this.readings.filter(p => p.at >= this.since);
    }
    this.revision++;
    const amount = decimal(creditsBalance);
    if (!Number.isFinite(at) || at < this.since || amount === null) return false;
    const previous = this.readings.at(-1);
    const firstPair = this.readings.length === 1;
    return append(this.readings, at, amount)
      && (previous?.balance !== amount || firstPair);
  }

  observe(provider, threadId, at, snapshot, used) {
    if (!provider) return;
    const amount = creditBalance(snapshot);
    if (!used && amount === null) return;
    const id = provider + ":" + threadId;
    let row = this.local.get(id);
    if (!row) this.local.set(id, row = { provider, threadId, points: [], first: Infinity, todayFirst: Infinity, last: -Infinity });
    if (used) {
      row.first = Math.min(row.first, at);
      if (at >= this.dayStart) row.todayFirst = Math.min(row.todayFirst, at);
      if (at >= row.last) {
        row.last = at;
        row.closing = amount;
      }
    }
    if (at >= this.dayStart && amount !== null) append(row.points, at, amount, used);
    this.revision++;
  }

  accountEstimate() {
    const first = this.readings[0], last = this.readings.at(-1);
    if (!this.key || this.unlimited || this.since !== this.dayStart
      || !first || first.at >= last.at || first.balance === last.balance) return null;
    for (let i = 1; i < this.readings.length; i++) {
      const previous = this.readings[i - 1], current = this.readings[i];
      if (current.at <= previous.at || subtract(previous.balance, current.balance) === null) return null;
    }
    return subtract(first.balance, last.balance);
  }

  summary(providers) {
    if (this.cache?.revision === this.revision && this.cache.providers === providers) return this.cache;
    const rows = [...this.local.values()].filter(row => providers.has(row.provider));
    const points = this.key && !this.unlimited ? [
      ...this.readings,
      ...rows.flatMap(row => row.points.filter(p => p.at >= this.since)),
    ].sort((a, b) => a.at - b.at) : [];
    const first = points[0], last = points.at(-1);
    let invalidAt = null, conflictAt = null;
    const drops = [];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (a.balance === b.balance) continue;
      if (a.at === b.at) conflictAt = invalidAt = b.at;
      else if (subtract(a.balance, b.balance) === null) invalidAt = b.at;
      else drops.push(b.at);
    }
    // A later debit without a balance invalidates both estimates.
    const covered = first?.at < last?.at && !rows.some(row => row.last > last.at);
    const missingOpening = covered && rows.some(row => row.last >= this.since && row.todayFirst <= first.at);
    const drop = covered && invalidAt === null ? subtract(first.balance, last.balance) : null;
    const todayCredits = missingOpening ? null : drop;
    // Delayed per-thread snapshots can move backwards in time relative to account polls.
    // Only fall back to an independently monotone series, never for per-chat charges.
    const pollDrop = invalidAt !== null && conflictAt === null ? this.accountEstimate() : null;
    const dailyNet = covered ? (pollDrop ?? (missingOpening && this.since === this.dayStart ? drop : null)) : null;
    const point = conflictAt === last?.at ? null : pollDrop !== null ? this.readings.at(-1) : last;
    return this.cache = {
      dailyNet,
      revision: this.revision, providers, rows, points, invalidAt, drops, todayCredits,
      creditsBalance: point?.balance ?? null,
      balanceObservedAt: point?.at ?? null,
    };
  }

  session(threadId, providers, executions) {
    if (!this.key || !threadId) return null;
    const { rows, points, invalidAt, drops } = this.summary(providers);
    const own = rows.filter(row => row.threadId === threadId && Number.isFinite(row.first));
    if (own.length !== 1) return null;
    const { first, last, closing, points: samples } = own[0];
    // Require a known opening balance before the first billed token and a
    // closing balance on the thread's own latest usage. Never assign a drop
    // between two background account polls to the active window.
    if (first < this.since || first <= invalidAt) return null;
    const start = points.findLast(p => p.at < first);
    if (!start || closing == null || start.at < this.since || start.at === invalidAt || first - start.at > MAX_OPENING_AGE_MS) return null;
    if (rows.some(row => row.threadId !== threadId && row.first <= last && row.last >= start.at)) return null;
    // Other devices, background work and delayed billing can lower the balance
    // between turns. A local usage record must support each attributed drop.
    const usageTimes = new Set(samples.filter(p => p.used).map(p => p.at));
    if (drops.some(at => at > start.at && at <= last && !usageTimes.has(at))) return null;
    for (const [id, turns] of executions) {
      if (id === threadId) continue;
      for (const turn of turns.values()) {
        const begun = turn.startAt ?? turn.contextAt ?? turn.activityAt;
        const finished = turn.ended ? turn.endAt ?? turn.activityAt : Infinity;
        if (begun <= last && finished >= start.at) return null;
      }
    }
    return subtract(start.balance, closing);
  }
}
