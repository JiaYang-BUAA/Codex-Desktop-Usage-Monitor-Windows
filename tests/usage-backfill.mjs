import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as zlib from "node:zlib";
import { backfill, seedArchive } from "../scripts/usage/backfill.mjs";

const base = new Date(2025, 4, 21, 8).getTime();
const now = base + 24 * 3600000;
test("archive prefers monitor snapshots, fills only absent closed hours and ignores private fields", async t => {
  const dir = await mkdtemp(path.join(tmpdir(),"usage-seed-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const bucket = (n,totalTokens) => ({start:base+n*3600000,totalTokens,extra:"secret"});
  const save = (file,updatedAt,tokenBuckets) => writeFile(path.join(dir,file),JSON.stringify({schemaVersion:1,updatedAt,tokenBuckets}));
  await save("usage-history.before-3.3.1.json",base,[bucket(0,22),bucket(1,11)]);
  await save("usage-history.json",now,[bucket(1,33),bucket(24,4)]);
  const input = {tokenBuckets:[bucket(0,1),bucket(1,2),bucket(2,44),bucket(24,5)]};
  const rows = await seedArchive(dir,input,{now});
  assert.deepEqual(rows.map(b=>b.totalTokens),[22,33,44]);
  assert.equal(JSON.stringify(rows).includes("secret"),false);
  assert.deepEqual(await seedArchive(dir,input,{now}),rows);
  await assert.rejects(seedArchive(dir,{...input,diagnostics:{failed:1}},{now}));
});
const row = (minute, type, payload) => JSON.stringify({
  timestamp: new Date(base + minute * 60000).toISOString(), type, payload
});
const meta = (id, extra = {}, min = 0) => row(min, "session_meta", { id, model_provider: "openai", ...extra });
const turn = (minute, id) => row(minute, "turn_context", { turn_id: id });
const tokens = (minute, n, cumulative = n, breakdown = true) => row(minute, "event_msg", {
  type: "token_count",
  info: {
    last_token_usage: { total_tokens: n, ...(breakdown ? {
      input_tokens: n - 1, output_tokens: 1, cached_input_tokens: n - 2
    } : {}) },
    total_token_usage: { total_tokens: cumulative }
  }
});

async function fixture(t) {
  const home = await mkdtemp(path.join(tmpdir(), "usage-backfill-"));
  t.after(() => rm(home, {recursive: true, force: true}));
  async function write(name, lines, archive = false) {
    const dir = path.join(home, archive ? "archived_sessions" : "sessions", "2025", "05", "21");
    await mkdir(dir, {recursive: true});
    await writeFile(path.join(dir, "rollout-" + name), Array.isArray(lines) ? lines.join("\r\n") : lines);
  }
  return { home, write, read: parallel => backfill({home, now, parallel}) };
}

test("hourly increments, cumulative replays, resets, archived copies, unknown breakdowns", async t => {
  const {write, read} = await fixture(t);
  const rows = [meta("sensitive-session"), turn(1, "sensitive-turn"), tokens(2, 20), tokens(3, 20),
    tokens(4, 5, 25), tokens(5, 20), tokens(125, 30, null, false), tokens(125, 30, null, false),
    tokens(200, 0, 50, false), tokens(1600, 3)];
  await write("a.jsonl", rows);
  await write("b.jsonl", rows, true);
  const result = await read();
  assert.deepEqual(result, await read(1));
  assert.deepEqual(result.tokenBuckets, [
    { start: base, totalTokens: 45, inputTokens: 42, cachedInputTokens: 39, outputTokens: 3 },
    { start: base + 7200000, totalTokens: 30, inputTokens: null, cachedInputTokens: null, outputTokens: null }
  ]);
  assert.equal(result.diagnostics.repeated, 2);
  assert.equal(result.diagnostics.duplicate, 6);
  assert.equal(result.diagnostics.counted, 4);
  assert.doesNotMatch(JSON.stringify(result), /sensitive|rollout|usage-backfill/);
});

test("restamped copies are assigned to the original hour regardless of worker order", async t => {
  const {write, read} = await fixture(t);
  await write("copy.jsonl", [meta("s"), turn(1, "same"), tokens(66, 40)]);
  await write("original.jsonl", [meta("s"), turn(1, "same"), tokens(6, 40)], true);
  const result = await read();
  assert.deepEqual(result, await read(1));
  assert.equal(result.tokenBuckets.length, 1);
  assert.equal(result.tokenBuckets[0].start, base);
  assert.equal(result.tokenBuckets[0].totalTokens, 40);
});

test("exclude inherited turns and third party providers, respect settings changes", async t => {
  const {write, read} = await fixture(t);
  await write("child.jsonl", [
    meta("child", { parent_thread_id: "ancestor" }, 20), meta("ancestor"),
    turn(1, "inherited"), tokens(2, 80),
    row(21, "event_msg", {type: "task_started", turn_id: "own"}), tokens(22, 30, 110)
  ]);
  await write("providers.jsonl", [
    meta("other", { model_provider: "custom" }), tokens(1, 400),
    row(5, "event_msg", {type: "thread_settings_applied", thread_settings: {model_provider_id: "openai"}}),
    tokens(6, 40, 440)
  ]);
  await write("unknown.jsonl", [tokens(1, 600)]);
  const result = await read();
  assert.equal(result.tokenBuckets[0].totalTokens, 70);
  assert.equal(result.diagnostics.inherited, 1);
  assert.equal(result.diagnostics.unknownProvider, 1);
  assert.equal(result.diagnostics.excludedProvider, 1);
});

test("stream chunk boundaries, BOM, malformed and empty records, truncated final line", async t => {
  const {write, read} = await fixture(t);
  assert.deepEqual((await read()).tokenBuckets, []);
  const start = "\uFEFF" + meta("large") + "\n";
  const prefix = start + " ".repeat(262144 - Buffer.byteLength(start) - 17);
  await write("large.jsonl", prefix + "\n" + tokens(1, 20) + "\n" +
    row(1, "response_item", {text: "private".repeat(90000)}) + "\n" + tokens(2, 5, 25) +
    '\n{"type":"event_msg","payload":{"type":"token_count","info":null}}\n{"type":"token_count"');
  const result = await read();
  assert.equal(result.tokenBuckets[0].totalTokens, 25);
  assert.equal(result.diagnostics.malformed, 1);
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test("compressed archive and unreadable frames", {skip: !zlib.zstdCompressSync}, async t => {
  const {write, read} = await fixture(t);
  await write("z.jsonl.zst", zlib.zstdCompressSync([meta("z"), tokens(5, 70)].join("\n")), true);
  await write("corrupt.jsonl.zst", "damaged");
  const result = await read();
  assert.equal(result.tokenBuckets[0].totalTokens, 70);
  assert.equal(result.diagnostics.compressed, 2);
  assert.equal(result.diagnostics.failed, 1);
});

test("CLI never overwrites existing files", async t => {
  const {home, write} = await fixture(t);
  await write("a.jsonl", [meta("cli"), tokens(1, 50)]);
  const script = fileURLToPath(new URL("../scripts/usage/backfill.mjs", import.meta.url));
  const output = path.join(home, "out.json");
  const run = () => execFileSync(process.execPath, [script, output], {
    env: {...process.env, CODEX_HOME: home}, stdio: "pipe"
  });
  run();
  const snapshot = await readFile(output, "utf8");
  assert.equal(JSON.parse(snapshot).tokenBuckets[0].totalTokens, 50);
  assert.throws(run, /EEXIST/);
  assert.equal(await readFile(output, "utf8"), snapshot);
});
