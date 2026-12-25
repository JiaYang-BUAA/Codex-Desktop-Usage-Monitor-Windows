import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { createPricingStore } from "../scripts/pricing-settings.mjs";

const source = await fs.readFile(new URL("../assets/usage-pricing.cjs", import.meta.url), "utf8");
const rate = { name: "Synthetic", model: "*", active: true, input: "1", cached: "0", output: "3", reasoning: "4" };
const config = { enabled: true, fields: ["turn", "cost", "speed"], rules: [rate] };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-price-"));
  const file = path.join(root, "turn-pricing.json");
  const sessions = [];
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const open = () => createPricingStore(path.join(root, "ui-settings.json"), () => sessions);
  async function connect(store) {
    const { window } = new JSDOM("", { url: "https://example.invalid", runScripts: "outside-only" });
    t.after(() => window.close());
    const session = new EventEmitter();
    session.evaluate = async expression => window.eval(expression);
    session.send = async (method, { name }) => {
      assert.equal(method, "Runtime.addBinding");
      window[name] = payload => session.emit("Runtime.bindingCalled", { name, payload });
    };
    sessions.push(session);
    await store.attach(session);
    await session.evaluate(await store.seed() + source);
    const ui = window.__CODEX_USAGE_MONITOR_MODULES__.pricingStore;
    window.__CODEX_USAGE_MONITOR_STATE__ = { applyPricing: ui.apply };
    return { ui, read: () => structuredClone(ui.read()) };
  }
  return { file, open, connect, disk: async () => JSON.parse(await fs.readFile(file, "utf8")) };
}

test("fresh installs have no prices, disk commits update all windows, empty stays empty", async t => {
  const { open, connect, disk, file } = await fixture(t);
  const store = await open();
  const a = await connect(store), b = await connect(store);
  assert.equal(a.read(), null);
  assert.equal(a.ui.error(), "");
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
  await a.ui.save({ ...config, extra: true, rules: [{ ...rate, extra: "drop" }] });
  await store.flush();
  assert.deepEqual(await disk(), config);
  assert.deepEqual(b.read(), config);
  await assert.rejects(a.ui.save({ ...config, rules: [rate, rate] }), /无法保存/);
  assert.deepEqual(await disk(), config);
  const empty = { ...config, rules: [] };
  await b.ui.save(empty);
  assert.deepEqual((await connect(await open())).read(), empty);
});

test("two simultaneous edits cannot silently replace each other's prices", async t => {
  const { open, connect, disk } = await fixture(t);
  const store = await open();
  const a = await connect(store), b = await connect(store);
  const first = a.ui.save(config);
  const stale = b.ui.save({ ...config, rules: [] });
  await Promise.all([first, assert.rejects(stale, /其他窗口/)]);
  assert.deepEqual(await disk(), config);
  assert.deepEqual(b.read(), config);
});

test("unrelated pricing.json is ignored and left intact on save", async t => {
  const { open, connect, file, disk } = await fixture(t);
  const other = path.join(path.dirname(file), "pricing.json");
  const initial = JSON.stringify(config);
  await fs.writeFile(other, initial);
  const a = await connect(await open());
  assert.equal(a.read(), null);
  assert.equal(a.ui.error(), "");
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
  const disabled = { ...config, enabled: false };
  await a.ui.save(disabled);
  assert.deepEqual(await disk(), disabled);
  assert.equal(await fs.readFile(other, "utf8"), initial);
});

test("only explicit opt-in enables the status bar, preserving disabled rates and field order", async t => {
  const { open, connect, file, disk } = await fixture(t);
  const input = { fields: config.fields, rules: [{ ...rate, active: false }, rate] };
  await fs.writeFile(file, JSON.stringify(input));
  const a = await connect(await open());
  assert.deepEqual(a.read(), { ...input, enabled: false });
  assert.deepEqual(await disk(), input);
  await assert.rejects(a.ui.save({ ...input, enabled: "true" }), /无法保存/);
  await assert.rejects(a.ui.save({ fields: input.fields, profiles: [rate] }), /无法保存/);
  await a.ui.save({ ...input, enabled: true });
  assert.deepEqual((await connect(await open())).read(), { ...input, enabled: true });
  await a.ui.save(input);
  assert.deepEqual(await disk(), { ...input, enabled: false });
});

test("a failed rename keeps active prices and removes temporary files, then allows retry", async t => {
  const { open, connect, file } = await fixture(t);
  const store = await open();
  await fs.mkdir(file);
  const a = await connect(store);
  await assert.rejects(a.ui.save(config), /无法保存/);
  assert.equal(a.read(), null);
  assert.deepEqual(await fs.readdir(path.dirname(file)), [path.basename(file)]);
  await fs.rmdir(file);
  await a.ui.save(config);
  assert.deepEqual(a.read(), config);
});

test("an unreadable configuration is never replaced with defaults", async t => {
  const { open, connect, file } = await fixture(t);
  await fs.writeFile(file, "{broken");
  const a = await connect(await open());
  assert.match(a.ui.error(), /无法读取 turn-pricing\.json/);
  await assert.rejects(a.ui.save(config), /无法读取/);
  assert.equal(await fs.readFile(file, "utf8"), "{broken");
});
