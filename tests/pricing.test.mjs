import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";
import pricing from "../assets/usage-pricing.cjs";

const window = {};
vm.runInNewContext(await readFile(new URL("../assets/usage-pricing.cjs", import.meta.url), "utf8"), { window });
const { lookup, calculate } = window.__CODEX_USAGE_MONITOR_MODULES__.pricing;
const usage = { model: "GPT-6.3-Astra", input: 100, cached: 25, output: 50, reasoning: 10, requests: 2 };

test("cached input and reasoning are subsets and charge once at Standard rates", () => {
  const bill = calculate([usage]);
  // (75 × $8 + 25 × $0.40 + 50 × $40) / 1,000,000 × 6.7004
  assert.deepEqual(structuredClone(bill), {
    tokens: 150, input: 75, cached: 25, output: 40, reasoning: 10, requests: 2,
    fees: { input: 0.00402024, cached: 0.000067004, output: 0.01072064, reasoning: 0.00268016 },
    missing: [], incomplete: false, cost: 0.017488044, subtotal: 0.017488044, pricedTokens: 150,
  });
  assert.deepEqual(structuredClone(bill), pricing.calculate([usage]));
});

test("missing reasoning split preserves gross output and its full price", () => {
  const bill = calculate([usage, { ...usage, reasoning: null }]);
  assert.equal(bill.reasoning, null);
  assert.equal(bill.output, 100);
  assert.equal(bill.fees.output, 0.0268016);
  assert.equal(bill.fees.reasoning, null);
  assert.equal(bill.cost, 0.034976088);
});

test("only documented aliases and snapshot dates match", () => {
  for (const [model, dated] of [
    ["gpt-5.4", "gpt-5.4-2026-03-05"], ["gpt-5.5", "gpt-5.5-2026-04-23"],
    ["gpt-5.4-mini", "gpt-5.4-mini-2026-03-17"], ["gpt-5", "gpt-5-2025-08-07"],
  ]) assert.equal(lookup(model), lookup(dated));
  assert.equal(lookup("gpt-6-astra").cached, 1);
  assert.equal(lookup("gpt-6.2-astra").cached, 0.4);
  assert.equal(lookup("gpt-5.3-codex").input, 1.75);
  assert.equal(lookup("gpt-5.1-codex-mini").input, .25);
  for (const id of ["codex-auto-review", "gpt-5.3-codex-spark", "gpt-5.4-2026-03-06", "gpt-6", "gpt-6.2-astra-preview"]) {
    assert.equal(lookup(id), null);
  }
});

test("long pricing uses each request's tier, never an aggregated token threshold", () => {
  const many = { ...usage, input: 1000000, cached: 500000, requests: 5, output: 0, reasoning: 0 };
  assert.equal(calculate([many]).cost, 28.14168);
  assert.equal(calculate([{ ...many, long: true }]).cost, 56.28336);
  assert.equal(lookup("gpt-6.3-astra", true).output, 60);
  assert.equal(lookup("gpt-5.6-luna", true).output, 1.8);
  assert.equal(lookup("gpt-5.4", true).output, 22.5);
  assert.equal(lookup("gpt-5.4-mini", true).input, .75);
  assert.equal(lookup("gpt-5.5-pro").cached, null);
  assert.equal(calculate([{ ...usage, model: "gpt-5.5-pro" }]).cost, null);
});

test("unpriced and unclassified rows retain total tokens and cannot inflate coverage", () => {
  const other = { ...usage, model: "codex-auto-review" };
  const bill = calculate([usage, other, { ...usage, incomplete: true, unclassified: 100 }]);
  assert.equal(bill.tokens, 550);
  assert.equal(bill.cost, null);
  assert.equal(bill.pricedTokens, 150);
  assert.equal(bill.subtotal, 0.017488044);
  assert.deepEqual([...bill.missing], ["codex-auto-review"]);
  assert.ok(Object.values(bill.fees).every(value => value === null));
  assert.equal(calculate([other]).subtotal, null);
  for (const partial of [
    { cached: 101 }, { reasoning: 51 }, { cached: undefined }, { input: -1 }, { output: "2" },
    { cached: 2.5 }, { incomplete: true }, { unclassified: 125 }, { input: Number.MAX_SAFE_INTEGER },
  ]) {
    const result = calculate([usage, { ...usage, ...partial }]);
    assert.equal(result.incomplete, true);
    assert.equal(result.cost, null);
    assert.equal(result.pricedTokens, 150);
  }
  for (const rows of [null, [], [null], [undefined]]) assert.equal(calculate(rows).cost, null);
});
