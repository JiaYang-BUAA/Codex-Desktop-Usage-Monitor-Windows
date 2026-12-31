// Display only. Keep public announcements separate from account quota and the
// four statistical forecasts. A matching post on two sites is one announcement.
const INTERVAL = 10 * 60_000;
const DAY = 86_400_000;
const HOT = "https://aihot.news/api/v1/codex-resets/";
const DID = "https://didcodexreset.com/openapi/v1/status";
const time = value => typeof value === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) || null : null;
const text = value => typeof value === "string" ? value.trim().slice(0, 25000) : "";

function tiboPost(post, now) {
  const createdAt = time(post?.publishedAt);
  if (post?.author !== "thsottiaux" || !createdAt || createdAt > now + 60_000 ||
      typeof post.id !== "string" || !/^\d{6,24}$/.test(post.id) ||
      post.url !== "https://x.com/thsottiaux/status/" + post.id) return null;
  const originalText = text(post.originalText);
  const body = text(post.text) || originalText;
  return body ? { provider: "AIHOT", sourceUrl: post.url, createdAt, text: body, originalText } : null;
}

function notice(post, kind, schedule, estimate, now) {
  const from = time(schedule?.from), through = time(schedule?.through);
  if (schedule && (!through || (from && from > through))) return null;
  const expiresAt = through || post.createdAt + DAY;
  if (expiresAt <= now || expiresAt > post.createdAt + 8 * DAY) return null;
  const precision = ["date", "deadline", "approximate"].includes(schedule?.precision) ? schedule.precision
    : ["exact", "window", "datetime"].includes(schedule?.precision) ? "datetime" : "unknown";
  const start = time(estimate?.from), end = time(estimate?.through);
  const predicted = ["model", "history"].includes(estimate?.basis) && start && end > start && end > now &&
    end <= expiresAt && (!from || from === through || start >= from);
  return { ...post, kind, precision, from, through, expiresAt,
    estimateFrom: predicted ? start : null, estimateThrough: predicted ? end : null,
    reason: predicted ? text(estimate.reason).slice(0, 320) : "" };
}

function fromHot(data, now) {
  if (data?.schemaVersion !== 1 || !Array.isArray(data.activities) || !Array.isArray(data.events))
    throw Error("Invalid reset digest");
  let latest = null, pending = null;
  const closed = new Set();
  for (const item of data.activities) {
    const post = tiboPost(item, now);
    if (post && (!latest || post.createdAt > latest.createdAt)) latest = post;
  }
  for (const event of data.events) {
    if (!Array.isArray(event?.posts) || !["direct_reset", "reset_credit"].includes(event.type)) continue;
    const active = event.status === "announced" && !event.confirmedAt && !event.presentation?.expired &&
      (!event.presentation?.phase || event.presentation.phase === "announced");
    for (const item of event.posts) {
      const post = tiboPost(item, now);
      if (!post) continue;
      if (!latest || post.createdAt > latest.createdAt) latest = post;
      if (!active) { closed.add(post.sourceUrl); continue; }
      if (pending && pending.createdAt >= post.createdAt) continue;
      const kind = event.presentation?.formUnclear ? "unknown" : event.type === "reset_credit" ? "banked" : "forced";
      const next = notice(post, kind, event.schedule, event.estimate, now);
      if (next) pending = next;
    }
  }
  return { latest, pending, closed, revision: typeof data.revision === "string" ? data.revision : null };
}

function fromDid(data, now) {
  if (data?.ok !== true || !data.data || !Object.hasOwn(data.data, "nextScheduled")) throw Error("Invalid schedule");
  const { nextScheduled: row, latestGlobal, latestBanked } = data.data;
  const closed = [latestGlobal, latestBanked].filter(r => r?.kind === "reset_completed")
    .map(r => r.source?.postId || r.id?.toString().replace(/^manual:/, ""));
  let pending = null;
  if (row?.kind === "reset_scheduled" && row.scheduleState === "pending" && !row.completedAt &&
      row.source?.origin === "x" && row.source.handle === "thsottiaux" && row.id === row.source.postId) {
    const post = tiboPost({ id: row.id, author: row.source.handle, url: row.source.url,
      publishedAt: row.announcedAt, originalText: row.text }, now);
    if (post && ["global", "banked"].includes(row.resetType)) {
      post.provider = "Did Codex Reset";
      const kind = row.resetType === "global" ? "forced" : "banked";
      const window = row.scheduleWindow;
      pending = notice(post, kind, window && { precision: row.schedulePrecision, from: window.startAt, through: window.endAt }, null, now);
    }
  }
  return { pending, closed };
}

export class ResetNotices {
  constructor({ request, onUpdate, now = Date.now }) {
    this.request = request;
    this.onUpdate = onUpdate;
    this.now = now;
    this.hot = {};
    this.did = {};
  }

  async load(key, signal) {
    const state = this[key], now = this.now();
    if (now < state.next) return;
    state.next = now + INTERVAL;
    try {
      let data;
      if (key === "hot") {
        const old = state.data;
        if (old?.revision) {
          const check = await this.request(HOT + "status", signal, 4096);
          if (check?.schemaVersion === 1 && check.product === "codex" && check.revision === old.revision) data = old;
        }
        if (!data) data = fromHot(await this.request(HOT + "recent", signal, 1024 * 1024), this.now());
      } else {
        data = fromDid(await this.request(DID, signal, 64 * 1024), this.now());
      }
      if (signal.aborted) return;
      state.data = data;
      state.at = this.now();
      state.stale = false;
    } catch (error) {
      if (signal.aborted) return;
      state.stale = true;
      if (error?.retryAt > state.next) state.next = error.retryAt;
    }
  }

  refresh() {
    if (this.running || (this.now() < this.hot.next && this.now() < this.did.next)) return this.running;
    const controller = this.controller = new AbortController();
    this.running = Promise.all(["hot", "did"].map(key => this.load(key, controller.signal)))
      .finally(() => {
        this.running = this.controller = null;
        if (!controller.signal.aborted) this.onUpdate();
      });
    return this.running;
  }

  stop() { this.controller?.abort(); }

  summary(forecast) {
    const now = this.now();
    const hot = now - this.hot.at < DAY ? this.hot.data : null;
    const did = now - this.did.at < DAY ? this.did.data : null;
    const a = hot?.pending?.expiresAt > now ? hot.pending : null;
    const b = did?.pending?.expiresAt > now ? did.pending : null;
    const matched = a && b && a.sourceUrl === b.sourceUrl && a.kind === b.kind;
    let item = a;
    if (!item && b && !hot?.closed.has(b.sourceUrl)) item = b;
    if (item && did?.closed.includes(item.sourceUrl.split("/").pop())) item = null;
    const resetNotice = item ? { ...item, corroborated: !!matched && !this.did.stale,
      stale: item === a ? this.hot.stale : this.did.stale } : null;
    let latestActivity = forecast?.latestActivity;
    const post = hot?.latest;
    if (post && (!latestActivity || post.createdAt > latestActivity.createdAt ||
        (!this.hot.stale && post.sourceUrl === latestActivity.sourceUrl))) {
      latestActivity = { ...post, fetchedAt: this.hot.at, stale: this.hot.stale };
    }
    if (item && item === b && (!latestActivity || b.createdAt > latestActivity.createdAt)) {
      const { provider, sourceUrl, createdAt, text, originalText } = b;
      latestActivity = { provider, sourceUrl, createdAt, text, originalText, fetchedAt: this.did.at, stale: this.did.stale };
    }
    return { latestActivity, resetNotice };
  }
}
