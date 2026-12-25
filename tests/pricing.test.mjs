import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";

const window = {};
vm.runInNewContext(await readFile(new URL("../assets/usage-pricing.cjs", import.meta.url), "utf8"), { window });
const { normalize, calculate } = window.__CODEX_USAGE_MONITOR_MODULES__.pricing;
const rate = { name: "Sample", model: "test", input: "1.20", cached: "0.125", output: "3", reasoning: "3" };
const usage = { model: "TEST", input: 100, cached: 25, output: 50, reasoning: 10, requests: 2 };

test("nested counters are disjoint, with no double billing", () => {
  const bill = calculate([usage], [{ ...rate, reasoning: "4" }]);
  assert.deepEqual(structuredClone(bill), {
    tokens: 150, input: 75, cached: 25, output: 40, reasoning: 10, requests: 2,
    fees: { input: 0.00009, cached: 0.000003125, output: 0.00012, reasoning: 0.00004 },
    missing: [], cost: 0.000253125,
  });
});

test("model override wins over wildcard and tiny charges survive aggregation", () => {
  const cheap = { name: "Default", model: "*", input: "0.000001", output: "0", cached: "0", reasoning: "0" };
  const rows = Array.from({ length: 10 }, () => ({ ...usage, model: "second", input: 1, cached: 0 }));
  const bill = calculate([...rows, usage], [cheap, rate]);
  assert.equal(bill.cost, 0.00024312501);
  assert.equal(bill.requests, 22);
  assert.equal(calculate([usage], [{ ...cheap, input: "0" }]).cost, 0);
});

test("no active rates preserve usage and leave all fees unset", () => {
  const bill = calculate([usage], []);
  assert.deepEqual(structuredClone(bill), {
    tokens: 150, input: 75, cached: 25, output: 40, reasoning: 10, requests: 2,
    fees: { input: null, cached: null, output: null, reasoning: null },
    missing: ["test"], cost: null,
  });
});

test("missing rates retain tokens and suppress partial charges", () => {
  const bill = calculate([usage, { ...usage, model: "OTHER" }], [rate]);
  assert.equal(bill.tokens, 300);
  assert.equal(bill.cost, null);
  assert.equal(bill.fees.input, null);
  assert.deepEqual([...bill.missing], ["other"]);
  assert.equal(calculate([{ ...usage, cached: 101 }], [rate]).cost, null);
  assert.equal(calculate([{ ...usage, reasoning: 51 }], [rate]).cost, null);
});

test("settings reject ambiguous or invalid rates and duplicate model overrides", () => {
  assert.equal(normalize([{ ...rate, input: " .75 ", model: " TEST " }])[0].input, "0.75");
  for (const value of ["", " ", null, 2, "-1", "1.0000001", "1e2", "NaN", "1,25", "1.2.3"]) {
    assert.equal(normalize([{ ...rate, input: value }]), null);
  }
  assert.equal(normalize([{ ...rate, name: " " }]), null);
  assert.equal(normalize([{ ...rate, model: "" }]), null);
  assert.equal(normalize([rate, { ...rate, model: " TEST " }]), null);
  assert.equal(normalize(Array.from({ length: 21 }, (_, i) => ({ ...rate, model: String(i) }))), null);
  assert.equal(normalize([]).length, 0);
});
