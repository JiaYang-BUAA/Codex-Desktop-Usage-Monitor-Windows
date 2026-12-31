(() => {
  const modules = window.__CODEX_USAGE_MONITOR_MODULES__;
  if (!modules?.constants || !modules?.i18n || !modules?.placement) {
    throw new Error("Codex Usage Monitor modules are incomplete.");
  }
  const {
    VERSION, STATE_KEY, USAGE_KEY, HOST_ID, SETTINGS_KEY, PREVIOUS_SETTINGS_KEY,
    PERSISTED_SETTINGS_KEY, SETTINGS_BINDING, CONFIGURATION_KEY, CONFIGURATION_BINDING,
    REFRESH_INTERVAL_MS, LAYOUT_FALLBACK_INTERVAL_MS, COUNTDOWN_INTERVAL_MS,
    PLACEMENT_DEBOUNCE_MS, MAX_SELECTED_METRICS,
    MAX_MINIMAL_SELECTED_METRICS,
  } = modules.constants;
  const { createTranslator } = modules.i18n;
  const { findPlacement, findSidePlacement, configurePosition, clearPlacement } = modules.placement;
  const SESSION_METRIC_FALLBACKS = [
    { id: "currentTaskTokens", label: "当前会话累计 Token", display: "会话 --", value: "--", defaultVisible: true },
    { id: "mainThreadTokens", value: "--" },
    { id: "subagentCount", value: "--" },
    { id: "subagentTokens", value: "--" },
    { id: "sessionCredits", value: "--" },
    { id: "lastTurnTokens", label: "上次回答消耗 Token", display: "上次回答 --", value: "--", defaultVisible: false },
    { id: "cacheHitRate", label: "总缓存命中率", display: "总缓存 --", value: "--", defaultVisible: false },
    { id: "lastTurnCacheHitRate", label: "上次回答缓存命中率", display: "上次缓存 --", value: "--", defaultVisible: false },
    { id: "lastOutputSpeed", label: "正文输出速度", display: "正文 --", value: "--", defaultVisible: false },
    { id: "firstTokenLatency", label: "首字延迟", display: "首字 --", value: "--", defaultVisible: false },
    { id: "turnOutputSpeed", label: "输出速度", display: "输出 --", value: "--", defaultVisible: false },
    { id: "contextCompactions", label: "自动压缩上下文次数", display: "压缩 --", value: "--", defaultVisible: false },
    { id: "executionTime", label: "执行总耗时", display: "耗时 --", value: "--", durationMs: null, defaultVisible: false },
    { id: "autoResume", label: "额度恢复续跑", display: "续跑 --", value: "--", defaultVisible: false },
  ];
  const SESSION_METRIC_IDS = new Set(["currentStatus", ...SESSION_METRIC_FALLBACKS.map(({ id }) => id)]);
  const DEFAULT_METRIC_SELECTIONS = Object.freeze({
    session: Object.freeze(["currentTaskTokens"]),
    official: Object.freeze(["secondaryRemaining"]),
  });
  const AUTO_RESUME_DEFAULT_MESSAGE = "继续";
  const MAX_AUTO_RESUME_MESSAGE_LENGTH = 500;
  const THREAD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const CUSTOM_PROVIDER_DEFAULTS = Object.freeze({
    id: "custom", label: "API Key", baseUrl: "",
    usagePath: "", statusPath: "", authHeader: "Authorization", authScheme: "Bearer",
    usageRoot: "data", statusRoot: "data", used: "total_used", limit: "total_granted",
    unlimited: "unlimited", expiresAt: "expires_at", quotaPerUnit: "quota_per_unit",
    currency: "currency", defaultQuotaPerUnit: "1", defaultCurrency: "USD",
  });

  const previousUsage = window[STATE_KEY]?.usage || window[USAGE_KEY] || null;
  try { window[STATE_KEY]?.cleanup?.(); } catch {}

  const normalizeConfigurationSummary = (value) => {
    const source = value && typeof value === "object" ? value : {};
    const account = source.account && typeof source.account === "object" ? source.account : {};
    const provider = source.provider && typeof source.provider === "object" ? source.provider : {};
    const response = provider.response && typeof provider.response === "object" ? provider.response : {};
    return {
      account: {
        configured: Boolean(account.configured),
        baseUrl: typeof account.baseUrl === "string" ? account.baseUrl.slice(0, 2048) : "https://www.cctq.ai",
        userId: typeof account.userId === "string" ? account.userId.slice(0, 20) : "",
        baselineConfigured: Boolean(account.baselineConfigured),
        initialTokens: typeof account.initialTokens === "string" && /^\d{1,19}$/.test(account.initialTokens)
          ? account.initialTokens
          : finiteNumber(account.initialTokens) ? String(Math.max(0, Math.trunc(Number(account.initialTokens)))) : "0",
      },
      provider: {
        configured: Boolean(provider.configured),
        id: typeof provider.id === "string" ? provider.id.slice(0, 32) : CUSTOM_PROVIDER_DEFAULTS.id,
        label: typeof provider.label === "string" ? provider.label.slice(0, 24) : CUSTOM_PROVIDER_DEFAULTS.label,
        baseUrl: typeof provider.baseUrl === "string" ? provider.baseUrl.slice(0, 2048) : CUSTOM_PROVIDER_DEFAULTS.baseUrl,
        usagePath: typeof provider.requests?.usagePath === "string" ? provider.requests.usagePath.slice(0, 2048) : CUSTOM_PROVIDER_DEFAULTS.usagePath,
        statusPath: typeof provider.requests?.statusPath === "string" ? provider.requests.statusPath.slice(0, 2048) : "",
        authHeader: typeof provider.auth?.header === "string" ? provider.auth.header.slice(0, 128) : "Authorization",
        authScheme: typeof provider.auth?.scheme === "string" ? provider.auth.scheme.slice(0, 32) : "Bearer",
        usageRoot: typeof response.usageRoot === "string" ? response.usageRoot.slice(0, 256) : "data",
        statusRoot: typeof response.statusRoot === "string" ? response.statusRoot.slice(0, 256) : "data",
        used: typeof response.used === "string" ? response.used.slice(0, 256) : "total_used",
        limit: typeof response.limit === "string" ? response.limit.slice(0, 256) : "total_granted",
        unlimited: typeof response.unlimited === "string" ? response.unlimited.slice(0, 256) : CUSTOM_PROVIDER_DEFAULTS.unlimited,
        expiresAt: typeof response.expiresAt === "string" ? response.expiresAt.slice(0, 256) : "expires_at",
        quotaPerUnit: typeof response.quotaPerUnit === "string" ? response.quotaPerUnit.slice(0, 256) : "quota_per_unit",
        currency: typeof response.currency === "string" ? response.currency.slice(0, 256) : CUSTOM_PROVIDER_DEFAULTS.currency,
        defaultQuotaPerUnit: finiteNumber(response.defaultQuotaPerUnit) ? String(response.defaultQuotaPerUnit) : CUSTOM_PROVIDER_DEFAULTS.defaultQuotaPerUnit,
        defaultCurrency: typeof response.defaultCurrency === "string" ? response.defaultCurrency.slice(0, 12) : CUSTOM_PROVIDER_DEFAULTS.defaultCurrency,
      },
    };
  };

  const setText = (node, value) => {
    const text = String(value ?? "");
    if (!node || node.textContent === text) return;
    if (node.childNodes.length === 1 && node.firstChild.nodeType === Node.TEXT_NODE) node.firstChild.data = text;
    else node.textContent = text;
  };
  // Chromium restarts a native tooltip when its title changes. Hold just the
  // hovered metric's titles, never the displayed numbers or accessible labels.
  const heldTitles = new WeakMap();
  const hoverItem = ".usage-summary-item, .usage-detail-row";
  const setMetricTitle = (node, text) => {
    const pending = heldTitles.get(node.closest(hoverItem));
    if (pending) pending.set(node, text);
    else if (node.title !== text) node.title = text;
  };
  function trackMetricHover(event) {
    if (event.pointerType === "touch") return;
    const item = event.target.closest?.(hoverItem);
    if (!item || (event.relatedTarget instanceof Node && item.contains(event.relatedTarget))) return;
    if (event.type === "pointerover") {
      if (!heldTitles.has(item)) heldTitles.set(item, new Map());
      return;
    }
    const pending = heldTitles.get(item);
    if (!pending) return;
    heldTitles.delete(item);
    for (const [node, title] of pending) if (node.title !== title) node.title = title;
  }
  const finiteNumber = (value) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
  const normalizeAutoResumeMessage = (value) => {
    if (typeof value !== "string") return AUTO_RESUME_DEFAULT_MESSAGE;
    const message = value.trim();
    return message && message.length <= MAX_AUTO_RESUME_MESSAGE_LENGTH && !/[\u0000-\u001f\u007f]/.test(message)
      ? message
      : AUTO_RESUME_DEFAULT_MESSAGE;
  };
  const validStatus = (value) => ["loading", "ready", "stale", "unavailable", "error", "rate-limited"].includes(value) ? value : "unavailable";
  const tokenCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const cachePercent = value => Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
  const speedRate = value => Number.isFinite(value) && value > 0 ? value : null;
  const normalizeMetric = (item) => {
    if (!item || typeof item !== "object" || typeof item.id !== "string") return null;
    const id = item.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
    if (!id) return null;
    return {
      id,
      label: typeof item.label === "string" ? item.label.slice(0, 32) : id,
      display: typeof item.display === "string" ? item.display.slice(0, 48) : "--",
      detail: typeof item.detail === "string" ? item.detail.slice(0, 96) : null,
      value: typeof item.value === "string" ? item.value.slice(0, 48) : null,
      statusCode: ["running", "completed", "quota-paused", "paused"].includes(item.statusCode) ? item.statusCode : null,
      durationMs: finiteNumber(item.durationMs) && Number(item.durationMs) >= 0 ? Number(item.durationMs) : null,
      estimated: item.estimated === true,
      incomplete: item.incomplete === true,
      exactTokens: tokenCount(item.exactTokens),
      balanceObservedAt: Number.isSafeInteger(item.balanceObservedAt) && item.balanceObservedAt > 0
        && item.balanceObservedAt <= 8640000000000000 ? item.balanceObservedAt : null,
      exactCredits: typeof item.exactCredits === "string" && /^\d{1,36}(?:\.\d{1,24})?$/.test(item.exactCredits)
        ? item.exactCredits : null,
      mainTokens: tokenCount(item.mainTokens),
      subagentTokens: tokenCount(item.subagentTokens),
      previousSpeed: item.previousSpeed,
      retained: item.retained === true,
      previousCombinedSpeed: item.previousCombinedSpeed,
      previousSubagentSpeed: item.previousSubagentSpeed,
      speedBreakdown: id === "turnOutputSpeed" && item.speedBreakdown ? {
        combinedRate: speedRate(item.speedBreakdown.combinedRate),
        subagentRate: speedRate(item.speedBreakdown.subagentRate),
        combinedActive: item.speedBreakdown.combinedActive === true,
        agentCount: tokenCount(item.speedBreakdown.agentCount),
        peakConcurrency: tokenCount(item.speedBreakdown.peakConcurrency),
        incomplete: item.speedBreakdown.incomplete === true,
      } : null,
      cacheBreakdown: (id === "cacheHitRate" || id === "lastTurnCacheHitRate") && item.cacheBreakdown ? {
        hasSubagents: item.cacheBreakdown.hasSubagents === true,
        subagentRate: cachePercent(item.cacheBreakdown.subagentRate),
        combinedRate: cachePercent(item.cacheBreakdown.combinedRate),
        incomplete: item.cacheBreakdown.incomplete === true,
      } : null,
      agents: ["currentTaskTokens", "lastTurnTokens", "subagentTokens"].includes(id) && Array.isArray(item.agents) ? item.agents.map(agent => ({
        name: typeof agent?.name === "string" ? agent.name.slice(0, 48) : "",
        tokens: tokenCount(agent?.tokens),
      })) : null,
      running: item.running === true,
      waitingForTool: item.waitingForTool === true,
      subagentActive: item.subagentActive === true,
      waiting: item.waiting === true,
      upperBound: item.upperBound === true || String(item.value).startsWith("≤"),
      sampledAt: typeof item.sampledAt === "string" && Number.isFinite(Date.parse(item.sampledAt)) ? item.sampledAt : null,
      resetsAt: finiteNumber(item.resetsAt) && Number(item.resetsAt) > 0 ? Number(item.resetsAt) : null,
      defaultVisible: Boolean(item.defaultVisible),
    };
  };
  const tiboSource = url => typeof url === "string" && /^https:\/\/(?:www\.)?x\.com\/thsottiaux\/status\/\d{6,24}$/i.test(url);
  const noticeProvider = value => ["AIHOT", "Did Codex Reset"].includes(value) ? value : null;
  const noticeText = value => typeof value === "string" ? value.trim().slice(0, 2000) : "";
  const normalizeResetNotice = value => {
    if (!noticeProvider(value?.provider) || !tiboSource(value.sourceUrl)) return null;
    const stamp = n => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000 ? n : null;
    const now = Date.now();
    const expiresAt = stamp(value.expiresAt);
    const from = stamp(value.from), through = stamp(value.through);
    if (!expiresAt || expiresAt <= now || (from && through && from > through)) return null;
    const estimateFrom = stamp(value.estimateFrom), estimateThrough = stamp(value.estimateThrough);
    const model = value.provider === "AIHOT" && estimateFrom && estimateThrough > now && estimateThrough > estimateFrom;
    return { provider: value.provider, sourceUrl: value.sourceUrl, expiresAt, from, through,
      precision: ["date", "datetime", "deadline", "approximate"].includes(value.precision) ? value.precision : "unknown",
      kind: ["banked", "forced"].includes(value.kind) ? value.kind : "unknown",
      estimateFrom: model ? estimateFrom : null, estimateThrough: model ? estimateThrough : null,
      reason: model ? noticeText(value.reason) : "", originalText: noticeText(value.originalText) || noticeText(value.text),
      corroborated: value.corroborated === true, stale: value.stale === true };
  };
  const normalizeLatestActivity = (value) => {
    const source = value && typeof value === "object" && !Array.isArray(value) ? value : null;
    if (!source) return null;
    const text = typeof source.text === "string" ? source.text.trim() : "";
    const createdAt = finiteNumber(source.createdAt) ? Number(source.createdAt) : null;
    return text && createdAt && Number.isFinite(new Date(createdAt).getTime()) && tiboSource(source.sourceUrl)
      ? { text, createdAt, sourceUrl: source.sourceUrl, stale: source.stale === true,
        provider: noticeProvider(source.provider), originalText: noticeText(source.originalText) } : null;
  };
  // The backend reuses the last edition on ordinary usage ticks. Only cache
  // immutable, validated rows, so later updates cannot change a checked URL.
  const newsEditions = new WeakMap();
  const topicEditions = new WeakMap();
  const normalizeTopics = feed => {
    if (!Array.isArray(feed?.items)) return null;
    const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
    const stamp = n => count(n) && n < 8640000000000000 ? n : null;
    let { items } = feed;
    if (!topicEditions.has(items)) {
      const ranks = new Set();
      items = items.filter(row => {
        if (!count(row?.rank) || row.rank > 10 || ranks.has(row.rank) || typeof row.title !== "string" || !row.title.trim()) return false;
        ranks.add(row.rank);
        return true;
      }).map(row => Object.freeze({
        rank: row.rank, title: row.title.trim(), url: modules.constants.newsLink(row.url),
        change: row.change === "new" || (Number.isInteger(row.change) && Math.abs(row.change) < 10) ? row.change : null,
        sourceCount: count(row.sourceCount), signalCount: count(row.signalCount), participantCount: count(row.participantCount),
        source: (Array.isArray(row.sourceNames) && row.sourceNames.filter(name => typeof name === "string").join("、")) ||
          (typeof row.source === "string" ? row.source : ""),
        latestAt: stamp(row.latestAt),
      })).sort((a, b) => a.rank - b.rank);
      topicEditions.set(Object.freeze(items), JSON.stringify(items));
    }
    return { items, checkedAt: stamp(feed.checkedAt), provider: "AIHOT", stale: feed.stale === true, refreshing: feed.refreshing === true };
  };
  const normalizeDailyNews = daily => {
    if (!daily || !Array.isArray(daily.items)) return null;
    const date = typeof daily.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(daily.date) ? daily.date : "";
    let items = date ? daily.items : [];
    if (!newsEditions.has(items)) {
      const text = value => typeof value === "string" ? value.trim() : "";
      items = items.filter(item => text(item?.title)).map(item => Object.freeze({
        title: item.title.trim(),
        source: text(item.source),
        summary: text(item.summary),
        reason: text(item.reason),
        category: text(item.category),
        importance: Number.isFinite(item.importance) ? item.importance : null,
        url: modules.constants.newsLink(item.url),
      })).sort((a, b) => (b.importance ?? -Infinity) - (a.importance ?? -Infinity));
      newsEditions.set(Object.freeze(items), JSON.stringify(items));
    }
    return { date, items, stale: daily.stale === true, refreshing: daily.refreshing === true,
      provider: ["60s", "AIHOT"].includes(daily.provider) ? daily.provider : "AI225" };
  };
  const normalizeSource = (item, fallbackId) => {
    const source = item && typeof item === "object" ? item : {};
    const id = typeof source.id === "string" ? source.id : fallbackId;
    return {
      id,
      label: typeof source.label === "string" ? source.label.slice(0, 24) : id,
      accountType: ["api-key", "api-account", "session", "forecast"].includes(source.accountType) ? source.accountType : "subscription",
      status: validStatus(source.status),
      error: typeof source.error === "string" ? source.error.slice(0, 160) : null,
      fetchedAt: finiteNumber(source.fetchedAt) ? Number(source.fetchedAt) : null,
      nextRefreshAt: finiteNumber(source.nextRefreshAt)
        ? Number(source.nextRefreshAt)
        : finiteNumber(source.fetchedAt) ? Number(source.fetchedAt) + REFRESH_INTERVAL_MS : null,
      latestActivity: normalizeLatestActivity(source.latestActivity),
      refreshing: source.refreshing === true,
      dailyNews: id === "reset-forecast" ? normalizeDailyNews(source.dailyNews) : null,
      hotTopics: id === "reset-forecast" ? normalizeTopics(source.hotTopics) : null,
      resetMethod: ["banked", "forced"].includes(source.resetMethod) ? source.resetMethod : "unknown",
      resetNotice: id === "reset-forecast" ? normalizeResetNotice(source.resetNotice) : null,
      metrics: (Array.isArray(source.metrics) ? source.metrics : []).map(normalizeMetric).filter(Boolean).slice(0, 16),
    };
  };
  const legacyOfficialSource = (source) => {
    const windows = Array.isArray(source.windows) ? source.windows.slice(0, 3) : [];
    const metrics = [];
    for (const [index, item] of windows.entries()) {
      const label = typeof item?.label === "string" ? item.label.slice(0, 8) : "主";
      const remaining = finiteNumber(item?.remainingPercent) ? Math.max(0, Math.min(100, Number(item.remainingPercent))) : null;
      const reset = formatReset(item?.resetsAt);
      metrics.push({ id: index ? "secondaryRemaining" : "primaryRemaining", label: `${label} 剩余`, display: `${label} ${formatPercent(remaining)}`, detail: `${label} 剩余 ${formatPercent(remaining)}`, value: formatPercent(remaining), resetsAt: item?.resetsAt, defaultVisible: index === 0 });
      metrics.push({ id: index ? "secondaryReset" : "primaryReset", label: `${label} 重置`, display: `${label} ${reset}`, detail: `${label}：${reset}`, value: reset, defaultVisible: false });
    }
    if (finiteNumber(source.todayTokens)) metrics.push({ id: "todayTokens", label: "今日 token", display: `今日 ${formatTokens(Number(source.todayTokens))}`, detail: `今日 token：${formatTokens(Number(source.todayTokens))}`, value: String(Math.max(0, Math.round(Number(source.todayTokens)))), defaultVisible: true });
    if (finiteNumber(source.lifetimeTokens)) metrics.push({ id: "lifetimeTokens", label: "累计 token", display: `累计 ${formatTokens(Number(source.lifetimeTokens))}`, detail: `累计 token：${formatTokens(Number(source.lifetimeTokens))}`, value: String(Math.max(0, Math.round(Number(source.lifetimeTokens)))), defaultVisible: false });
    return normalizeSource({ id: "official", label: "官方订阅", accountType: "subscription", status: source.status, error: source.error, fetchedAt: source.fetchedAt, metrics }, "official");
  };
  const agentSummary = a => a && [a.count, a.days, a.peak].every(n => tokenCount(n) !== null)
    ? { count:a.count, days:a.days, peak:a.peak } : null;
  const normalizeUsage = (value) => {
    const source = value && typeof value === "object" ? value : {};
    const agents = agentSummary(source.weeklyAgents);
    if (agents && source.weeklyAgents.previous) agents.previous = agentSummary(source.weeklyAgents.previous);
    const sources = {};
    if (source.sources && typeof source.sources === "object") {
      for (const [id, item] of Object.entries(source.sources)) {
        if (!/^[a-zA-Z0-9_-]{1,32}$/.test(id) || id === "quota-token" || item?.accountType === "quota-token") continue;
        sources[id] = normalizeSource(item, id);
      }
    }
    if (!sources.official) sources.official = legacyOfficialSource(source);
    if (sources.official && (finiteNumber(source.todayTokens) || finiteNumber(source.lifetimeTokens))) {
      sources.official.metrics = sources.official.metrics.map((metric) => {
        if (metric.id === "todayTokens" && finiteNumber(source.todayTokens)) return { ...metric, value: String(Math.max(0, Math.round(Number(source.todayTokens)))) };
        if (metric.id === "lifetimeTokens" && finiteNumber(source.lifetimeTokens)) return { ...metric, value: String(Math.max(0, Math.round(Number(source.lifetimeTokens)))) };
        return metric;
      });
    }
    return {
      schemaVersion: finiteNumber(source.schemaVersion) ? Number(source.schemaVersion) : 1,
      usageHistory: source.usageHistory && typeof source.usageHistory === "object" ? source.usageHistory : null,
      weeklyAgents: agents,
      currentThreadId: THREAD_ID_PATTERN.test(String(source.currentThreadId || ""))
        ? String(source.currentThreadId).toLowerCase()
        : null,
      nextRefreshAt: finiteNumber(source.nextRefreshAt) ? Number(source.nextRefreshAt) : null,
      autoResume: source.autoResume && typeof source.autoResume === "object"
        ? {
            enabled: source.autoResume.enabled === true,
            status: ["idle", "waiting", "sending", "queued", "sent"].includes(source.autoResume.status) ? source.autoResume.status : "idle",
            reason: ["desktop-request-client-unavailable", "desktop-send-timeout", "desktop-send-failed", "codex-desktop-unavailable", "desktop-send-unconfirmed", "desktop-queue-pending", "account-unconfirmed"].includes(source.autoResume.reason) ? source.autoResume.reason : null,
            resetAt: finiteNumber(source.autoResume.resetAt) ? Number(source.autoResume.resetAt) : null,
          }
        : { enabled: false, status: "idle", resetAt: null },
      sources,
    };
  };
  const preserveMetricsWhileLoading = (previous, incoming) => {
    if (!previous?.sources || !incoming?.sources) return incoming;
    const sources = { ...incoming.sources };
    for (const [id, source] of Object.entries(sources)) {
      const previousSource = previous.sources[id];
      if (id === "session" && previous.currentThreadId !== incoming.currentThreadId) continue;
      if (id === "official" && source.fetchedAt === null) continue;
      if (source.status !== "loading" || !previousSource?.metrics?.length) continue;
      sources[id] = {
        ...source,
        fetchedAt: previousSource.fetchedAt,
        nextRefreshAt: previousSource.nextRefreshAt,
        metrics: previousSource.metrics,
      };
    }
    return { ...incoming, sources };
  };
  const formatPercent = (value) => value === null ? "--" : `${Math.round(value)}%`;
  const formatTokens = (value) => {
    if (value === null) return "--";
    if (value >= 100000000) return `${(value / 100000000).toFixed(2)}亿`;
    if (value >= 10000) return `${Math.round(value / 10000)}万`;
    return String(Math.round(value));
  };
  const formatChineseTokenUnit = (value) => {
    if (!finiteNumber(value)) return "--";
    const number = Math.max(0, Number(value));
    if (number >= 100000000) return `${(number / 100000000).toFixed(2)}亿`;
    if (number >= 10000) return `${Math.round(number / 10000)}万`;
    return String(Math.round(number));
  };
  const parseTokenUnit = (value) => {
    const match = String(value ?? "").trim().replace(/,/g, "").match(/^(\d+(?:\.\d+)?)(万|亿|[KMB])?$/i);
    if (!match) return null;
    const multiplier = match[2] === "万" ? 10000
      : match[2] === "亿" ? 100000000
        : match[2]?.toUpperCase() === "K" ? 1000
          : match[2]?.toUpperCase() === "M" ? 1000000
            : match[2]?.toUpperCase() === "B" ? 1000000000 : 1;
    const number = Number(match[1]) * multiplier;
    return Number.isFinite(number) ? Math.max(0, number) : null;
  };
  const formatEnglishTokenUnit = (value) => {
    const number = parseTokenUnit(value);
    if (number === null) return String(value ?? "--");
    const compact = (divisor, suffix) => `${Number((number / divisor).toFixed(2))}${suffix}`;
    if (number >= 1000000000) return compact(1000000000, "B");
    if (number >= 1000000) return compact(1000000, "M");
    if (number >= 1000) return compact(1000, "K");
    return String(Math.round(number));
  };
  const formatLocalizedTokenUnit = (value, language) => {
    const raw = String(value ?? "--").replace(/^[≈=]\s*/, "");
    const number = parseTokenUnit(raw);
    if (number === null) return raw;
    return language === "en" ? formatEnglishTokenUnit(raw) : formatChineseTokenUnit(number);
  };
  const formatReset = (timestamp) => {
    if (!timestamp) return "重置时间未知";
    const date = new Date(Number(timestamp) * 1000);
    if (!Number.isFinite(date.getTime())) return "重置时间未知";
    const pad = (value) => String(value).padStart(2, "0");
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };
  const resetCountdown = (timestamp, now) => {
    const ms = timestamp * 1000 - now;
    if (!Number.isFinite(ms) || ms <= 0) return "--";
    const minutes = Math.floor(ms / 60000);
    if (!minutes) return "<1m";
    const hours = Math.floor(minutes / 60);
    return hours >= 24 ? `${Math.floor(hours / 24)}d${hours % 24}h`
      : `${hours}h${String(minutes % 60).padStart(2, "0")}m`;
  };
  const formatActivityTime = (timestamp, language) => {
    const date = new Date(Number(timestamp));
    if (!Number.isFinite(date.getTime())) return "--";
    const pad = (value) => String(value).padStart(2, "0");
    const value = `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return language === "en" ? value : value;
  };
  const normalizeAutoResumeThreads = (value) => {
    const normalized = {};
    if (!value || typeof value !== "object" || Array.isArray(value)) return normalized;
    for (const [threadId, config] of Object.entries(value).slice(0, 128)) {
      const id = String(threadId).toLowerCase();
      if (!THREAD_ID_PATTERN.test(id) || !config || typeof config !== "object" || Array.isArray(config)) continue;
      normalized[id] = {
        enabled: config.enabled === true,
        message: normalizeAutoResumeMessage(config.message),
      };
    }
    return normalized;
  };
  const autoResumeForThread = (settings, threadId) => {
    const config = threadId ? settings.autoResumeThreads?.[threadId] : null;
    return {
      enabled: config?.enabled === true,
      message: normalizeAutoResumeMessage(settings.autoResumeSharedMessage ? settings.autoResumeMessage : config?.message ?? settings.autoResumeMessage),
    };
  };
  const migrateMetricId = (source, id) => {
    if (id === "dayTokens") return "todayTokens";
    if (source === "session" && id === "taskTotalTokens") return "currentTaskTokens";
    if ((source === "session" || source === "official") && id === "currentStatus") return "executionTime";
    return id;
  };
  const loadSettings = () => {
    try {
      const persisted = window[PERSISTED_SETTINGS_KEY];
      const value = persisted && typeof persisted === "object"
        ? persisted
        : JSON.parse(localStorage.getItem(SETTINGS_KEY) || localStorage.getItem(PREVIOUS_SETTINGS_KEY) || "null");
      const metrics = value?.metrics && typeof value.metrics === "object" ? value.metrics : {};
      const hasSettings = Boolean(value && typeof value === "object" && !Array.isArray(value));
      return {
        metrics: Object.fromEntries(Object.entries(metrics).filter(([id]) => id !== "quota-token").map(([id, ids]) => [
          id, Array.isArray(ids) ? [...new Set(ids.filter(item => typeof item === "string").map(item => migrateMetricId(id, item)))].slice(0, MAX_MINIMAL_SELECTED_METRICS) : [],
        ])),
        metricOrder: Array.isArray(value?.metricOrder)
          ? [...new Set(value.metricOrder.filter(item => typeof item === "string" && item.includes(":") && !item.startsWith("quota-token:"))
            .map(key => key.replace(/^([^:]+):([^:]+)$/, (_, source, id) => source + ":" + migrateMetricId(source, id))))].slice(0, 64)
          : [],
        apiKeyMetricsVersion: Number(value?.apiKeyMetricsVersion) || 0,
        officialMetricsVersion: Number(value?.officialMetricsVersion) || 0,
        unifiedMetricsVersion: Number(value?.unifiedMetricsVersion) || 0,
        // Apply new-install defaults only when neither the settings file
        // nor a renderer's previous settings are available for migration.
        minimalMode: !hasSettings || Boolean(value.minimalMode),
        countdownVisualization: Boolean(value?.countdownVisualization),
        refreshEvery30Seconds: !hasSettings || Boolean(value.refreshEvery30Seconds),
        englishUi: Boolean(value?.englishUi),
        updateNotifications: !hasSettings || Boolean(value.updateNotifications),
        autoResume: Boolean(value?.autoResume),
        autoResumeThreads: normalizeAutoResumeThreads(value?.autoResumeThreads),
        showApiColumns: hasSettings
          ? (Object.prototype.hasOwnProperty.call(value, "showApiColumns") ? Boolean(value.showApiColumns) : true)
          : false,
        showHourlyActivity: value?.showHourlyActivity !== false,
        showUsageDashboard: value?.showUsageDashboard !== false,
        autoResumeMessage: normalizeAutoResumeMessage(value?.autoResumeMessage),
        autoResumeSharedMessage: value?.autoResumeSharedMessage === true,
      };
    } catch {
      return {
        metrics: {}, metricOrder: [], apiKeyMetricsVersion: 0, officialMetricsVersion: 0, unifiedMetricsVersion: 0,
        minimalMode: false, countdownVisualization: false, refreshEvery30Seconds: false, englishUi: false, updateNotifications: false, autoResume: false,
        showApiColumns: false,
        showHourlyActivity: true,
        showUsageDashboard: true,
        autoResumeThreads: {},
        autoResumeMessage: AUTO_RESUME_DEFAULT_MESSAGE,
        autoResumeSharedMessage: false,
      };
    }
  };
  let applyingSettings = false;
  const settingsWriter = window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let settingsSequence = 0;
  const showSettingsNotice = (key, threadId) => {
    const host = sideChats.get(threadId)?.host || document.querySelector('[data-codex-usage-ui="monitor"][data-open="true"]')
      || document.getElementById(HOST_ID);
    const node = host?.shadowRoot?.querySelector(".usage-settings-notice");
    if (!node) return;
    node.hidden = !key;
    node.textContent = key ? createTranslator(loadSettings().englishUi ? "en" : "zh")(key) : "";
    if (key && host.dataset.open !== "true") {
      host.dataset.open = "true";
      host.shadowRoot.querySelector(".usage-summary").setAttribute("aria-expanded", "true");
      host.shadowRoot.querySelector(".usage-popover").hidden = false;
    }
  };
  const syncDashboard = (enabled) => {
    const dashboard = window.__CODEX_USAGE_DASHBOARD__;
    if (!enabled) dashboard?.dispose?.();
    else if (!dashboard) modules.dashboard?.mount();
  };
  const saveSettings = (value, edit = null) => {
    if (edit?.threadId && Object.keys(value.autoResumeThreads).length > 128) {
      const removable = Object.keys(value.autoResumeThreads).find(id => id !== edit.threadId &&
        !value.autoResumeThreads[id].enabled && value.autoResumeThreads[id].message === AUTO_RESUME_DEFAULT_MESSAGE &&
        value.autoResumeMessage === AUTO_RESUME_DEFAULT_MESSAGE);
      if (!removable) {
        showSettingsNotice("autoResumeCapacity", edit.threadId);
        return false;
      }
      delete value.autoResumeThreads[removable];
    }
    if (edit && edit.key !== "layout") showSettingsNotice(null, edit.threadId);
    try {
      window[PERSISTED_SETTINGS_KEY] = value;
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(value));
      localStorage.removeItem(PREVIOUS_SETTINGS_KEY);
    } catch {}
    if (applyingSettings || edit?.key === "showUsageDashboard") syncDashboard(value.showUsageDashboard);
    if (!applyingSettings && edit && typeof window[SETTINGS_BINDING] === "function") {
      window[SETTINGS_BINDING](JSON.stringify({ ...value, edit: { ...edit, writer: settingsWriter, seq: ++settingsSequence } }));
    }
    return true;
  };
  const selectedMetrics = (source, settings) => {
    const available = new Map(source.metrics.map((item) => [item.id, item]));
    const hasSavedSelection = Object.prototype.hasOwnProperty.call(settings.metrics, source.id);
    let ids = hasSavedSelection && Array.isArray(settings.metrics[source.id])
      ? settings.metrics[source.id].filter((id) => available.has(id))
      : (DEFAULT_METRIC_SELECTIONS[source.id] || []).filter((id) => available.has(id));
    return ids.map((id) => available.get(id)).filter(Boolean);
  };
  const metricSelectionKey = (sourceId, metricId) => `${sourceId}:${metricId}`;
  const selectionPreferenceKeys = (sources, settings) => {
    const keys = [];
    const representedSources = new Set();
    for (const source of sources) {
      representedSources.add(source.id);
      const hasSavedSelection = Object.prototype.hasOwnProperty.call(settings.metrics, source.id);
      const ids = hasSavedSelection && Array.isArray(settings.metrics[source.id])
        ? settings.metrics[source.id]
        : (DEFAULT_METRIC_SELECTIONS[source.id] || []);
      keys.push(...ids.map((id) => metricSelectionKey(source.id, id)));
    }
    for (const [sourceId, ids] of Object.entries(settings.metrics)) {
      if (representedSources.has(sourceId) || !Array.isArray(ids)) continue;
      keys.push(...ids.map((id) => metricSelectionKey(sourceId, id)));
    }
    return [...new Set(keys)];
  };
  const orderedSelectedMetrics = (sources, settings) => {
    const candidates = sources.flatMap((source) => selectedMetrics(source, settings)
      .map((metric) => ({ source, metric, key: metricSelectionKey(source.id, metric.id) })));
    const byKey = new Map(candidates.map((item) => [item.key, item]));
    const ordered = [];
    for (const key of settings.metricOrder || []) {
      const candidate = byKey.get(key);
      if (!candidate) continue;
      ordered.push(candidate);
      byKey.delete(key);
    }
    ordered.push(...byKey.values());
    return ordered;
  };
  const metricValue = (metric, prefix) => metric?.value || metric?.display?.replace(prefix, "").trim() || "--";
  const apiKeyMetrics = (source) => {
    const metricById = new Map(source.metrics.map((item) => [item.id, item]));
    const usedValue = metricValue(metricById.get("usedAmount"), /^已用(?:额度)?\s*/);
    const limitValue = metricValue(metricById.get("quotaLimit") || metricById.get("grantedAmount"), /^(?:限额|总额)\s*/);
    const expiryValue = metricValue(metricById.get("expiresAt"), /^到期\s*/);
    const requestValue = source.status === "ready" ? "正常"
      : source.status === "loading" ? "请求中"
      : source.status === "stale" ? "数据过期"
      : source.status === "rate-limited" ? "请求受限"
      : source.status === "error" ? "请求失败"
      : source.error?.includes("未配置") ? "未配置" : "不可用";
    return [
      { id: "usedAmount", label: "已用额度", display: `已用 ${usedValue}`, value: usedValue, defaultVisible: metricById.get("usedAmount")?.defaultVisible ?? source.status === "ready" },
      { id: "quotaLimit", label: "限额", display: `限额 ${limitValue}`, value: limitValue, defaultVisible: metricById.get("quotaLimit")?.defaultVisible ?? source.status === "ready" },
      { id: "expiresAt", label: "到期时间", display: `到期 ${expiryValue}`, value: expiryValue, defaultVisible: false },
      { id: "requestStatus", label: "请求状态", display: `状态 ${requestValue}`, value: requestValue, defaultVisible: false },
    ];
  };
  const apiAccountMetrics = (source) => {
    const metricById = new Map(source.metrics.map((item) => [item.id, item]));
    const rows = [
      ["balance", "账户余额", "余额", true],
      ["usedQuota", "累计已用额度", "已用", false],
      ["todayTokens", "今日 Token", "今日", false],
      ["totalTokens", "累计 Token", "累计", false],
      ["lastQuota", "上次消耗额度", "消耗", false],
      ["lastModel", "上次响应模型", "模型", false],
      ["lastRequestAt", "上次请求时间", "请求", false],
      ["lastLatency", "上次响应耗时", "耗时", false],
    ].map(([id, label, compactLabel, defaultVisible]) => {
      const metric = metricById.get(id);
      const value = metric?.value || "--";
      return { id, label, value, display: metric?.display || `${compactLabel} ${value}`, defaultVisible: metric?.defaultVisible ?? (defaultVisible && source.status === "ready") };
    });
    return rows;
  };
  const officialMetrics = (source) => {
    const metricById = new Map(source.metrics.map((item) => [item.id, item]));
    const rows = [];
    for (const [id, label, compactLabel, defaultVisible] of [
      ["primaryRemaining", "5小时剩余", "5时", true],
      ["secondaryRemaining", "7天剩余", "7天", false],
    ]) {
      const metric = metricById.get(id);
      if (!metric) continue;
      const remainingValue = metric.value || metric.display.match(/(?:^|\s)(\d+(?:\.\d+)?%|--)\s*$/)?.[1] || "--";
      rows.push({
        id,
        label,
        display: `${compactLabel} ${remainingValue}`,
        value: remainingValue,
        resetsAt: metric.resetsAt,
        defaultVisible,
      });
    }
    const resetMetric = metricById.get("primaryReset");
    if (resetMetric) {
      // Keep the selected window until the official sample changes, even at expiry.
      const resetsAt = rows.find(row => row.resetsAt > 0)?.resetsAt;
      rows.push({ ...resetMetric, resetsAt, defaultVisible: true });
    }
    for (const id of ["freeResetCount", "freeResetExpiresAt"]) {
      if (metricById.has(id)) rows.push(metricById.get(id));
    }
    for (const [id, label, compactLabel] of [
      ["todayTokens", "今日 Token", "今日"],
      ["last7DaysTokens", "近7天 Token", "近7天"],
      ["lifetimeTokens", "累计 Token", "累计"],
    ]) {
      const metric = metricById.get(id);
      if (!metric) continue;
      const value = metric.value || metricValue(metric, new RegExp(`^${compactLabel}\\s*`));
      const numericValue = Number(String(value).replace(/,/g, ""));
      const displayValue = id.endsWith("Tokens") && Number.isFinite(numericValue)
        ? String(Math.max(0, Math.round(numericValue)))
        : value;
      rows.push({ id, label, display: `${compactLabel} ${displayValue}`, value: displayValue, defaultVisible: false });
    }
    for (const id of ["creditsBalance", "todayCredits", "currentStreakDays", "longestStreakDays"]) {
      if (metricById.has(id)) rows.push(metricById.get(id));
    }
    return rows;
  };
  // Pin IDs stay stable when moving between the single-chat view and the table.
  // Columns are combined, main and subagents, in that order.
  const comparisonRows = {
    currentTaskTokens: ["currentTaskTokens", "mainThreadTokens", "subagentTokens"],
    lastTurnTokens: ["lastTurnTokens", "mainLastTurnTokens", "subagentLastTurnTokens"],
    cacheHitRate: ["combinedCacheHitRate", "cacheHitRate", "subagentCacheHitRate"],
    lastTurnCacheHitRate: ["combinedLastTurnCacheHitRate", "lastTurnCacheHitRate", "subagentLastTurnCacheHitRate"],
    turnOutputSpeed: ["combinedTurnOutputSpeed", "turnOutputSpeed", "subagentTurnOutputSpeed"],
  };
  const sessionMetrics = (source) => {
    const metricById = new Map(source.metrics.map((item) => [item.id, item]));
    // The tracker omits the agent split for a solo chat. Keep each pin independent.
    const total = metricById.get("currentTaskTokens");
    const solo = source.status === "ready" && total && !total.agents?.length && !metricById.has("subagentTokens");
    if (solo) {
      metricById.set("mainThreadTokens", { id: "mainThreadTokens", exactTokens: total.exactTokens, value: total.value ?? "--" });
      metricById.set("subagentCount", { id: "subagentCount", value: "0" });
      metricById.set("subagentTokens", { id: "subagentTokens", value: "—" });
    }
    const metrics = SESSION_METRIC_FALLBACKS.map(fallback => metricById.get(fallback.id) || fallback);
    const last = metricById.get("lastTurnTokens") || {};
    const sub = source.status === "ready" ? last.subagentTokens : null;
    const noChildren = !last.agents?.length && !last.incomplete && (solo || sub === 0);
    const partial = last.incomplete && sub != null && (last.mainTokens != null || last.agents?.some(a => a.tokens == null));
    metrics.push(
      { id: "mainLastTurnTokens", exactTokens: last.mainTokens, value: solo && !last.incomplete ? last.value ?? "--" : "--" },
      { id: "subagentLastTurnTokens", exactTokens: noChildren ? null : sub, value: noChildren ? "—" : "--",
        incomplete: partial, agents: last.agents },
    );
    const rate = n => n == null ? "--" : Number(n.toFixed(1)) + "%";
    for (const id of ["cacheHitRate", "lastTurnCacheHitRate"]) {
      const origin = metricById.get(id);
      const data = origin?.cacheBreakdown;
      const noAgentUsage = data ? !data.hasSubagents && !data.incomplete : solo;
      metrics.push(
        { id: comparisonRows[id][0], origin, value: !data && solo ? origin?.value ?? "--" : rate(data?.combinedRate) },
        { id: comparisonRows[id][2], origin, value: noAgentUsage ? "—" : rate(data?.subagentRate) },
      );
    }
    const origin = metricById.get("turnOutputSpeed") || { id: "turnOutputSpeed" };
    metrics.push({ id: "combinedTurnOutputSpeed", origin }, { id: "subagentTurnOutputSpeed", origin });
    return metrics;
  };
  const otherTotal = id => id === "currentTaskTokens" ? "mainThreadTokens"
    : id === "mainThreadTokens" ? "currentTaskTokens" : null;
  const selectableSource = (source) => ({
    ...source,
    metrics: source.id === "session" ? sessionMetrics(source)
      : source.accountType === "forecast" ? source.metrics
      : source.accountType === "api-key" ? apiKeyMetrics(source)
      : source.accountType === "api-account" ? apiAccountMetrics(source) : officialMetrics(source),
  });
  const markup = `
    <div class="usage-summary" role="button" tabindex="0" aria-label="Codex usage details" aria-expanded="false">
      <span class="usage-refresh-ring" aria-hidden="true" hidden></span>
      <span class="usage-backend-warning" hidden></span>
      <span class="usage-summary-items"><span class="usage-summary-item">Usage --</span></span>
    </div>
    <button type="button" class="usage-reset-alert" hidden>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M8 1v1M3.5 7a4.5 4.5 0 0 1 9 0c0 2 .5 3 1.5 4.5H2C3 10 3.5 9 3.5 7ZM6.5 14a2 2 0 0 0 3 0"/>
      </svg><span></span>
    </button>
    <div class="usage-popover" role="dialog" aria-label="Usage display settings" hidden>
      <div class="usage-backend-notice" role="status" aria-atomic="true" hidden></div>
      <div class="usage-settings-notice" role="status" aria-live="polite" hidden></div>
      <div class="usage-columns"></div>
    </div>`;
  const css = `
    .usage-backend-notice, .usage-settings-notice { margin-bottom: 10px; padding: 8px; border: 1px solid currentColor; border-radius: 6px; color: inherit; font-weight: 600; line-height: 1.5; }
    :host([data-analytics-open="true"]) { visibility: hidden !important; pointer-events: none !important; }
    :host([data-backend="disconnected"]) .usage-summary-items { display: none; }
    :host([data-backend="disconnected"]) .usage-status { background: #9ca3af !important; }
    :host {
      position: fixed;
      left: var(--usage-left, 0px);
      top: var(--usage-top, 0px);
      z-index: 1000;
      display: inline-flex;
      max-width: var(--usage-max-width, 280px);
      color: var(--usage-color, currentColor);
      font: 500 11px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      pointer-events: auto;
    }
    :host([hidden]) { display: none; }
    .usage-summary {
      display: inline-flex;
      align-items: center;
      gap: 0;
      min-width: 0;
      max-width: 100%;
      height: 28px;
      padding: 0 9px;
      border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
      border-radius: 7px;
      color: inherit;
      background: color-mix(in srgb, currentColor 5%, transparent);
      cursor: pointer;
      white-space: nowrap;
      overflow: hidden;
      /* The toolbar clips the right edge. Keep the popup outside this mask. */
      mask-image: linear-gradient(to right, #000 calc(var(--usage-max-width) - 10px), transparent var(--usage-max-width));
      font-size: var(--usage-font-size, 11px);
    }
    .usage-summary:hover, .usage-summary:focus-visible {
      background: color-mix(in srgb, currentColor 10%, transparent);
      outline: none;
    }
    .usage-summary-items { display: flex; flex: none; width: max-content; align-items: center; height: 100%; gap: 0; line-height: 1; }
    .usage-summary-item { position: relative; display: inline-flex; align-items: center; min-width: 0; height: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .usage-reset-alert {
      display: inline-flex; flex: none; align-self: center; align-items: center; gap: 4px;
      height: 24px; margin-left: 5px; padding: 0 6px; border: 0; border-radius: 6px;
      color: #995610; background: color-mix(in srgb, #ee9b27 14%, transparent);
      font: inherit; white-space: nowrap; cursor: pointer;
    }
    .usage-reset-alert:hover, .usage-reset-alert:focus-visible { background: color-mix(in srgb, #ee9b27 24%, transparent); }
    .usage-summary:has(+ .usage-reset-alert:not([hidden])) {
      mask-image: linear-gradient(to right, #000 calc(100% - 9px), transparent);
    }
    @media (prefers-color-scheme: dark) { .usage-reset-alert { color: #ffc477; } }
    :host([data-compact="true"]) .usage-reset-alert span { display: none; }
    .usage-summary-auto-resume { gap: 5px; overflow: visible; }
    :host([data-minimal="true"]) .usage-summary-auto-resume { gap: 0; }
    .usage-summary-toggle { flex: 0 0 24px; }
    .usage-summary-item + .usage-summary-item { padding-left: 13px; }
    .usage-summary-item + .usage-summary-item::before {
      content: "";
      position: absolute;
      left: 6px;
      top: calc(50% + 1px);
      width: 1px;
      height: 14px;
      background: currentColor;
      opacity: .40;
      transform: translateY(-50%);
    }
    .usage-refresh-ring {
      --usage-refresh-progress: 0deg;
      box-sizing: border-box;
      position: relative;
      top: 0;
      width: 13px;
      height: 13px;
      margin-right: 6px;
      flex: 0 0 13px;
      border: 1.5px solid currentColor;
      border-radius: 50%;
      background: transparent;
    }
    .usage-refresh-ring::before {
      content: "";
      position: absolute;
      top: -3px;
      left: 50%;
      width: 3px;
      height: 3px;
      border-radius: 1px 1px 0 0;
      background: currentColor;
      transform: translateX(-50%);
    }
    .usage-refresh-ring::after {
      content: "";
      position: absolute;
      left: calc(50% - .75px);
      bottom: 50%;
      width: 1.5px;
      height: calc(50% + .5px);
      border-radius: 1px;
      background: #22c55e;
      transform: rotate(var(--usage-refresh-progress));
      transform-origin: 50% 100%;
    }
    :host([data-density="dense"]) .usage-summary { padding-inline: 6px; }
    :host([data-density="dense"]) .usage-refresh-ring { width: 12px; height: 12px; margin-right: 4px; flex-basis: 12px; }
    :host([data-density="dense"]) .usage-summary-item + .usage-summary-item { padding-left: 7px; }
    :host([data-density="dense"]) .usage-summary-item + .usage-summary-item::before { left: 3px; height: 13px; }
    :host([data-density="packed"]) .usage-summary { height: 30px; padding: 2px 5px; }
    :host([data-density="packed"]) .usage-refresh-ring { width: 11px; height: 11px; margin-right: 3px; flex-basis: 11px; }
    :host([data-density="packed"]) .usage-summary-items { display: grid; grid-template-rows: repeat(2, minmax(0, 1fr)); grid-auto-flow: column; align-items: stretch; line-height: 1; }
    :host([data-density="packed"]) .usage-summary-item + .usage-summary-item { padding-left: 5px; }
    :host([data-density="packed"]) .usage-summary-item + .usage-summary-item::before { left: 2px; height: 12px; }
    :host([data-density="packed"]) .usage-summary-item:nth-child(2) { padding-left: 0; }
    :host([data-density="packed"]) .usage-summary-item:nth-child(2)::before { display: none; }
    [hidden] { display: none !important; }
    .usage-popover {
      --usage-card: light-dark(#fff, #24272c);
      --usage-heading: light-dark(#404850, #edf0f5);
      --usage-muted: light-dark(#78828f, #aab4c1);
      box-sizing: border-box;
      position: absolute;
      bottom: var(--usage-popover-bottom, calc(100% + 8px));
      z-index: 40;
      left: var(--usage-popover-shift, 0px);
      width: var(--usage-popover-width, 450px);
      transform: scale(var(--usage-popover-scale, 1));
      transform-origin: bottom left;
      /* Keep layout independent of how Windows scaling rounds a 1px border. */
      padding: 11px 12px;
      outline: 1px solid light-dark(#e5e7eb, #363b42);
      outline-offset: -1px;
      border-radius: 12px;
      color: inherit;
      background: light-dark(#f3f4f6, #191b1f);
      box-shadow: 0 10px 28px rgba(0, 0, 0, .16);
      white-space: normal;
    }
    :host([data-history-open="true"]) .usage-popover { background: Canvas; }
    .usage-columns {
      display: grid;
      grid-template-columns: var(--usage-column-widths, repeat(var(--usage-column-count, 4), minmax(230px, 1fr)));
      align-items: stretch;
      row-gap: 10px;
    }
    .usage-column { box-sizing: border-box; display: flex; flex-direction: column; width: 100%; min-width: 0; }
    :host([data-wrapped-columns="false"]) .usage-column + .usage-column { padding-inline-start: 8px; }
    :host([data-wrapped-columns="true"]) .usage-columns { column-gap: 8px; }
    :host([data-paired-columns]) .usage-column:first-child { grid-column: 1 / -1; }
    .usage-region {
      display: flex; flex-direction: column; min-width: 0;
      padding-inline: 8px;
    }
    .usage-region, .usage-popover .usage-activity {
      background: var(--usage-card);
      border-color: transparent;
      border-radius: 8px;
      box-shadow: 0 1px 2px light-dark(rgb(16 24 40 / .045), rgb(0 0 0 / .18));
    }
    @media (forced-colors: active) {
      .usage-region { outline: 1px solid CanvasText; outline-offset: -1px; }
    }
    :host([data-wrapped-columns="true"]) .usage-region { padding-inline: 6px; }
    .usage-column[data-source="official"] > .usage-region { flex: 1; padding-bottom: 6px; }
    .usage-region:has(> .usage-reset-method, > .usage-config-form) { padding-bottom: 8px; }
    .usage-column-title {
      display: flex;
      align-items: center;
      color: var(--usage-heading);
      gap: 7px;
      min-height: 27px;
      padding-block: 3px 2px;
      font-weight: 650;
    }
    .usage-column-heading, .usage-digest-title { font-size: 11.5px; }
    .usage-column-heading { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .usage-config-trigger {
      min-height: 25px;
      margin-left: auto;
      padding: 2px 7px;
      border: 1px solid color-mix(in srgb, currentColor 28%, transparent);
      border-radius: 5px;
      color: inherit;
      background: transparent;
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    .usage-config-trigger:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
    .usage-config-trigger:focus-visible,
    .usage-config-control:focus-visible { outline: 2px solid color-mix(in srgb, currentColor 42%, transparent); outline-offset: 1px; }
    .usage-config-form { display: grid; gap: 8px; padding: 3px 0 5px; }
    .usage-config-field { display: grid; gap: 3px; min-width: 0; }
    .usage-config-label { font-size: 10px; font-weight: 650; line-height: 1.25; }
    .usage-config-control {
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
      min-height: 32px;
      padding: 5px 7px;
      border: 1px solid color-mix(in srgb, currentColor 28%, transparent);
      border-radius: 5px;
      color: inherit;
      background: Canvas;
      font: inherit;
    }
    .usage-config-control[aria-invalid="true"] { border-color: #ef4444; }
    .usage-config-error { min-height: 13px; color: #dc2626; font-size: 9px; line-height: 1.3; }
    .usage-config-hint { color: inherit; font-size: 9px; line-height: 1.35; opacity: .62; }
    .usage-config-secret-wrap { position: relative; }
    .usage-config-secret-wrap .usage-config-control { padding-right: 44px; }
    .usage-config-reveal {
      position: absolute;
      top: 0;
      right: 0;
      width: 42px;
      height: 32px;
      padding: 0;
      border: 0;
      color: inherit;
      background: transparent;
      cursor: pointer;
      opacity: .68;
      font: inherit;
      font-size: 9px;
    }
    .usage-config-reveal:focus-visible { outline: 2px solid color-mix(in srgb, currentColor 42%, transparent); outline-offset: -2px; }
    .usage-config-advanced { display: grid; gap: 8px; padding-top: 2px; }
    .usage-config-disclosure {
      border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
      border-radius: 5px;
      padding: 0 7px;
    }
    .usage-config-disclosure > summary {
      min-height: 31px;
      display: flex;
      align-items: center;
      color: inherit;
      font-size: 10px;
      font-weight: 650;
      cursor: pointer;
    }
    .usage-config-disclosure[open] { padding-bottom: 7px; }
    .usage-config-disclosure > summary:focus-visible { outline: 2px solid color-mix(in srgb, currentColor 42%, transparent); outline-offset: 1px; }
    .usage-config-advanced-title { margin: 1px 0; font-size: 10px; font-weight: 700; opacity: .72; }
    .usage-config-status { min-height: 15px; font-size: 9px; line-height: 1.35; }
    .usage-config-status[data-kind="error"] { color: #dc2626; }
    .usage-config-status[data-kind="success"] { color: #15803d; }
    .usage-config-submit {
      min-height: 32px;
      padding: 5px 10px;
      border: 1px solid transparent;
      border-radius: 5px;
      color: white;
      background: #147f69;
      font: inherit;
      font-weight: 700;
      cursor: pointer;
    }
    .usage-config-submit:enabled:hover { background: #106c59; }
    .usage-config-submit:enabled:active { background: #0c5848; }
    .usage-config-submit:focus-visible { outline: 2px solid CanvasText; outline-offset: 2px; }
    .usage-config-submit:disabled { cursor: wait; background: #586664; }
    @media (forced-colors: active) {
      .usage-config-submit { border-color: ButtonText; }
      .usage-config-submit:disabled { border-color: GrayText; }
      .usage-config-submit:enabled:hover { text-decoration: underline; }
    }
    .usage-config-trigger:active, .usage-config-reveal:active { opacity: .72; }
    .usage-status { width: 7px; height: 7px; flex: 0 0 auto; border-radius: 50%; background: #a1a1aa; }
    .usage-status[data-status="ready"] { background: #22c55e; }
    .usage-status[data-status="loading"] { background: #facc15; }
    .usage-status[data-status="stale"] { background: #fb3f4f; }
    .usage-column-rows { display: grid; color: light-dark(#747d86, #b2bbc6); }
    .usage-column-rows .usage-detail-label { font-weight: 500; }
    .usage-group-start:not(:first-child) { margin-top: 6px; }
    .usage-detail-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: 8px;
      min-height: 27px;
    }
    .usage-detail-select { display: flex; align-items: center; min-width: 0; gap: 6px; cursor: pointer; }
    .usage-detail-select input {
      appearance: none;
      box-sizing: border-box;
      width: 13px;
      height: 13px;
      margin: 0;
      flex: 0 0 13px;
      display: grid;
      place-content: center;
      border: 1px solid color-mix(in srgb, currentColor 48%, transparent);
      border-radius: 2px;
      color: inherit;
      background: transparent;
      cursor: pointer;
    }
    .usage-detail-select input::before {
      content: "";
      width: 6px;
      height: 3px;
      border-left: 1.5px solid currentColor;
      border-bottom: 1.5px solid currentColor;
      transform: translateY(-1px) rotate(-45deg) scale(0);
      transform-origin: center;
    }
    .usage-detail-select input:checked { border-color: currentColor; background: color-mix(in srgb, currentColor 16%, transparent); }
    .usage-detail-select input:checked::before { transform: translateY(-1px) rotate(-45deg) scale(1); }
    .usage-detail-select input:focus-visible { outline: 2px solid color-mix(in srgb, currentColor 40%, transparent); outline-offset: 1px; }
    .usage-detail-select input:disabled { cursor: default; }
    .usage-detail-select:has(input:disabled) { opacity: .45; cursor: default; }
    .usage-detail-label { min-width: 0; color: inherit; font-weight: 650; }
    .usage-detail-value { max-width: 138px; overflow: hidden; color: var(--usage-value, light-dark(#485260, #e0e6ed)); font-weight: 650; text-align: right; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
    /* The composer may already use translucent text. Fade its actual color. */
    [data-idle-speed], [data-previous-speed] { color: color-mix(in srgb, currentColor 40%, transparent); }
    @media (forced-colors: active) { [data-idle-speed], [data-previous-speed] { color: GrayText; } }
    .usage-detail-reset { font-weight: 500; color: var(--usage-muted); }
    .usage-comparison {
      width: 100%;
      table-layout: fixed;
      border-collapse: collapse;
      margin: 2px 0 6px;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      border-bottom: 1px solid color-mix(in srgb, currentColor 14%, transparent);
    }
    .usage-comparison th, .usage-comparison td { padding: 0; height: 26px; text-align: center; vertical-align: middle; }
    .usage-comparison th:first-child { width: 24%; text-align: left; }
    /* Match the 11px checkbox and 2px gap so headings sit over the numbers. */
    .usage-comparison thead th:not(:first-child) { padding-left: 13px; }
    .usage-comparison:lang(en) thead th { font-size: 10px; letter-spacing: -.25px; }
    .usage-comparison th { white-space: nowrap; font-weight: 550; }
    .usage-comparison thead { color: var(--usage-muted); }
    .usage-comparison thead th { border-bottom: 1px solid color-mix(in srgb, currentColor 14%, transparent); }
    .usage-comparison tbody tr:hover { background: color-mix(in srgb, currentColor 4%, transparent); }
    .usage-comparison .usage-detail-row { display: block; min-height: 0; }
    .usage-comparison .usage-detail-select {
      display: grid;
      grid-template-columns: 11px minmax(0, 1fr);
      min-height: 24px;
      max-width: 56px;
      margin-inline: auto;
      gap: 2px;
      border-radius: 3px;
    }
    .usage-comparison .usage-detail-select:has(input:disabled) { opacity: 1; }
    .usage-comparison th small { display: block; line-height: 1; opacity: .72; font-weight: 500; }
    .usage-comparison tbody tr:last-child th { padding-block: 3px 5px; }
    .usage-comparison input:disabled { opacity: .45; }
    .usage-comparison .usage-detail-select input { width: 11px; height: 11px; flex-basis: 11px; }
    .usage-comparison .usage-detail-select input:checked { background: #147f69; color: white; border-color: #147f69; }
    .usage-comparison .usage-detail-value { min-width: 0; text-align: center; font-weight: 500; white-space: nowrap; }
    .usage-comparison td:first-of-type .usage-detail-value { --usage-value: light-dark(#374151, #f3f5f8); font-weight: 650; }
    .usage-comparison .usage-detail-value[data-long] { font-size: 10px; letter-spacing: -.2px; }
    :host([data-wrapped-columns="true"]) .usage-column-heading,
    :host([data-wrapped-columns="true"]) .usage-detail-value { white-space:normal; overflow-wrap:anywhere; }
    .usage-reset-method { margin-top: 6px; font-size: 11px; color: light-dark(#495568, #d1dae6); line-height: 1.5; overflow-wrap: anywhere; }
    .usage-reset-method[data-notice] { display: flex; align-items: center; justify-content: space-between; gap: 5px; cursor: help; }
    .usage-reset-notice-label { flex: none; max-width: 50%; }
    .usage-reset-notice-time { text-align: right; text-wrap: balance; }
    .usage-digests {
      display: grid;
      grid-template-rows: fit-content(40%) minmax(0, 1fr);
      flex: 1 1 0;
      contain: size;
      min-height: 190px;
      min-width: 0;
    }
    .usage-digest { min-height: 0; margin-top: 8px; padding-block: 7px; }
    .usage-column-title.usage-digest-head { flex: none; flex-wrap: wrap; gap: 0; min-height: 16px; padding: 0; }
    .usage-digest-title { display: inline-flex; align-items: center; gap: 7px; white-space: nowrap; }
    .usage-feed-tabs { display: inline-flex; align-items: center; gap: 5px; }
    .usage-feed-tabs::before { content: ""; width: 1px; height: 1em; background: currentColor; opacity: .28; }
    .usage-feed-tabs button { padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; min-height: 16px; }
    .usage-feed-tabs button:first-child { order: -1; }
    .usage-feed-tabs button[aria-pressed="false"]:not(:hover,:focus-visible) { opacity: .58; }
    :host([data-wrapped-columns="true"]) .usage-feed-tabs { gap: 3px; }
    :host([data-wrapped-columns="true"]) .usage-ai-daily .usage-digest-title { gap: 4px; }
    .usage-digest-head time {
      flex: none; margin-left: auto; font-size: 9px; color: light-dark(#697282, #aeb9c7); opacity: .9; font-weight: 600; white-space: nowrap;
    }
    /* Reserve the longer stamp across both tabs so switching cannot shift the list. */
    .usage-ai-daily time { min-width: 55px; text-align: right; }
    .usage-ai-daily time:empty { min-height: 1.2em; }
    .usage-ai-daily:lang(en) time { min-width: 62px; }
    .usage-ai-daily[data-cached] time { min-width: 77px; }
    .usage-ai-daily[data-cached]:lang(en) time { min-width: 93px; }
    .usage-digest-refresh, .usage-news-expand, .usage-tibo-expand {
      flex: none; width: 16px; height: 16px; padding: 0; border: 0; border-radius: 4px;
      display: grid; place-items: center; background: transparent; color: light-dark(#64707b, #bdc8d5); cursor: pointer; opacity: .75;
    }
    .usage-digest-refresh { margin-left: 3px; }
    :is(.usage-digest-refresh,.usage-news-expand,.usage-tibo-expand):is(:hover,:focus-visible) { opacity: 1; background: color-mix(in srgb, currentColor 9%, transparent); }
    .usage-news-expand:disabled { opacity: .35; cursor: default; }
    .usage-digest-refresh:disabled { cursor: progress; opacity: .5; }
    @media (prefers-reduced-motion: no-preference) {
      .usage-digest-refresh:disabled svg { animation: usage-refresh 1.2s linear infinite; }
      @keyframes usage-refresh { to { transform: rotate(360deg); } }
    }
    .usage-digest-scroll {
      flex: 1; min-height: 0; margin-top: 5px; overflow-y: auto; overscroll-behavior-y: contain;
      scrollbar-width: thin; scrollbar-color: color-mix(in srgb, currentColor 26%, transparent) transparent;
      line-height: 1.45; font-weight: 650; overflow-wrap: anywhere;
    }
    .usage-tibo-activity .usage-digest-scroll { flex: 1 1 auto; }
    .usage-tibo-activity-text, .usage-news-item { word-break: break-all; font-weight: 500; }
    .usage-tibo-activity-text { white-space: pre-wrap; line-height: 1.7; }
    .usage-tibo-activity-text[data-post] { text-indent: 2em; }
    .usage-tibo-activity-text[data-post], .usage-news-item { color: light-dark(#6d7681, #bac4cf); }
    .usage-tibo-meta {
      display: inline-flex; align-items: center; gap: 7px; margin-left: auto; padding-left: 4px;
      font-size: 9px; font-weight: 600; white-space: nowrap;
    }
    .usage-tibo-meta a { color: light-dark(#64707b, #bdc8d5); line-height: 16px; text-underline-offset: 2px; }
    .usage-tibo-activity small, .usage-tibo-reading small { display: inline-block; margin-top: 2px; font-size: 9px; opacity: .7; }
    .usage-news-row { display: flex; align-items: baseline; gap: 5px; }
    .usage-news-number { flex: none; opacity: .7; font-variant-numeric: tabular-nums; }
    .usage-news-item { min-width: 0; text-decoration: none; }
    .usage-news-row + .usage-news-row { margin-top: 7px; }
    .usage-news-item[href]:is(:hover,:focus-visible) { text-decoration: underline; text-underline-offset: 2px; }
    /* Keep the underlying panel in layout so both readers inherit its exact bounds and scale. */
    :host([data-news-open]) .usage-popover { overflow: clip; }
    :host([data-news-open]) .usage-popover > :not(.usage-news-reader) {
      visibility: hidden;
    }
    .usage-news-reader {
      position: absolute; inset: 0;
      display: flex; flex-direction: column; gap: 12px;
      padding: 12px; background: Canvas; font-size: 13px; line-height: 1.55;
    }
    .usage-news-back { flex: none; align-self: flex-start; }
    .usage-news-reader section {
      display: flex; flex-direction: column; flex: 1 1 0; min-height: 0; min-width: 0;
    }
    .usage-news-reader header { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; padding-bottom: 9px; }
    .usage-news-reader header strong { font-size: 15px; }
    .usage-news-reader time { margin-left: auto; opacity: .7; font-size: 11px; }
    .usage-tibo-reader header { flex: none; padding: 0; color: var(--usage-heading); }
    .usage-tibo-reader .usage-tibo-meta time { font-size: inherit; }
    .usage-tibo-reading { font-size: 14px; width: min(100%, 52em); align-self: center; }
    .usage-tibo-reading .usage-tibo-activity-text { word-break: normal; }
    .usage-news-list, .usage-tibo-reading {
      flex: 1 1 auto; min-height: 0; margin: 0; padding: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin;
      list-style: none; overflow-wrap: anywhere;
    }
    .usage-news-list .usage-news-row { gap: 12px; margin: 0; padding: 2px 4px; }
    .usage-news-list .usage-news-item { font-weight: 600; }
    .usage-column-brand {
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
      align-self: flex-end;
      width: fit-content;
      max-width: 100%;
      min-height: 36px;
      padding: 4px 0 2px;
      font-weight: 450;
      line-height: 1.35;
      opacity: .86;
      white-space: nowrap;
    }
    .usage-brand-product { color: inherit; font-size: 11px; text-decoration: none; }
    :host([data-wrapped-columns="true"]) .usage-brand-product { white-space: normal; text-wrap: balance; text-align: right; }
    .usage-brand-product[href] { text-decoration: underline; text-underline-offset: 2px; }
    .usage-brand-credit { font-size: 9px; font-weight: 450; text-align: right; }
    .usage-column-footer {
      display: grid;
      gap: 2px;
      align-self: flex-end;
      width: 100%;
      max-width: 100%;
      min-width: 0;
      margin-top: auto;
      padding-top: 4px;
    }
    .usage-mode-switches {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      grid-auto-flow: row;
      align-items: center;
      justify-content: flex-end;
      gap: 6px 10px;
      width: 100%;
      min-height: 22px;
      white-space: nowrap;
    }
    .usage-mode-switches[hidden] { display: none; }
    .usage-mode-toggle {
      font-size: 9px;
      line-height: 1.15;
      opacity: .72;
      cursor: pointer;
      display: grid;
      grid-template-columns: minmax(0, 1fr) 24px;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }
    .usage-mode-toggle > span:first-child {
      text-align: right;
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .usage-mode-toggle input,
    .usage-inline-toggle input {
      position: absolute;
      width: 1px;
      height: 1px;
      opacity: 0;
      pointer-events: none;
    }
    .usage-toggle-track {
      box-sizing: border-box;
      position: relative;
      width: 24px;
      height: 14px;
      flex: 0 0 24px;
      border: 1px solid color-mix(in srgb, currentColor 30%, transparent);
      border-radius: 999px;
      background: color-mix(in srgb, currentColor 9%, transparent);
      transition: background-color 120ms ease, border-color 120ms ease;
    }
    .usage-toggle-track::after {
      content: "";
      position: absolute;
      top: 2px;
      left: 2px;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: color-mix(in srgb, currentColor 72%, Canvas);
      transition: transform 120ms ease, background-color 120ms ease;
    }
    .usage-mode-toggle input:checked + .usage-toggle-track,
    .usage-inline-toggle input:checked + .usage-toggle-track { border-color: #86efac; background: #86efac; }
    .usage-mode-toggle input:checked + .usage-toggle-track::after,
    .usage-inline-toggle input:checked + .usage-toggle-track::after { background: #166534; transform: translateX(10px); }
    .usage-mode-toggle input:focus-visible + .usage-toggle-track,
    .usage-inline-toggle input:focus-visible + .usage-toggle-track { outline: 2px solid color-mix(in srgb, #86efac 60%, transparent); outline-offset: 1px; }
    .usage-inline-toggle { position: relative; display: block; width: 24px; height: 14px; cursor: pointer; }
    .usage-inline-toggle .usage-toggle-track { display: block; }
    .usage-auto-resume-section {
      --resume-indent: 19px;
      min-width: 0;
      margin: 8px 0 0;
      padding: 2px 7px 7px;
      border: 1px solid color-mix(in srgb, currentColor 16%, transparent);
      border-radius: 8px;
      background: var(--usage-card);
    }
    .usage-auto-resume-field { display: grid; gap: 3px; min-width: 0; padding: 0 0 5px var(--resume-indent); }
    .usage-auto-resume-error, .usage-auto-resume-note { padding: 3px 0 5px var(--resume-indent); font-size: 10px; line-height: 1.5; overflow-wrap: anywhere; }
    .usage-auto-resume-error { color: light-dark(#b45309, #fbbf24); }
    .usage-inline-toggle.usage-shared-resume { display: flex; width: auto; height: auto; min-height: 14px; gap: 6px; align-items: center; margin-left: var(--resume-indent); font-size: 10px; justify-content: space-between; }
    .usage-shared-resume > span:first-child { white-space: normal; }
    .usage-auto-resume-label { font-size: 9px; font-weight: 650; line-height: 1.2; opacity: .72; }
    .usage-auto-resume-message {
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
      height: 28px;
      padding: 4px 7px;
      border: 1px solid color-mix(in srgb, currentColor 26%, transparent);
      border-radius: 5px;
      color: inherit;
      background: Canvas;
      font: inherit;
    }
    .usage-auto-resume-message:focus-visible { outline: 2px solid color-mix(in srgb, currentColor 42%, transparent); outline-offset: 1px; }
    .usage-column-meta {
      display: flex;
      justify-content: flex-end;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
      min-height: 27px;
      font-size: 10px;
      line-height: 1;
      opacity: .86;
      white-space: nowrap;
    }
    .usage-column-actions { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 5px; }
    .usage-column-hints { display: flex; align-items: center; gap: 5px; line-height: 1.25; white-space: normal; text-wrap: balance; text-align: right; }
    .usage-settings-trigger {
      min-height: 22px;
      padding: 0 6px;
      border: 1px solid currentColor;
      border-radius: 4px;
      color: inherit;
      background: transparent;
      font: inherit;
      font-weight: 650;
      cursor: pointer;
    }
    .usage-settings-trigger:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
    .usage-settings-trigger:focus-visible { outline: 2px solid color-mix(in srgb, currentColor 42%, transparent); outline-offset: 1px; }
    @media (max-width: 760px) {
      .usage-popover { font-size: 10px; }
      .usage-detail-row { gap: 4px; }
      .usage-detail-select { gap: 4px; }
      .usage-auto-resume-section { --resume-indent: 17px; }
      .usage-detail-value { max-width: 116px; }
      .usage-brand-product { font-size: 10px; }
      .usage-brand-credit { font-size: 8px; }
      .usage-mode-switches { gap: 6px; }
      .usage-mode-toggle { font-size: 8px; }
      .usage-mode-toggle { grid-template-columns: minmax(0, 1fr) 22px; gap: 3px; }
      .usage-toggle-track { width: 22px; flex-basis: 22px; }
      .usage-inline-toggle { width: 22px; height: 14px; }
      .usage-mode-toggle input:checked + .usage-toggle-track::after,
      .usage-inline-toggle input:checked + .usage-toggle-track::after { transform: translateX(8px); }
      .usage-column-meta { font-size: 9px; }
      .usage-config-trigger { padding-inline: 5px; }
    }
    @media (max-height: 700px) {
      .usage-column-title { min-height: 22px; padding-block: 1px; }
      .usage-detail-row { min-height: 22px; }
      .usage-column-brand { min-height: 26px; }
      .usage-columns { row-gap: 7px; }
    }
    @supports not (color: color-mix(in srgb, red 50%, transparent)) {
      .usage-summary { border-color: rgba(128, 128, 128, .22); background: rgba(128, 128, 128, .06); }
      .usage-popover { outline: 1px solid rgba(128, 128, 128, .22); }
    }
    @media (prefers-reduced-motion: reduce) {
      .usage-toggle-track,
      .usage-toggle-track::after { transition: none; }
    }
  `;

  const compactSummaryDisplay = (metric) => {
    let display = String(metric?.display ?? "").replace(/\s+/g, "");
    if (/(?:Reset|nextRefreshAt|freeResetExpiresAt)$/.test(String(metric?.id ?? ""))) {
      display = display.replace(/(\d{2}-\d{2})(\d{2}:\d{2})/, "$1 $2").replace(/后$/, "");
    }
    return display;
  };
  const minimalSummaryDisplay = (metric) => {
    let value = String(metric?.value ?? "--").replace(/\s+/g, "");
    if (/(?:Reset|nextRefreshAt|freeResetExpiresAt)$/.test(String(metric?.id ?? ""))) {
      value = value.replace(/(\d{2}-\d{2})(\d{2}:\d{2})/, "$1 $2").replace(/后$/, "");
    }
    return value;
  };
  const selectedMetricLimit = (settings) => settings?.minimalMode
    ? MAX_MINIMAL_SELECTED_METRICS
    : MAX_SELECTED_METRICS;

  const summaryDisplay = (metric, minimal, density) => minimal
    ? minimalSummaryDisplay(metric)
    : density === "normal" ? metric?.display : compactSummaryDisplay(metric);
  const timedSessionIds = new Set(["executionTime", "firstTokenLatency", "turnOutputSpeed", "lastOutputSpeed"]);
  const sinceSample = (metric, now) => metric.running && metric.sampledAt ? Math.max(0, now - Date.parse(metric.sampledAt)) : 0;
  const turnSpeeds = (metric, value) => {
    const main = value.replace(/\s*tok\/s$/, "");
    const parts = metric.speedBreakdown;
    if (!parts) return { combined: main, main, agents: main === "--" ? "--" : "—" };
    // Idle readings stay visible but must not be added to active agents.
    return { combined: parts.combinedRate?.toFixed(1) ?? "--", main,
      agents: parts.subagentRate?.toFixed(1) ?? "--" };
  };
  const timedSessionValue = (metric, t, now = Date.now()) => {
    // Only execution time and first-token wait advance between samples.
    // The wall clock cannot tell whether the model is generating or waiting.
    const waiting = metric.id === "firstTokenLatency" && metric.waiting;
    if (metric.id !== "executionTime" && !(metric.running && waiting)) {
      return String(metric.value || "--").replace(/^[≈=≤]\s*/, "");
    }
    if (!finiteNumber(metric.durationMs)) return "--";
    const elapsed = sinceSample(metric, now);
    // Stop extrapolating if the local data feed disappears. A later snapshot
    // reconciles this estimate; never turn a disconnected monitor into a clock.
    const elapsedMs = Number(metric.durationMs) + Math.min(elapsed, 60000);
    if (waiting) return `…${(elapsedMs / 1000).toFixed(1)}s`;
    const seconds = Math.floor(elapsedMs / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const rest = seconds % 60;
    const pad = (value) => String(value).padStart(2, "0");
    const units = t.language === "en" ? ["h", "m", "s"] : ["时", "分", "秒"];
    const duration = hours ? `${hours}${units[0]}${pad(minutes)}${units[1]}${pad(rest)}${units[2]}`
      : minutes ? `${minutes}${units[1]}${pad(rest)}${units[2]}` : `${rest}${units[2]}`;
    return `${duration}${metric.incomplete || elapsed > 60000 ? "+" : ""}`;
  };

  const speedText = speed => speed === "--" || speed === "—" ? speed : `${speed} tok/s`;
  // Apply the previous rate only to the display, never to the live token count or clock.
  const timedReading = (id, metric, t, now) => {
    let value = timedSessionValue(metric, t, now);
    let speeds;
    if (metric.id === "turnOutputSpeed") {
      speeds = turnSpeeds(metric, value);
      if (id === "combinedTurnOutputSpeed") value = speedText(speeds.combined);
      if (id === "subagentTurnOutputSpeed") value = speedText(speeds.agents);
    }
    const prior = id === "combinedTurnOutputSpeed" ? metric.previousCombinedSpeed
      : id === "subagentTurnOutputSpeed" ? metric.previousSubagentSpeed
      : id === "turnOutputSpeed" || id === "lastOutputSpeed" ? metric.previousSpeed : null;
    const previous = (metric.running || metric.retained) && value === "--" && Number.isFinite(prior) && prior > 0;
    const speed = metric.id === "turnOutputSpeed" || metric.id === "lastOutputSpeed";
    const active = metric.running && (id === "subagentTurnOutputSpeed" ? metric.subagentActive
      : id === "combinedTurnOutputSpeed" && metric.speedBreakdown ? metric.speedBreakdown.combinedActive
        : !metric.waitingForTool);
    const hint = previous ? t(metric.retained ? "retainedSpeed" : "previousSpeed") : t.metricHint(id, "session", metric, speeds);
    return {
      value: previous ? speedText(prior.toFixed(1)) : value,
      previous,
      idle: speed && !active && value !== "--" && value !== "—",
      hint: speed ? hint + "\n" + t("speedToneHint") : hint,
    };
  };
  const setSpeedTone = (node, reading) => {
    node.toggleAttribute("data-previous-speed", Boolean(reading.previous));
    node.toggleAttribute("data-idle-speed", Boolean(reading.idle));
  };
  const setComparisonValue = (node, value) => {
    setText(node, value);
    node.toggleAttribute("data-long", value.length > 5);
  };
  const createComparison = (rows, t) => {
    const table = document.createElement("table");
    table.className = "usage-comparison";
    table.lang = t.language;
    table.setAttribute("aria-label", t("session"));
    const head = document.createElement("thead");
    const titles = document.createElement("tr");
    const header = (text, scope) => {
      const th = document.createElement("th");
      th.scope = scope;
      th.textContent = text;
      return th;
    };
    titles.append(header(t("metricHeading"), "col"));
    for (const name of Object.values(t.comparison)) titles.append(header(name, "col"));
    head.append(titles);
    const body = document.createElement("tbody");
    for (const [id, pins] of Object.entries(comparisonRows)) {
      const tr = document.createElement("tr");
      tr.dataset.metricId = id;
      const heading = header(t.compareLabels[id], "row");
      if (id === "turnOutputSpeed") {
        const units = document.createElement("small");
        units.textContent = "tok/s";
        heading.append(units);
      }
      tr.append(heading);
      for (const pin of pins) {
        const cell = document.createElement("td");
        const line = rows.get(pin);
        rows.delete(pin);
        const label = line.querySelector(".usage-detail-label");
        line.querySelector("input").setAttribute("aria-label", label.textContent);
        label.remove();
        const value = line.querySelector(".usage-detail-value");
        setComparisonValue(value, value.textContent.replace(/\s*tok\/s$/, ""));
        line.querySelector("label").append(value);
        cell.append(line);
        tr.append(cell);
      }
      body.append(tr);
    }
    table.append(head, body);
    return table;
  };

  const summaryTooltip = (source, label, value, hint) =>
    [`${source} · ${label} · ${value || "--"}`, hint].filter(Boolean).join("\n");

  const updateCountdowns = (host, value) => {
    if (!host?.shadowRoot) return;
    const usage = normalizeUsage(value);
    const settings = loadSettings();
    const t = createTranslator(settings.englishUi ? "en" : "zh");
    const now = Date.now();
    const backend = window.__CODEX_USAGE_MONITOR_BACKEND__;
    const disconnected = Boolean(backend && (!finiteNumber(backend.at) || now - Number(backend.at) > 30000));
    const wasDisconnected = host.dataset.backend === "disconnected";
    host.dataset.backend = disconnected ? "disconnected" : backend ? "connected" : "unknown";
    const warning = host.shadowRoot.querySelector(".usage-backend-warning");
    const notice = host.shadowRoot.querySelector(".usage-backend-notice");
    const method = host.shadowRoot.querySelector(".usage-reset-method[data-notice]");
    if (method && Number(method.dataset.until) <= now) {
      method.replaceWith(createResetMethod(usage.sources["reset-forecast"], t));
    }
    updateResetAlert(host, disconnected ? null : usage.sources["reset-forecast"]?.resetNotice, t);
    if (warning) { warning.hidden = !disconnected; setText(warning, t("backendDisconnected")); }
    if (notice) { notice.hidden = !disconnected; setText(notice, disconnected ? t("backendRecovery") : ""); }
    if (disconnected) host.shadowRoot.querySelector(".usage-summary")?.setAttribute("aria-label", t("backendRecovery"));
    else if (wasDisconnected) host.shadowRoot.querySelector(".usage-summary")?.setAttribute("aria-label", t("displayedItems", {
      count: host.shadowRoot.querySelectorAll('.usage-summary-item[data-metric]').length,
    }));
    const editing = host.shadowRoot.activeElement?.closest(".usage-config-form,.usage-auto-resume-field");
    const updateMetric = (id, metric) => {
      const reading = timedReading(id, metric, t, now);
      const { value: text, hint } = reading;
      const selector = `[data-source="session"][data-metric="${id}"]`;
      const input = host.shadowRoot.querySelector(`input${selector}`);
      const row = input?.closest(".usage-detail-row");
      const detail = row?.querySelector(".usage-detail-value");
      if (detail && metric.id === "turnOutputSpeed") setComparisonValue(detail, text.replace(/\s*tok\/s$/, ""));
      else setText(detail, text);
      // While an editor has focus, render() keeps the existing rows mounted.
      if (row) {
        setSpeedTone(detail, reading);
        setMetricTitle(row, hint);
        setMetricTitle(detail, hint);
        if (input.getAttribute("aria-description") !== hint) input.setAttribute("aria-description", hint);
      }
      const summary = host.shadowRoot.querySelector(`.usage-summary-item${selector}`);
      if (summary) {
        setSpeedTone(summary, reading);
        const display = `${t.compact(id)} ${text}`;
        setText(summary, summaryDisplay({ id, value: text, display }, settings.minimalMode, host.dataset.density));
        const title = summaryTooltip(t("session"), t.metric(id), text, hint);
        setMetricTitle(summary, title);
      }
    };
    for (const id of timedSessionIds) {
      const metric = usage.sources.session?.metrics.find((item) => item.id === id) || { id };
      if (!editing && !metric.running && id !== "executionTime") continue;
      if (id === "turnOutputSpeed") comparisonRows.turnOutputSpeed.forEach(pin => updateMetric(pin, metric));
      else updateMetric(id, metric);
    }
    for (const node of host.shadowRoot.querySelectorAll("[data-reset-at]")) {
      const left = resetCountdown(node.dataset.resetAt, now);
      if (node.classList.contains("usage-detail-reset")) {
        setText(node, left === "--" ? "" : t("resetsIn", { value: left }) + " · ");
      } else if (node.classList.contains("usage-summary-item")) {
        const display = `${t.compact("primaryReset")} ${left}`;
        setText(node, summaryDisplay({ id: "primaryReset", value: left, display }, settings.minimalMode, host.dataset.density));
      } else setText(node, left);
    }
    const remainingMs = finiteNumber(usage.nextRefreshAt)
      ? Math.max(0, Number(usage.nextRefreshAt) - now)
      : null;
    const seconds = remainingMs === null ? null : Math.ceil(remainingMs / 1000);
    setText(host.shadowRoot.querySelector(".usage-refresh-countdown"), disconnected ? t("backendDisconnected") : t("refreshIn", {
      seconds: seconds === null ? "--" : t.language === "en" ? `${seconds}s` : `${seconds}秒后`,
    }));
    const ring = host.shadowRoot.querySelector(".usage-refresh-ring");
    if (ring) {
      const progress = remainingMs === null ? 0 : Math.max(0, Math.min(1, 1 - remainingMs / (settings.refreshEvery30Seconds ? 30000 : REFRESH_INTERVAL_MS)));
      ring.style.setProperty("--usage-refresh-progress", `${Math.round(progress * 360)}deg`);
    }
  };

  const configurationDraft = (sourceId) => {
    const configuration = window[STATE_KEY]?.configuration;
    if (!configuration) return {};
    if (configuration.drafts[sourceId]) return configuration.drafts[sourceId];
    if (sourceId === "api-account") {
      configuration.drafts[sourceId] = {
        baseUrl: configuration.summary.account.baseUrl || "https://www.cctq.ai",
        userId: configuration.summary.account.userId || "",
        token: "",
        initialTokens: configuration.summary.account.initialTokens || "0",
      };
    } else {
      const summary = configuration.summary.provider;
      configuration.drafts[sourceId] = { ...(summary.configured ? summary : CUSTOM_PROVIDER_DEFAULTS), apiKey: "" };
    }
    return configuration.drafts[sourceId];
  };

  const configurationField = (t, { name, label, value = "", type = "text", inputMode = "", placeholder = "", hint = "", required = false }) => {
    const field = document.createElement("label");
    field.className = "usage-config-field";
    const labelNode = document.createElement("span");
    labelNode.className = "usage-config-label";
    labelNode.textContent = label;
    const input = document.createElement("input");
    input.className = "usage-config-control";
    input.dataset.configField = name;
    input.name = name;
    input.type = type;
    if (inputMode) input.inputMode = inputMode;
    input.value = String(value ?? "");
    input.placeholder = placeholder;
    input.required = required;
    input.autocomplete = "off";
    input.spellcheck = false;
    const error = document.createElement("span");
    error.className = "usage-config-error";
    error.dataset.configError = name;
    error.id = `usage-config-error-${name}`;
    const hintNode = document.createElement("span");
    hintNode.className = "usage-config-hint";
    hintNode.id = `usage-config-hint-${name}`;
    hintNode.textContent = hint;
    input.setAttribute("aria-describedby", `${hint ? `${hintNode.id} ` : ""}${error.id}`);
    if (type === "password") {
      const wrapper = document.createElement("span");
      wrapper.className = "usage-config-secret-wrap";
      const reveal = document.createElement("button");
      reveal.type = "button";
      reveal.className = "usage-config-reveal";
      reveal.dataset.revealSecret = name;
      reveal.textContent = t.language === "en" ? "Show" : "显示";
      reveal.title = t.language === "en" ? "Show or hide credential" : "显示或隐藏凭据";
      reveal.setAttribute("aria-label", reveal.title);
      wrapper.append(input, reveal);
      field.append(labelNode, wrapper);
    } else {
      field.append(labelNode, input);
    }
    if (hint) field.append(hintNode);
    field.append(error);
    return field;
  };

  const createConfigurationForm = (source, t) => {
    const configuration = window[STATE_KEY]?.configuration;
    const draft = configurationDraft(source.id);
    const form = document.createElement("form");
    form.className = "usage-config-form";
    form.dataset.configSource = source.id;
    form.noValidate = true;
    if (source.accountType === "api-account") {
      form.append(
        configurationField(t, { name: "baseUrl", label: t("accountBaseUrl"), value: draft.baseUrl, required: true }),
        configurationField(t, { name: "userId", label: t("accountUserId"), value: draft.userId, required: true }),
        configurationField(t, {
          name: "token", label: t("accountToken"), value: draft.token, type: "password",
          placeholder: configuration?.summary.account.configured ? t("configuredSecretHint") : t("newSecretHint"),
          hint: configuration?.summary.account.configured ? t("storedCredentialNotice") : "",
        }),
        configurationField(t, {
          name: "initialTokens", label: t("accountTokenBaseline"), value: draft.initialTokens,
          inputMode: "numeric", hint: t("tokenBaselineHint"), required: true,
        }),
      );
    } else {
      const configured = Boolean(configuration?.summary.provider.configured);
      form.append(configurationField(t, {
        name: "apiKey", label: t("apiKeySecret"), value: draft.apiKey, type: "password",
        placeholder: configured ? t("configuredSecretHint") : t("newSecretHint"),
        hint: configured ? t("storedCredentialNotice") : "",
      }));
      const baseUrlField = () => configurationField(t, {
        name: "baseUrl", label: t("apiServiceUrl"), value: draft.baseUrl,
        placeholder: "https://api.example.com", hint: t("apiServiceUrlHint"), required: true,
      });
      const usagePathField = () => configurationField(t, {
        name: "usagePath", label: t("usagePath"), value: draft.usagePath,
        placeholder: "/v1/usage", hint: t("usagePathHint"), required: true,
      });
      if (!configured) form.append(baseUrlField(), usagePathField());
      const disclosure = document.createElement("details");
      disclosure.className = "usage-config-disclosure";
      const disclosureSummary = document.createElement("summary");
      disclosureSummary.textContent = configured ? t("connectionSettings") : t("advancedSettings");
      const advanced = document.createElement("div");
      advanced.className = "usage-config-advanced";
      if (configured) advanced.append(baseUrlField(), usagePathField());
      const advancedTitle = document.createElement("div");
      advancedTitle.className = "usage-config-advanced-title";
      advancedTitle.textContent = t("responseMapping");
      advanced.append(
        configurationField(t, { name: "statusPath", label: t("statusPath"), value: draft.statusPath }),
        configurationField(t, { name: "authHeader", label: t("authHeader"), value: draft.authHeader, required: true }),
        configurationField(t, { name: "authScheme", label: t("authScheme"), value: draft.authScheme }),
        advancedTitle,
      );
      for (const [name, label] of [
        ["usageRoot", t("usageRoot")], ["statusRoot", t("statusRoot")], ["used", t("usedField")],
        ["limit", t("limitField")], ["unlimited", t("unlimitedField")], ["expiresAt", t("expiresAtField")],
        ["quotaPerUnit", t("quotaPerUnitField")], ["currency", t("currencyField")],
        ["defaultQuotaPerUnit", t("defaultQuotaPerUnit")], ["defaultCurrency", t("defaultCurrency")],
      ]) advanced.append(configurationField(t, { name, label, value: draft[name], required: true }));
      disclosure.append(disclosureSummary, advanced);
      form.append(disclosure);
    }
    const status = document.createElement("div");
    status.className = "usage-config-status";
    status.setAttribute("role", configuration?.status?.kind === "error" ? "alert" : "status");
    status.setAttribute("aria-live", "polite");
    status.dataset.kind = configuration?.status?.kind || "idle";
    status.textContent = configuration?.status?.sourceId === source.id ? configuration.status.message : "";
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "usage-config-submit";
    submit.disabled = Boolean(configuration?.pending);
    submit.textContent = configuration?.pending ? t("savingConfiguration") : t("saveConfiguration");
    form.append(status, submit);
    return form;
  };

  const validConfigurationUrl = (value) => {
    try {
      const url = new URL(value);
      const local = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname.toLowerCase());
      return !url.username && !url.password && !url.search && !url.hash && (url.protocol === "https:" || (url.protocol === "http:" && local));
    } catch { return false; }
  };

  const validateConfiguration = (sourceId, draft, t) => {
    const configuration = window[STATE_KEY]?.configuration;
    const errors = {};
    if (!String(draft.baseUrl || "").trim()) errors.baseUrl = t("requiredField");
    else if (!validConfigurationUrl(String(draft.baseUrl).trim())) errors.baseUrl = t("invalidUrl");
    const secretName = sourceId === "api-account" ? "token" : "apiKey";
    const configured = sourceId === "api-account" ? configuration?.summary.account.configured : configuration?.summary.provider.configured;
    const secret = String(draft[secretName] || "");
    if (!secret && !configured) errors[secretName] = t("requiredField");
    else if (secret && (!/^[\x21-\x7E]+$/.test(secret) || secret.length > 16384)) errors[secretName] = t("invalidCredential");
    if (sourceId === "api-account") {
      if (!/^[1-9][0-9]{0,19}$/.test(String(draft.userId || ""))) errors.userId = t("invalidUserId");
      const baseline = String(draft.initialTokens || "").trim();
      if (!/^\d+$/.test(baseline) || baseline.length > 19 || (baseline.length === 19 && baseline > "9223372036854775807")) {
        errors.initialTokens = t("invalidTokenBaseline");
      }
    } else {
      for (const name of ["usagePath", "authHeader", "usageRoot", "statusRoot", "used", "limit", "unlimited", "expiresAt", "quotaPerUnit", "currency", "defaultQuotaPerUnit", "defaultCurrency"]) {
        if (!String(draft[name] || "").trim()) errors[name] = t("requiredField");
      }
    }
    return errors;
  };

  const resumeDisplay = (t, enabled, { status, reason }) => {
    const state = !enabled ? "off" : reason === "desktop-queue-pending" ? "waiting" : reason ? "error" : status;
    const value = t({
      off: "autoResumeOff", idle: "autoResumeOn", waiting: "autoResumeWaitingValue",
      sending: "autoResumeSendingValue", queued: "autoResumeQueuedValue", sent: "autoResumeSentValue",
      error: "autoResumeError",
    }[state]);
    const description = t({
      off: "autoResumeOff", idle: "autoResumeIdle", waiting: "autoResumeWaiting",
      sending: "autoResumeSending", queued: "autoResumeQueued", sent: "autoResumeSent",
      error: "autoResumeError",
    }[state]);
    const noteKey = enabled && reason ? ({
      "desktop-send-timeout": "autoResumeTimeout", "desktop-send-unconfirmed": "autoResumeUnconfirmed",
      "desktop-queue-pending": "autoResumeQueuePending", "account-unconfirmed": "autoResumeAccountUnconfirmed",
      "desktop-request-client-unavailable": "autoResumeClientUnavailable",
      "codex-desktop-unavailable": "autoResumeClientUnavailable",
    }[reason] || "autoResumeSendFailed") : null;
    return { state, value, description, note: noteKey ? t(noteKey) : state === "queued" ? description : "" };
  };

  const createResumeSection = (t, settings, threadId, config, createSelection) => {
    const section = document.createElement("section");
    section.className = "usage-auto-resume-section";
    section.setAttribute("aria-label", t("autoResume"));
    const toggle = (key, checked) => {
      const control = document.createElement("label");
      control.className = "usage-inline-toggle";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.dataset.setting = key;
      input.checked = checked;
      input.disabled = key === "autoResume" && !threadId;
      input.setAttribute("aria-label", t(key));
      const track = document.createElement("span");
      track.className = "usage-toggle-track";
      track.setAttribute("aria-hidden", "true");
      control.append(input, track);
      return control;
    };
    const title = document.createElement("div");
    title.className = "usage-detail-row";
    title.title = t("pinResumeHint");
    const pin = createSelection("session", { id: "autoResume", label: t("autoResume"), hint: title.title });
    pin.querySelector("input").setAttribute("aria-label", t("pinResume"));
    title.append(pin, toggle("autoResume", config.enabled));
    const note = document.createElement("div");
    note.setAttribute("role", "status");
    section.append(title, note);
    const field = document.createElement("label");
    field.className = "usage-auto-resume-field";
    field.title = t("autoResumeMessageHint");
    const fieldLabel = document.createElement("span");
    fieldLabel.className = "usage-auto-resume-label";
    fieldLabel.textContent = t("autoResumeMessage");
    const messageInput = document.createElement("input");
    messageInput.type = "text";
    messageInput.className = "usage-auto-resume-message";
    messageInput.dataset.settingText = "autoResumeMessage";
    messageInput.maxLength = MAX_AUTO_RESUME_MESSAGE_LENGTH;
    messageInput.value = config.message;
    messageInput.disabled = !threadId;
    messageInput.placeholder = AUTO_RESUME_DEFAULT_MESSAGE;
    messageInput.autocomplete = "off";
    messageInput.setAttribute("aria-label", t("autoResumeMessage"));
    field.append(fieldLabel, messageInput);
    section.append(field);
    if (!config.enabled && settings.autoResumeThreads[threadId] && Object.keys(settings.autoResumeThreads).length >= 128) {
      const forget = document.createElement("button");
      forget.type = "button";
      forget.className = "usage-config-trigger";
      forget.dataset.forgetResumeThread = threadId;
      forget.textContent = t("forgetResumeThread");
      section.append(forget);
    }
    const shared = toggle("autoResumeSharedMessage", settings.autoResumeSharedMessage);
    shared.classList.add("usage-shared-resume");
    shared.title = t("autoResumeSharedHint");
    const sharedLabel = document.createElement("span");
    sharedLabel.textContent = t("autoResumeSharedMessage");
    shared.prepend(sharedLabel);
    section.append(shared);
    return section;
  };

  // Update the switch and delivery feedback without disturbing the message editor.
  const updateResumeStatus = (section, t, resume) => {
    const { state, description, note } = resume;
    const title = section.firstElementChild;
    const control = title.querySelector(".usage-inline-toggle");
    const input = control.querySelector("input");
    const feedback = title.nextElementSibling;
    const tooltip = t("autoResume") + " · " + (note || description) + "\n" + t.metricHint("autoResume", "session");
    if (section.dataset.resumeState === state && control.title === tooltip) return;
    section.dataset.resumeState = state;
    input.setAttribute("aria-description", note || description);
    input.title = control.title = tooltip;
    feedback.className = note ? state === "error" ? "usage-auto-resume-error" : "usage-auto-resume-note" : "";
    feedback.hidden = !note;
    setText(feedback, note);
  };

  function createStatusLight(code, t, hint) {
    const status = document.createElement("span");
    status.className = "usage-status";
    status.dataset.status = code;
    const label = t(code === "rate-limited" ? "rateLimited" : code);
    status.title = hint || label;
    status.setAttribute("aria-label", label);
    return status;
  }

  const FEED_KEY = "codex-usage-monitor-feed";
  let feedTab = "news";
  try { if (localStorage.getItem(FEED_KEY) === "topics") feedTab = "topics"; } catch {}

  function selectFeed(tab) {
    if (tab === feedTab) return;
    feedTab = tab;
    forEachHost((host, usage) => render(host, usage, false, { refresh: true }));
    ensure();
  }
  // Mirrors and revised estimates share the original public post ID.
  const READ_RESETS_KEY = "codex-usage-monitor-read-resets";
  const resetIds = value => (value || "").split(",").filter(id => /^\d{6,24}$/.test(id)).slice(-16);
  let readResets = [];
  try { readResets = resetIds(localStorage.getItem(READ_RESETS_KEY)); } catch {}
  function updateResetAlert(host, note, t) {
    const button = host.shadowRoot.querySelector(".usage-reset-alert");
    const id = note && !note.stale && note.sourceUrl.split("/").pop();
    if (!id || readResets.includes(id)) {
      if (!button.hidden) button.hidden = true;
      return;
    }
    const credit = note.kind === "banked";
    const hint = t("viewResetAlert", { notice: t(credit ? "creditAnnounced" : "resetAnnounced") });
    if (button.title !== hint) {
      button.title = hint;
      button.setAttribute("aria-label", hint);
      setText(button.querySelector("span"), t(credit ? "creditAlert" : "resetAlert"));
    }
    if (button.hidden) button.hidden = false;
  }
  function markResetRead(note) {
    const id = note.sourceUrl.split("/").pop();
    readResets = [...readResets, id].slice(-16);
    try { localStorage.setItem(READ_RESETS_KEY, readResets.join(",")); } catch {}
    forEachHost(updateCountdowns);
  }
  const syncStorage = event => {
    if (event.key === FEED_KEY) selectFeed(event.newValue === "topics" ? "topics" : "news");
    if (event.key === READ_RESETS_KEY) {
      readResets = resetIds(event.newValue);
      forEachHost(updateCountdowns);
    }
  };
  function feedTabs(t) {
    const tabs = document.createElement("span");
    tabs.className = "usage-feed-tabs";
    for (const key of ["news", "topics"]) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.feedTab = key;
      button.textContent = t(key === "topics" ? "hotTopics" : "dailyNews");
      button.setAttribute("aria-pressed", String(feedTab === key));
      button.onclick = event => {
        event.stopPropagation();
        if (feedTab === key) return;
        const root = button.getRootNode();
        try { localStorage.setItem(FEED_KEY, key); } catch {}
        selectFeed(key);
        root.querySelector('[data-feed-tab="' + key + '"]')?.focus({ preventScroll: true });
      };
      tabs.append(button);
    }
    return tabs;
  }

  function topicHint(item, t) {
    const { change } = item;
    const trend = change == null ? "" : change === "new" ? t("topicsNew") :
      change === 0 ? t("topicsSame") : (change > 0 ? "↑ " : "↓ ") + Math.abs(change);
    return [
      t("topicsRank", { value: item.rank }) + (trend ? " · " + trend : ""),
      item.sourceCount != null && t("topicsSources") + " · " + item.sourceCount,
      item.signalCount != null && t("topicsSignals") + " · " + item.signalCount,
      item.participantCount != null && t("topicsParticipants") + " · " + item.participantCount,
      item.latestAt && t("topicsLatest") + " · " + formatActivityTime(item.latestAt, t.language),
      t("newsOrigin") + " · " + (item.source || "AIHOT"),
    ].filter(Boolean).join("\n");
  }

  function populateNews(date, list, daily, t, topics = false) {
    if (!daily?.items.length) {
      date.hidden = list.tagName === "OL";
      list.textContent = t(daily?.refreshing || (topics && !daily?.checkedAt && !daily?.stale)
        ? "feedLoading" : daily?.stale ? (topics ? "topicsUnavailable" : "newsUnavailable") : "noNews");
      return;
    }
    date.hidden = false;
    const provider = daily.provider === "60s" ? t("newsSource") : daily.provider;
    const count = t(daily.items.length === 1 ? "newsCountOne" : "newsCount", { count: daily.items.length });
    const prefix = daily.stale ? t("cachedNews") + " " : "";
    if (topics) {
      const stamp = daily.checkedAt ? formatActivityTime(daily.checkedAt, t.language) : "--";
      date.dateTime = daily.checkedAt ? new Date(daily.checkedAt).toISOString() : "";
      date.textContent = prefix + t("topicsTime", { value: stamp.slice(-5) });
      date.title = "AIHOT · " + t("topicsTime", { value: stamp });
    } else {
      date.dateTime = daily.date;
      date.textContent = prefix + daily.date.slice(5) + " · " + (t.language === "en" && list.tagName !== "OL" ? daily.items.length : count);
      date.title = daily.date + " · " + provider;
    }
    date.setAttribute("aria-label", prefix + date.title + " · " + count);
    for (const [index, item] of daily.items.entries()) {
      const row = document.createElement(list.tagName === "OL" ? "li" : "div");
      row.className = "usage-news-row";
      const number = document.createElement("span");
      number.className = "usage-news-number";
      number.textContent = String(topics ? item.rank : index + 1).padStart(2, "0");
      const entry = document.createElement(item.url ? "a" : "span");
      entry.className = "usage-news-item";
      entry.textContent = item.title;
      entry.title = topics ? topicHint(item, t) : [
        item.summary && t("newsSummary") + " · " + item.summary,
        item.category && t("newsCategory") + " · " + item.category,
        item.importance != null && t("newsImportance") + " · " + item.importance,
        item.reason && t("newsReason") + " · " + item.reason,
        t("newsOrigin") + " · " + (item.source || provider),
      ].filter(Boolean).join("\n");
      if (item.url) {
        entry.href = item.url;
        entry.target = "_blank";
        entry.rel = "noreferrer";
      }
      row.append(number, entry);
      list.append(row);
    }
  }

  function closeNews(host, restoreFocus = false) {
    if (!host.dataset.newsOpen) return;
    const trigger = host.dataset.newsOpen === "tibo" ? ".usage-tibo-expand" : ".usage-news-expand";
    delete host.dataset.newsOpen;
    host.shadowRoot.querySelector(".usage-news-reader")?.remove();
    if (restoreFocus) {
      ensure();
      const button = host.shadowRoot.querySelector(trigger) || host.shadowRoot.querySelector(".usage-summary");
      button?.focus({ preventScroll: true });
    }
  }

  // Pin the edition being read. The live ranking and initially empty feeds can still arrive.
  function updateReader(reader, source, t) {
    for (const part of reader.querySelectorAll("[data-reader-feed]")) {
      const topics = part.dataset.readerFeed === "topics";
      const feed = topics ? source?.hotTopics : source?.dailyNews;
      const list = part.querySelector("ol");
      if (!topics && list.querySelector(".usage-news-item")) continue;
      const version = topics && topicEditions.get(feed?.items);
      const state = [feed?.checkedAt, feed?.refreshing, feed?.stale, t.language].join("/");
      if (part._state === state && part._version === version && (topics || !feed?.items.length)) continue;
      const top = list.scrollTop;
      list.replaceChildren();
      populateNews(part.querySelector("time"), list, feed, t, topics);
      list.scrollTop = top;
      part._state = state;
      part._version = version;
    }
  }
  function openReader(host, t, activity) {
    if (host.dataset.newsOpen || host.dataset.open !== "true") return;
    const reader = document.createElement("section");
    reader.className = "usage-news-reader";
    reader.tabIndex = -1;
    reader.setAttribute("aria-label", activity ? t("latestFromTibo") : t("dailyNews") + " · " + t("hotTopics"));
    reader.innerHTML = '<button type="button" class="usage-settings-trigger usage-news-back"></button>';
    const back = reader.querySelector("button");
    back.textContent = "← " + t("back");
    back.onclick = () => closeNews(host, true);
    let focus;
    if (activity) {
      // Keep the post and its validated link together while the underlying feed refreshes.
      reader.classList.add("usage-tibo-reader");
      const header = document.createElement("header");
      const title = document.createElement("strong");
      title.textContent = t("latestFromTibo");
      header.append(back, title, activity.head.querySelector(".usage-tibo-meta").cloneNode(true));
      focus = activity.body.cloneNode(true);
      focus.className = "usage-tibo-reading";
      reader.append(header, focus);
    } else {
      for (const key of ["news", "topics"]) {
        const part = document.createElement("section");
        part.dataset.readerFeed = key;
        part.innerHTML = '<header><strong></strong><time></time></header><ol class="usage-news-list" tabindex="0"></ol>';
        const label = t(key === "topics" ? "hotTopics" : "dailyNews");
        part.querySelector("strong").textContent = label;
        part.querySelector("ol").setAttribute("aria-label", label);
        reader.append(part);
      }
      updateReader(reader, window[STATE_KEY].usage.sources["reset-forecast"], t);
      focus = reader.querySelector('[data-reader-feed="' + feedTab + '"] ol');
    }
    reader.addEventListener("click", event => event.stopPropagation());
    host.shadowRoot.querySelector(".usage-popover").append(reader);
    host.dataset.newsOpen = activity ? "tibo" : "feeds";
    ensure();
    focus.focus({ preventScroll: true });
  }

  function createResetMethod(source, t) {
    const method = document.createElement("div");
    method.className = "usage-reset-method";
    const note = source?.resetNotice;
    const kind = note?.kind ?? source?.resetMethod;
    const type = t("resetMethod", { value: t(kind === "banked" ? "resetMethodBanked"
      : kind === "forced" ? "resetMethodForced" : "resetMethodUnknown") });
    if (!note) {
      method.textContent = type;
      method.title = t("resetMethodHint");
      return method;
    }
    const range = (start, end, dates = false) => {
      if (!start && !end) return "";
      const label = time => formatActivityTime(time, t.language).slice(0, dates ? 5 : 11);
      const a = label(start || end);
      if (!end || !start || end === start) return a;
      // Date-only windows end at the next local midnight in the publisher's time zone.
      const b = label(dates ? end - 1 : end);
      return a === b ? a : a + "–" + (a.slice(0, 5) === b.slice(0, 5) ? b.slice(6) : b);
    };
    const { from, through, precision, estimateFrom, estimateThrough } = note;
    const announced = precision === "unknown" ? "" : range(from, through);
    const estimate = range(estimateFrom, estimateThrough);
    const timing = !announced ? t("resetUnscheduled") : precision === "deadline" ? t("resetDeadline", { time: announced })
      : precision === "approximate" ? t("resetApproximate", { time: announced })
      : precision === "date" ? range(from, through, true) : announced;
    const heading = document.createElement("span");
    heading.className = "usage-reset-notice-label";
    heading.textContent = t(kind === "banked" ? "creditAnnounced" : "resetAnnounced") + (note.stale ? " · " + t("cachedNews") : "");
    const time = document.createElement("span");
    time.className = "usage-reset-notice-time";
    time.textContent = estimate ? t("resetEstimate", { time: estimate }) : timing;
    method.dataset.notice = kind;
    method.dataset.until = String(Math.min(note.expiresAt, estimateThrough || Infinity));
    method.toggleAttribute("data-cached", note.stale);
    method.title = heading.title = time.title = [
      note.originalText && "Tibo · " + note.originalText, type,
      announced && precision === "date" && t("resetDateOnly"),
      announced ? t(precision === "deadline" ? "resetBy" : precision === "approximate" ? "resetAround" : "resetLocalTime") + " · " + announced : timing,
      estimate && t("resetModelTime") + " · " + estimate, note.reason,
      [t("newsOrigin"), note.provider, note.stale && t("cachedNews")].filter(Boolean).join(" · "),
      note.corroborated && t("resetAlsoSeen"), t("resetPending"),
    ].filter(Boolean).join("\n");
    method.append(heading, time);
    return method;
  }

  function createDigests(source, t) {
    const { latestActivity: post } = source;
    const icon = (size, path) => `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
    const container = document.createElement("div");
    container.className = "usage-digests";
    const section = (label, request, refreshing, hasContent, stale, failure) => {
      const article = document.createElement("article");
      article.className = "usage-digest usage-region";
      const code = refreshing ? "loading" : !hasContent ? "unavailable" : stale ? "stale" : "ready";
      article.dataset.status = code;
      const head = document.createElement("div");
      head.className = "usage-column-title usage-digest-head";
      const title = document.createElement("span");
      title.className = "usage-digest-title";
      title.append(createStatusLight(code, t, code === "unavailable" && stale ? t(failure) : null),
        request === "refreshForecast" ? label : feedTabs(t));
      const refresh = document.createElement("button");
      refresh.type = "button";
      refresh.className = "usage-digest-refresh";
      refresh.innerHTML = icon(12, "M13.25 6a5.6 5.6 0 1 0 .05 3.8M13.25 2.2V6H9.45");
      refresh.title = t(request);
      refresh.setAttribute("aria-label", refresh.title);
      refresh.disabled = !!refreshing;
      refresh.addEventListener("click", event => {
        event.stopPropagation();
        const state = window[STATE_KEY];
        if (state) state[request] = true;
      });
      head.append(title, refresh);
      const body = document.createElement("div");
      body.className = "usage-digest-scroll";
      body.tabIndex = 0;
      body.setAttribute("role", "region");
      body.setAttribute("aria-label", label);
      article.append(head, body);
      container.append(article);
      return { article, head, body };
    };
    const addExpand = (part, tibo = false) => {
      const expand = document.createElement("button");
      expand.type = "button";
      expand.className = tibo ? "usage-tibo-expand" : "usage-news-expand";
      expand.title = t(tibo ? "expandTibo" : "expandNews");
      expand.setAttribute("aria-label", expand.title);
      expand.innerHTML = icon(10, "M2 9.5V14h4.5M2 14l4.6-4.6M9.5 2H14v4.5M14 2l-4.6 4.6");
      expand.onclick = event => {
        event.stopPropagation();
        openReader(expand.getRootNode().host, t, tibo ? part : null);
      };
      part.head.append(expand);
    };
    const loading = source.refreshing || (!post && source.status === "loading");
    const savedActivity = post?.stale || (!post?.provider && source.status !== "ready");
    const activity = section(t("latestFromTibo"), "refreshForecast", loading, post, savedActivity, "activityUnavailable");
    activity.article.classList.add("usage-tibo-activity");
    const text = document.createElement("div");
    text.className = "usage-tibo-activity-text";
    text.textContent = (t.language === "en" && post?.originalText) || post?.text
      || t(loading ? "feedLoading" : source.status === "ready" ? "noActivity" : "activityUnavailable");
    activity.body.append(text);
    if (post) {
      addExpand(activity, true);
      text.dataset.post = "";
      const link = document.createElement("a");
      link.href = post.sourceUrl;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.textContent = t("openX");
      if (savedActivity) {
        const cached = document.createElement("small");
        cached.textContent = t("cachedNews");
        activity.body.append(cached);
      }
      const time = document.createElement("time");
      time.dateTime = new Date(post.createdAt).toISOString();
      time.textContent = formatActivityTime(post.createdAt, t.language);
      time.title = text.title = [t("publishedAt", { value: time.textContent }),
        t("newsOrigin") + " · " + (post.provider || "Codex Reset Observatory"),
        post.originalText !== text.textContent && post.originalText].filter(Boolean).join("\n");
      time.className = "usage-tibo-activity-time";
      const meta = document.createElement("span");
      meta.className = "usage-tibo-meta";
      meta.append(link, time);
      activity.head.append(meta);
    }
    const topics = feedTab === "topics";
    const daily = topics ? source.hotTopics : source.dailyNews;
    const pending = topics && !daily?.checkedAt && !daily?.stale && !daily?.items.length;
    const news = section(t(topics ? "hotTopics" : "dailyNews"), topics ? "refreshTopics" : "refreshNews",
      pending || daily?.refreshing, daily?.items.length, daily?.stale, topics ? "topicsUnavailable" : "newsUnavailable");
    news.body.dataset.feed = feedTab;
    news.article.classList.add("usage-ai-daily");
    news.article.lang = t.language;
    news.article.toggleAttribute("data-cached", !!(source.dailyNews?.stale || source.hotTopics?.stale));
    addExpand(news);
    const date = document.createElement("time");
    populateNews(date, news.body, daily, t, topics);
    news.head.append(date);
    return container;
  }

  const columnSnapshots = new WeakMap();
  function updateRow({ row, input, value }, metric, t) {
    const text = metric.value || "--";
    const hint = metric.hint || "";
    setSpeedTone(value, metric);
    setMetricTitle(row, hint);
    if (input.getAttribute("aria-description") !== hint) input.setAttribute("aria-description", hint);
    if (["primaryRemaining", "secondaryRemaining"].includes(metric.id) && Number(metric.resetsAt) > 0) {
      let reset = value.querySelector(".usage-detail-reset");
      if (!reset) {
        reset = document.createElement("span");
        reset.className = "usage-detail-reset";
        value.replaceChildren(reset, document.createTextNode(""));
      }
      reset.dataset.resetAt = metric.resetsAt;
      if (value.lastChild.data !== text) value.lastChild.data = text;
    } else if (metric.id === "primaryReset") {
      value.dataset.resetAt = metric.resetsAt || 0;
    } else if (row.closest(".usage-comparison")) {
      setComparisonValue(value, text.replace(/\s*tok\/s$/, ""));
    } else setText(value, text);
    setMetricTitle(value, metric.id === "lastModel" && text !== "--"
      ? `${text}\n${hint}` : hint || metric.detail || value.textContent);
  }
  const emptySession = normalizeSource({ id: "session", label: "本会话", accountType: "session", status: "unavailable" }, "session");
  const render = (host, value, forceColumns = false, { refresh, threadChanged } = {}) => {
    if (!host?.shadowRoot) return;
    const usage = normalizeUsage(value);
    const settings = loadSettings();
    if (host.id === HOST_ID && settings.autoResume && usage.currentThreadId && !settings.autoResumeThreads[usage.currentThreadId]) {
      settings.autoResumeThreads[usage.currentThreadId] = {
        enabled: true,
        message: normalizeAutoResumeMessage(settings.autoResumeMessage),
      };
      settings.autoResume = false;
      if (!saveSettings(settings, { key: "legacyResume", threadId: usage.currentThreadId })) {
        delete settings.autoResumeThreads[usage.currentThreadId];
        settings.autoResume = true;
      }
    }
    const currentAutoResume = autoResumeForThread(settings, usage.currentThreadId);
    const t = createTranslator(settings.englishUi ? "en" : "zh");
    const resume = resumeDisplay(t, currentAutoResume.enabled, usage.autoResume);
    const now = Date.now();
    const apiKeySource = Object.values(usage.sources).find((item) => item.accountType === "api-key")
      || normalizeSource({ id: "api-key", label: "API Key", accountType: "api-key", status: "unavailable", error: "未配置 API key" }, "api-key");
    const sources = [
      usage.sources.session || emptySession,
      usage.sources.official || normalizeSource({ id: "official", label: "官方订阅", accountType: "subscription", status: "unavailable" }, "official"),
      usage.sources["reset-forecast"] || normalizeSource({ id: "reset-forecast", label: "重置概率预测（仅供参考）", accountType: "forecast", status: "unavailable", error: "重置概率预测接口暂不可用" }, "reset-forecast"),
      usage.sources["api-account"] || normalizeSource({ id: "api-account", label: "API 账户", accountType: "api-account", status: "unavailable", error: "未配置 API 账户令牌" }, "api-account"),
      { ...apiKeySource, label: "API Key" },
    ].map(selectableSource).map((source) => {
      const localizedStatus = source.status === "loading" ? t("loading") : source.status === "ready" ? t("ready")
        : source.status === "stale" ? t("stale") : source.status === "rate-limited" ? t("rateLimited")
          : source.status === "error" ? t("error") : t("unavailable");
      return {
        ...source,
        label: source.id === "session" ? t("session")
          : source.id === "official" ? t("official")
          : source.id === "reset-forecast" ? t("resetForecast")
          : source.accountType === "api-account" ? t("apiAccount")
            : source.accountType === "api-key" ? t("apiKey") : source.label,
        metrics: source.metrics.map((metric) => {
          const origin = metric.origin || metric;
          const timed = source.id === "session" && timedSessionIds.has(origin.id)
            ? timedReading(metric.id, origin, t, now) : null;
          const value = timed ? timed.value : metric.id === "autoResume" ? resume.value
            : metric.id === "requestStatus" ? localizedStatus
            : metric.id === "todayCredits" && metric.estimated && metric.exactCredits != null
              ? t("estimatedCredits", { value: metric.value })
            : ["freeResetCount", "currentStreakDays", "longestStreakDays"].includes(metric.id) ? t.subscriptionCount(metric.id, metric.value)
            : metric.exactTokens != null ? formatLocalizedTokenUnit(metric.exactTokens, t.language) + (metric.incomplete ? "+" : "")
            : metric.id.endsWith("Tokens") ? formatLocalizedTokenUnit(metric.value, t.language)
              : metric.value;
          let hint = timed?.hint ?? t.metricHint(metric.id, source.accountType, origin);
          if (source.id === "official" && metric.resetsAt > 0) {
            hint = t("resetsAt", { value: formatReset(metric.resetsAt) }) + "\n" + hint;
          }
          return {
            ...metric,
            value,
            label: t.metric(metric.id, metric.label),
            previous: timed?.previous,
            idle: timed?.idle,
            hint,
            display: `${t.compact(metric.id, metric.label)} ${value || "--"}`,
          };
        }),
      };
    });
    let settingsChanged = false;
    if (settings.unifiedMetricsVersion < 2) {
      if (Object.prototype.hasOwnProperty.call(settings.metrics, "official")) {
        const legacyOfficial = settings.metrics.official;
        if (!Object.prototype.hasOwnProperty.call(settings.metrics, "session")) {
          settings.metrics.session = legacyOfficial.filter((id) => SESSION_METRIC_IDS.has(id));
        }
        settings.metrics.official = legacyOfficial.filter((id) => !SESSION_METRIC_IDS.has(id));
        settings.metricOrder = [...new Set(settings.metricOrder.map((key) =>
          key.startsWith("official:") && SESSION_METRIC_IDS.has(key.slice(9)) ? `session:${key.slice(9)}` : key))];
      }
      settings.unifiedMetricsVersion = 2;
      settingsChanged = true;
    }
    const preferenceKeys = selectionPreferenceKeys(sources, settings);
    const preferenceSet = new Set(preferenceKeys);
    const normalizedOrder = [
      ...(settings.metricOrder || []).filter((key) => preferenceSet.has(key)),
      ...preferenceKeys.filter((key) => !(settings.metricOrder || []).includes(key)),
    ];
    if (JSON.stringify(settings.metricOrder) !== JSON.stringify(normalizedOrder)) {
      settings.metricOrder = normalizedOrder;
      settingsChanged = true;
    }
    let selected = orderedSelectedMetrics(sources, settings);
    const selectedLimit = selectedMetricLimit(settings);
    if (selected.length > selectedLimit) {
      selected = selected.slice(0, selectedLimit);
      settings.metricOrder = selected.map((item) => item.key);
      for (const source of sources) {
        settings.metrics[source.id] = selected.filter((item) => item.source.id === source.id).map((item) => item.metric.id);
      }
      settingsChanged = true;
    }
    if (settingsChanged) {
      const previous = loadSettings();
      saveSettings(settings, { key: "layout", base: JSON.stringify([previous.metricOrder, previous.metrics, previous.minimalMode]) });
    }
    // Changing the available toolbar gap should only reveal or hide the tail.
    host.dataset.density = settings.minimalMode
      ? selected.length >= 9 ? "packed" : "normal"
      : selected.length >= 7 ? "packed" : selected.length >= 5 ? "dense" : "normal";
    host.dataset.minimal = String(settings.minimalMode);
    const shadow = host.shadowRoot;
    const refreshRing = shadow.querySelector(".usage-refresh-ring");
    if (refreshRing) {
      refreshRing.hidden = !settings.countdownVisualization;
      refreshRing.title = t("refreshHint");
    }
    const summaryRoot = shadow.querySelector(".usage-summary-items");
    if (summaryRoot) {
      const items = selected.length ? selected : [{ source: null, metric: { display: t("usageUnavailable") } }];
      const reusable = refresh && !threadChanged && items.length === summaryRoot.children.length && items.every(({ source, metric }, index) =>
        summaryRoot.children[index].dataset.source === source?.id && summaryRoot.children[index].dataset.metric === metric.id);
      const renderedItems = items.map(({ source, metric }, index) => {
        const item = reusable ? summaryRoot.children[index] : document.createElement("span");
        setSpeedTone(item, metric);
        if (!reusable) item.className = "usage-summary-item";
        if (!reusable && metric.id === "autoResume") {
          item.classList.add("usage-summary-auto-resume");
          if (!settings.minimalMode) item.append(document.createTextNode(t.compact("autoResume", metric.label)));
          const toggle = document.createElement("label");
          toggle.className = "usage-inline-toggle usage-summary-toggle";
          toggle.dataset.summarySetting = "autoResume";
          const toggleInput = document.createElement("input");
          toggleInput.type = "checkbox";
          toggleInput.dataset.setting = "autoResume";
          toggleInput.dataset.summarySetting = "autoResume";
          toggleInput.setAttribute("aria-label", t("autoResume"));
          const track = document.createElement("span");
          track.className = "usage-toggle-track";
          track.setAttribute("aria-hidden", "true");
          toggle.append(toggleInput, track);
          item.append(toggle);
        }
        if (metric.id === "autoResume") {
          const toggleInput = item.querySelector("input");
          toggleInput.checked = currentAutoResume.enabled;
          toggleInput.disabled = !usage.currentThreadId;
        } else if (metric.id === "primaryReset") {
          item.dataset.resetAt = metric.resetsAt || 0;
        } else setText(item, summaryDisplay(metric, settings.minimalMode, host.dataset.density));
        if (source) {
          if (!reusable) {
            item.dataset.source = source.id;
            item.dataset.metric = metric.id;
          }
          const title = metric.id === "primaryReset" ? metric.hint
            : summaryTooltip(source.label, metric.label, metric.value, metric.hint);
          setMetricTitle(item, title);
        }
        return item;
      });
      if (!reusable) summaryRoot.replaceChildren(...renderedItems);
    }
    shadow.querySelector(".usage-summary")?.setAttribute("aria-label", t("displayedItems", { count: selected.length }));
    shadow.querySelector(".usage-popover")?.setAttribute("aria-label", t("displaySettings"));
    const columns = shadow.querySelector(".usage-columns");
    const editing = shadow.activeElement?.closest?.(".usage-config-form,.usage-auto-resume-field");
    if (columns && (forceColumns || !editing || refresh)) {
      const visibleSources = settings.showApiColumns ? sources
        : sources.filter(source => !["api-account", "api-key"].includes(source.accountType));
      host.dataset.apiColumns = String(settings.showApiColumns);
      host.dataset.columnCount = String(visibleSources.length);
      columns.style.setProperty("--usage-column-count", String(visibleSources.length));
      const selectedKeys = new Set(selected.map((item) => `${item.source.id}:${item.metric.id}`));
      const createSelection = (sourceId, metric) => {
        const checked = selectedKeys.has(metricSelectionKey(sourceId, metric.id));
        const select = document.createElement("label");
        select.className = "usage-detail-select";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.dataset.source = sourceId;
        input.dataset.metric = metric.id;
        if (metric.hint) input.setAttribute("aria-description", metric.hint);
        input.checked = checked;
        const canSwap = otherTotal(metric.id) && selectedKeys.has(metricSelectionKey(sourceId, otherTotal(metric.id)));
        input.disabled = !checked && !canSwap && selected.length >= selectedLimit;
        const label = document.createElement("span");
        label.className = "usage-detail-label";
        label.textContent = metric.label;
        select.append(input, label);
        return select;
      };
      // Keep other columns live while the user types. Ordinary usage refreshes
      // should not remove unrelated controls or restart their hover timers.
      const partial = refresh && !settingsChanged && columns.querySelectorAll(".usage-column").length === visibleSources.length &&
        visibleSources.every((source, index) => columns.children[index].dataset.source === source.id);
      let restoreDigests;
      const refreshed = visibleSources.map((source, index) => {
        const previous = columns.children[index];
        const editingHere = partial && editing && previous.contains(editing);
        if (editingHere && source.id !== "session") {
          columnSnapshots.delete(previous);
          return null;
        }
        const metrics = source.metrics.filter(metric => metric.id !== "autoResume");
        const configurationOpen = window[STATE_KEY]?.configuration?.openSourceId === source.id;
        const topics = feedTab === "topics";
        const daily = topics ? source.hotTopics : source.dailyNews;
        const edition = (topics ? topicEditions : newsEditions).get(daily?.items);
        const layout = JSON.stringify([
          source.label, source.status, source.error, source.refreshing, source.latestActivity, source.resetMethod, source.resetNotice, source.accountType,
          source.accountType === "forecast" && [feedTab, daily?.date, daily?.checkedAt, daily?.provider, daily?.refreshing, daily?.stale,
            !!(source.dailyNews?.stale || source.hotTopics?.stale)],
          configurationOpen, metrics.map(metric => [metric.id, metric.label]),
          source.id === "session" ? [usage.currentThreadId, currentAutoResume, settings.autoResumeSharedMessage] : null, [...selectedKeys],
        ]);
        // Keep the row and its hit target mounted. Values and precise per-agent
        // details can change independently, even when rounded totals are equal.
        const last = partial && columnSnapshots.get(previous);
        if (last && last.layout === layout && last.edition === edition) {
          if (!configurationOpen) metrics.forEach((metric, i) => {
            const old = last.metrics[i];
            if (metric.value !== old.value || metric.hint !== old.hint || metric.running !== old.running ||
                metric.idle !== old.idle || metric.previous !== old.previous ||
                metric.detail !== old.detail || metric.resetsAt !== old.resetsAt) {
              updateRow(last.nodes.get(metric.id), metric, t);
            }
          });
          last.metrics = metrics;
          return null;
        }
        const snapshot = { layout, edition, metrics, nodes: new Map() };
        const column = document.createElement("section");
        columnSnapshots.set(column, snapshot);
        column.className = "usage-column";
        column.dataset.status = source.status;
        column.dataset.source = source.id;
        const region = document.createElement("div");
        region.className = "usage-region";
        column.append(region);
        const title = document.createElement("div");
        title.className = "usage-column-title";
        const status = createStatusLight(source.status, t, source.error);
        const heading = document.createElement("span");
        heading.className = "usage-column-heading";
        heading.textContent = source.label;
        title.append(status, heading);
        const configurable = ["api-account", "api-key"].includes(source.accountType);
        if (configurable) {
          const configure = document.createElement("button");
          configure.type = "button";
          configure.className = "usage-config-trigger";
          configure.dataset.configureSource = source.id;
          configure.textContent = configurationOpen ? t("back") : t("configure");
          configure.setAttribute("aria-expanded", String(configurationOpen));
          title.append(configure);
        }
        const createRows = (metrics) => {
          const rows = document.createElement("div");
          rows.className = "usage-column-rows";
          const children = new Map();
          for (const metric of metrics) {
            const row = document.createElement("div");
            row.className = "usage-detail-row";
            if (source.id === "official" && ["freeResetCount", "todayTokens", "creditsBalance", "currentStreakDays"].includes(metric.id)) {
              row.classList.add("usage-group-start");
            }
            const select = createSelection(source.id, metric);
            const metricValueNode = document.createElement("span");
            metricValueNode.className = "usage-detail-value";
            if (metric.id === "executionTime") metricValueNode.dataset.durationValue = "true";
            row.append(select, metricValueNode);
            const nodes = { row, input: select.querySelector("input"), value: metricValueNode };
            updateRow(nodes, metric, t);
            snapshot.nodes.set(metric.id, nodes);
            children.set(metric.id, row);
          }
          if (source.id === "session") rows.append(createComparison(children, t));
          rows.append(...children.values());
          return rows;
        };
        if (configurationOpen) {
          region.append(title, createConfigurationForm(source, t));
          return column;
        }
        region.append(title, createRows(metrics));
        if (source.accountType === "forecast") {
          const method = createResetMethod(source, t);
          const digests = createDigests(source, t);
          region.append(method);
          column.append(digests);
          // Keep the two reading positions independent, even if another column is rebuilt.
          const oldBodies = previous?.querySelectorAll(".usage-digest-scroll");
          if (oldBodies?.length) {
            const positions = host._feedScroll ||= {};
            for (const node of oldBodies) positions[node.dataset.feed || "post"] = node.scrollTop;
            restoreDigests = () => digests.querySelectorAll(".usage-digest-scroll").forEach((node, i) => {
              const content = body => body.querySelector(".usage-tibo-activity-text")?.textContent ?? body.textContent;
              const key = node.dataset.feed || "post";
              if (positions[key] && (node.dataset.feed || content(node) === content(oldBodies[i]))) node.scrollTop = positions[key];
            });
          }
        }
        if (source.id === "official") {
          const footer = document.createElement("div");
          footer.className = "usage-column-footer";
          const switches = document.createElement("div");
          switches.className = "usage-mode-switches";
          for (const [setting, labelText] of [
            ["minimalMode", t("minimalMode")],
            ["countdownVisualization", t("countdownVisualization")],
            ["refreshEvery30Seconds", t("refreshEvery30Seconds")],
            ["englishUi", t("englishUi")],
            ["updateNotifications", t("updateNotifications")],
            ["showApiColumns", t("showApiColumns")],
            ["showHourlyActivity", t("showHourlyActivity")],
            ["showUsageDashboard", t("showUsageDashboard")],
          ]) {
            const toggle = document.createElement("label");
            toggle.className = "usage-mode-toggle";
            if (setting === "updateNotifications") toggle.title = t("updateHint");
            const toggleLabel = document.createElement("span");
            toggleLabel.textContent = labelText;
            const toggleInput = document.createElement("input");
            toggleInput.type = "checkbox";
            toggleInput.dataset.setting = setting;
            toggleInput.checked = Boolean(settings[setting]);
            toggleInput.setAttribute("aria-label", labelText);
            const track = document.createElement("span");
            track.className = "usage-toggle-track";
            track.setAttribute("aria-hidden", "true");
            toggle.append(toggleLabel, toggleInput, track);
            switches.append(toggle);
          }
          switches.hidden = host.dataset.settingsOpen !== "true";
          const meta = document.createElement("div");
          meta.className = "usage-column-meta";
          const settingsTrigger = document.createElement("button");
          settingsTrigger.type = "button";
          settingsTrigger.className = "usage-settings-trigger";
          settingsTrigger.dataset.toggleSettings = "true";
          settingsTrigger.textContent = t("settings");
          settingsTrigger.setAttribute("aria-expanded", String(host.dataset.settingsOpen === "true"));
          const maximum = document.createElement("span");
          maximum.textContent = settings.minimalMode
            ? t("minimalMaximum", { count: MAX_MINIMAL_SELECTED_METRICS })
            : t("maximum", { count: MAX_SELECTED_METRICS });
          const separator = document.createElement("span");
          separator.setAttribute("aria-hidden", "true");
          separator.textContent = "·";
          const countdown = document.createElement("span");
          countdown.className = "usage-refresh-countdown";
          countdown.title = t("refreshHint");
          countdown.textContent = t("refreshIn", { seconds: "--" });
          const actions = document.createElement("div");
          actions.className = "usage-column-actions";
          actions.append(settingsTrigger);
          const hints = document.createElement("div");
          hints.className = "usage-column-hints";
          hints.append(maximum, separator, countdown);
          meta.append(actions, hints);
          footer.append(switches, meta);
          region.append(footer);

          const brand = document.createElement("div");
          brand.className = "usage-column-brand";
          const product = document.createElement("a");
          product.className = "usage-brand-product";
          product.textContent = `Codex Usage Monitor for Windows v${VERSION}`;
          product.rel = "noreferrer";
          product.target = "_blank";
          const credit = document.createElement("span");
          credit.className = "usage-brand-credit";
          credit.textContent = "—— Designed by +羊 and Codex";
          brand.append(product, credit);
          region.append(brand);
        }
        if (source.id === "session") {
          // Refresh live numbers without detaching an in-progress message or its caret.
          if (editingHere && !threadChanged) {
            previous.querySelector(".usage-column-rows").replaceWith(column.querySelector(".usage-column-rows"));
            previous.querySelector(".usage-column-title").replaceWith(title);
            previous.dataset.status = source.status;
            columnSnapshots.set(previous, snapshot);
            return null;
          }
          column.append(createResumeSection(t, settings, usage.currentThreadId, currentAutoResume, createSelection));
        }
        return column;
      });
      if (partial) {
        refreshed.forEach((column, index) => { if (column) columns.children[index].replaceWith(column); });
      } else columns.replaceChildren(...refreshed);
      restoreDigests?.();
      updateResumeStatus(columns.querySelector(".usage-auto-resume-section"), t, resume);
    }
    if (host.dataset.newsOpen === "feeds") {
      const reader = shadow.querySelector(".usage-news-reader");
      if (reader) updateReader(reader, usage.sources["reset-forecast"], t);
    }
    updateCountdowns(host, usage);
    host.dataset.rendered = "true";
    modules.history?.render(host, usage.usageHistory, settings.englishUi);
    const lifetime = usage.sources.official?.metrics.find(m => m.id === "lifetimeTokens")?.value;
    modules.history?.renderCharts(host, usage.usageHistory, settings.englishUi, settings.showHourlyActivity, {
      lifetime: /^\d+$/.test(lifetime) ? tokenCount(Number(lifetime)) : null, agents: usage.weeklyAgents,
    });
    if (host.dataset.open === "true") {
      requestAnimationFrame(() => {
        const state = window[STATE_KEY];
        if (host.isConnected) state?.ensure();
      });
    }
  };

  // One renderer and one settings bridge per window. Each visible side chat
  // owns only its composer, portal and thread-specific readings.
  const sideChats = new Map();
  let nextSideId = 0;
  const removeHost = (view) => {
    clearPlacement(view.hostId);
    view.host?.remove();
    view.host = view.composer = null;
  };
  const updateSideChats = (main, rows) => {
    if (!sideChats.size && !rows?.length) return;
    const visible = new Set();
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = String(row?.currentThreadId || "").toLowerCase();
      if (!THREAD_ID_PATTERN.test(id) || id === main.currentThreadId || !row.session || visible.has(id)) continue;
      visible.add(id);
      const view = sideChats.get(id) || { hostId: HOST_ID + "-side-" + ++nextSideId };
      const local = normalizeUsage({ currentThreadId: id, autoResume: row.autoResume, sources: { session: row.session } });
      view.usage = preserveMetricsWhileLoading(view.usage, {
        ...main, currentThreadId: id, autoResume: local.autoResume,
        sources: { ...main.sources, session: local.sources.session },
      });
      sideChats.set(id, view);
    }
    for (const [id, view] of sideChats) {
      if (visible.has(id)) continue;
      removeHost(view);
      sideChats.delete(id);
    }
  };
  const forEachHost = (callback) => {
    const state = window[STATE_KEY];
    if (state?.host) callback(state.host, state.usage);
    for (const view of sideChats.values()) if (view.host) callback(view.host, view.usage);
  };
  const renderAll = (force = false) => forEachHost((host, usage) => render(host, usage, force));
  // After sleep a native overlay can fade away without a DOM change. Retry at
  // 250 ms, 1 s and 3 s, keeping a single timer independent of the DOM debounce.
  const recoveryDelays = [250, 750, 2000];
  let recoveryTimer = null;
  const cancelRecovery = () => {
    if (recoveryTimer !== null) clearTimeout(recoveryTimer);
    recoveryTimer = null;
  };
  const retryPlacement = (attempt = 0) => {
    if (recoveryTimer !== null || attempt >= recoveryDelays.length || document.hidden) return;
    const health = window[STATE_KEY]?.health;
    if (!health || health.ok || health.reason === "dot-composer" || health.reason === "chatgpt-composer") return;
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (document.hidden) return;
      ensure();
      retryPlacement(attempt + 1);
    }, recoveryDelays[attempt]);
  };
  const placeHost = (view, placement, currentSettings) => {
    const state = window[STATE_KEY];
    const main = view === state;
    const wasReady = main && state.health.ok;
    if (!placement.composer) {
      removeHost(view);
      if (main) {
        state.health = { ok: false, reason: placement.reason, strategy: placement.strategy, checkedAt: Date.now() };
        if (wasReady) retryPlacement();
      }
      return null;
    }
    view.composer = placement.composer;
    let host = document.getElementById(view.hostId);
    let created = false;
    if (!host?.shadowRoot) {
      host?.remove();
      host = document.createElement("span");
      host.id = view.hostId;
      if (!main) host.dataset.sideChat = "true";
      created = true;
      host.setAttribute("data-codex-usage-ui", "monitor");
      host.attachShadow({ mode: "open" }).innerHTML = `<style>${css}</style>${markup}`;
      for (const event of ["pointerover", "pointerout", "pointercancel"]) {
        host.shadowRoot.addEventListener(event, trackMetricHover);
      }
      const summary = host.shadowRoot.querySelector(".usage-summary");
      const alert = host.shadowRoot.querySelector(".usage-reset-alert");
      const toggleSummary = (showReset = false) => {
        const open = showReset || host.dataset.open !== "true";
        host.dataset.open = String(open);
        summary.setAttribute("aria-expanded", String(open));
        const popover = host.shadowRoot.querySelector(".usage-popover");
        if (popover) popover.hidden = !open;
        if (open) {
          outsideHandler({ target: host });
          if (!alert.hidden) {
            closeNews(host);
            host.dataset.historyOpen = "false";
          }
          render(host, view.usage);
          if (!alert.hidden) markResetRead(view.usage.sources["reset-forecast"].resetNotice);
        } else closeNews(host);
      };
      alert.addEventListener("click", () => {
        toggleSummary(true);
        summary.focus({ preventScroll: true });
      });
      summary?.addEventListener("click", (event) => {
        if (event.target?.closest?.("[data-summary-setting]")) return;
        toggleSummary();
      });
      summary?.addEventListener("keydown", (event) => {
        if (event.target !== summary || !["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        toggleSummary();
      });
      host.shadowRoot.addEventListener("click", (event) => {
        const forget = event.target?.closest?.("[data-forget-resume-thread]");
        if (forget) {
          const threadId = forget.dataset.forgetResumeThread;
          const settings = loadSettings();
          const config = settings.autoResumeThreads[threadId];
          if (!config || config.enabled) return;
          delete settings.autoResumeThreads[threadId];
          saveSettings(settings, { key: "forgetThread", threadId, message: config.message });
          render(host, view.usage, true);
          return;
        }
        const settingsTrigger = event.target?.closest?.("[data-toggle-settings]");
        if (settingsTrigger) {
          host.dataset.settingsOpen = String(host.dataset.settingsOpen !== "true");
          render(host, view.usage, true);
          host.shadowRoot.querySelector("[data-toggle-settings]")?.focus();
          return;
        }
        const trigger = event.target?.closest?.("[data-configure-source]");
        if (trigger) {
          const state = window[STATE_KEY];
          if (!state?.configuration?.pending) {
            const sourceId = trigger.dataset.configureSource;
            state.configuration.openSourceId = state.configuration.openSourceId === sourceId ? null : sourceId;
            state.configuration.status = { sourceId, kind: "idle", message: "" };
            render(host, view.usage, true);
            if (state.configuration.openSourceId) {
              host.shadowRoot.querySelector(`[data-config-source="${sourceId}"] .usage-config-control`)?.focus();
            }
          }
          return;
        }
        const reveal = event.target?.closest?.("[data-reveal-secret]");
        if (reveal) {
          const input = host.shadowRoot.querySelector(`[data-config-field="${reveal.dataset.revealSecret}"]`);
          if (input instanceof HTMLInputElement) {
            input.type = input.type === "password" ? "text" : "password";
            const t = createTranslator(loadSettings().englishUi ? "en" : "zh");
            reveal.textContent = input.type === "password" ? (t.language === "en" ? "Show" : "显示") : (t.language === "en" ? "Hide" : "隐藏");
          }
        }
      });
      host.shadowRoot.addEventListener("input", (event) => {
        const control = event.target;
        if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement)) return;
        const form = control.closest("[data-config-source]");
        if (!form || !control.dataset.configField) return;
        const state = window[STATE_KEY];
        if (!state?.configuration) return;
        const sourceId = form.dataset.configSource;
        const draft = configurationDraft(sourceId);
        draft[control.dataset.configField] = control.value;
        control.removeAttribute("aria-invalid");
        setText(form.querySelector(`[data-config-error="${control.dataset.configField}"]`), "");
      });
      host.shadowRoot.addEventListener("submit", (event) => {
        const form = event.target;
        if (!(form instanceof HTMLFormElement) || !form.dataset.configSource) return;
        event.preventDefault();
        const state = window[STATE_KEY];
        if (!state?.configuration || state.configuration.pending) return;
        const sourceId = form.dataset.configSource;
        const draft = configurationDraft(sourceId);
        const t = createTranslator(loadSettings().englishUi ? "en" : "zh");
        const errors = validateConfiguration(sourceId, draft, t);
        for (const control of form.querySelectorAll("[data-config-field]")) {
          const message = errors[control.dataset.configField] || "";
          control.setAttribute("aria-invalid", String(Boolean(message)));
          setText(form.querySelector(`[data-config-error="${control.dataset.configField}"]`), message);
        }
        const firstInvalid = form.querySelector('[aria-invalid="true"]');
        if (firstInvalid) {
          firstInvalid.closest("details")?.setAttribute("open", "");
          firstInvalid.focus();
          return;
        }
        if (typeof window[CONFIGURATION_BINDING] !== "function") {
          state.configuration.status = { sourceId, kind: "error", message: t("configurationUnavailable") };
          render(host, view.usage, true);
          return;
        }
        const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        const type = sourceId === "api-account" ? "api-account" : "api-key";
        const request = type === "api-account"
          ? {
              requestId, type, baseUrl: draft.baseUrl.trim(), userId: draft.userId.trim(), token: draft.token,
              initialTokens: draft.initialTokens.trim(),
            }
          : {
              requestId, type, apiKey: draft.apiKey,
              provider: {
                id: /^[a-z0-9][a-z0-9_-]{0,31}$/.test(draft.id || "") ? draft.id : "custom",
                label: "API Key",
                baseUrl: draft.baseUrl.trim(), usagePath: draft.usagePath,
                statusPath: draft.statusPath, authHeader: draft.authHeader, authScheme: draft.authScheme,
                usageRoot: draft.usageRoot, statusRoot: draft.statusRoot, used: draft.used, limit: draft.limit,
                unlimited: draft.unlimited, expiresAt: draft.expiresAt, quotaPerUnit: draft.quotaPerUnit,
                currency: draft.currency, defaultQuotaPerUnit: Number(draft.defaultQuotaPerUnit),
                defaultCurrency: draft.defaultCurrency,
              },
            };
        state.configuration.pending = requestId;
        state.configuration.status = { sourceId, kind: "idle", message: t("savingConfiguration") };
        render(host, view.usage, true);
        try { window[CONFIGURATION_BINDING](JSON.stringify(request)); }
        catch {
          state.configuration.pending = null;
          state.configuration.status = { sourceId, kind: "error", message: t("configurationUnavailable") };
          render(host, view.usage, true);
        }
      });
      host.shadowRoot.addEventListener("change", (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement)) return;
        if (input.dataset.settingText === "autoResumeMessage") {
          const settings = loadSettings();
          const usage = view.usage;
          if (!usage.currentThreadId) return;
          const current = autoResumeForThread(settings, usage.currentThreadId);
          const message = normalizeAutoResumeMessage(input.value);
          if (settings.autoResumeSharedMessage) settings.autoResumeMessage = message;
          else settings.autoResumeThreads[usage.currentThreadId] = { enabled: current.enabled, message };
          input.value = message;
          if (!saveSettings(settings, { key: settings.autoResumeSharedMessage ? "autoResumeMessage" : "threadMessage", threadId: usage.currentThreadId })) input.value = current.message;
          return;
        }
        if (input.type !== "checkbox") return;
        const state = window[STATE_KEY];
        const usage = view.usage;
        if (["minimalMode", "countdownVisualization", "refreshEvery30Seconds", "englishUi", "updateNotifications", "autoResume", "autoResumeSharedMessage", "showApiColumns", "showHourlyActivity", "showUsageDashboard"].includes(input.dataset.setting)) {
          const settings = loadSettings();
          if (input.dataset.setting === "autoResume") {
            if (!usage.currentThreadId) return;
            settings.autoResumeThreads[usage.currentThreadId] = { enabled: input.checked,
              message: normalizeAutoResumeMessage(settings.autoResumeThreads[usage.currentThreadId]?.message ?? settings.autoResumeMessage) };
            settings.autoResume = false;
          } else if (input.dataset.setting === "autoResumeSharedMessage") {
            if (settings.autoResumeSharedMessage && !input.checked) {
              const message = normalizeAutoResumeMessage(settings.autoResumeMessage);
              for (const config of Object.values(settings.autoResumeThreads)) config.message = message;
            }
            settings.autoResumeSharedMessage = input.checked;
          } else settings[input.dataset.setting] = input.checked;
          if (input.dataset.setting === "showApiColumns" && !input.checked && state?.configuration) {
            state.configuration.openSourceId = null;
          }
          if (!saveSettings(settings, { key: input.dataset.setting === "autoResume" ? "threadEnabled" : input.dataset.setting, threadId: usage.currentThreadId })) {
            input.checked = !input.checked;
          }
          renderAll();
          return;
        }
        if (!input.dataset.metric || !input.dataset.source) return;
        const rawSource = usage.sources[input.dataset.source]
          || (input.dataset.source === "api-key" ? Object.values(usage.sources).find((item) => item.accountType === "api-key") : null);
        if (!rawSource) return;
        const source = selectableSource(rawSource);
        const settings = loadSettings();
        const metric = input.dataset.metric;
        const current = settings.metrics[source.id] ?? selectedMetrics(source, settings).map((item) => item.id);
        const selectedCount = Object.values(usage.sources)
          .map(selectableSource)
          .reduce((count, candidate) => count + selectedMetrics(candidate, settings).length, 0);
        const full = input.checked && selectedCount >= selectedMetricLimit(settings);
        const swap = full && source.id === "session" && otherTotal(metric);
        if (swap && current.includes(swap)) {
          const base = JSON.stringify([settings.metricOrder, settings.metrics, settings.minimalMode]);
          settings.metrics.session = current.map(id => id === swap ? metric : id);
          settings.metricOrder = settings.metricOrder.map(key => key === "session:" + swap ? "session:" + metric : key);
          saveSettings(settings, { key: "layout", base });
          renderAll();
          return;
        }
        if (full) {
          input.checked = false;
          return;
        }
        const next = input.checked
          ? [...new Set([...current, metric])]
          : current.filter((id) => id !== metric);
        settings.metrics[source.id] = next;
        const key = metricSelectionKey(source.id, metric);
        settings.metricOrder = (settings.metricOrder || []).filter((item) => item !== key);
        if (input.checked) settings.metricOrder.push(key);
        saveSettings(settings, { key: "metric", source: source.id, metric, checked: input.checked });
        renderAll();
      });
    }
    const portal = document.body || placement.composer.parentElement;
    const moved = host.parentElement !== portal;
    if (moved) portal.appendChild(host);
    host.dataset.apiColumns = String(currentSettings.showApiColumns);
    host.dataset.columnCount = String(currentSettings.showApiColumns ? 5 : 3);
    const analyticsOpen = Boolean(state?.analyticsView?.());
    if (analyticsOpen && host.dataset.open === "true") outsideHandler({ target: document.body });
    host.dataset.analyticsOpen = String(analyticsOpen);
    const position = configurePosition(host, placement.composer, view.hostId);
    host.dataset.placementStrategy = placement.strategy;
    host.dataset.status = position.ok ? "ready" : "degraded";
    view.host = host;
    if (main) {
      state.health = {
        ok: position.ok,
        reason: position.reason,
        strategy: placement.strategy,
        anchor: position.anchor,
        availableWidth: position.availableWidth,
        checkedAt: Date.now(),
      };
      if (position.ok) cancelRecovery();
      else if (wasReady) retryPlacement();
    }
    if (created || moved || host.dataset.rendered !== "true") render(host, view.usage);
    return host;
  };

  let waitingForThread = false;
  const ensure = (refresh = false) => {
    const state = window[STATE_KEY];
    const settings = loadSettings();
    const placement = findPlacement(HOST_ID, state.composer);
    // Page switches can precede the next backend sample. Keep account readings
    // live on Home, but never expose the previous task or its resume controls.
    const latest = window[USAGE_KEY];
    const previous = state.usage;
    if (placement.home) waitingForThread = true;
    else if (waitingForThread && placement.composer) {
      // A fast round trip can happen entirely between backend polls.
      const id = modules.placement.composerThreadId(placement.editable);
      waitingForThread = id ? id !== latest.currentThreadId : !refresh;
    }
    if (!waitingForThread) state.usage = latest;
    else if (refresh || previous === latest) {
      state.usage = { ...latest, currentThreadId: null, autoResume: null,
        sources: { ...latest.sources, session: emptySession } };
    }
    const existing = state.host;
    const host = placeHost(state, placement, settings);
    if (!refresh && host && host === existing && previous !== state.usage) {
      render(host, state.usage, false, { refresh: true, threadChanged: true });
    }
    for (const [id, view] of sideChats) {
      placeHost(view, findSidePlacement(view.hostId, view.composer, id), settings);
    }
    return host;
  };

  const scheduler = { timeout: null };
  const scheduleEnsure = () => {
    if (scheduler.timeout) clearTimeout(scheduler.timeout);
    scheduler.timeout = setTimeout(() => {
      scheduler.timeout = null;
      ensure();
    }, PLACEMENT_DEBOUNCE_MS);
  };
  const observer = new MutationObserver((records) => {
    // A narrow toolbar sets host.hidden on each check. Do not let our own
    // attribute write continuously re-arm the layout debounce.
    if (records.every(({ target, attributeName }) =>
      attributeName === "hidden" && target.dataset?.codexUsageUi === "monitor" && target.dataset.status === "degraded")) return;
    // The portal lives in document.body, so it stays visible when a task page
    // is hidden. Recheck its anchor before the new page paints.
    const preferredComposer = window[STATE_KEY]?.composer;
    if ((preferredComposer && !preferredComposer.isConnected) ||
      (sideChats.size && [...sideChats.values()].some(view => view.composer && !view.composer.isConnected)) ||
      records.some(({ attributeName }) => attributeName === "data-app-shell-active-page" || attributeName === "data-tab-id"
        || attributeName === "data-composer-placement"
        || (sideChats.size && attributeName === "data-above-composer-conversation-id"))) {
      ensure();
    } else {
      scheduleEnsure();
    }
  });
  const observerTarget = document.documentElement || document;
  observer.observe(observerTarget, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ["class", "aria-label", "placeholder", "data-placeholder", "hidden", "inert",
      "aria-hidden", "contenteditable", "data-testid", "data-tab-id",
      "data-app-shell-active-page", "data-right-panel-composer-overlay-content", "data-composer-placement", "data-thread-find-composer",
      "data-codex-composer", "data-codex-composer-root", "data-app-shell-main-pane", "data-app-shell-focus-area",
      "data-chatgpt-composer", "data-dot-composer", "data-merged-composer-mode",
      "data-above-composer-conversation-id", "data-conversation-id", "data-thread-id"],
  });
  const timer = setInterval(() => {
    if (!document.hidden) ensure();
  }, LAYOUT_FALLBACK_INTERVAL_MS);
  const countdownTimer = setInterval(() => {
    if (document.hidden) return;
    forEachHost(updateCountdowns);
  }, COUNTDOWN_INTERVAL_MS);
  const resizeHandler = scheduleEnsure;
  const visibilityHandler = (event) => {
    if (document.hidden) return cancelRecovery();
    const state = window[STATE_KEY];
    if (event?.type === "focus" && state?.health.ok && state.host?.isConnected) return;
    ensure();
    retryPlacement();
    forEachHost(updateCountdowns);
  };
  const outsideHandler = (event) => forEachHost(host => {
    if (host.dataset.open !== "true" || host.contains(event.target)) return;
    closeNews(host);
    host.dataset.open = "false";
    host.shadowRoot?.querySelector(".usage-summary")?.setAttribute("aria-expanded", "false");
    const popover = host.shadowRoot?.querySelector(".usage-popover");
    if (popover) popover.hidden = true;
  });
  const newsEscape = event => {
    if (event.key !== "Escape") return;
    const host = document.activeElement;
    if (!host?.dataset.newsOpen || host.dataset.codexUsageUi !== "monitor") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    closeNews(host, true);
  };
  window.addEventListener("resize", resizeHandler, { passive: true });
  window.addEventListener("storage", syncStorage);
  window.addEventListener("keydown", newsEscape, true);
  window.addEventListener("pointerdown", outsideHandler, true);
  window.addEventListener("codex-usage-monitor-wake", visibilityHandler);
  window.addEventListener("focus", visibilityHandler);
  window.addEventListener("pageshow", visibilityHandler);
  document.addEventListener("resume", visibilityHandler);
  document.addEventListener("visibilitychange", visibilityHandler);

  window[STATE_KEY] = {
    observer,
    timer,
    countdownTimer,
    scheduler,
    resizeHandler,
    visibilityHandler,
    outsideHandler,
    hostId: HOST_ID,
    host: null,
    health: { ok: false, reason: "initializing", strategy: "none", checkedAt: Date.now() },
    usage: normalizeUsage(previousUsage),
    topicsOpen() {
      if (document.hidden) return false;
      let active = false;
      forEachHost(host => {
        if (host.isConnected && !host.hidden && host.dataset.open === "true" && host.dataset.historyOpen !== "true"
            && (host.dataset.newsOpen ? host.dataset.newsOpen === "feeds" : feedTab === "topics")) active = true;
      });
      return active;
    },
    analytics: {},
    analyticsView() {
      return window.__CODEX_USAGE_DASHBOARD__?.isOpen?.() ? "dashboardStats" : null;
    },
    analyticsAllTime() {
      return Boolean(window.__CODEX_USAGE_DASHBOARD__?.needsAllTime?.());
    },
    combinedOutputSpeed() {
      const metric = this.usage.sources?.session?.metrics?.find(item => item.id === "turnOutputSpeed");
      return metric && timedReading("combinedTurnOutputSpeed", metric, createTranslator("zh"), Date.now());
    },
    configuration: {
      summary: normalizeConfigurationSummary(window[CONFIGURATION_KEY]),
      openSourceId: null,
      drafts: {},
      pending: null,
      status: { sourceId: null, kind: "idle", message: "" },
    },
    ensure,
    diagnose() { return { ...this.health }; },
    getSettings() { return loadSettings(); },
    applySettings(value, ack) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      if (arguments.length > 1 && settingsSequence && (ack?.writer !== settingsWriter || ack.seq < settingsSequence)) return false;
      if (ack?.writer === settingsWriter && ["autoResumeCapacity", "settingsSaveFailed"].includes(ack.error)) showSettingsNotice(ack.error);
      const previous = loadSettings();
      window[PERSISTED_SETTINGS_KEY] = value;
      const next = loadSettings();
      if (JSON.stringify(previous) === JSON.stringify(next)) return true;
      applyingSettings = true;
      try {
        saveSettings(next);
        ensure();
        renderAll(true);
      } finally {
        applyingSettings = false;
      }
      return true;
    },
    updateUsage(value) {
      const usage = preserveMetricsWhileLoading(window[USAGE_KEY], normalizeUsage(value));
      const previousThread = this.usage.currentThreadId;
      window[USAGE_KEY] = usage;
      updateSideChats(usage, value?.sideChats);
      ensure(true);
      const threadChanged = previousThread !== this.usage.currentThreadId;
      forEachHost((host, reading) => render(host, reading, false, { refresh: true, threadChanged: host === this.host && threadChanged }));
      return true;
    },
    configurationResult(requestId, result) {
      if (!this.configuration.pending || requestId !== this.configuration.pending) return false;
      const sourceId = this.configuration.openSourceId;
      const t = createTranslator(loadSettings().englishUi ? "en" : "zh");
      this.configuration.pending = null;
      if (result?.ok) {
        this.configuration.summary = normalizeConfigurationSummary(result.configuration || this.configuration.summary);
        if (this.configuration.drafts[sourceId]) {
          this.configuration.drafts[sourceId].token = "";
          this.configuration.drafts[sourceId].apiKey = "";
        }
        this.configuration.status = { sourceId, kind: "success", message: t("configurationSaved") };
      } else {
        const detail = typeof result?.message === "string" ? result.message.slice(0, 240) : t("configurationFailed");
        this.configuration.status = { sourceId, kind: "error", message: detail };
      }
      ensure();
      renderAll(true);
      return true;
    },
    cleanup() {
      for (const draft of Object.values(this.configuration?.drafts || {})) {
        if (draft && typeof draft === "object") { draft.token = ""; draft.apiKey = ""; }
      }
      observer.disconnect();
      window.__CODEX_USAGE_DASHBOARD__?.dispose?.();
      clearInterval(timer);
      clearInterval(countdownTimer);
      if (scheduler.timeout) clearTimeout(scheduler.timeout);
      cancelRecovery();
      window.removeEventListener("resize", resizeHandler);
      window.removeEventListener("storage", syncStorage);
      window.removeEventListener("keydown", newsEscape, true);
      window.removeEventListener("pointerdown", outsideHandler, true);
      window.removeEventListener("codex-usage-monitor-wake", visibilityHandler);
      window.removeEventListener("focus", visibilityHandler);
      window.removeEventListener("pageshow", visibilityHandler);
      document.removeEventListener("resume", visibilityHandler);
      document.removeEventListener("visibilitychange", visibilityHandler);
      removeHost(this);
      for (const view of sideChats.values()) removeHost(view);
      sideChats.clear();
      delete window[USAGE_KEY];
      delete window[STATE_KEY];
      delete window.__CODEX_USAGE_MONITOR_MODULES__;
      return true;
    },
  };
  window[USAGE_KEY] = window[STATE_KEY].usage;
  updateSideChats(window[USAGE_KEY], previousUsage?.sideChats);
  const host = ensure();
  syncDashboard(loadSettings().showUsageDashboard);
  return {
    installed: Boolean(host),
    mode: "monitor-only",
    anchoredToApproval: Boolean(host && host.dataset.anchor === "approval"),
  };
})()
