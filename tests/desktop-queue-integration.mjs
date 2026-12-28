import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import vm from "node:vm";
import { AppServerRpc, LocalCodexTokenTracker } from "../scripts/usage-client.mjs";
import { AutoResumeController, createAutoResumeStateStore } from "../scripts/auto-resume.mjs";
import { createDesktopQueueWake, createDesktopResumeSender, sendContinueThroughQueue } from "../scripts/desktop-request.mjs";

// Real app-server processes share only this fixture's home. The writer
// must not load the conversation; the owner must consume the queued message.
const command = process.env.CODEX_APP_RUNTIME_CLI_PATH;
if (!command || !path.isAbsolute(command) || !existsSync(command)) {
  console.log("SKIP: no explicit desktop runtime CLI for the offline queue integration.");
  process.exit(0);
}
const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-monitor-desktop-queue-"));
const cwd = path.join(root, "workspace");
const home = path.join(root, "codex-home");
const environment = Object.fromEntries(
  ["PATH", "SystemRoot", "WINDIR", "SystemDrive", "ComSpec", "PATHEXT", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"]
    .filter(name => process.env[name]).map(name => [name, process.env[name]])
);
Object.assign(environment, {
  TEMP: root, TMP: root, USERPROFILE: root, HOME: root, LOCALAPPDATA: root, APPDATA: root, CODEX_HOME: home,
  HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", ALL_PROXY: "http://127.0.0.1:1",
  NO_PROXY: "127.0.0.1,localhost", DO_NOT_TRACK: "1", OTEL_SDK_DISABLED: "true", RUST_LOG: "off",
});

let requests = 0;
let quotaExceeded = true;
const resetsAt = Math.floor(Date.now() / 1000) + 3600;
const model = http.createServer((req, res) => {
  if (req.url !== "/v1/responses") {
    res.writeHead(404).end();
    return;
  }
  req.resume();
  requests++;
  if (quotaExceeded) {
    res.writeHead(429, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { type: "usage_limit_reached", message: "Fixture quota exceeded",
      plan_type: "plus", resets_at: resetsAt } }));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const type of ["response.created", "response.completed"]) {
    const response = { id: `resp_${requests}`, status: "completed", output: [],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, response })}\n\n`);
  }
  res.end();
});

const completed = [];
const owner = new AppServerRpc({ command, environment, cwd, experimentalApi: true,
  onNotification(method, params) {
    if (method === "turn/completed") completed.push(params);
  } });
const client = () => new AppServerRpc({ command, environment, cwd, experimentalApi: true });
async function waitForCompleted(count) {
  const deadline = Date.now() + 30_000;
  while (completed.length < count && Date.now() < deadline) await delay(100);
  assert.ok(completed.length >= count, `Desktop host did not complete turn ${count}`);
  return completed[count - 1];
}

async function resumeAfterRestart(paused, pending, background = null) {
  const { threadId } = pending;
  let now = Date.now(), available = false, attempts = 0, writes = 0;
  const sessions = new Map();
  const accountKey = "a".repeat(64);
  const storePath = path.join(root, "monitor-resume.json");
  const settings = { autoResumeThreads: { [threadId]: { enabled: true, message: pending.message } } };
  const usage = remainingPercent => ({
    currentThreadId: background?.threadId ?? threadId, autoResumeTasks: { [threadId]: paused }, sources: { official: { status: "ready" } },
    resumeAccountKey: accountKey, resumeAccountSince: paused.quotaExceeded.timestamp - 1,
    resumeQuota: { accountKey, observedAt: now, windows: [{ id: "primaryRemaining", remainingPercent, resetsAt }] },
  });
  function queueClient() {
    const rpc = client();
    return {
      start: () => rpc.start(), stop: () => rpc.stop(),
      async request(method, params) {
        const result = await rpc.request(method, params);
        if (method === "thread/queue/add") {
          assert.ok(result.queuedSubmission?.id);
          writes++;
          if (!background) throw new Error("Fixture dropped the accepted queue receipt");
        }
        return result;
      },
    };
  }
  const makeController = async () => new AutoResumeController({
    store: await createAutoResumeStateStore(storePath), now: () => now,
    sendContinue: createDesktopResumeSender({
      sessions,
      resolveQueueCli: async () => { attempts++; return available ? command : null; },
      sendQueued: (resolved, attempt, canSubmit) => sendContinueThroughQueue(resolved, attempt, canSubmit, queueClient),
    }),
    wakeQueued: createDesktopQueueWake({ sessions }),
  });
  let controller = await makeController();
  try {
    await controller.settingsChanged(settings);
    await controller.observeUsage(usage(0));
    assert.equal(attempts, 0);
    quotaExceeded = false;
    now += 6000;
    await controller.observeUsage(usage(100));
    assert.equal(controller.statusForThread(threadId).reason, "desktop-request-client-unavailable");
    available = true;
    now += 30_000;
    await controller.observeUsage(usage(100));
    if (background) assert.equal(controller.statusForThread(threadId).status, "queued");
    else assert.equal(controller.statusForThread(threadId).reason, "desktop-send-unconfirmed");
    assert.equal(writes, 1);
    await controller.stop();
    // The next monitor can see the desktop again. It may load the original
    // thread, but must never send another message to either conversation.
    if (background) sessions.set("target", background);
    controller = await makeController();
    await controller.settingsChanged(settings);
    now += 60_000;
    await controller.observeUsage(usage(100));
    assert.equal(attempts, 2, "The restarted monitor must not submit again, even after a lost receipt");
    assert.equal(writes, 1);
  } finally {
    await controller.stop();
  }
}

async function readPause(threadId, turnId) {
  // Only the fake local provider is considered a subscription in this test.
  const tracker = new LocalCodexTokenTracker({ sessionRoot: path.join(home, "sessions"),
    counterPath: path.join(root, "counter.json"), officialModelProviders: ["fixture"] });
  try {
    tracker.setAutoResumeThreadIds([threadId]);
    const deadline = Date.now() + 5_000;
    do {
      const paused = (await tracker.refresh()).autoResumeTasks?.[threadId];
      if (paused?.currentStatus === "quota-paused" && paused.quotaExceeded.turnId === turnId) {
        assert.match(paused.quotaExceeded.eventId, /^[0-9a-f]{32}$/);
        return paused;
      }
      await delay(100);
    } while (Date.now() < deadline);
    assert.fail("Monitor did not recognize the latest quota failure");
  } finally {
    await tracker.stop();
  }
}

async function run() {
  await Promise.all([fs.mkdir(cwd), fs.mkdir(home)]);
  const help = (...args) => execFileSync(command, [...args, "--help"], { cwd, env: environment,
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: 10_000 });
  if (!/^\s+queue\s/m.test(help()) || !help("queue").includes("--resume")) {
    console.log("SKIP: desktop runtime predates the tested shared-queue protocol.");
    return;
  }
  await new Promise((resolve, reject) => { model.once("error", reject); model.listen(0, "127.0.0.1", resolve); });
  await fs.writeFile(path.join(home, "config.toml"), [
    'model_provider = "fixture"', 'model = "fixture"', "check_for_update_on_startup = false",
    "[model_providers.fixture]", 'name = "Offline fixture"',
    `base_url = "http://127.0.0.1:${model.address().port}/v1"`, 'wire_api = "responses"',
    "supports_websockets = false", "requires_openai_auth = false",
    "request_max_retries = 0", "stream_max_retries = 0", "[analytics]", "enabled = false", "",
  ].join("\n"));
  await owner.start();
  const options = { cwd, model: "fixture", modelProvider: "fixture", approvalPolicy: "never", sandbox: "read-only", ephemeral: false };
  const { thread } = await owner.request("thread/start", options);
  const threadId = thread.id;
  const first = await owner.request("turn/start", { threadId, input: [{ type: "text", text: "fixture anchor", text_elements: [] }] });
  const failure = await waitForCompleted(1);
  assert.equal(failure.turn.id, first.turn.id);
  assert.equal(failure.turn.error?.codexErrorInfo, "usageLimitExceeded");

  const paused = await readPause(threadId, first.turn.id);
  const pending = { threadId, turnId: paused.quotaExceeded.turnId, eventId: paused.quotaExceeded.eventId, message: "fixture resume" };
  const cancelled = await sendContinueThroughQueue(command, pending, () => false, client);
  assert.equal(cancelled.reason, "not-authorized");
  await resumeAfterRestart(paused, pending);
  const recovered = await waitForCompleted(2);
  assert.equal(recovered.threadId, threadId);
  assert.notEqual(recovered.turn.id, first.turn.id);
  assert.equal(recovered.turn.status, "completed");
  assert.equal(requests, 2);
  const { data } = await owner.request("thread/turns/list", { threadId, limit: 1, sortDirection: "desc", itemsView: "full" });
  const userMessage = data[0].items.find(item => item.type === "userMessage");
  assert.equal(userMessage?.content[0]?.text, pending.message);
  const obsolete = await sendContinueThroughQueue(command, pending, () => true, client);
  assert.equal(obsolete.reason, "not-authorized", "A new turn invalidates the old quota pause");
  assert.deepEqual((await owner.request("thread/queue/list", { threadId })).data, []);

  // Unload the failed conversation. A new desktop host is showing another
  // conversation, with no navigation or composer available to the monitor.
  quotaExceeded = true;
  const third = await owner.request("turn/start", { threadId, input: [{ type: "text", text: "fixture limit again", text_elements: [] }] });
  assert.equal((await waitForCompleted(3)).turn.error?.codexErrorInfo, "usageLimitExceeded");
  await owner.stop();
  const unloaded = await readPause(threadId, third.turn.id);
  const desktop = client();
  desktop.onNotification = owner.onNotification;
  let fifth;
  try {
    await desktop.start();
    const { thread: visible } = await desktop.request("thread/start", options);
    assert.notEqual(visible.id, threadId);
    const status = await desktop.request("thread/read", { threadId, includeTurns: false });
    assert.equal(status.thread.status.type, "notLoaded");
    const calls = [];
    const context = vm.createContext({ getSettings: () => ({ autoResumeThreads: { [threadId]: { enabled: true } } }), sendRequest(method, params) {
      calls.push({ method, threadId: params.threadId });
      return desktop.request(method, params);
    } });
    vm.runInContext(`window = { __CODEX_USAGE_MONITOR_STATE__: { getSettings }, __codexRoot: { _internalRoot: { current: {
      hostId: "local", requestPromises: new Map(), sendRequest
    } } } }`, context);
    const session = { evaluate: expression => vm.runInContext(expression, context) };
    const eventId = unloaded.quotaExceeded.eventId;
    await resumeAfterRestart(unloaded, { ...pending, turnId: third.turn.id, eventId }, { threadId: visible.id, session });
    const resumed = await waitForCompleted(4);
    assert.equal(resumed.threadId, threadId);
    assert.equal(resumed.turn.status, "completed");
    assert.equal(requests, 4);
    assert.ok(calls.every(call => call.threadId === threadId && ["thread/read", "thread/queue/list", "thread/turns/list", "thread/resume"].includes(call.method)));
    assert.equal(calls.filter(call => call.method === "thread/resume").length, 1);
    const turns = await desktop.request("thread/turns/list", { threadId, limit: 5, sortDirection: "desc", itemsView: "full" });
    assert.equal(turns.data.length, 4);
    assert.equal(turns.data[0].items.find(i => i.type === "userMessage")?.clientId, `codex-usage-monitor-${eventId}`);
    assert.deepEqual((await desktop.request("thread/queue/list", { threadId })).data, []);
    quotaExceeded = true;
    fifth = await desktop.request("turn/start", { threadId, input: [{ type: "text", text: "fixture final limit", text_elements: [] }] });
    assert.equal((await waitForCompleted(5)).turn.error?.codexErrorInfo, "usageLimitExceeded");
  } finally {
    await desktop.stop();
  }
  // A monitor started later must leave the user's existing message in place.
  const writer = client();
  try {
    await writer.start();
    const userId = randomUUID();
    const { queuedSubmission } = await writer.request("thread/queue/add", { threadId, clientUserMessageId: userId,
      input: [{ type: "text", text: "user's existing follow-up", text_elements: [] }] });
    const deferred = await sendContinueThroughQueue(command, { ...pending, eventId: randomUUID().replaceAll("-", ""),
      turnId: fifth.turn.id }, () => true, client);
    assert.equal(deferred.reason, "desktop-queue-pending");
    const queue = await writer.request("thread/queue/list", { threadId });
    assert.deepEqual(queue.data.map(entry => [entry.id, entry.clientUserMessageId]), [[queuedSubmission.id, userId]]);
    assert.equal(requests, 5, "A queue writer must not start a turn on behalf of an unloaded owner");
  } finally {
    await writer.stop();
  }
  console.log("PASS: loaded and unloaded quota-paused threads resumed once across a monitor restart, without switching conversations or duplicating a lost receipt.");
}

try {
  await run();
} finally {
  await owner.stop();
  if (model.listening) {
    model.closeAllConnections();
    await new Promise(resolve => model.close(resolve));
  }
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith("codex-monitor-desktop-queue-"));
  await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
