// Per-model token arithmetic adapted from Zaltana86's PR #26.
// Official Standard prices, USD per million text tokens, verified 2026-12-26.
// Source: https://developers.openai.com/api/docs/pricing.md and /api/docs/models/<model>.md
(() => {
  const usdCny = 6.7004;
  const fx = BigInt(Math.round(usdCny * 10000));
  const rates = new Map();
  function add(model, input, cached, output, tiered = false, snapshot = "") {
    const short = Object.freeze({ model, input, cached, output, long: false });
    const long = tiered ? Object.freeze({ model, input: input * 2, cached: cached == null ? null : cached * 2,
      output: Math.round(output * 1500) / 1000, long: true }) : short;
    const pair = { short, long };
    rates.set(model, pair);
    if (snapshot) rates.set(model + "-" + snapshot, pair);
  }

  // Only documented long-context tiers and exact snapshot IDs are accepted.
  add("gpt-6.3-astra", 8, .4, 40, true);
  add("gpt-6.2-astra", 8, .4, 40, true);
  add("gpt-6-astra", 10, 1, 50, true);
  add("gpt-6.2-sol", 2, .1, 10, true);
  add("gpt-6.1-sol", 2, .1, 10, true);
  add("gpt-6-sol", 2, .2, 10, true);
  add("gpt-6.1-terra", 1, .05, 5, true);
  add("gpt-6-luna", .1, .01, .5, true);
  add("gpt-5.6-sol", 5, .5, 30, true);
  add("gpt-5.6-terra", 2, .2, 12, true);
  add("gpt-5.6-luna", .2, .02, 1.2, true);
  add("gpt-5.5", 5, .5, 30, true, "2026-04-23");
  add("gpt-5.5-pro", 30, null, 180, true, "2026-04-23");
  add("gpt-5.4", 2.5, .25, 15, true, "2026-03-05");
  add("gpt-5.4-pro", 30, null, 180, true, "2026-03-05");
  add("gpt-5.4-mini", .75, .075, 4.5, false, "2026-03-17");
  add("gpt-5.4-nano", .2, .02, 1.25, false, "2026-03-17");
  add("gpt-5.3-codex", 1.75, .175, 14);
  add("gpt-5.2-codex", 1.75, .175, 14);
  add("gpt-5.2", 1.75, .175, 14, false, "2025-12-11");
  add("gpt-5.2-pro", 21, null, 168, false, "2025-12-11");
  add("gpt-5.1", 1.25, .125, 10, false, "2025-11-13");
  add("gpt-5.1-codex", 1.25, .125, 10);
  add("gpt-5.1-codex-max", 1.25, .125, 10);
  add("gpt-5.1-codex-mini", .25, .025, 2);
  add("gpt-5-codex", 1.25, .125, 10);
  add("gpt-5", 1.25, .125, 10, false, "2025-08-07");
  add("gpt-5-mini", .25, .025, 2, false, "2025-08-07");
  add("gpt-5-nano", .05, .005, .4, false, "2025-08-07");
  add("gpt-5-pro", 15, null, 120, false, "2025-10-06");
  add("codex-mini-latest", 1.5, .375, 6);
  add("gpt-4.1", 2, .5, 8, false, "2025-04-14");
  add("gpt-4.1-mini", .4, .1, 1.6, false, "2025-04-14");
  add("gpt-4o", 2.5, 1.25, 10, false, "2024-11-20");
  add("gpt-4o-mini", .15, .075, .6, false, "2024-07-18");
  add("o3", 2, .5, 8, false, "2025-04-16");
  add("o4-mini", 1.1, .275, 4.4, false, "2025-04-16");

  const clean = model => typeof model === "string" ? model.trim().toLowerCase() : "";
  const lookup = (model, long = false) => rates.get(clean(model))?.[long ? "long" : "short"] ?? null;
  const count = n => Number.isSafeInteger(n) && n >= 0;
  // Accumulate integer billionths of a dollar before applying the reference FX rate.
  const charge = (tokens, rate) => BigInt(tokens) * BigInt(Math.round(rate * 1000));
  const yuan = amount => Number(String(amount * fx) + "e-13");

  function calculate(rows) {
    const missing = new Set();
    let incomplete = !Array.isArray(rows) || !rows.length;
    let tokens = 0, requests = 0, pricedTokens = 0;
    let input = 0, cached = 0, output = 0, reasoning = 0;
    let promptFee = 0n, cacheFee = 0n, outputFee = 0n, reasoningFee = 0n;
    for (const row of Array.isArray(rows) ? rows : []) {
      if (count(row?.requests)) requests += row.requests;
      if (!count(row?.input) || !count(row.output) || !count(row.unclassified ?? 0)) {
        incomplete = true;
        continue;
      }
      const total = row.input + row.output + (row.unclassified ?? 0);
      tokens += total;
      if (!count(tokens) || !count(row.cached) || row.cached > row.input ||
        (row.reasoning != null && (!count(row.reasoning) || row.reasoning > row.output))) {
        incomplete = true;
        continue;
      }
      input += row.input - row.cached;
      cached += row.cached;
      output += row.output;
      if (row.reasoning == null) reasoning = null;
      else if (reasoning != null) reasoning += row.reasoning;
      const price = lookup(row.model, row.long);
      if (!price || (row.cached && price.cached == null)) missing.add(clean(row.model) || "未知模型");
      if (row.incomplete || row.unclassified) {
        incomplete = true;
        continue;
      }
      if (!price || (row.cached && price.cached == null)) continue;
      pricedTokens += total;
      promptFee += charge(row.input - row.cached, price.input);
      if (row.cached) cacheFee += charge(row.cached, price.cached);
      outputFee += charge(row.output, price.output);
      if (row.reasoning) reasoningFee += charge(row.reasoning, price.output);
    }

    // Reasoning is already billed inside output. A missing split never changes its price.
    const priced = !incomplete && !missing.size && pricedTokens > 0;
    const subtotal = pricedTokens ? yuan(promptFee + cacheFee + outputFee) : null;
    const fees = {
      input: priced ? yuan(promptFee) : null, cached: priced ? yuan(cacheFee) : null,
      output: priced ? yuan(reasoning == null ? outputFee : outputFee - reasoningFee) : null,
      reasoning: priced && reasoning != null ? yuan(reasoningFee) : null,
    };
    return { tokens, input, cached, output: output - (reasoning ?? 0), reasoning, requests, fees,
      cost: priced ? subtotal : null, subtotal, pricedTokens, missing: [...missing], incomplete };
  }

  const pricing = Object.freeze({
    calculate, lookup, usdCny, fxDate: "2026-12-25", pricingDate: "2026-12-26", longThreshold: 272000,
    pricingUrl: "https://developers.openai.com/api/docs/pricing?latest-pricing=standard&latest-pricing-expanded=true",
    fxUrl: "https://www.chinamoney.com.cn/chinese/ccprnoticecontent/index.html?searchDate=2026-12-25",
  });
  if (typeof window === "undefined") module.exports = pricing;
  else (window.__CODEX_USAGE_MONITOR_MODULES__ ||= {}).pricing = pricing;
})();
