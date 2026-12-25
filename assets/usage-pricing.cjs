(() => {
  const buckets = ["input", "cached", "output", "reasoning"];
  const clean = value => typeof value === "string" ? value.trim() : "";

  // One model-specific price per model, with an optional "*" fallback.
  function normalize(profiles) {
    if (!Array.isArray(profiles) || profiles.length > 20) return null;
    const seen = new Set();
    const result = [];
    for (const profile of profiles) {
      const name = clean(profile?.name);
      const model = clean(profile?.model).toLowerCase();
      if (!name || name.length > 64 || !model || model.length > 128 || seen.has(model)) return null;
      seen.add(model);
      const normalized = { name, model };
      for (const bucket of buckets) {
        const rate = clean(profile[bucket]);
        if (!/^(?:\d{1,9}(?:\.\d{1,6})?|\.\d{1,6})$/.test(rate)) return null;
        normalized[bucket] = rate.startsWith(".") ? "0" + rate : rate;
      }
      result.push(normalized);
    }
    return result;
  }

  // Disabled channels remain editable, but enabled channels must have unique models.
  function validate(rules) {
    if (!Array.isArray(rules) || rules.length > 20) return null;
    const clean = [];
    for (const rule of rules) {
      const row = normalize([rule])?.[0];
      if (!row || (rule.active !== undefined && typeof rule.active !== "boolean")) return null;
      clean.push({ ...row, active: rule.active !== false });
    }
    const profiles = normalize(clean.filter(row => row.active));
    return profiles ? { rules: clean, profiles } : null;
  }

  // Use the same rate checks in the renderer and in the Node file writer.
  if (typeof window === "undefined") {
    module.exports = { validate };
    return;
  }
  const registry = window.__CODEX_USAGE_MONITOR_MODULES__ ||= {};

  // Rates are CNY per million tokens, with up to six decimal places.
  // Accumulate in 10^-12 yuan and only convert for display after aggregation.
  function scaledRate(rate) {
    const [whole, fraction = ""] = rate.split(".");
    return BigInt(whole + fraction.padEnd(6, "0"));
  }
  const yuan = amount => Number(String(amount) + "e-12");

  function calculate(rows, profiles) {
    const rates = new Map((normalize(profiles) ?? []).map(profile => [profile.model, profile]));
    const missing = new Set();
    const totals = { tokens: 0, input: 0, cached: 0, output: 0, reasoning: 0, requests: 0 };
    const amounts = { input: 0n, cached: 0n, output: 0n, reasoning: 0n };

    for (const row of Array.isArray(rows) ? rows : []) {
      const model = clean(row?.model).toLowerCase() || "unknown";
      const rate = rates.get(model) ?? rates.get("*");
      if (!row || !buckets.every(key => Number.isSafeInteger(row[key]) && row[key] >= 0)
          || row.cached > row.input || row.reasoning > row.output) {
        missing.add(model);
        continue;
      }
      const net = {
        input: row.input - row.cached, cached: row.cached,
        output: row.output - row.reasoning, reasoning: row.reasoning,
      };
      totals.requests += Number.isSafeInteger(row.requests) && row.requests > 0 ? row.requests : 0;
      totals.tokens += row.input + row.output;
      if (!rate) missing.add(model);
      for (const key of buckets) {
        totals[key] += net[key];
        if (rate) amounts[key] += BigInt(net[key]) * scaledRate(rate[key]);
      }
    }

    // Never present a partially priced conversation as a complete estimate.
    const priced = missing.size === 0;
    const fees = {};
    let sum = 0n;
    for (const key of buckets) {
      fees[key] = priced ? yuan(amounts[key]) : null;
      sum += amounts[key];
    }
    return { ...totals, cost: priced ? yuan(sum) : null, missing: [...missing], fees };
  }

  registry.pricing = Object.freeze({ normalize, validate, calculate });

  let { value = null, error = "" } = window.__CODEX_MONITOR_PRICING__ || {};
  delete window.__CODEX_MONITOR_PRICING__;
  let pending;
  registry.pricingStore = Object.freeze({
    read: () => value,
    error: () => error,
    async save(settings) {
      if (pending) throw new Error("正在保存计费设置，请稍候。");
      if (typeof window.__codexUsageMonitorSavePricing !== "function") {
        throw new Error("无法连接本地监视器，请从监视器快捷方式重新启动。");
      }
      const id = window.crypto.randomUUID();
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("保存超时，请检查监视器是否在运行。")), 10000);
          pending = { id, timer, resolve, reject };
          window.__codexUsageMonitorSavePricing(JSON.stringify({ id, settings, base: value }));
        });
      } finally {
        clearTimeout(pending?.timer);
        pending = null;
      }
    },
    apply(next, id, failure) {
      if (!failure || JSON.stringify(next) !== JSON.stringify(value)) value = next;
      if (!failure) error = "";
      if (pending && pending.id === id) {
        if (failure) pending.reject(new Error(failure));
        else pending.resolve();
      }
    },
  });
})();
