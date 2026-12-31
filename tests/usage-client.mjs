import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { usageForWindow } from "../scripts/injector.mjs";
import { ResetNotices } from "../scripts/usage/reset-notices.mjs";
import {
  ApiAccountUsageClient,
  ApiUsageClient,
  ResetForecastClient,
  DailyNewsClient,
  TIBO_ACTIVITY_REFRESH_MS,
  LocalCodexTokenTracker,
  CombinedUsageClient,
  UsageClient,
  accountLogIdentity,
  loadApiProviderConfig,
  mergeRateLimitSnapshot,
  mergeOfficialLocalUsage,
  normalizeApiUsageView,
  normalizeApiAccountView,
  normalizeCctqUsageView,
  normalizeCredentialBaseUrl,
  normalizeResetForecastView,
  normalizeUsageView,
  conversationTokenDelta,
  officialModelProvidersFromAccount,
  parseAppServerLine,
  parseLocalContextCompactionEvent,
  parseLocalQuotaExceededEvent,
  parseLocalTaskCompleteEvent,
  parseLocalTaskStartedEvent,
  parseLocalTurnAbortedEvent,
  parseLocalTokenContextEvent,
  parseLocalTokenUsageEvent,
  parseUsageLimitResetAt,
  sessionTokenDelta,
  toOfficialUsageSource,
  toSessionUsageSource,
  validateApiProviderConfig,
} from "../scripts/usage-client.mjs";
import { localTokenNextScanDelay } from "../scripts/usage/scheduling.mjs";
import { UsageHistory } from "../scripts/usage/history.mjs";

assert.equal(localTokenNextScanDelay({ now: 20000, lastActivityAt: 10000, activeScanMs: 2000, idleScanMs: 12000, activeWindowMs: 15000 }), 2000);
assert.equal(localTokenNextScanDelay({ now: 30001, lastActivityAt: 10000, activeScanMs: 2000, idleScanMs: 12000, activeWindowMs: 15000 }), 12000);
assert.equal(localTokenNextScanDelay({ now: 30001, lastActivityAt: null, activeScanMs: 2000, idleScanMs: 12000, activeWindowMs: 15000 }), 12000);

assert.deepEqual(parseAppServerLine('{"id":1,"result":{}}'), { id: 1, result: {} });
assert.equal(parseAppServerLine("  "), null);
assert.throws(() => parseAppServerLine("[]"), /JSON object/);
assert.throws(() => parseAppServerLine("not-json"), SyntaxError);

// A rejected initialization leaves the process alive unless the connection
// owner explicitly closes it. Use a pipe transport without launching Codex.
{
  const originalSpawn = childProcess.spawn;
  const children = [];
  let rejectInitialize = true;
  childProcess.spawn = () => {
    const child = new EventEmitter();
    child.exitCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const exit = () => {
      if (child.exitCode !== null) return;
      child.exitCode = 0;
      child.emit("exit", 0, null);
    };
    child.stdin.on("data", (data) => {
      const message = JSON.parse(String(data));
      if (!Object.hasOwn(message, "id")) return;
      const response = rejectInitialize && message.method === "initialize"
        ? { id: message.id, error: { message: "initialize rejected" } }
        : { id: message.id, result: {} };
      queueMicrotask(() => child.stdout.write(`${JSON.stringify(response)}\n`));
    });
    child.stdin.on("finish", exit);
    child.kill = exit;
    children.push(child);
    return child;
  };
  syncBuiltinESMExports();
  const client = new UsageClient({ command: "fixture-only", authStatePath: null });
  try {
    await client.refresh();
    assert.equal(client.view.status, "error");
    assert.equal(client.rpc, null);
    assert.equal(children[0].exitCode, 0, "failed initialize closes its child before retrying");
    rejectInitialize = false;
    await client.refresh();
    assert.equal(children.length, 2);
    assert.equal(children[1].exitCode, null, "a subsequent connection can initialize normally");
    const pending = client.rpc.request("account/rateLimits/read");
    assert.doesNotThrow(() => children[1].stdin.emit("error", new Error("pipe closed")));
    await assert.rejects(pending, /pipe closed/);
    await client.stop();
    assert.ok(children.every((child) => child.exitCode === 0), "stop releases every test transport");
  } finally {
    await client.stop();
    for (const child of children) child.kill();
    childProcess.spawn = originalSpawn;
    syncBuiltinESMExports();
  }
}

// Each child deliberately retains the account that was current when it started,
// matching a long-lived app-server. The marker is test data, never real auth.
{
  const directory = mkdtempSync(path.join(os.tmpdir(), "codex-quota-auth-"));
  const marker = path.join(directory, "login-state.fixture");
  const originalSpawn = childProcess.spawn;
  const children = [];
  const updates = [];
  let account = { usedPercent: 41, lifetimeTokens: 100 };
  let rejectLimits = false;
  let rejectUsage = false;
  let duringLimits = null;
  let markerSequence = 0;
  const changeLogin = () => writeFileSync(marker, `fixture-login-${++markerSequence}${".".repeat(markerSequence)}`);
  changeLogin();
  childProcess.spawn = () => {
    const cached = { ...account };
    const child = new EventEmitter();
    child.exitCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.requests = [];
    const exit = () => {
      if (child.exitCode !== null) return;
      child.exitCode = 0;
      child.emit("exit", 0, null);
    };
    child.stdin.on("data", (data) => {
      const message = JSON.parse(String(data));
      if (!Object.hasOwn(message, "id")) return;
      child.requests.push(message);
      let result = {};
      let error = null;
      if (message.method === "account/rateLimits/read") {
        result = { rateLimits: { limitId: "codex", credits: { balance: "12.30", unlimited: false }, primary: {
          usedPercent: cached.usedPercent, windowDurationMins: 10080, resetsAt: 1793100277,
        } } };
        if (rejectLimits) error = { message: "fixture quota unavailable" };
        duringLimits?.();
      } else if (message.method === "account/usage/read") {
        result = { summary: { lifetimeTokens: cached.lifetimeTokens, currentStreakDays: 7, longestStreakDays: 14 } };
        if (rejectUsage) error = { message: "fixture token usage unavailable" };
      } else if (message.method === "account/read") {
        assert.equal(message.params.refreshToken, false, "polling must not force token rotation");
        result = { account: { type: "chatgpt", planType: "prolite", ...cached.identity }, requiresOpenaiAuth: true };
      } else if (message.method === "config/read") {
        result = { config: { model_provider: "openai" } };
      }
      const response = error ? { id: message.id, error } : { id: message.id, result };
      queueMicrotask(() => child.stdout.write(`${JSON.stringify(response)}\n`));
    });
    child.stdin.on("finish", exit);
    child.kill = exit;
    children.push(child);
    return child;
  };
  syncBuiltinESMExports();
  const client = new UsageClient({
    command: "fixture-only", authStatePath: marker, onUpdate: (value) => updates.push(value),
  });
  const remaining = () => client.view.windows[0]?.remainingPercent;
  try {
    await Promise.all([client.refresh(), client.refresh(), client.refresh()]);
    assert.equal(children.length, 1, "overlapping refreshes share one connection");
    assert.equal(children[0].requests.filter((item) => item.method === "account/rateLimits/read").length, 1);
    assert.equal(remaining(), 59);
    assert.equal(client.view.creditsBalance, "12.3");
    assert.ok(Number.isFinite(client.view.creditsObservedAt));
    const firstKey = client.view.resumeAccountKey;
    assert.match(firstKey, /^[0-9a-f]{64}$/);
    const firstSince = client.view.resumeAccountSince;
    assert.ok(firstSince > 0 && firstSince <= client.view.resumeQuota.observedAt);
    assert.equal(client.view.resumeQuota.accountKey, firstKey);
    assert.deepEqual(client.view.resumeQuota.windows, [
      { id: "secondaryRemaining", remainingPercent: 59, resetsAt: 1793100277 },
    ]);
    for (const change of [
      {limitId: "codex_bengalfox", primary: {usedPercent: 0, windowDurationMins: 300}},
      {limitId: "codex", secondary: {usedPercent: 10, windowDurationMins: 300}},
      {limitId: "codex", primary: {resetsAt: 1793300277}},
    ]) {
      client.handleNotification("account/rateLimits/updated", {rateLimits: change});
      assert.equal(client.view.creditsObservedAt, null, "sparse notifications must not refresh a balance");
      assert.equal(client.view.resumeQuota, null, "a notification must never authorize recovery of an inherited window");
      assert.equal(client.view.resumeAccountKey, firstKey);
      assert.equal(client.view.resumeAccountSince, firstSince);
    }
    assert.equal(client.view.lifetimeTokens, 100);
    client.handleNotification("account/rateLimits/updated", {
      rateLimits: { limitId: "codex", credits: { balance: "0", hasCredits: false } },
    });
    assert.equal(client.view.creditsBalance, "0");
    assert.ok(Number.isFinite(client.view.creditsObservedAt));
    await client.refresh();
    assert.equal(children.length, 1, "an unchanged login reuses the connection");

    // A Spark notification is not a more recent reading of the main subscription.
    client.handleNotification("account/rateLimits/updated", { rateLimits: {
      limitId: "codex", primary: { usedPercent: 100, windowDurationMins: 10080 },
    } });
    duringLimits = () => {
      duringLimits = null;
      client.handleNotification("account/rateLimits/updated", { rateLimits: {
        limitId: "codex_bengalfox", primary: { usedPercent: 27, windowDurationMins: 300 },
      } });
    };
    await client.refresh();
    assert.equal(toOfficialUsageSource(client.view).metrics.find(m => m.id === "secondaryRemaining").value, "59%",
      "a model-only notification cannot suppress a fresh subscription read");
    assert.equal(client.view.windows.find(w => w.limitId === "codex_bengalfox").remainingPercent, 73);
    assert.equal(client.view.resumeQuota.windows[0].remainingPercent, 59, "only the full subscription read authorizes recovery");
    await client.refresh();

    // Hold another RPC after the full quota RPC already returned a positive
    // balance. A later exhausted notification must survive completion of the poll.
    const request = client.rpc.request.bind(client.rpc);
    let noticeAfterQuota;
    let finishConfig;
    const quotaReceived = new Promise(resolve => { noticeAfterQuota = resolve; });
    const configGate = new Promise(resolve => { finishConfig = resolve; });
    client.rpc.request = async (method, params) => {
      const value = await request(method, params);
      if (method === "account/rateLimits/read") {
        value.rateLimitResetCredits = {availableCount: 2, credits: null};
        noticeAfterQuota();
      }
      if (method === "config/read") await configGate;
      return value;
    };
    const poll = client.refresh();
    try {
      await quotaReceived;
      children[0].stdout.write(JSON.stringify({method: "account/rateLimits/updated", params: {
        rateLimits: { limitId: "codex", primary: { usedPercent: 100, windowDurationMins: 10080 } },
      }}) + "\n");
    } finally {
      finishConfig();
      client.rpc.request = request;
    }
    await poll;
    assert.equal(remaining(), 0, "the pending batch must not roll back a newer quota notification");
    assert.equal(client.view.freeResetCount, 2, "window notifications cannot suppress a new reset inventory");
    assert.equal(client.view.currentStreakDays, 7);
    assert.equal(client.view.resumeQuota, null, "an overlapping read cannot authorize recovery");
    assert.equal(client.view.quotaObservedAt, null, "the interrupted read is not a new history observation");
    await client.refresh();
    assert.equal(client.view.resumeQuota.windows[0].remainingPercent, 59);

    account = { usedPercent: 7, lifetimeTokens: 200 };
    rejectUsage = true;
    changeLogin();
    const updatesBeforeSwitch = updates.length;
    await client.refresh();
    assert.equal(children.length, 2);
    assert.equal(children[0].exitCode, 0, "only the obsolete owned transport is stopped");
    assert.equal(remaining(), 93, "login changes replace the stale quota client");
    assert.notEqual(client.view.resumeAccountKey, firstKey);
    assert.equal(client.view.resumeAccountSince, client.view.resumeQuota.observedAt, "an observed switch starts a new binding boundary");
    assert.equal(client.view.resumeQuota.accountKey, client.view.resumeAccountKey);
    assert.equal(client.view.lifetimeTokens, null, "a partial new-account result cannot inherit old token totals");
    assert.equal(client.view.currentStreakDays, null);
    assert.equal(client.view.longestStreakDays, null);
    assert.equal(client.view.freeResetCount, null);
    assert.equal(client.view.tokenUsageFetchedAt, null, "the new account cannot inherit an old token checkpoint");
    assert.ok(updates.slice(updatesBeforeSwitch).some((item) => item.status === "loading" && item.windows.length === 0));
    const currentView = client.view;
    children[0].stdout.write(`${JSON.stringify({
      method: "account/rateLimits/updated",
      params: { rateLimits: { primary: { usedPercent: 99, windowDurationMins: 10080 } } },
    })}\n`);
    assert.equal(client.view, currentView, "retired transport notifications cannot restore the old account");

    rejectUsage = false;
    rejectLimits = true;
    const lastQuotaTime = client.view.fetchedAt;
    const tokenPollTime = lastQuotaTime + 1000;
    const originalNow = Date.now;
    try {
      Date.now = () => tokenPollTime;
      await client.refresh();
    } finally {
      Date.now = originalNow;
    }
    assert.equal(client.view.status, "stale", "token success does not make a failed quota poll fresh");
    assert.equal(client.view.fetchedAt, lastQuotaTime);
    assert.equal(client.view.tokenUsageFetchedAt, tokenPollTime,
      "a successful token poll keeps its own checkpoint even when quota data remain stale");
    assert.equal(client.view.quotaObservedAt, null);
    assert.equal(client.view.resumeQuota, null, "token-only success is not a quota observation");
    assert.equal(remaining(), 93);
    assert.equal(client.view.lifetimeTokens, 200);
    assert.match(client.view.error, /quota unavailable/);
    rejectLimits = false;

    rmSync(marker);
    account = { usedPercent: 10, lifetimeTokens: 300 };
    await client.refresh();
    assert.equal(children.length, 3, "deleting the login state invalidates the connection");
    assert.equal(remaining(), 90);
    assert.equal(client.view.resumeAccountKey, null, "no marker and no stable RPC identity must fail closed");
    assert.equal(client.view.resumeQuota, null);
    assert.equal(client.view.resumeAccountSince, null);
    changeLogin();
    account = { usedPercent: 11, lifetimeTokens: 400 };
    await client.refresh();
    assert.equal(children.length, 4, "restoring login state invalidates the connection");
    assert.equal(remaining(), 89);

    const beforeRace = updates.length;
    duringLimits = () => {
      duringLimits = null;
      account = { usedPercent: 12, lifetimeTokens: 500 };
      changeLogin();
    };
    await client.refresh();
    assert.equal(client.rpc, null, "a login change during a request retires that transport");
    assert.equal(client.view.status, "error");
    assert.equal(client.view.resumeAccountKey, null);
    assert.equal(client.view.windows.length, 0, "clear account data immediately when a login changes during the poll");
    assert.equal(client.view.quotaObservedAt, null);
    assert.ok(updates.slice(beforeRace).every((item) => item.status !== "ready"),
      "mixed-login responses are never published as fresh");
    await client.refresh();
    assert.equal(children.length, 5);
    assert.equal(remaining(), 88);
    assert.equal(client.view.lifetimeTokens, 500);
    assert.equal(client.view.status, "ready");

    changeLogin();
    rejectLimits = true;
    await client.refresh();
    assert.equal(client.view.status, "error", "a new account with no successful quota has no stale quota to retain");
    assert.equal(client.view.windows.length, 0);
    assert.equal(client.view.fetchedAt, null);
    assert.equal(client.view.quotaObservedAt, null);

    rejectLimits = false;
    account.identity = {accountId: "business-a", id: "member-a", workspaceId: "workspace-a"};
    changeLogin();
    await client.refresh();
    const stableIdentity = client.view.resumeAccountKey;
    const stableSince = client.view.resumeAccountSince;
    changeLogin();
    await client.refresh();
    assert.equal(client.view.resumeAccountKey, stableIdentity, "credential rotation preserves an explicitly identified account");
    assert.equal(client.view.resumeAccountSince, stableSince, "an already confirmed account retains its eligible interruption history");
    account.identity = {...account.identity, workspaceId: "workspace-b"};
    changeLogin();
    await client.refresh();
    assert.notEqual(client.view.resumeAccountKey, stableIdentity, "changing workspace isolates even a known member");
    assert.equal(client.view.resumeAccountSince, client.view.resumeQuota.observedAt);
    account.identity = {workspaceId: "shared-workspace", email: "fixture-a@example.test"};
    changeLogin();
    await client.refresh();
    const workspaceMember = client.view.resumeAccountKey;
    account.identity.email = "fixture-b@example.test";
    changeLogin();
    await client.refresh();
    assert.notEqual(client.view.resumeAccountKey, workspaceMember, "members of a shared workspace have separate keys");
    assert.doesNotMatch(JSON.stringify(client.view), /fixture-[ab]@/);
    const previousMember = client.view.resumeAccountKey;
    account.identity.email = "fixture-c@example.test";
    duringLimits = () => {
      duringLimits = null;
      client.handleNotification("account/rateLimits/updated", { rateLimits: {
        limitId: "codex_bengalfox", primary: { usedPercent: 27, windowDurationMins: 300 },
      } });
    };
    await client.refresh();
    assert.notEqual(client.view.resumeAccountKey, previousMember);
    assert.equal(client.view.windows.some(w => w.limitId === "codex_bengalfox"), false,
      "a notification overlapping an RPC account switch must not follow the new account");
    rmSync(marker);
    account.identity = {workspaceId: "shared-workspace"};
    await client.refresh();
    assert.equal(client.view.resumeAccountKey, null, "an unscoped workspace by itself cannot identify a member");

    // Stop while a login-triggered reconnect is awaiting the old transport.
    // start() also awaits this refresh and must not reinstall its timer afterward.
    changeLogin();
    let releaseOldStop;
    let signalOldStop;
    const oldStopGate = new Promise((resolve) => { releaseOldStop = resolve; });
    const oldStopEntered = new Promise((resolve) => { signalOldStop = resolve; });
    const originalStop = client.rpc.stop.bind(client.rpc);
    client.rpc.stop = async () => {
      signalOldStop();
      await oldStopGate;
      await originalStop();
    };
    const childCountBeforeStop = children.length;
    const pendingStart = client.start();
    await oldStopEntered;
    await client.stop();
    releaseOldStop();
    await pendingStart;
    assert.equal(children.length, childCountBeforeStop, "stop cancels a pending replacement process");
    assert.equal(client.rpc, null);
    assert.equal(client.timer, null, "a stopped start() must not install a polling timer");
    assert.ok(children.every((child) => child.exitCode === 0));
  } finally {
    await client.stop();
    for (const child of children) child.kill();
    childProcess.spawn = originalSpawn;
    syncBuiltinESMExports();
    rmSync(directory, { recursive: true, force: true });
  }
}

const quotaObservedAt = new Date(2026, 7, 30, 14, 0, 0).getTime();
assert.equal(
  parseUsageLimitResetAt("You've hit your usage limit. You can try again at Aug 30th, 2026 2:14 AM.", quotaObservedAt),
  new Date(2026, 7, 30, 2, 14, 0).getTime(),
);
assert.equal(
  parseUsageLimitResetAt("You can try again at 3:21 PM.", quotaObservedAt),
  new Date(2026, 7, 30, 15, 21, 0).getTime(),
);
assert.equal(
  parseUsageLimitResetAt("You can try again at 3:21 PM.", new Date(2026, 7, 30, 16, 0, 0).getTime()),
  new Date(2026, 7, 31, 15, 21, 0).getTime(),
);
const quotaEvent = parseLocalQuotaExceededEvent(JSON.stringify({
  timestamp: new Date(quotaObservedAt).toISOString(),
  type: "event_msg",
  payload: {
    type: "task_complete",
    turn_id: "019fb3b1-2638-7bb0-9a90-ec83b5bca0f3",
    error: { message: "You can try again at 3:21 PM.", codex_error_info: "usage_limit_exceeded" },
  },
}));
assert.equal(quotaEvent.turnId, "019fb3b1-2638-7bb0-9a90-ec83b5bca0f3");
assert.equal(quotaEvent.resetAt, new Date(2026, 7, 30, 15, 21, 0).getTime());
assert.match(quotaEvent.eventId, /^[0-9a-f]{32}$/);
assert.equal(parseLocalQuotaExceededEvent(JSON.stringify({ type: "event_msg", payload: { type: "task_complete", error: { codex_error_info: "other" } } })), null);
assert.deepEqual(parseLocalTaskCompleteEvent(JSON.stringify({
  timestamp: new Date(quotaObservedAt).toISOString(),
  type: "event_msg",
  payload: { type: "task_complete", turn_id: "019fb3b1-2638-7bb0-9a90-ec83b5bca0f3", error: null },
})), {
  timestamp: quotaObservedAt,
  turnId: "019fb3b1-2638-7bb0-9a90-ec83b5bca0f3",
  durationMs: null,
  firstTokenMs: null,
  failed: false,
  errorInfo: null,
  errorMessage: null,
});
assert.deepEqual(parseLocalTurnAbortedEvent(JSON.stringify({
  timestamp: new Date(quotaObservedAt).toISOString(),
  type: "event_msg",
  payload: { type: "turn_aborted", turn_id: "019fb3b1-2638-7bb0-9a90-ec83b5bca0f3", reason: "interrupted" },
})), {
  timestamp: quotaObservedAt,
  turnId: "019fb3b1-2638-7bb0-9a90-ec83b5bca0f3",
  durationMs: null,
  reason: "interrupted",
});

for (const accountType of ["chatgpt", "chatgptAuthTokens", "personalAccessToken"]) {
  assert.deepEqual(officialModelProvidersFromAccount(
    { account: { type: accountType }, requiresOpenaiAuth: true },
    { config: { model_provider: "custom", model_providers: { custom: { requires_openai_auth: true } } } },
  ), ["custom", "openai"]);
}
assert.deepEqual(officialModelProvidersFromAccount(
  { account: { type: "chatgpt" }, requiresOpenaiAuth: false },
  { config: { model_provider: "custom", model_providers: { custom: { requires_openai_auth: false } } } },
), ["openai"]);
assert.deepEqual(officialModelProvidersFromAccount(
  { account: { type: "apiKey" }, requiresOpenaiAuth: true },
  { config: { model_providers: { custom: { requires_openai_auth: true } } } },
), []);

const rateLimits = {
  rateLimits: {
    limitId: "codex",
    primary: { usedPercent: 32, windowDurationMins: 300, resetsAt: 1784700000 },
    secondary: { usedPercent: 58, windowDurationMins: 10080, resetsAt: 1785200000 },
  },
  rateLimitsByLimitId: {
    codex: {
      limitId: "codex",
      primary: { usedPercent: 32, windowDurationMins: 300, resetsAt: 1784700000 },
      secondary: { usedPercent: 58, windowDurationMins: 10080, resetsAt: 1785200000 },
    },
  },
};
const tokenUsage = {
  summary: { lifetimeTokens: 1250000 },
  dailyUsageBuckets: [
    { startDate: "2026-07-15", tokens: 999999 },
    { startDate: "2026-07-21", tokens: 9000 },
    { startDate: "2026-07-22", tokens: 18400 },
  ],
};
const now = new Date(2026, 6, 22, 12, 0, 0);
const view = normalizeUsageView(rateLimits, tokenUsage, now);
assert.equal(view.status, "ready");
assert.deepEqual(view.windows, [
  { label: "5小时", remainingPercent: 68, windowDurationMins: 300, resetsAt: 1784700000, limitId: "codex" },
  { label: "7天", remainingPercent: 42, windowDurationMins: 10080, resetsAt: 1785200000, limitId: "codex" },
]);
assert.equal(view.todayTokens, 18400);
assert.equal(view.last7DaysTokens, 27400);
assert.equal(view.lifetimeTokens, 1250000);
{
  const expiry = new Date(2026, 6, 24, 13, 56, 40).getTime() / 1000;
  const credits = [
    { status: "available", expiresAt: expiry + 86400 },
    { status: "available", expiresAt: null },
    { status: "consumed", expiresAt: expiry - 3600 },
    { status: "available", expiresAt: now.getTime() / 1000 },
    { status: "available", expiresAt: expiry, id: "private-reset-id" },
  ];
  const stats = (availableCount, rows, currentStreakDays, longestStreakDays) =>
    normalizeUsageView({ ...rateLimits, rateLimitResetCredits: { availableCount, credits: rows } },
      { summary: { currentStreakDays, longestStreakDays } }, now);
  const values = (sample, clock = now.getTime()) => toOfficialUsageSource(sample, clock).metrics
    .filter(m => /freeReset|StreakDays/.test(m.id)).map(m => m.value);
  const known = stats(8, credits, 28, 32);
  assert.deepEqual(values(mergeOfficialLocalUsage(known, null, now)), ["8", "07-24 13:56", "28", "32"]);
  assert.doesNotMatch(JSON.stringify(known), /private-reset-id/);
  assert.deepEqual(values(stats(0, credits, 0, 0)), ["0", "--", "0", "0"]);
  assert.deepEqual(values(stats(2, null, null, 12)), ["2", "--", "--", "12"]);
  assert.deepEqual(values(stats(1, [{status:"available",expiresAt:null}], 1, 1)), ["1", "--", "1", "1"]);
  assert.deepEqual(values(stats(-1, [], false, 1.5)), ["--", "--", "--", "--"]);
  assert.deepEqual(values(view), ["--", "--", "--", "--"]);
  assert.equal(values(known, expiry * 1000)[1], "--", "expired dates must not linger in a cached sample");
}
for (const missing of [null, false, "", " ", []]) {
  const result = normalizeUsageView(rateLimits, { summary: { lifetimeTokens: missing },
    dailyUsageBuckets: [{startDate: "2026-07-22", tokens: missing}] }, now);
  assert.equal(result.lifetimeTokens, null, "an empty account response must not reset an official token baseline");
  assert.equal(result.todayTokens, null);
  assert.equal(result.last7DaysTokens, null);
}
assert.equal(normalizeUsageView(rateLimits, {summary: {lifetimeTokens: 0}}, now).lifetimeTokens, 0);
for (const invalidPercent of [null, undefined, "", "   ", false, [], [0], {}]) {
  const missingPercent = normalizeUsageView({ rateLimits: {
    limitId: "codex", primary: { usedPercent: invalidPercent, windowDurationMins: 300 },
  } }, null, now);
  assert.equal(missingPercent.windows.length, 0, "unknown usage must not become 100% remaining");
}
{
  const main = rateLimits.rateLimits;
  const spark = { limitId: "codex_bengalfox", primary: { usedPercent: 90, windowDurationMins: 300 } };
  const keyedFirst = normalizeUsageView({
    rateLimits: { ...main, primary: { ...main.primary, usedPercent: 99 } },
    rateLimitsByLimitId: rateLimits.rateLimitsByLimitId,
  }, null, now);
  assert.equal(keyedFirst.windows[0].remainingPercent, 68, "keyed quota takes precedence over legacy data");
  const keyedWithoutEmbeddedId = normalizeUsageView({
    rateLimits: { ...spark, secondary: { usedPercent: 95, windowDurationMins: 10080 } },
    rateLimitsByLimitId: { codex: { primary: main.primary, secondary: main.secondary } },
  }, null, now);
  assert.equal(toOfficialUsageSource(keyedWithoutEmbeddedId).metrics.find((item) => item.id === "secondaryRemaining").value, "42%",
    "the main pool survives a model-specific legacy snapshot and a missing embedded ID");
  assert.equal(keyedWithoutEmbeddedId.windows.length, 4, "raw consumers retain all quota windows");
  const notificationClient = new UsageClient({ command: "fixture-only" });
  notificationClient.rateLimits = { rateLimits: main };
  notificationClient.handleNotification("account/rateLimits/updated", { rateLimits: spark });
  assert.equal(notificationClient.rateLimits.rateLimitsByLimitId.codex.secondary.usedPercent, 58);
  assert.equal(notificationClient.rateLimits.rateLimitsByLimitId.codex_bengalfox.secondary, undefined,
    "model-specific notifications cannot inherit a main-pool window");
  assert.equal(toOfficialUsageSource(notificationClient.view).metrics.find((item) => item.id === "secondaryRemaining").value, "42%");
  notificationClient.handleNotification("account/rateLimits/updated", { rateLimits: { secondary: { usedPercent: 60 } } });
  const source = toOfficialUsageSource(notificationClient.view);
  assert.equal(source.metrics.find((item) => item.id === "primaryRemaining").value, "68%");
  assert.equal(source.metrics.find((item) => item.id === "secondaryRemaining").value, "40%",
    "sparse main-pool updates resume from the main pool after Spark");
}
const official = toOfficialUsageSource(view, now.getTime(), 45000);
const primaryResetDate = new Date(view.windows[0].resetsAt * 1000);
const secondaryResetDate = new Date(view.windows[1].resetsAt * 1000);
const padResetPart = (value) => String(value).padStart(2, "0");
const expectedPrimaryReset = `${padResetPart(primaryResetDate.getMonth() + 1)}-${padResetPart(primaryResetDate.getDate())} ${padResetPart(primaryResetDate.getHours())}:${padResetPart(primaryResetDate.getMinutes())}`;
const expectedSecondaryReset = `${padResetPart(secondaryResetDate.getMonth() + 1)}-${padResetPart(secondaryResetDate.getDate())} ${padResetPart(secondaryResetDate.getHours())}:${padResetPart(secondaryResetDate.getMinutes())}`;
assert.deepEqual(official.metrics.filter((item) => item.defaultVisible).map((item) => item.id), ["primaryRemaining", "todayTokens"]);
assert.equal(official.metrics.find((item) => item.id === "primaryRemaining").label, "5小时剩余");
assert.equal(official.metrics.find((item) => item.id === "primaryRemaining").value, "68%");
assert.equal(official.metrics.find((item) => item.id === "primaryRemaining").resetsAt, view.windows[0].resetsAt);
assert.equal(official.metrics.find((item) => item.id === "secondaryRemaining").label, "7天剩余");
assert.equal(official.metrics.find((item) => item.id === "secondaryRemaining").value, "42%");
assert.equal(official.metrics.find((item) => item.id === "secondaryRemaining").resetsAt, view.windows[1].resetsAt);
assert.notEqual(expectedPrimaryReset, expectedSecondaryReset);
assert.ok(!official.metrics.some((item) => item.id === "secondaryReset"));
assert.equal(official.metrics.find((item) => item.id === "primaryReset").value, expectedPrimaryReset);
const noShortReset = toOfficialUsageSource({ ...view, windows: [{ ...view.windows[0], resetsAt: null }, view.windows[1]] });
assert.equal(noShortReset.metrics.find(m => m.id === "primaryReset").value, expectedSecondaryReset,
  "a missing short reset time falls back to the weekly reset");
assert.match(official.metrics.find((item) => item.id === "primaryReset").value, /^\d{2}-\d{2} \d{2}:\d{2}$/);
assert.equal(official.metrics.find((item) => item.id === "todayTokens").value, "2万");
assert.equal(official.metrics.find((item) => item.id === "last7DaysTokens").value, "3万");
assert.equal(official.metrics.find((item) => item.id === "lifetimeTokens").value, "125万");
assert.equal(official.nextRefreshAt - official.fetchedAt, 45000);
const largeOfficial = toOfficialUsageSource({ ...view, todayTokens: 123456789, lifetimeTokens: 100000000 }, now.getTime());

const proLimits = {
  rateLimits: { limitId: "codex", planType: "pro", primary: rateLimits.rateLimits.secondary, secondary: null },
  rateLimitsByLimitId: {
    codex: { limitId: "codex", planType: "pro", primary: rateLimits.rateLimits.secondary, secondary: null },
    codex_bengalfox: { limitId: "codex_bengalfox", planType: "pro", primary: rateLimits.rateLimits.primary, secondary: rateLimits.rateLimits.secondary },
  },
};
const proView = normalizeUsageView(proLimits, tokenUsage, now);
const rawProWindows = JSON.stringify(proView.windows);
const proOfficial = toOfficialUsageSource(proView, now.getTime());
assert.equal(proView.planType, "pro");
assert.ok(proView.windows.some((item) => item.limitId === "codex_bengalfox"), "raw quota data stays unchanged for backend consumers");
assert.equal(proOfficial.metrics.find((item) => item.id === "primaryRemaining").value, "--");
assert.equal(proOfficial.metrics.find((item) => item.id === "primaryRemaining").resetsAt, null);
assert.equal(proOfficial.metrics.find((item) => item.id === "secondaryRemaining").value, "42%");
assert.equal(proOfficial.metrics.find((item) => item.id === "primaryReset").value, expectedSecondaryReset);
assert.equal(JSON.stringify(proView.windows), rawProWindows);
assert.equal(toOfficialUsageSource({ ...view, planType: " Pro " }).metrics.find((item) => item.id === "primaryRemaining").value, "--", "Pro keeps a placeholder even if a main 5h window exists");
for (const planType of ["plus", "team", "enterprise", null]) {
  assert.equal(toOfficialUsageSource({ ...view, planType }).metrics.find((item) => item.id === "primaryRemaining").value, "68%");
}
const sparkOnly = toOfficialUsageSource({ ...proView, windows: proView.windows.filter((item) => item.limitId !== "codex") });
assert.equal(sparkOnly.metrics.find((item) => item.id === "secondaryRemaining").value, "--");
assert.equal(sparkOnly.metrics.find((item) => item.id === "primaryReset").value, "--");
assert.equal(normalizeUsageView(rateLimits, null, now, { account: { planType: "Pro" } }).planType, "pro");
assert.equal(normalizeUsageView({ ...rateLimits, rateLimits: { ...rateLimits.rateLimits, planType: "plus" } }, null, now, { account: { planType: "pro" } }).planType, "plus");
assert.equal(largeOfficial.metrics.find((item) => item.id === "todayTokens").value, "1.23亿");
assert.equal(largeOfficial.metrics.find((item) => item.id === "lifetimeTokens").value, "1.00亿");

const missingToday = normalizeUsageView(rateLimits, {
  summary: { lifetimeTokens: 1250000 },
  dailyUsageBuckets: [{ startDate: "2026-07-15", tokens: 169875 }],
}, now);
assert.equal(missingToday.todayTokens, null);
assert.equal(missingToday.last7DaysTokens, null);
assert.equal(missingToday.tokenUsageAvailable, true);
assert.equal(missingToday.latestUsageDate, "2026-07-15");
assert.match(missingToday.error, /最新数据截至 2026-07-15/);
assert.equal(toOfficialUsageSource(missingToday, now.getTime()).metrics.find((item) => item.id === "todayTokens").value, "--");
const explicitZeroToday = normalizeUsageView(rateLimits, {
  summary: { lifetimeTokens: 1250000 },
  dailyUsageBuckets: [{ startDate: "2026-07-22", tokens: 0 }],
}, now);
assert.equal(explicitZeroToday.todayTokens, 0);
assert.equal(explicitZeroToday.last7DaysTokens, 0);
assert.equal(toOfficialUsageSource(explicitZeroToday, now.getTime()).metrics.find((item) => item.id === "todayTokens").value, "0");

const tokenEventLine = JSON.stringify({
  timestamp: now.toISOString(),
  type: "event_msg",
  payload: {
    type: "token_count",
    info: {
      total_token_usage: {
        total_tokens: 150,
        input_tokens: 120,
        cached_input_tokens: 80,
        output_tokens: 30,
      },
      last_token_usage: { total_tokens: 50 },
    },
  },
});
assert.equal(parseLocalTokenUsageEvent(tokenEventLine, "2026-07-22")?.tokens, 50);
assert.equal(parseLocalTokenUsageEvent(tokenEventLine, "2026-07-22")?.totalTokens, 150);
assert.equal(parseLocalTokenUsageEvent(tokenEventLine, "2026-07-22")?.totalInputTokens, 120);
assert.equal(parseLocalTokenUsageEvent(tokenEventLine, "2026-07-22")?.totalCachedInputTokens, 80);
assert.equal(parseLocalTokenUsageEvent(tokenEventLine, "2026-07-21"), null);
assert.equal(parseLocalTokenUsageEvent('{"payload":{"type":"user_message","text":"token_count"}}'), null);
assert.deepEqual(parseLocalContextCompactionEvent(JSON.stringify({
  timestamp: "2026-07-22T04:00:00.500Z",
  type: "compacted",
  payload: { window_number: 3, replacement_history: [] },
})), {
  timestamp: Date.parse("2026-07-22T04:00:00.500Z"),
  windowNumber: 3,
});
assert.equal(parseLocalContextCompactionEvent('{"type":"event_msg","payload":{"type":"context_compacted"}}'), null);
assert.deepEqual(parseLocalTokenContextEvent(JSON.stringify({
  timestamp: "2026-07-22T04:00:00.000Z",
  type: "turn_context",
  payload: { turn_id: "019f8e6a-f751-7963-8474-551fcc730496" },
})), {
  kind: "turn",
  timestamp: Date.parse("2026-07-22T04:00:00.000Z"),
  turnId: "019f8e6a-f751-7963-8474-551fcc730496",
});
assert.deepEqual(parseLocalTokenContextEvent(JSON.stringify({
  timestamp: "2026-07-22T04:00:01.000Z",
  type: "event_msg",
  payload: {
    type: "thread_settings_applied",
    thread_settings: { model_provider_id: "OpenAI" },
  },
})), {
  kind: "settings",
  timestamp: Date.parse("2026-07-22T04:00:01.000Z"),
  modelProvider: "openai",
});
assert.deepEqual(parseLocalTokenContextEvent(JSON.stringify({
  timestamp: "2026-07-22T04:00:02.000Z",
  type: "session_meta",
  payload: {
    id: "019f8e6a-f751-7963-8474-551fcc730496",
    parent_thread_id: "019f8e6a-f751-7963-8474-551fcc730400",
    model_provider: "ChatGPT",
  },
})), {
  kind: "session",
  timestamp: Date.parse("2026-07-22T04:00:02.000Z"),
  sessionId: "019f8e6a-f751-7963-8474-551fcc730496",
  parentThreadId: "019f8e6a-f751-7963-8474-551fcc730400",
  modelProvider: "chatgpt",
  forked: true,
});

const forkMeta = parseLocalTokenContextEvent(JSON.stringify({
  type: "session_meta", payload: { forked_from_id: "019f8e6a-f751-7963-8474-551fcc730400" },
}));
assert.equal(forkMeta.parentThreadId, "019f8e6a-f751-7963-8474-551fcc730400");
assert.equal(forkMeta.forked, true);
assert.equal(forkMeta.agentParent, undefined);
assert.equal(conversationTokenDelta(150, 100), 50);
assert.equal(conversationTokenDelta(150, null), 150);
assert.equal(conversationTokenDelta(0, null), 0);
assert.equal(conversationTokenDelta(0, 0), 0);
assert.equal(conversationTokenDelta(20, 50), 0);
assert.equal(conversationTokenDelta(-1, 0), null);
assert.equal(sessionTokenDelta(150, 100), 50);
assert.equal(sessionTokenDelta(20, 50), 20);
assert.equal(sessionTokenDelta(20, null), 20);
assert.equal(sessionTokenDelta(-1, 0), null);

function localDateString(value) {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function localNoonTimestamp() {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  return date.getTime();
}

function uuidAt(timestamp, suffix = 1) {
  const prefix = Math.trunc(timestamp).toString(16).padStart(12, "0").slice(-12);
  const tail = `${Math.trunc(suffix).toString(16).padStart(20, "0")}`.slice(-20);
  const compact = `${prefix}${tail}`;
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}

function sessionMeta(timestamp, id, provider, extra = {}) {
  return JSON.stringify({
    timestamp: new Date(timestamp).toISOString(),
    type: "session_meta",
    payload: { id, model_provider: provider, ...extra },
  });
}

function turnContext(timestamp, turnId) {
  return JSON.stringify({
    timestamp: new Date(timestamp).toISOString(),
    type: "turn_context",
    payload: { turn_id: turnId },
  });
}

function providerSettings(timestamp, provider) {
  return JSON.stringify({
    timestamp: new Date(timestamp).toISOString(),
    type: "event_msg",
    payload: {
      type: "thread_settings_applied",
      thread_settings: { model_provider_id: provider },
    },
  });
}

function tokenCount(timestamp, totalTokens, lastTokens = totalTokens) {
  return JSON.stringify({
    timestamp: new Date(timestamp).toISOString(),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: { total_tokens: totalTokens },
        last_token_usage: { total_tokens: lastTokens },
      },
    },
  });
}

function tokenCountWithCache(timestamp, totalTokens, lastTokens, inputTokens, cachedInputTokens, lastInputTokens, lastCachedInputTokens, outputTokens) {
  return JSON.stringify({
    timestamp: new Date(timestamp).toISOString(),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: {
          total_tokens: totalTokens,
          input_tokens: inputTokens,
          cached_input_tokens: cachedInputTokens,
        },
        last_token_usage: {
          total_tokens: lastTokens,
          input_tokens: lastInputTokens,
          cached_input_tokens: lastCachedInputTokens,
          output_tokens: outputTokens,
        },
      },
    },
  });
}

function taskComplete(timestamp, turnId, error = null, durationMs = undefined) {
  return JSON.stringify({
    timestamp: new Date(timestamp).toISOString(),
    type: "event_msg",
    payload: { type: "task_complete", turn_id: turnId, error, duration_ms: durationMs },
  });
}

function taskStarted(timestamp, turnId) {
  return JSON.stringify({ timestamp: new Date(timestamp).toISOString(), type: "event_msg", payload: { type: "task_started", turn_id: turnId } });
}

function turnAborted(timestamp, turnId) {
  return JSON.stringify({
    timestamp: new Date(timestamp).toISOString(),
    type: "event_msg",
    payload: { type: "turn_aborted", turn_id: turnId, reason: "interrupted" },
  });
}

function contextCompacted(timestamp, windowNumber) {
  return JSON.stringify({
    timestamp: new Date(timestamp).toISOString(),
    type: "compacted",
    payload: { window_number: windowNumber, replacement_history: [] },
  });
}

function quotaExceeded(timestamp, turnId) {
  return JSON.stringify({
    timestamp: new Date(timestamp).toISOString(),
    type: "event_msg",
    payload: {
      type: "task_complete",
      turn_id: turnId,
      error: {
        message: "You've hit your usage limit. You can try again at Aug 31st, 2026 3:21 PM.",
        codex_error_info: "usage_limit_exceeded",
      },
    },
  });
}

const chunkRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-chunks-"));
try {
  const clock = localNoonTimestamp();
  const id = uuidAt(clock - 5000, 399);
  const file = path.join(chunkRoot, "rollout-" + id + ".jsonl");
  const tracker = new LocalCodexTokenTracker({ sessionRoot: chunkRoot, counterPath: null, now: () => clock });
  const header = sessionMeta(clock - 5000, id, "openai") + "\r\n";
  const large = JSON.stringify({ timestamp: new Date(clock - 3000).toISOString(), type: "event_msg",
    payload: { type: "token_count", padding: "测".repeat(3 * 1024 * 1024), info: { last_token_usage: { total_tokens: 17 } } } });
  writeFileSync(file, header + large);
  tracker.setCurrentThreadId(id);
  assert.equal((await tracker.refresh()).currentTaskTokens, null);
  assert.equal(tracker.fileStates.get(file).offset, Buffer.byteLength(header), "incomplete line stays uncommitted");
  tracker.lastActivityAt = null;
  await tracker.refresh();
  assert.equal(tracker.lastActivityAt, null, "an unchanged partial line must not keep the scanner busy");
  appendFileSync(file, "\r\n" + tokenCount(clock - 1000, 8) + "\n");
  assert.equal((await tracker.refresh()).currentTaskTokens, 25, "consume a multi-chunk UTF-8 line and the following row once");
  assert.equal((await tracker.refresh()).currentTaskTokens, 25);
} finally { rmSync(chunkRoot, { recursive: true, force: true }); }

const weeklyRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-weekly-agents-"));
try {
  let clock = new Date(2026, 11, 20, 12).getTime(), changed = 0;
  const first = new Date(2026, 11, 14).getTime();
  const previousFirst = new Date(2026, 11, 13).getTime();
  // The timestamp itself can end in -0000 at local midnight (e.g. Dec 13 UTC).
  const v7 = at => uuidAt(at).slice(0, 13) + "-7000-8000-000000000001";
  const root = v7(first - 2), child = v7(first), nested = v7(first + 1);
  const spawned = parent => ({ source: { subagent: { thread_spawn: { parent_thread_id: parent } } } });
  const write = (file, id, extra, at = clock) => writeFileSync(path.join(weeklyRoot, file + ".jsonl"),
    sessionMeta(at, id, "openai", extra) + "\n");
  write("main", root);
  write("fork", v7(clock), { forked_from_id: root });
  write("old", v7(first - 1), spawned(root));
  write("expired", v7(previousFirst - 1), spawned(root));
  write("self", v7(clock - 1), spawned(v7(clock - 1)));
  const tracker = new LocalCodexTokenTracker({ sessionRoot: weeklyRoot, counterPath: null,
    now: () => clock, onUpdate: () => { changed++; } });
  assert.equal((await tracker.refresh()).weeklyAgents, null, "partial header discovery is not a zero count");
  tracker.setCurrentThreadId(root);
  assert.deepEqual((await tracker.refresh()).weeklyAgents,
    { count: 0, days: 0, peak: 0, previous: { count: 1, days: 1, peak: 1 } });
  write("child", child, spawned(root));
  write("rotated", child, spawned(root));
  write("nested", nested, spawned(child));
  write("other-project", uuidAt(first - 1000), spawned("another-parent"));
  write("future", v7(clock + 1000), spawned(root));
  const view = await tracker.refresh();
  const previous = { count: 3, days: 2, peak: 2 };
  assert.deepEqual(view.weeklyAgents, { count: 3, days: 2, peak: 2, previous },
    "both windows count the nested agent but ignore the duplicate header");
  assert.equal((await tracker.refresh()).weeklyAgents, view.weeklyAgents, "reuse the discovery summary");
  const history = { days: [] };
  let published;
  Object.assign(Object.create(CombinedUsageClient.prototype), { localOfficial: tracker, localOfficialView: view,
    officialView: { status: "loading" }, apiView: { id: "fixture" }, refreshMs: 30000,
    history: { snapshot: () => history }, onUpdate: result => { published = result; } }).emit();
  assert.equal(published.usageHistory, history);
  assert.deepEqual(published.weeklyAgents, view.weeklyAgents);
  const before = changed;
  clock += 1000;
  assert.deepEqual((await tracker.refresh()).weeklyAgents, { count: 4, days: 2, peak: 2, previous });
  assert.equal(changed, before + 1, "agent-only changes reach open windows");
  write("late-previous", v7(previousFirst), spawned(root));
  assert.deepEqual((await tracker.refresh()).weeklyAgents,
    { count: 4, days: 2, peak: 2, previous: { count: 4, days: 2, peak: 2 } });
  assert.equal(changed, before + 2, "an update to the previous window alone reaches open windows");
  clock = new Date(2026, 11, 21).getTime();
  const yesterday = { count: 4, days: 2, peak: 2 };
  assert.deepEqual((await tracker.refresh()).weeklyAgents, { count: 2, days: 1, peak: 2, previous: yesterday });
  write("midnight", v7(clock), spawned(child));
  assert.deepEqual((await tracker.refresh()).weeklyAgents,
    { count: 3, days: 2, peak: 2, previous: yesterday }, "new midnight activity only enters the current window");
} finally { rmSync(weeklyRoot, { recursive: true, force: true }); }

const recordsRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-responses-"));
try {
  const now = localNoonTimestamp(), at = now - 10_000;
  const root = uuidAt(at), turn = uuidAt(at + 100), child = uuidAt(at + 200), own = uuidAt(at + 300);
  const append = (id, ...rows) => appendFileSync(path.join(recordsRoot, `rollout-${id}.jsonl`), [...rows, ""].join("\n"));
  const record = (ms, response_id, total_tokens, thread_id = root, turn_id = turn) =>
    JSON.stringify({ timestamp: new Date(at + ms).toISOString(), type: "token_usage_record",
      payload: { thread_id, turn_id, response_id, usage: { total_tokens } } });
  const header = sessionMeta(at, root, "openai");
  const history = new UsageHistory({ now: () => now });
  const options = { sessionRoot: recordsRoot, counterPath: null, now: () => now, officialModelProviders: ["openai"] };
  const tracker = new LocalCodexTokenTracker({ ...options, history });
  append(root, header, taskStarted(at + 100, turn), turnContext(at + 100, turn),
    tokenCountWithCache(at + 500, 20, 20, 15, 5, 15, 5, 5),
    tokenCountWithCache(at + 600, 32, 12, 25, 10, 10, 5, 2),
    contextCompacted(at + 700, 1), taskComplete(at + 1100, turn, null, 1000));
  tracker.setCurrentThreadId(root);
  const base = await tracker.refresh();
  assert.equal(base.currentTaskTokens, 32);
  append(root, record(510, "one", 20));
  assert.equal((await tracker.refresh()).currentTaskTokens, 32, "retain the unmatched legacy snapshot");
  append(root, record(610, undefined, 12), record(610, undefined, 12),
    record(710, "compact", 50), record(711, "compact", 50), record(712, "foreign", 500, child),
    record(713, "invalid", -2));
  const updated = await tracker.refresh();
  assert.equal(updated.currentTaskTokens, 82, "response-only compaction and ID-less records count once");
  assert.deepEqual(updated, { ...base, currentTaskTokens: 82 },
    "cumulative corrections do not affect last turn, timing, cache rates or subscription counters");
  const childHeader = sessionMeta(at + 200, child, "openai", {
    source: { subagent: { thread_spawn: { parent_thread_id: root, agent_nickname: "Alpha" } } },
  });
  append(child, childHeader, header, record(800, "copied", 50), record(801, "inherited", 60, child),
    turnContext(at + 900, own), record(901, "one", 8, child, own));
  const pending = await tracker.refresh();
  assert.equal(pending.subagents[0].tokens, 8, "response preceding its snapshot belongs only to this child");
  assert.equal(pending.todayTokens, 32);
  append(child, tokenCount(at + 902, 8), record(903, "two", 8, child, own));
  append(uuidAt(at + 905), childHeader, turnContext(at + 906, own), record(907, "one", 8, child, own));
  append(uuidAt(at + 910), header, turnContext(at + 911, turn), record(912, "compact", 50));
  const combined = view => toSessionUsageSource(view).metrics.find(m => m.id === "currentTaskTokens").exactTokens;
  const view = await tracker.refresh();
  assert.equal(combined(view), 98, "same-sized calls with distinct IDs survive, rotated responses deduplicate");
  assert.equal(view.todayTokens, 40);
  assert.equal(history.snapshot().tokenBuckets.reduce((n, b) => n + b.totalTokens, 0), 40);
  await tracker.stop();
  const restart = new LocalCodexTokenTracker(options);
  restart.setCurrentThreadId(root);
  assert.equal(combined(await restart.refresh()), 98);
  await restart.stop();
} finally { rmSync(recordsRoot, { recursive: true, force: true }); }

const durationTrackerRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-duration-test-"));
try {
  let clock = localNoonTimestamp();
  const thread = uuidAt(clock - 100_000, 401);
  const other = uuidAt(clock - 90_000, 402);
  const first = uuidAt(clock - 80_000, 403);
  const second = uuidAt(clock - 20_000, 404);
  const sessionPath = path.join(durationTrackerRoot, `rollout-${thread}.jsonl`);
  writeFileSync(sessionPath, [
    sessionMeta(clock - 100_000, thread, "openai"),
    // Rehydrated timestamps are identical: the official duration is authoritative.
    taskStarted(clock - 80_000, first), turnContext(clock - 80_000, first),
    taskComplete(clock - 80_000, first, null, 53196),
    taskComplete(clock - 79_000, first, null, 53196),
    taskStarted(clock - 20_000, second), turnContext(clock - 20_000, second),
    turnContext(clock - 5_000, second), "",
  ].join("\n"));
  writeFileSync(path.join(durationTrackerRoot, `rollout-${other}.jsonl`), [
    sessionMeta(clock - 90_000, other, "openai"), taskComplete(clock - 10_000, uuidAt(clock - 30_000, 405), null, 999999), "",
  ].join("\n"));
  const tracker = new LocalCodexTokenTracker({ sessionRoot: durationTrackerRoot, counterPath: null, now: () => clock });
  tracker.setCurrentThreadId(thread);
  let result = await tracker.refresh();
  assert.equal(result.executionTimeMs, 73196, "repeated contexts must not restart the current clock");
  assert.equal(result.executionTimeEstimated, true);
  assert.equal(result.executionTimeIncomplete, false);
  assert.equal(result.executionTimeRunning, true);
  assert.deepEqual(parseLocalTaskStartedEvent(taskStarted(clock, second)), { timestamp: clock, turnId: second });
  assert.equal(parseLocalTaskCompleteEvent(taskComplete(clock, second, null, -1)).durationMs, null);
  assert.equal(parseLocalTaskCompleteEvent(taskComplete(clock, second, null, "12")).durationMs, null);
  clock += 5_000;
  assert.equal((await tracker.refresh()).executionTimeMs, 78196);
  appendFileSync(sessionPath, `${taskComplete(clock, second, null, 199388)}\n`);
  result = await tracker.refresh();
  assert.equal(result.executionTimeMs, 252584, "completion replaces the estimate rather than adding it again");
  assert.equal(result.executionTimeEstimated, false);
  assert.equal(result.executionTimeRunning, false);
  const idleThread = uuidAt(clock - 900_000, 420);
  const idleTurn = uuidAt(clock - 700_000, 421);
  const nextActiveTurn = uuidAt(clock - 500, 422);
  const idlePath = path.join(durationTrackerRoot, `rollout-${idleThread}.jsonl`);
  const messageActivity = (timestamp, role) => JSON.stringify({
    timestamp: new Date(timestamp).toISOString(), type: "response_item", payload: { type: "message", role, content: [] },
  });
  writeFileSync(idlePath, [sessionMeta(clock - 900_000, idleThread, "openai"),
    taskStarted(clock - 700_000, idleTurn), turnContext(clock - 700_000, idleTurn),
    messageActivity(clock - 600_000, "assistant"),
    messageActivity(clock - 1500, "system"), messageActivity(clock - 1200, "developer"), messageActivity(clock - 1000, "user"), "",
  ].join("\n"));
  tracker.setCurrentThreadId(idleThread);
  result = await tracker.refresh();
  assert.equal(result.executionTimeMs, 100000, "late non-assistant messages cannot revive an orphan clock or count idle time");
  assert.equal(result.executionTimeRunning, false);
  appendFileSync(idlePath, [taskStarted(clock - 500, nextActiveTurn),
    messageActivity(clock - 100, "assistant"), ""].join("\n"));
  result = await tracker.refresh();
  assert.equal(result.executionTimeMs, 100500, "task_started alone assigns new activity to the new execution turn");
  assert.equal(result.executionTimeRunning, true);
  tracker.setCurrentThreadId(thread);
  clock += 1_000_000;
  assert.equal((await tracker.refresh()).executionTimeMs, 252584, "inter-turn idle time is excluded");
  const paused = uuidAt(clock, 406);
  appendFileSync(sessionPath, [taskStarted(clock - 10_000, paused), turnContext(clock - 10_000, paused), turnAborted(clock - 2_000, paused), ""].join("\n"));
  result = await tracker.refresh();
  assert.equal(result.executionTimeMs, 260584);
  assert.equal(result.executionTimeEstimated, true);
  assert.equal(result.executionTimeRunning, false);
  clock += 60_000;
  assert.equal((await tracker.refresh()).executionTimeMs, 260584, "paused rounds do not keep counting");
  const blocked = uuidAt(clock, 407);
  appendFileSync(sessionPath, [taskStarted(clock - 10_000, blocked), turnContext(clock - 10_000, blocked), quotaExceeded(clock - 8_000, blocked), ""].join("\n"));
  result = await tracker.refresh();
  assert.equal(result.executionTimeMs, 262584);
  assert.equal(result.currentStatus, "quota-paused", "backend status remains available for auto-resume");
  clock += 60_000;
  assert.equal((await tracker.refresh()).executionTimeMs, 262584);
  const orphan = uuidAt(clock - 600_000, 408);
  appendFileSync(sessionPath, [taskStarted(clock - 600_000, orphan), turnContext(clock - 580_000, orphan), ""].join("\n"));
  result = await tracker.refresh();
  assert.equal(result.executionTimeMs, 282584);
  assert.equal(result.executionTimeRunning, false, "stale orphan starts cannot run for days");
  assert.equal(result.executionTimeIncomplete, true);
  const missing = uuidAt(clock, 409);
  appendFileSync(sessionPath, `${taskComplete(clock, missing)}\n`);
  assert.equal((await tracker.refresh()).executionTimeIncomplete, true);
  const restarted = new LocalCodexTokenTracker({ sessionRoot: durationTrackerRoot, counterPath: null, now: () => clock });
  restarted.setCurrentThreadId(thread);
  assert.equal((await restarted.refresh()).executionTimeMs, 282584, "restart reconstructs the same total");
  tracker.setCurrentThreadId(other);
  assert.equal((await tracker.refresh()).executionTimeMs, 999999, "conversation clocks are independent");
  const fork = uuidAt(clock + 1, 410);
  const own = uuidAt(clock + 2, 411);
  writeFileSync(path.join(durationTrackerRoot, `rollout-${fork}.jsonl`), [
    sessionMeta(clock + 1, fork, "openai", { parent_thread_id: thread }),
    taskStarted(clock - 80_000, first), turnContext(clock - 80_000, first), taskComplete(clock - 79_000, first, null, 53196),
    taskStarted(clock + 2, own), turnContext(clock + 2, own), taskComplete(clock + 3, own, null, 1000), "",
  ].join("\n"));
  clock += 10;
  tracker.setCurrentThreadId(fork);
  assert.equal((await tracker.refresh()).executionTimeMs, 1000, "forks exclude inherited parent execution time");
  const sparseFork = uuidAt(clock + 1, 413);
  writeFileSync(path.join(durationTrackerRoot, `rollout-${sparseFork}.jsonl`), [
    sessionMeta(clock + 1, sparseFork, "openai", { parent_thread_id: thread }),
    taskComplete(clock + 2, first, null, 53196),
    taskComplete(clock + 3, uuidAt(clock + 2, 414), null, 0), "",
  ].join("\n"));
  tracker.setCurrentThreadId(sparseFork);
  result = await tracker.refresh();
  assert.equal(result.executionTimeMs, 0, "sparse own completion is counted but replayed parent completion is excluded");
  assert.equal(result.executionTimeIncomplete, false, "official zero duration is valid");
  tracker.setCurrentThreadId(uuidAt(clock, 412));
  assert.equal((await tracker.refresh()).executionTimeMs, null, "missing sessions are not a fabricated zero");
  const rotatedThread = uuidAt(clock - 2_000_000, 415);
  const rotatedTurn = uuidAt(clock - 1_000_000, 416);
  const oldPath = path.join(durationTrackerRoot, `rollout-${rotatedThread}.jsonl`);
  const rotatedPath = path.join(durationTrackerRoot, `rollout-${rotatedThread}_${uuidAt(clock, 417)}.jsonl`);
  writeFileSync(oldPath, [sessionMeta(clock - 2_000_000, rotatedThread, "openai"),
    taskComplete(clock - 1_500_000, uuidAt(clock - 1_600_000, 418), null, 1000), ""].join("\n"));
  writeFileSync(rotatedPath, [sessionMeta(clock - 2_000_000, rotatedThread, "openai"),
    taskComplete(clock - 1_400_000, uuidAt(clock - 1_450_000, 419), null, 2000),
    taskStarted(clock - 1_000_000, rotatedTurn), turnContext(clock - 1_000_000, rotatedTurn),
    JSON.stringify({ timestamp: new Date(clock - 1000).toISOString(), type: "response_item", payload: { type: "function_call_output", output: "fixture" } }), ""].join("\n"));
  const oldMtime = new Date(clock - 3 * 86400_000);
  utimesSync(oldPath, oldMtime, oldMtime);
  utimesSync(rotatedPath, oldMtime, oldMtime);
  tracker.setCurrentThreadId(rotatedThread);
  result = await tracker.refresh();
  assert.equal(result.executionTimeMs, 1003000, "rotated logs are grouped by their session header, not the runtime filename suffix");
  assert.equal(result.executionTimeRunning, true, "recent tool activity keeps a long round live without fresh context/token events");
  appendFileSync(rotatedPath, `${JSON.stringify({ timestamp: new Date(clock).toISOString(), type: "event_msg", payload: {
    type: "turn_aborted", turn_id: rotatedTurn, duration_ms: 11014,
  } })}\n`);
  result = await tracker.refresh();
  assert.equal(result.executionTimeMs, 14014, "official aborted duration replaces the estimate too");
  assert.equal(result.executionTimeEstimated, false);
  assert.equal(result.executionTimeRunning, false);
} finally {
  rmSync(durationTrackerRoot, { recursive: true, force: true });
}

const providerTrackerRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-provider-token-test-"));
try {
  const sessionRoot = path.join(providerTrackerRoot, "sessions");
  const counterPath = path.join(providerTrackerRoot, "official-token-counter.json");
  mkdirSync(sessionRoot, { recursive: true });
  const trackerNow = localNoonTimestamp();
  const trackerDateKey = localDateString(trackerNow);
  const threadId = uuidAt(trackerNow - 60_000, 1);
  const sessionPath = path.join(sessionRoot, `rollout-provider-${threadId}.jsonl`);
  const at = (seconds) => trackerNow - 50_000 + seconds * 1000;
  const zeroEvent = tokenCount(at(2), 0, 0);
  writeFileSync(sessionPath, [
    sessionMeta(at(0), threadId, "custom"),
    turnContext(at(1), uuidAt(at(1), 11)),
    providerSettings(at(1), "openai"),
    zeroEvent,
    zeroEvent,
    turnContext(at(3), uuidAt(at(3), 12)),
    providerSettings(at(3), "custom"),
    tokenCount(at(4), 10, 10),
    turnContext(at(5), uuidAt(at(5), 13)),
    providerSettings(at(5), "openai"),
    tokenCount(at(6), 30, 20),
    contextCompacted(at(6.5), 1),
    turnContext(at(7), uuidAt(at(7), 14)),
    providerSettings(at(7), "custom"),
    tokenCount(at(8), 50, 20),
    turnContext(at(9), uuidAt(at(9), 15)),
    providerSettings(at(9), "openai"),
    tokenCount(at(10), 70, 20),
    turnContext(at(11), uuidAt(at(11), 16)),
    tokenCount(at(12), 20, 20),
    tokenCount(at(14), 27, 7),
    tokenCount(at(15), 33, 6),
    contextCompacted(at(15.5), 2),
    tokenCount(at(16), 33, 99),
    taskComplete(at(16.5), uuidAt(at(11), 16)),
    "",
  ].join("\n"), "utf8");
  writeFileSync(counterPath, `${JSON.stringify({
    schemaVersion: 5,
    dailyDate: trackerDateKey,
    todayTokens: 999999,
    seenEvents: ["legacy:event"],
  })}\n`, "utf8");

  const tracker = new LocalCodexTokenTracker({
    sessionRoot,
    counterPath,
    now: () => trackerNow,
  });
  tracker.setCurrentThreadId(threadId);
  assert.equal((await tracker.refresh()).todayTokens, 0);
  const firstScan = tracker.fileStates.get(sessionPath);
  tracker.setOfficialModelProviders(["openai"]);
  const firstView = await tracker.refresh();
  assert.equal(tracker.fileStates.get(sessionPath), firstScan, "resolving the provider must reuse the initial log scan");
  assert.equal(tracker.unclassified, null, "release pending token metadata after classification");
  assert.equal(firstView.todayTokens, 73);
  assert.equal(firstView.currentTaskTokens, 103);
  assert.equal(firstView.lastTurnTokens, 33);
  assert.equal(firstView.currentStatus, "completed");
  assert.equal(firstView.contextCompactions, 2);
  const blockedTurnId = uuidAt(at(17), 17);
  appendFileSync(sessionPath, `${quotaExceeded(at(17), blockedTurnId)}\n`, "utf8");
  const blockedView = await tracker.refresh();
  assert.equal(blockedView.quotaExceeded.turnId, blockedTurnId);
  assert.equal(blockedView.quotaExceeded.observedLive, true);
  assert.match(blockedView.quotaExceeded.eventId, /^[0-9a-f]{32}$/);
  assert.equal(blockedView.currentStatus, "quota-paused");
  appendFileSync(sessionPath, `${turnContext(at(18), uuidAt(at(18), 18))}\n`, "utf8");
  const resumedView = await tracker.refresh();
  assert.equal(resumedView.quotaExceeded, null);
  assert.equal(resumedView.currentStatus, "running");
  appendFileSync(sessionPath, `${tokenCount(at(19), 40, 7)}\n`, "utf8");
  const activeTurnView = await tracker.refresh();
  assert.equal(activeTurnView.currentTaskTokens, 110);
  assert.equal(activeTurnView.lastTurnTokens, 33);
  assert.equal(activeTurnView.currentStatus, "running");
  appendFileSync(sessionPath, `${turnAborted(at(20), uuidAt(at(18), 18))}\n`, "utf8");
  const pausedView = await tracker.refresh();
  assert.equal(pausedView.currentStatus, "paused");
  const persisted = JSON.parse(readFileSync(counterPath, "utf8"));
  assert.equal(persisted.schemaVersion, 8);
  assert.equal(persisted.mode, "official-conversation-raw");
  assert.equal(persisted.todayTokens, 80);
  assert.ok(!persisted.seenEvents.includes("legacy:event"));
  assert.equal(persisted.seenEvents.filter((identity) => identity.endsWith(":total:0")).length, 1);

  const restartedTracker = new LocalCodexTokenTracker({
    sessionRoot,
    counterPath,
    officialModelProviders: ["openai"],
    now: () => trackerNow + 1,
  });
  restartedTracker.setCurrentThreadId(threadId);
  const restartedView = await restartedTracker.refresh();
  assert.equal(restartedView.todayTokens, 80);
  assert.equal(restartedView.currentTaskTokens, 110);
  assert.equal(restartedView.lastTurnTokens, 33);
  assert.equal(restartedView.currentStatus, "paused");
  assert.equal(restartedView.contextCompactions, 2);
  assert.equal(JSON.parse(readFileSync(counterPath, "utf8")).todayTokens, 80);
} finally {
  rmSync(providerTrackerRoot, { recursive: true, force: true });
}

const quotaTrackerRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-quota-event-test-"));
try {
  const sessionRoot = path.join(quotaTrackerRoot, "sessions");
  mkdirSync(sessionRoot, { recursive: true });
  const trackerNow = localNoonTimestamp();
  const liveThreadId = uuidAt(trackerNow - 2_000, 20);
  const liveTurnId = uuidAt(trackerNow - 1_500, 21);
  writeFileSync(path.join(sessionRoot, `rollout-live-${liveThreadId}.jsonl`), [
    sessionMeta(trackerNow - 2_000, liveThreadId, "openai"),
    turnContext(trackerNow - 1_500, liveTurnId),
    quotaExceeded(trackerNow - 1_000, liveTurnId),
    "",
  ].join("\n"), "utf8");
  const liveTracker = new LocalCodexTokenTracker({ sessionRoot, counterPath: path.join(quotaTrackerRoot, "live-counter.json"), now: () => trackerNow });
  liveTracker.setCurrentThreadId(liveThreadId);
  assert.equal((await liveTracker.refresh()).quotaExceeded.observedLive, true);

  const historicalThreadId = uuidAt(trackerNow - 180_000, 22);
  const historicalTurnId = uuidAt(trackerNow - 179_000, 23);
  writeFileSync(path.join(sessionRoot, `rollout-historical-${historicalThreadId}.jsonl`), [
    sessionMeta(trackerNow - 180_000, historicalThreadId, "openai"),
    turnContext(trackerNow - 179_000, historicalTurnId),
    quotaExceeded(trackerNow - 120_000, historicalTurnId),
    "",
  ].join("\n"), "utf8");
  const historicalTracker = new LocalCodexTokenTracker({ sessionRoot, counterPath: path.join(quotaTrackerRoot, "historical-counter.json"), now: () => trackerNow });
  historicalTracker.setCurrentThreadId(historicalThreadId);
  assert.equal((await historicalTracker.refresh()).quotaExceeded.observedLive, false);
} finally {
  rmSync(quotaTrackerRoot, { recursive: true, force: true });
}

const backgroundTrackerRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-background-resume-test-"));
try {
  const sessionRoot = path.join(backgroundTrackerRoot, "sessions");
  mkdirSync(sessionRoot, { recursive: true });
  const trackerNow = localNoonTimestamp();
  const oldTimestamp = trackerNow - 3 * 86400000;
  const currentId = uuidAt(trackerNow - 9000, 81);
  const backgroundId = uuidAt(oldTimestamp, 82);
  const apiId = uuidAt(trackerNow - 8000, 83);
  const unknownId = uuidAt(trackerNow - 7000, 84);
  const missingId = uuidAt(trackerNow - 6000, 85);
  const backgroundTurn = uuidAt(oldTimestamp + 1000, 86);
  const apiTurn = uuidAt(trackerNow - 7500, 87);
  const backgroundPath = path.join(sessionRoot, `rollout-background-${backgroundId}.jsonl`);
  writeFileSync(path.join(sessionRoot, `rollout-current-${currentId}.jsonl`), [
    sessionMeta(trackerNow - 9000, currentId, "openai"),
    turnContext(trackerNow - 8500, uuidAt(trackerNow - 8500, 88)),
    tokenCount(trackerNow - 8000, 10),
    "",
  ].join("\n"));
  writeFileSync(backgroundPath, [
    sessionMeta(oldTimestamp, backgroundId, "openai"),
    turnContext(oldTimestamp + 1000, backgroundTurn),
    tokenCount(oldTimestamp + 2000, 7),
    quotaExceeded(oldTimestamp + 3000, backgroundTurn),
    "",
  ].join("\n"));
  utimesSync(backgroundPath, new Date(oldTimestamp + 3000), new Date(oldTimestamp + 3000));
  writeFileSync(path.join(sessionRoot, `rollout-api-${apiId}.jsonl`), [
    sessionMeta(trackerNow - 8000, apiId, "custom"),
    turnContext(trackerNow - 7500, apiTurn),
    quotaExceeded(trackerNow - 7000, apiTurn),
    "",
  ].join("\n"));
  writeFileSync(path.join(sessionRoot, `rollout-unknown-${unknownId}.jsonl`), [
    sessionMeta(trackerNow - 7000, unknownId, "openai"),
    tokenCount(trackerNow - 6500, 3),
    "",
  ].join("\n"));
  const updates = [];
  const tracker = new LocalCodexTokenTracker({
    sessionRoot,
    counterPath: path.join(backgroundTrackerRoot, "counter.json"),
    now: () => trackerNow,
    onUpdate: (view) => updates.push(view),
  });
  tracker.setCurrentThreadId(currentId);
  await tracker.refresh();
  assert.equal(tracker.threadLatest.has(backgroundId), false, "untracked old files are not scanned");
  const enabledIds = [backgroundId, apiId, unknownId, missingId];
  assert.equal(tracker.setAutoResumeThreadIds([...enabledIds, backgroundId.toUpperCase(), "invalid"]), true);
  const unclassified = await tracker.refresh();
  assert.equal(unclassified.autoResumeTasks[backgroundId].quotaExceeded, null);
  assert.equal(unclassified.autoResumeTasks[backgroundId].currentStatus, null);
  assert.equal(tracker.setAutoResumeThreadIds([...enabledIds].reverse()), false);
  tracker.setOfficialModelProviders(["openai"]);
  const tracked = await tracker.refresh();
  assert.equal(tracked.currentThreadId, currentId);
  assert.equal(tracked.currentStatus, "running");
  assert.equal(tracked.autoResumeTasks[backgroundId].quotaExceeded.observedLive, false);
  assert.equal(tracked.autoResumeTasks[backgroundId].currentStatus, "quota-paused");
  assert.equal(tracked.autoResumeTasks[backgroundId].timestamp, oldTimestamp + 3000);
  assert.equal(tracked.autoResumeTasks[backgroundId].turnId, backgroundTurn);
  assert.equal(tracked.autoResumeTasks[apiId].quotaExceeded, null, "API billing errors cannot arm subscription resume");
  assert.equal(tracked.autoResumeTasks[apiId].currentStatus, null);
  assert.equal(tracked.autoResumeTasks[unknownId].currentStatus, null, "token counts do not invent task status");
  assert.equal(tracked.autoResumeTasks[missingId], undefined);
  assert.equal(tracked.todayTokens, 13, "old background history does not count towards today");
  const emitted = updates.length;
  const discovery = tracker.sessionDiscovery;
  await tracker.refresh();
  assert.equal(tracker.sessionDiscovery, discovery, "unchanged directories reuse the discovered file list");
  assert.equal(updates.length, emitted, "unchanged background snapshots do not emit repeatedly");
  assert.deepEqual(mergeOfficialLocalUsage({}, tracked, new Date(trackerNow)).autoResumeTasks, tracked.autoResumeTasks);

  appendFileSync(backgroundPath, `${turnAborted(trackerNow - 5000, backgroundTurn)}\n`);
  const cancelled = await tracker.refresh();
  assert.equal(cancelled.autoResumeTasks[backgroundId].currentStatus, "paused");
  assert.equal(cancelled.autoResumeTasks[backgroundId].quotaExceeded, null);
  assert.equal(updates.length, emitted + 1, "background cancellation emits without changes in the visible task");
  writeFileSync(path.join(sessionRoot, `zz-duplicate-history-${backgroundId}.jsonl`), [
    sessionMeta(oldTimestamp, backgroundId, "openai"),
    turnContext(oldTimestamp + 1000, backgroundTurn),
    tokenCount(oldTimestamp + 2000, 7),
    quotaExceeded(oldTimestamp + 3000, backgroundTurn),
    "",
  ].join("\n"));
  assert.equal((await tracker.refresh()).autoResumeTasks[backgroundId].currentStatus, "paused",
    "rediscovered older quota history cannot resurrect a cancelled task");
  assert.notEqual(tracker.sessionDiscovery, discovery, "new files refresh the directory inventory immediately");
  const nextTurn = uuidAt(trackerNow - 4000, 89);
  appendFileSync(backgroundPath, `${turnContext(trackerNow - 4000, nextTurn)}\n`);
  assert.equal((await tracker.refresh()).autoResumeTasks[backgroundId].currentStatus, "running");
  appendFileSync(backgroundPath, `${tokenCount(trackerNow - 3000, 12, 5)}\n${taskComplete(trackerNow - 2000, nextTurn)}\n`);
  const completed = await tracker.refresh();
  assert.equal(completed.autoResumeTasks[backgroundId].currentStatus, "completed");
  assert.equal(completed.autoResumeTasks[backgroundId].quotaExceeded, null);
  assert.equal(completed.todayTokens, 18);
  tracker.setCurrentThreadId(backgroundId);
  assert.equal((await tracker.refresh()).todayTokens, 18, "visible and background tracking do not count the same file twice");
  appendFileSync(backgroundPath, quotaExceeded(trackerNow - 1800, nextTurn) + "\n");
  assert.equal((await tracker.refresh()).autoResumeTasks[backgroundId].currentStatus, "quota-paused");
  const manualTurn = uuidAt(trackerNow - 1500, 91);
  appendFileSync(backgroundPath, taskStarted(trackerNow - 1500, manualTurn) + "\n");
  const manual = await tracker.refresh();
  assert.equal(manual.currentStatus, "running", "a new task starts before turn_context arrives");
  assert.equal(manual.autoResumeTasks[backgroundId].quotaExceeded, null, "a manual start cancels the previous quota wait immediately");
  assert.equal(manual.autoResumeTasks[backgroundId].turnId, manualTurn);
  assert.equal(manual.lastTurnTokens, 5);
  tracker.setAutoResumeThreadIds([]);
  const disabled = await tracker.refresh();
  assert.deepEqual(disabled.autoResumeTasks, {});
  assert.equal(disabled.todayTokens, 18);

  const delegateCalls = [];
  const fakeCombined = { localOfficial: { setAutoResumeThreadIds: (ids) => { delegateCalls.push(ids); return true; } } };
  assert.equal(CombinedUsageClient.prototype.setAutoResumeThreadIds.call(fakeCombined, enabledIds), true);
  assert.deepEqual(delegateCalls, [enabledIds]);
} finally {
  rmSync(backgroundTrackerRoot, { recursive: true, force: true });
}

const multiwindowTrackerRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-multiwindow-test-"));
try {
  const trackerNow = localNoonTimestamp();
  const oldAt = trackerNow - 3 * 86400000;
  const firstId = uuidAt(oldAt, 101);
  const secondId = uuidAt(oldAt, 102);
  const firstTurn = uuidAt(oldAt + 1000, 103);
  const secondTurn = uuidAt(oldAt + 1000, 104);
  const firstPath = path.join(multiwindowTrackerRoot, `rollout-first-${firstId}.jsonl`);
  const secondPath = path.join(multiwindowTrackerRoot, `rollout-second-${secondId}.jsonl`);
  writeFileSync(firstPath, [
    sessionMeta(oldAt, firstId, "openai"), turnContext(oldAt + 1000, firstTurn),
    tokenCountWithCache(oldAt + 2000, 100, 100, 80, 40, 80, 40),
    taskComplete(oldAt + 3000, firstTurn, null, 2000), "",
  ].join("\n"));
  writeFileSync(secondPath, [
    sessionMeta(oldAt, secondId, "openai"), turnContext(oldAt + 1000, secondTurn),
    tokenCountWithCache(oldAt + 2000, 200, 200, 160, 120, 160, 120),
    taskComplete(oldAt + 3000, secondTurn, null, 4000), "",
  ].join("\n"));
  for (const file of [firstPath, secondPath]) utimesSync(file, new Date(oldAt), new Date(oldAt));
  const updates = [];
  const tracker = new LocalCodexTokenTracker({
    sessionRoot: multiwindowTrackerRoot, counterPath: null, now: () => trackerNow,
    officialModelProviders: ["openai"], onUpdate: (view) => updates.push(view),
  });
  tracker.setCurrentThreadId(firstId);
  await tracker.refresh();
  assert.equal(tracker.getThreadView(secondId).currentTaskTokens, null, "unselected old tasks are initially skipped");
  const combined = Object.create(CombinedUsageClient.prototype);
  Object.assign(combined, { localOfficial: tracker, refreshMs: 30000 });
  assert.equal(combined.setVisibleThreadIds([firstId, secondId, firstId, "invalid"]), true);
  assert.equal(combined.setVisibleThreadIds([secondId, firstId]), false, "same visible set does not rescan");
  await tracker.refresh();
  assert.equal(tracker.currentThreadId, firstId, "window registration does not change the legacy current task");
  assert.equal(tracker.getThreadView(secondId).currentTaskTokens, 200, "every visible old task is discovered");
  assert.equal(tracker.view.todayTokens, 0, "opening old tasks does not add historical tokens to today's total");
  const officialSource = { id: "official", status: "ready", metrics: [{ id: "secondaryRemaining", value: "86%" }] };
  const base = { ...mergeOfficialLocalUsage({ windows: [] }, tracker.view), sources: { official: officialSource, session: {} } };
  const first = combined.usageForThread(base, firstId);
  const second = combined.usageForThread(base, secondId);
  assert.equal(first.currentTaskTokens, 100);
  assert.equal(second.currentTaskTokens, 200);
  assert.equal(first.cacheHitRate, 50);
  assert.equal(second.cacheHitRate, 75);
  assert.equal(first.lastTurnTokens, 100);
  assert.equal(second.lastTurnTokens, 200);
  assert.equal(first.lastTurnCacheHitRate, 50);
  assert.equal(second.lastTurnCacheHitRate, 75);
  assert.equal(first.executionTimeMs, 2000);
  assert.equal(second.executionTimeMs, 4000);
  assert.equal(first.sources.session.metrics.find((item) => item.id === "currentTaskTokens").value, "100");
  assert.equal(second.sources.session.metrics.find((item) => item.id === "currentTaskTokens").value, "200");
  assert.equal(first.sources.official, officialSource);
  assert.equal(second.sources.official, officialSource, "official quota is shared without another request");
  const resumeByThread = new Map([[firstId, { state: "waiting" }], [secondId, { state: "sent" }]]);
  const controller = { statusForThread: (id) => resumeByThread.get(id) ?? { state: "idle" } };
  const firstWindow = usageForWindow(combined, base, firstId, controller);
  const secondWindow = usageForWindow(combined, base, secondId, controller);
  assert.equal(firstWindow.currentTaskTokens, 100);
  assert.equal(firstWindow.autoResume.state, "waiting");
  assert.equal(secondWindow.currentTaskTokens, 200);
  assert.equal(secondWindow.autoResume.state, "sent");
  assert.equal(firstWindow.sources.official, secondWindow.sources.official);
  const split = usageForWindow(combined, base, firstId, controller, [secondId]);
  assert.deepEqual(split, { ...firstWindow, sideChats: [{
    currentThreadId: secondId, session: secondWindow.sources.session, autoResume: secondWindow.autoResume,
  }] }, "side chats have the same per-thread metrics as standalone windows without a second copy of shared usage");
  assert.equal(usageForWindow(combined, null, firstId, controller), null);
  assert.equal(base.currentThreadId, firstId, "projecting another window never mutates the shared base");
  assert.equal(tracker.currentThreadId, firstId, "projecting another window never switches tracker state");
  assert.equal(combined.usageForThread(base, secondId).currentThreadId, secondId);
  assert.equal(combined.usageForThread(base, firstId).currentThreadId, firstId, "window switches are independent");
  for (const emptyId of [null, "invalid"]) {
    const empty = combined.usageForThread(base, emptyId);
    assert.equal(empty.currentThreadId, null);
    assert.equal(empty.currentTaskTokens, null);
    assert.equal(empty.lastTurnTokens, null);
    assert.equal(empty.cacheHitRate, null);
    assert.equal(empty.sources.session.status, "unavailable");
    assert.equal(empty.sources.official, officialSource);
  }
  const beforeUpdate = updates.length;
  const nextTurn = uuidAt(oldAt + 4000, 105);
  appendFileSync(secondPath, [
    turnContext(oldAt + 4000, nextTurn),
    tokenCountWithCache(oldAt + 5000, 250, 50, 200, 160, 40, 40),
    taskComplete(oldAt + 6000, nextTurn, null, 1000), "",
  ].join("\n"));
  utimesSync(secondPath, new Date(oldAt), new Date(oldAt));
  await tracker.refresh();
  assert.equal(updates.length, beforeUpdate + 1, "a secondary window update publishes even when primary and daily totals are unchanged");
  assert.equal(tracker.view.currentTaskTokens, 100);
  assert.equal(tracker.view.todayTokens, 0);
  const changedSecond = combined.usageForThread(base, secondId);
  assert.equal(changedSecond.currentTaskTokens, 250);
  assert.equal(changedSecond.lastTurnTokens, 50);
  assert.equal(changedSecond.lastTurnCacheHitRate, 100);
  assert.equal(changedSecond.executionTimeMs, 5000);
  const updatedSplit = usageForWindow(combined, base, firstId, controller, [secondId]);
  assert.equal(updatedSplit.currentTaskTokens, 100);
  assert.equal(updatedSplit.sideChats[0].session.metrics.find(m => m.id === "currentTaskTokens").exactTokens, 250);
  await tracker.refresh();
  assert.equal(updates.length, beforeUpdate + 1, "unchanged windows do not publish duplicate updates");
  combined.setVisibleThreadIds([firstId]);
  await tracker.refresh();
  assert.ok(!tracker.sessionDiscovery.files.includes(secondPath), "closed old windows leave the active scan set");
  combined.setVisibleThreadIds([secondId]);
  await tracker.refresh();
  assert.ok(tracker.sessionDiscovery.files.includes(firstPath), "legacy current selection remains in the scan union");
  assert.ok(tracker.sessionDiscovery.files.includes(secondPath));
  assert.equal(combined.usageForThread(base, secondId).currentTaskTokens, 250, "reopening does not double-count history");
  await tracker.stop();
} finally {
  rmSync(multiwindowTrackerRoot, { recursive: true, force: true });
}

const cacheTrackerRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-cache-hit-test-"));
try {
  const sessionRoot = path.join(cacheTrackerRoot, "sessions");
  mkdirSync(sessionRoot, { recursive: true });
  const trackerNow = localNoonTimestamp();
  const threadId = uuidAt(trackerNow - 10_000, 24);
  const turnId = uuidAt(trackerNow - 9_000, 25);
  const sessionPath = path.join(sessionRoot, `rollout-cache-${threadId}.jsonl`);
  writeFileSync(sessionPath, [
    sessionMeta(trackerNow - 10_000, threadId, "openai"),
    turnContext(trackerNow - 9_000, turnId),
    tokenCountWithCache(trackerNow - 8_000, 100, 100, 80, 40, 80, 40),
    tokenCountWithCache(trackerNow - 7_000, 150, 50, 120, 70, 40, 30),
    tokenCountWithCache(trackerNow - 6_000, 140, 20, 112, 62, 16, 8),
    tokenCountWithCache(trackerNow - 5_000, 160, 20, 128, 70, 16, 8),
    "",
  ].join("\n"), "utf8");
  const tracker = new LocalCodexTokenTracker({ sessionRoot, counterPath: path.join(cacheTrackerRoot, "counter.json"), now: () => trackerNow });
  tracker.setCurrentThreadId(threadId);
  const cacheView = await tracker.refresh();
  assert.equal(cacheView.currentTaskTokens, 190);
  assert.ok(Math.abs(cacheView.cacheHitRate - ((86 / 152) * 100)) < 1e-9);
  assert.equal(toSessionUsageSource(cacheView, trackerNow).metrics.find((item) => item.id === "cacheHitRate").value, "56.6%");
  assert.equal(cacheView.lastTurnCacheHitRate, null, "unfinished answer has no completed cache rate");
  appendFileSync(sessionPath, `${taskComplete(trackerNow - 4_000, turnId)}\n`);
  const completedCache = await tracker.refresh();
  assert.ok(Math.abs(completedCache.lastTurnCacheHitRate - 86 / 152 * 100) < 1e-9);
  for (const id of ["cacheHitRate", "lastTurnCacheHitRate"]) {
    assert.deepEqual(toSessionUsageSource(completedCache).metrics.find(item => item.id === id).cacheBreakdown,
      { subagentRate: null, combinedRate: completedCache.cacheHitRate, hasSubagents: false, incomplete: false });
  }
  assert.equal(toSessionUsageSource(completedCache, trackerNow).metrics.find(item => item.id === "lastTurnCacheHitRate").value, "56.6%");
  const nextCacheTurn = uuidAt(trackerNow - 3_000, 26);
  appendFileSync(sessionPath, `${turnContext(trackerNow - 3_000, nextCacheTurn)}\n${tokenCountWithCache(trackerNow - 2_000, 200, 40, 160, 102, 32, 32)}\n`);
  assert.equal((await tracker.refresh()).lastTurnCacheHitRate, completedCache.lastTurnCacheHitRate,
    "in-progress answer preserves previous completed cache rate");
  appendFileSync(sessionPath, `${tokenCountWithCache(trackerNow - 1_900, 200, 40, 160, 102, 32, 32)}\n${taskComplete(trackerNow - 1_000, nextCacheTurn)}\n`);
  assert.equal((await tracker.refresh()).lastTurnCacheHitRate, 100, "duplicate snapshot is ignored");
  const restoredCacheTracker = new LocalCodexTokenTracker({ sessionRoot, counterPath: null, now: () => trackerNow });
  restoredCacheTracker.setCurrentThreadId(threadId);
  assert.equal((await restoredCacheTracker.refresh()).lastTurnCacheHitRate, 100, "completed cache rate restores from log");
  const rotatedTurn = uuidAt(trackerNow - 800, 27);
  const runtimeId = uuidAt(trackerNow - 700, 28);
  writeFileSync(path.join(sessionRoot, `rollout-cache-${threadId}_${runtimeId}.jsonl`), [
    sessionMeta(trackerNow - 10_000, threadId, "openai"),
    turnContext(trackerNow - 800, rotatedTurn),
    tokenCountWithCache(trackerNow - 600, 240, 40, 192, 110, 32, 8),
    taskComplete(trackerNow - 500, rotatedTurn), "",
  ].join("\n"));
  assert.equal((await restoredCacheTracker.refresh()).lastTurnCacheHitRate, 25,
    "newest completed answer uses logical task ID across rotated runtime logs");
  const merged = await restoredCacheTracker.refresh();
  assert.equal(merged.currentTaskTokens, 270);
  assert.equal(merged.lastTurnTokens, 40);
  assert.ok(Math.abs(merged.cacheHitRate - 126 / 216 * 100) < 1e-9);
  const overlapPath = path.join(sessionRoot, `rollout-overlap-${threadId}_${uuidAt(trackerNow, 29)}.jsonl`);
  const directoryTimes = statSync(sessionRoot);
  writeFileSync(overlapPath, readFileSync(sessionPath, "utf8"));
  utimesSync(sessionRoot, directoryTimes.atime, directoryTimes.mtime);
  assert.equal((await restoredCacheTracker.refresh()).currentTaskTokens, 270,
    "replayed history in a second runtime file does not duplicate task totals");
  const splitTurn = uuidAt(trackerNow, 30);
  const splitEvent = tokenCountWithCache(trackerNow + 200, 280, 40, 224, 134, 32, 24);
  appendFileSync(overlapPath, `${turnContext(trackerNow + 100, splitTurn)}\n${splitEvent}\n`);
  const activeMerged = await restoredCacheTracker.refresh();
  assert.equal(activeMerged.currentTaskTokens, 310);
  assert.equal(activeMerged.lastTurnTokens, 40, "active split turn preserves last completed answer");
  writeFileSync(path.join(sessionRoot, `rollout-split-${threadId}_${uuidAt(trackerNow + 1000, 31)}.jsonl`), [
    sessionMeta(trackerNow - 10_000, threadId, "openai"), turnContext(trackerNow + 100, splitTurn), splitEvent,
    tokenCountWithCache(trackerNow + 300, 300, 20, 240, 142, 16, 8), taskComplete(trackerNow + 400, splitTurn), "",
  ].join("\n"));
  const splitMerged = await restoredCacheTracker.refresh();
  assert.equal(splitMerged.currentTaskTokens, 330);
  assert.equal(splitMerged.lastTurnTokens, 60, "one answer split across files sums only distinct requests");
  assert.ok(Math.abs(splitMerged.lastTurnCacheHitRate - 32 / 48 * 100) < 1e-9);
  const restartedMerged = new LocalCodexTokenTracker({ sessionRoot, counterPath: null, now: () => trackerNow });
  restartedMerged.setCurrentThreadId(threadId);
  assert.equal((await restartedMerged.refresh()).currentTaskTokens, 330);
  const completionOnlyTurn = uuidAt(trackerNow + 2000, 32);
  appendFileSync(overlapPath, `${turnContext(trackerNow + 2000, completionOnlyTurn)}\n${tokenCountWithCache(trackerNow + 2100, 340, 40, 272, 158, 32, 16)}\n`);
  assert.equal((await restartedMerged.refresh()).lastTurnTokens, 60);
  writeFileSync(path.join(sessionRoot, `rollout-complete-only-${threadId}_${uuidAt(trackerNow + 3000, 33)}.jsonl`), [
    sessionMeta(trackerNow - 10_000, threadId, "openai"), taskComplete(trackerNow + 2200, completionOnlyTurn), "",
  ].join("\n"));
  const completionOnly = await restartedMerged.refresh();
  assert.equal(completionOnly.currentTaskTokens, 370);
  assert.equal(completionOnly.lastTurnTokens, 40, "explicit completion can be in a new file without turn_context");
  assert.equal(completionOnly.lastTurnCacheHitRate, 50);
} finally {
  rmSync(cacheTrackerRoot, { recursive: true, force: true });
}

function timedReasoning(turn, start, end) {
  return JSON.stringify({ type: "event_msg", timestamp: new Date(end).toISOString(),
    payload: { type: "item_completed", item: { type: "Reasoning" }, turn_id: turn,
      started_at_ms: start, completed_at_ms: end } });
}

// Reordered snapshots must retain chronological de-duplication, even when
// a restored child replaces a previously observed timestamp in the same slot.
{
  const tracker = new LocalCodexTokenTracker({ sessionRoot: null, counterPath: null });
  const state = { threadId: "child", agentParent: "root", totalEpoch: 0 };
  const sample = (turnId, timestamp, totalTokens, tokens) => tracker.observeTurnStats(state,
    { turnId, timestamp, totalTokens, tokens, inputTokens: tokens, cachedInputTokens: 0 }, "usage");
  sample("a", 100, 10, 10);
  sample("b", 300, 10, 10);
  sample("a", 400, 20, 5);
  assert.equal(tracker.taskTokenView("child").tokens, 15);
  sample("a", 200, 20, 5);
  const view = tracker.taskTokenView("child");
  assert.equal(view.tokens, 25);
  assert.deepEqual(view.usageByTurn.get("a").map(e => e.timestamp), [100, 200]);
  sample("c", 150, 15, 5);
  assert.equal(tracker.taskTokenView("child").tokens, 30);
}

const speedRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-speed-test-"));
try {
  const base = localNoonTimestamp();
  const thread = uuidAt(base, 501);
  const other = uuidAt(base, 502);
  const first = uuidAt(base, 503);
  const file = path.join(speedRoot, `rollout-${thread}.jsonl`);
  const rotated = path.join(speedRoot, `rollout-${thread}_${other}.jsonl`);
  const append = (target, ...lines) => appendFileSync(target, [...lines, ""].join("\n"));
  const event = (at, payload) => JSON.stringify({ type: "event_msg", timestamp: new Date(at).toISOString(), payload });
  const answer = (turn, end, ms, phase = "final_answer", owner = thread, content = undefined) => event(end, {
    type: "item_completed", turn_id: turn, thread_id: owner, item: { type: "AgentMessage", phase },
    started_at_ms: end - ms, completed_at_ms: end, content_token_count: content,
  });
  const call = (at, type, call_id) => JSON.stringify({ type: "response_item", timestamp: new Date(at).toISOString(), payload: { type, call_id } });
  const response = (at, turn_id, response_id, output_tokens, reasoning_output_tokens) => JSON.stringify({
    type: "token_usage_record", timestamp: new Date(at).toISOString(), payload: { thread_id: thread, turn_id,
      response_id, usage: { total_tokens: 2000, output_tokens, reasoning_output_tokens } },
  });
  const usage = (at, total, output, reasoning) => event(at, {
    type: "token_count", info: {
      total_token_usage: { total_tokens: total },
      last_token_usage: { total_tokens: 2000, output_tokens: output, reasoning_output_tokens: reasoning },
    },
  });
  const done = (turn, at, duration, latency) => event(at, {
    type: "task_complete", turn_id: turn, duration_ms: duration, time_to_first_token_ms: latency,
  });
  const metrics = (view) => toSessionUsageSource(mergeOfficialLocalUsage(null, view)).metrics
    .filter(m => ["lastOutputSpeed", "firstTokenLatency", "turnOutputSpeed"].includes(m.id));
  const speeds = (view) => metrics(view).map(m => m.value);
  const previous = (view) => {
    const [text, , turn] = metrics(view);
    return [text.previousSpeed, turn.previousSpeed, turn.previousCombinedSpeed, turn.previousSubagentSpeed];
  };
  const none = Array(4).fill(undefined);
  let clock = base + 239_120;
  const newTracker = () => new LocalCodexTokenTracker({ sessionRoot: speedRoot, counterPath: null, now: () => clock });
  const tracker = newTracker();
  const metadata = sessionMeta(base, thread, "openai");
  const requests = [552, 390, 872, 1160, 720, 424, 379, 286, 548];
  append(file, metadata, taskStarted(base, first), turnContext(base, first),
    answer(first, base + 55_400, 1450, "commentary", thread, 58),
    call(base + 59_950, "custom_tool_call"),
    ...requests.map((out, n) => usage(base + 60_000 + n * 15_000, (n + 1) * 2000, out, 0)),
    answer(first, base + 239_119, 20_227));
  tracker.setCurrentThreadId(thread);
  const live = await tracker.refresh();
  assert.deepEqual(speeds(live), ["40.0 tok/s", "54.0s", "92.0 tok/s"]);
  assert.equal(live.lastTurnTokens, null, "live speed must not finalize answer tokens");
  assert.equal(metrics(live)[2].outputTokens, 552, "untimed tool batches add neither tokens nor wait time to speed");
  assert.equal(metrics(live)[2].durationMs, 239120);
  assert.ok(metrics(live).every(m => m.running && m.sampledAt === new Date(clock).toISOString()));
  clock = base + 240_000;
  append(rotated, metadata, turnContext(base, first), usage(base + 180_010, 18_000, 548, 0),
    usage(base + 239_127, 20_000, 908, 100), usage(base + 239_128, 20_000, 908, 100),
    done(first, base + 239_176, 239_176, 55_383));
  const completed = await tracker.refresh();
  const expected = ["39.9 tok/s", "55.4s", "51.9 tok/s"];
  assert.deepEqual(speeds(completed), expected);
  assert.equal(completed.liveSpeed, null);
  assert.ok(metrics(completed).every(m => !m.running));
  assert.ok(metrics(completed).every(m => m.defaultVisible === false));
  assert.equal(completed.lastOutputSpeed, 808_000 / 20_227);
  assert.equal(completed.turnOutputSpeed, (552 + 808) * 1000 / (6000 + 20_227));
  assert.equal(completed.speedBreakdown, null, "no subagent activity leaves speed unchanged");
  assert.equal(completed.firstTokenLatencyMs, 55_383);
  assert.deepEqual(speeds(tracker.getThreadView(other)), ["--", "--", "--"]);
  const restored = newTracker();
  restored.setCurrentThreadId(thread);
  assert.deepEqual(speeds(await restored.refresh()), expected, "rotated logs restore without double counting");
  const next = uuidAt(base + 250_000, 504);
  clock = base + 251_200;
  append(file, taskStarted(base + 250_000, next));
  const waiting = await tracker.refresh();
  assert.deepEqual(speeds(waiting), ["--", "…1.2s", "--"], "previous readings never enter the live counters");
  const previousSolo = [completed.lastOutputSpeed, completed.turnOutputSpeed, completed.turnOutputSpeed, undefined];
  assert.deepEqual(previous(waiting), previousSolo);
  assert.deepEqual(previous(completed), none);
  assert.deepEqual(previous(tracker.getThreadView(other)), none, "other windows cannot inherit these values");
  const restart = newTracker();
  restart.setCurrentThreadId(thread);
  assert.deepEqual(previous(await restart.refresh()), previousSolo, "restore the same completed turn from rotated logs");
  await restart.stop();
  assert.equal(metrics(waiting)[1].waiting, true);
  assert.equal(waiting.lastTurnTokens, completed.lastTurnTokens);
  clock = base + 255_000;
  append(file, usage(base + 254_000, 22_000, 180, 20), usage(base + 254_100, 22_000, 180, 20));
  const bounded = await tracker.refresh();
  assert.deepEqual(previous(bounded), previousSolo, "an untimed usage record does not replace a timed speed");
  assert.deepEqual(speeds(bounded), ["--", "4.0s", "--"]);
  assert.equal(metrics(bounded)[1].upperBound, true);
  clock += 1000;
  assert.deepEqual(previous(await tracker.refresh()), previousSolo);
  append(file, answer(next, base + 256_000, 1500, "commentary", thread, 72),
    response(base + 256_010, next, "sample", 90, 15));
  clock = base + 256_050;
  assert.deepEqual(speeds(await tracker.refresh()), ["48.0 tok/s", "4.0s", "50.0 tok/s"],
    "timed response is available before the tool result or usage snapshot");
  append(file, usage(base + 257_000, 24_000, 90, 15));
  clock = base + 259_000;
  assert.deepEqual(speeds(await tracker.refresh()), ["48.0 tok/s", "4.0s", "50.0 tok/s"],
    "a late duplicate snapshot and elapsed time cannot change the generation rate");
  append(file, usage(base + 257_500, 24_500, 20, 0));
  assert.deepEqual(previous(await tracker.refresh()), none, "a short batch after a real sample must not revive older readings");
  assert.deepEqual(speeds(tracker.getThreadView(thread, clock + 90_000)), ["48.0 tok/s", "4.0s", "50.0 tok/s"]);
  assert.deepEqual(speeds(tracker.getThreadView(other)), ["--", "--", "--"]);
  assert.deepEqual(speeds(tracker.getThreadView(thread, clock + 301_000)), expected, "a stale task stops ticking");
  // None of these tool boundaries affect the measured generation intervals.
  append(file, call(clock, "function_call", "one"), call(clock, "custom_tool_call", "two"));
  const held = await tracker.refresh();
  assert.ok(metrics(held)[0].waitingForTool && metrics(held)[2].waitingForTool);
  append(file, call(clock, "function_call_output", "one"), usage(clock, 24_500, 20, 0));
  assert.equal(metrics(await tracker.refresh())[2].waitingForTool, true, "a second call is still pending");
  append(file, call(clock, "custom_tool_call_output", "two"));
  const resumed = await tracker.refresh();
  assert.equal(metrics(resumed)[2].waitingForTool, false);
  assert.deepEqual(speeds(resumed), speeds(held));
  append(file, turnAborted(base + 259_000, next));
  assert.deepEqual(speeds(await tracker.refresh()), expected, "interruption does not replace a completed answer");
  const reasoning = uuidAt(base + 260_000, 505);
  append(file, taskStarted(base + 260_000, reasoning),
    timedReasoning(reasoning, base + 261_000, base + 262_000), usage(base + 262_000, 25_000, 50, 50));
  clock = base + 263_000;
  const thinking = await tracker.refresh();
  assert.deepEqual(previous(thinking), [completed.lastOutputSpeed, undefined, undefined, undefined]);
  assert.equal(thinking.turnOutputSpeed, 50, "a timed reasoning-only batch excludes initial and subsequent waits");
  append(file, turnAborted(clock, reasoning));
  clock = base + 500_000;
  const verify = async (n, records, expected) => {
    const start = base + 260_000 + n * 10_000, turn = uuidAt(start, n);
    append(file, taskStarted(start, turn), ...records(turn, start + 5000, 24_000 + n * 4000));
    assert.deepEqual(speeds(await tracker.refresh()), expected);
  };
  await verify(1, (id, end, total) => [
    answer(id, end - 5, 130), usage(end - 2, total, 50, 0), done(id, end, 5000, 4820),
  ], ["--", "4.8s", "--"]);
  await verify(2, (id, end, total) => [
    answer(id, end - 5, 2000, "commentary"), answer(id, end - 5, 2000, "final_answer", other),
    usage(end - 2, total, 50, 5), done(id, end, 5000, 6000),
  ], ["--", "--", "22.5 tok/s"]);
  await verify(3, (id, end, total) => [
    answer(id, end - 5, 2000), usage(end - 2, total, 50, null), done(id, end, 5000, 0),
  ], ["--", "0.0s", "25.0 tok/s"]);
  await verify(4, (id, end, total) => [
    usage(end - 4000, total - 2000, null, 0), answer(id, end - 5, 2000),
    usage(end - 2, total, 50, 0), done(id, end, 5000, 1000),
  ], ["25.0 tok/s", "1.0s", "25.0 tok/s"]);
  await verify(5, (id, end, total) => [
    usage(end - 4000, total, 50, 5), answer(id, end - 5, 2000), taskComplete(end, id, null, 5000),
  ], ["--", "--", "--"]);
  await verify(6, (id, end, total) => [
    answer(id, end - 5, 2000), usage(end - 2, total, 50, 5), taskComplete(end, id, { message: "failed" }, 5000),
  ], ["--", "--", "--"]);
  await verify(7, (id, end, total) => [
    answer(id, end - 5, 1000), usage(end - 2, total, 50, 5), taskComplete(end, id),
  ], ["45.0 tok/s", "--", "45.0 tok/s"]);
  await verify(8, (id, end, total) => [
    timedReasoning(id, end - 4500, end - 4000), call(end - 3000, "function_call"),
    response(end - 2650, id, "tool", 90, 20), call(end - 500, "function_call_output"),
    usage(end - 480, total, 90, 20), done(id, end, 5000, 500),
  ], ["--", "0.5s", "60.0 tok/s"]);
  await verify(9, (id, end, total) => [
    call(end - 2000, "function_call"), response(end - 1900, id, "untimed", 90, 0),
    usage(end - 500, total, 90, 0), done(id, end, 5000, 500),
  ], ["--", "0.5s", "--"]);
  await verify(10, (id, end, total) => [
    timedReasoning(id, end - 4900, end - 4400), answer(id, end - 100, 1500, "final_answer", thread, 57),
    response(end - 80, id, "discontinuous", 100, 40), usage(end - 60, total, 100, 40), done(id, end, 5000, 100),
  ], ["38.0 tok/s", "0.1s", "50.0 tok/s"]);
  await verify(11, (id, end, total) => [
    timedReasoning(id, end - 4800, end - 4600), call(end - 4200, "custom_tool_call"),
    call(end - 2200, "custom_tool_call_output"), answer(id, end - 100, 1500, "final_answer", thread, 60),
    usage(end - 20, total, 75, 0), done(id, end, 5000, 200),
  ], ["40.0 tok/s", "0.2s", "50.0 tok/s"]);
  await verify(12, (id, end, total) => [
    timedReasoning(id, end - 4900, end - 4500), call(end - 3900, "custom_tool_call"),
    call(end - 300, "custom_tool_call_output"), usage(end - 20, total, 50, 15), done(id, end, 5000, 100),
  ], ["--", "0.1s", "50.0 tok/s"]);

  // A late tool request can leave only 11 ms of timing for a 520-token batch.
  // Its usage is real. Neither the tokens nor the interval may enter a rate.
  const beforeBurst = tracker.getThreadView(thread).currentTaskTokens;
  const at = base + 400_000, burst = uuidAt(at, 530);
  append(file, taskStarted(at, burst),
    answer(burst, at + 14110, 2, "commentary", thread, 54),
    call(at + 14119, "custom_tool_call", "burst"),
    response(at + 14121, burst, "burst", 520, 0));
  const short = await tracker.refresh();
  assert.equal(short.currentTaskTokens, beforeBurst + 2000);
  assert.equal(short.turnOutputSpeed, null);
  assert.deepEqual(previous(short), [undefined, 50, 50, undefined]);
  append(file, call(at + 17976, "custom_tool_call_output", "burst"), usage(at + 17978, 74000, 520, 0),
    timedReasoning(burst, at + 20726, at + 27708), call(at + 37020, "custom_tool_call", "normal"),
    response(at + 37320, burst, "normal", 809, 203));
  const measured = await tracker.refresh();
  assert.equal(measured.turnOutputSpeed, 809_000 / 16_294);
  assert.equal(metrics(measured)[2].outputTokens, 809);
  assert.equal(metrics(measured)[2].waitingForTool, true);
  append(file, call(at + 46349, "custom_tool_call_output", "normal"), usage(at + 46350, 76000, 809, 203),
    done(burst, at + 46500, 46500, 14108));
  const ended = await tracker.refresh();
  assert.equal(ended.turnOutputSpeed, measured.turnOutputSpeed);
  assert.equal(ended.currentTaskTokens, beforeBurst + 4000);
  assert.equal(ended.lastTurnTokens, 4000);
  // A one-second batch qualifies even across gaps. Overlap must not inflate a
  // pair of 600 ms items spanning only 999 ms into a complete second.
  await verify(22, (id, end, total) => [
    timedReasoning(id, end - 2000, end - 1400), answer(id, end - 1001, 600),
    usage(end - 2, total, 50, 0), done(id, end, 5000, 3000),
  ], ["--", "3.0s", "--"]);
  const retainedAfterShort = metrics(tracker.getThreadView(thread))[2];
  assert.equal(retainedAfterShort.retained, true);
  assert.equal(retainedAfterShort.previousCombinedSpeed, measured.turnOutputSpeed);
  assert.equal(retainedAfterShort.value, "--", "a held speed is never a new measurement");
  await verify(23, (id, end, total) => [
    timedReasoning(id, end - 4200, end - 3800), answer(id, end - 1001, 600),
    usage(end - 2, total, 50, 0), done(id, end, 5000, 800),
  ], ["--", "0.8s", "50.0 tok/s"]);
} finally {
  rmSync(speedRoot, { recursive: true, force: true });
}

const lifetimeTrackerRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-official-lifetime-test-"));
try {
  const sessionRoot = path.join(lifetimeTrackerRoot, "sessions");
  const counterPath = path.join(lifetimeTrackerRoot, "official-token-counter.json");
  mkdirSync(sessionRoot, { recursive: true });
  let trackerNow = localNoonTimestamp();
  const threadId = uuidAt(trackerNow - 10_000, 18);
  const sessionPath = path.join(sessionRoot, `rollout-lifetime-${threadId}.jsonl`);
  writeFileSync(sessionPath, [
    sessionMeta(trackerNow - 3000, threadId, "openai"),
    turnContext(trackerNow - 2000, uuidAt(trackerNow - 2000, 19)),
    tokenCount(trackerNow - 1000, 100, 100),
    "",
  ].join("\n"), "utf8");

  const tracker = new LocalCodexTokenTracker({
    sessionRoot,
    counterPath,
    officialModelProviders: ["openai"],
    now: () => trackerNow,
  });
  tracker.setCurrentThreadId(threadId);
  assert.equal((await tracker.refresh()).lifetimeTokens, null);
  assert.equal(tracker.view.last7DaysTokens, null);
  assert.equal(tracker.setOfficialLifetimeTokens(1000, trackerNow), true);
  assert.equal(tracker.setOfficialLast7DaysTokens(700, trackerNow), true);
  assert.equal(tracker.view.lifetimeTokens, 1000);
  assert.equal(tracker.view.last7DaysTokens, 700);

  appendFileSync(sessionPath, [
    turnContext(trackerNow + 1000, uuidAt(trackerNow + 1000, 20)),
    tokenCount(trackerNow + 2000, 130, 30),
    "",
  ].join("\n"), "utf8");
  trackerNow += 2500;
  assert.equal((await tracker.refresh()).lifetimeTokens, 1030);
  assert.equal(tracker.view.last7DaysTokens, 730);
  assert.equal(tracker.setOfficialLifetimeTokens(1000, trackerNow), false);
  assert.equal(tracker.setOfficialLast7DaysTokens(700, trackerNow), false);
  assert.equal(tracker.view.lifetimeTokens, 1030);
  assert.equal(tracker.view.last7DaysTokens, 730);

  trackerNow += 500;
  assert.equal(tracker.setOfficialLifetimeTokens(1015, trackerNow), true);
  assert.equal(tracker.setOfficialLast7DaysTokens(715, trackerNow), true);
  assert.equal(tracker.view.lifetimeTokens, 1015);
  assert.equal(tracker.view.last7DaysTokens, 715);
  appendFileSync(sessionPath, [
    turnContext(trackerNow + 1000, uuidAt(trackerNow + 1000, 21)),
    tokenCount(trackerNow + 2000, 140, 10),
    "",
  ].join("\n"), "utf8");
  trackerNow += 2500;
  assert.equal((await tracker.refresh()).lifetimeTokens, 1025);
  assert.equal(tracker.view.last7DaysTokens, 725);

  const restartedTracker = new LocalCodexTokenTracker({
    sessionRoot,
    counterPath,
    officialModelProviders: ["openai"],
    now: () => trackerNow + 1000,
  });
  restartedTracker.setCurrentThreadId(threadId);
  assert.equal((await restartedTracker.refresh()).lifetimeTokens, 1025);
  assert.equal(restartedTracker.view.last7DaysTokens, 725);
  assert.equal(restartedTracker.setOfficialLifetimeTokens(1020, trackerNow + 1000), true);
  assert.equal(restartedTracker.setOfficialLast7DaysTokens(720, trackerNow + 1000), true);
  assert.equal((await restartedTracker.refresh()).lifetimeTokens, 1020);
  assert.equal(restartedTracker.view.last7DaysTokens, 720);
  const persisted = JSON.parse(readFileSync(counterPath, "utf8"));
  assert.equal(persisted.schemaVersion, 8);
  assert.equal(persisted.officialLifetime.baseTokens, 1020);
  assert.equal(persisted.officialLifetime.pendingTokens, 0);
  assert.equal(persisted.officialLast7Days.baseTokens, 720);
  assert.equal(persisted.officialLast7Days.pendingTokens, 0);
} finally {
  rmSync(lifetimeTrackerRoot, { recursive: true, force: true });
}

const forkTrackerRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-fork-token-test-"));
try {
  const sessionRoot = path.join(forkTrackerRoot, "sessions");
  const counterPath = path.join(forkTrackerRoot, "official-token-counter.json");
  mkdirSync(sessionRoot, { recursive: true });
  const trackerNow = localNoonTimestamp();
  const parentId = uuidAt(trackerNow - 90_000, 21);
  const childCreatedAt = trackerNow - 40_000;
  const childId = uuidAt(childCreatedAt, 22);
  const replayedTurnId = uuidAt(childCreatedAt - 10_000, 23);
  const childTurnId = uuidAt(childCreatedAt + 10_000, 24);
  const childPath = path.join(sessionRoot, `a-rollout-child-${childId}.jsonl`);
  const parentPath = path.join(sessionRoot, `b-rollout-parent-${parentId}.jsonl`);
  writeFileSync(parentPath, [
    sessionMeta(trackerNow - 80_000, parentId, "openai"),
    turnContext(trackerNow - 70_000, replayedTurnId),
    tokenCount(trackerNow - 60_000, 100, 100),
    "",
  ].join("\n"), "utf8");
  writeFileSync(childPath, [
    sessionMeta(childCreatedAt, childId, "openai", {
      parent_thread_id: parentId,
      source: { subagent: { role: "worker" } },
    }),
    turnContext(childCreatedAt + 1000, replayedTurnId),
    tokenCount(childCreatedAt + 2000, 100, 100),
    turnContext(childCreatedAt + 10_000, childTurnId),
    tokenCount(childCreatedAt + 20_000, 130, 30),
    "",
  ].join("\n"), "utf8");

  const tracker = new LocalCodexTokenTracker({
    sessionRoot,
    counterPath,
    officialModelProviders: ["openai"],
    now: () => trackerNow,
  });
  tracker.setCurrentThreadId(parentId);
  const forkView = await tracker.refresh();
  assert.equal(forkView.todayTokens, 130);
  const sideId = uuidAt(childCreatedAt, 25);
  const sideTurn = uuidAt(childCreatedAt + 10_000, 26);
  const sidePath = path.join(sessionRoot, `rollout-side-${sideId}.jsonl`);
  writeFileSync(sidePath, [
    sessionMeta(childCreatedAt, sideId, "openai", { forked_from_id: parentId }),
    // A copied baseline may have a new timestamp and no preceding turn ID.
    tokenCount(childCreatedAt + 1000, 100),
    turnContext(childCreatedAt + 2000, replayedTurnId),
    tokenCount(childCreatedAt + 3000, 100),
    "",
  ].join("\n"));
  tracker.setVisibleThreadIds([parentId, sideId]);
  assert.equal((await tracker.refresh()).todayTokens, 130);
  assert.equal(tracker.getThreadView(sideId).currentTaskTokens, null, "an unopened fork cannot claim the parent's usage");
  appendFileSync(sidePath, [
    turnContext(childCreatedAt + 10_000, sideTurn),
    tokenCount(childCreatedAt + 20_000, 130, 30),
    "",
  ].join("\n"));
  const split = await tracker.refresh();
  assert.equal(tracker.getThreadView(sideId).currentTaskTokens, 30);
  assert.equal(split.currentTaskTokens, 100);
  assert.deepEqual(split.subagents, [], "an ordinary side chat is independent of the main conversation");
  assert.equal(split.todayTokens, 160, "only the side chat's own 30 tokens extend the daily total");
  const persisted = JSON.parse(readFileSync(counterPath, "utf8"));
  assert.equal(persisted.seenEvents.filter((identity) => identity === `${replayedTurnId}:epoch:0:total:100`).length, 1);
  assert.ok(persisted.seenEvents.includes(`${childTurnId}:epoch:0:total:130`));
} finally {
  rmSync(forkTrackerRoot, { recursive: true, force: true });
}

const creditsRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-credits-"));
try {
  const start = localNoonTimestamp();
  let clock = start + 10_000;
  const first = uuidAt(start, 1), second = uuidAt(start, 2);
  const file = id => path.join(creditsRoot, `rollout-${id}.jsonl`);
  const checkpoint = path.join(creditsRoot, "counter.json");
  const options = { sessionRoot: creditsRoot, counterPath: checkpoint, now: () => clock };
  const cli = (balance, at, key = "account-a", since = start) => ({
    resumeAccountKey: key, resumeAccountSince: since, creditsBalance: balance, creditsObservedAt: at,
  });
  const row = (at, balance, total, id = "codex") => {
    const item = JSON.parse(tokenCount(at, total, 1));
    if (total === undefined) item.payload.info = null;
    item.payload.rate_limits = { limit_id: id, credits: { balance, unlimited: false } };
    return JSON.stringify(item);
  };
  const append = (id, ...lines) => appendFileSync(file(id), [...lines, ""].join("\n"));
  const metric = (source, id) => source.metrics.find(m => m.id === id);
  const balance = value => metric(toOfficialUsageSource(normalizeUsageView(value)), "creditsBalance").value;
  const legacy = { limitId: "spark", credits: { balance: "800" } };
  assert.equal(balance({ rateLimits: legacy }), "--");
  assert.equal(balance({ rateLimits: legacy, rateLimitsByLimitId: { codex: {
    credits: { balance: "0.00", hasCredits: false },
  } } }), "0.00");
  for (const invalid of [null, "", " ", false, [], {}, "-10", "NaN", "1.2x"]) {
    assert.equal(balance({ rateLimits: { credits: { balance: invalid } } }), "--");
  }
  assert.equal(balance({ rateLimits: { credits: { balance: "50", unlimited: true } } }), "--");
  assert.equal(balance({ rateLimits: { credits: { balance: "1234.5600" } } }), "1,234.56");

  assert.equal(balance({ rateLimits: { credits: { balance: "999.995" } } }), "1,000.00");
  assert.equal(balance({ rateLimits: { credits: { balance: "12.0049" } } }), "12.00");
  assert.equal(balance({ rateLimits: { credits: { balance: "0.000000000000000000000001" } } }), "<0.01");
  assert.equal(balance({ rateLimits: { credits: { balance: "0.01" } } }), "0.01");
  assert.equal(metric(toOfficialUsageSource({ todayCredits: "0", dailyNet: "1" }), "todayCredits").value, "0.00");

  const ledger = new LocalCodexTokenTracker({ ...options, counterPath: null }).credits;
  const providers = new Set(["openai"]);
  const day = new Date(clock).setHours(0, 0, 0, 0);
  ledger.reset(day, null, [], clock);
  ledger.bind(cli(null, null, "account-a", day));
  const daily = () => {
    const view = ledger.summary(providers);
    return metric(toOfficialUsageSource(view), "todayCredits");
  };
  ledger.observe("openai", first, start, { credits: { balance: "12.004" } }, true);
  assert.equal(daily().value, "--");
  assert.equal(daily().estimated, false);
  ledger.bind(cli("11.996", start + 1, "account-a", day));
  assert.equal(daily().value, "<0.01");
  assert.equal(daily().exactCredits, "0.008");
  assert.equal(daily().estimated, true);
  assert.equal(ledger.session(first, providers, new Map()), null, "partial totals do not establish a chat baseline");
  ledger.bind(cli("12.001", start + 2, "account-a", day));
  ledger.bind(cli("11.504", start + 3, "account-a", day));
  assert.equal(daily().value, "--", "a rebound cannot be distinguished from a top-up");
  ledger.bind(cli("13", start + 4, "account-a", day));
  assert.equal(daily().value, "--", "a net increase is not spend");
  ledger.reset(day, null, [], clock);
  ledger.bind(cli("10", start, "account-a", day));
  ledger.observe("openai", first, start + 1, { credits: { balance: "7" } }, true);
  assert.equal(daily().value, "3.00");
  assert.equal(daily().estimated, false);
  ledger.bind(cli("10", start + 2, "account-a", day));
  assert.equal(daily().value, "--", "a grant matching the debit must not report zero spend");
  ledger.reset(day, null, [], clock);
  ledger.bind(cli("100", start, "account-a", day));
  ledger.bind(cli("90", start + 1, "account-a", day));
  ledger.observe("openai", first, start + 2, { credits: { balance: "99" } }, true);
  ledger.bind(cli("80", start + 3, "account-a", day));
  ledger.observe("openai", first, start + 4, { credits: { balance: "95" } }, true);
  assert.equal(ledger.summary(providers).creditsBalance, "80");
  assert.equal(daily().value, "20.00");
  assert.equal(daily().estimated, true);
  assert.equal(ledger.session(first, providers, new Map()), null);
  ledger.observe("openai", first, start + 5, null, true);
  assert.equal(daily().value, "--", "a newer debit needs a balance");
  assert.equal(ledger.summary(providers).creditsBalance, "80", "missing balance must not revive the stale 95");
  assert.equal(ledger.summary(providers).balanceObservedAt, start + 3);
  ledger.bind(cli("80", start + 6, "account-a", day));
  assert.equal(ledger.summary(providers).creditsBalance, "80");
  assert.equal(ledger.summary(providers).balanceObservedAt, start + 6);
  assert.equal(daily().estimated, true);
  assert.equal(daily().value, "20.00");
  ledger.bind(cli("85", start + 7, "account-a", day));
  assert.equal(daily().value, "--", "rebound in account polls invalidates the estimate");

  ledger.reset(day, null, [], clock);
  ledger.bind(cli("10", start, "account-a", day));
  ledger.observe("openai", first, start + 1, { credits: { balance: "9" } }, true);
  ledger.observe("openai", first, start + 2, null, true);
  assert.equal(daily().value, "--", "wait for a closing sample after the last usage");
  ledger.bind(cli("8.995", start + 3, "account-a", day));
  assert.equal(daily().value, "1.01");
  assert.equal(daily().exactCredits, "1.005");
  ledger.bind(cli("8", start + 3, "account-a", day));
  assert.equal(daily().value, "--", "conflicting readings at the same instant");
  ledger.bind(cli("4", start + 5, "account-b", start + 5));
  assert.equal(daily().value, "--", "never use the previous account's opening balance");
  ledger.observe("openai", second, start + 5, { credits: { balance: "4" } }, true);
  ledger.bind(cli("3", start + 6, "account-b", start + 5));
  assert.equal(daily().value, "--", "do not infer a partial daily total across a login boundary");

  const tracker = new LocalCodexTokenTracker(options);
  const summary = (t = tracker) => {
    const { creditsBalance, todayCredits } = t.credits.summary(t.officialModelProviders);
    return [creditsBalance, todayCredits];
  };
  append(first, sessionMeta(start, first, "openai"), row(start + 1100, "12.1", 10),
    row(start + 1200, "12.1", 10), row(start + 1300, "12.05", 11), row(start + 1400, "12.05", 11));
  append(second, sessionMeta(start, second, "other"), row(start + 1150, "999", 11));
  tracker.setCurrentThreadId(first);
  await tracker.refresh();
  assert.deepEqual(summary(), [null, null], "unconfirmed identity and provider");
  tracker.bindOfficialCredits(cli("12.3", start + 1000));
  tracker.setOfficialModelProviders(["openai"]);
  await tracker.refresh();
  assert.deepEqual(summary(), ["12.05", "0.25"]);
  assert.equal(tracker.getThreadView(first).sessionCredits, "0.25");
  const combined = Object.assign(Object.create(CombinedUsageClient.prototype), { localOfficial: tracker, refreshMs: 30000 });
  const perWindow = id => metric(combined.usageForThread({ sources: {} }, id).sources.session, "sessionCredits").value;
  assert.equal(perWindow(first), "0.25");
  assert.equal(perWindow(second), "--");
  let published;
  Object.assign(combined, { officialView: cli("12.3", start + 1000), localOfficialView: tracker.view,
    apiView: { id: "fixture" }, onUpdate: value => { published = value; } });
  combined.emit();
  assert.equal(metric(published.sources.official, "creditsBalance").value, "12.05");
  assert.equal(metric(published.sources.official, "todayCredits").value, "0.25");
  assert.equal(metric(published.sources.session, "sessionCredits").value, "0.25");
  const restored = new LocalCodexTokenTracker({ ...options, officialModelProviders: ["openai"] });
  restored.bindOfficialCredits(cli("12.05", start + 1500));
  await restored.refresh();
  assert.deepEqual(summary(restored), ["12.05", "0.25"], "restart retains the opening sample");
  assert.equal(restored.getThreadView(first).sessionCredits, "0.25");
  restored.bindOfficialCredits({ ...cli(null, start + 1800), creditsUnlimited: true });
  assert.deepEqual(summary(restored), [null, null], "an unlimited response supersedes stale balances");
  restored.bindOfficialCredits(cli(null, null, "account-a", start + 1900));
  assert.deepEqual(summary(restored), [null, null], "a newer login boundary also invalidates same-key history");
  restored.bindOfficialCredits(cli("10", start + 2000, "account-a", start + 1900));
  assert.deepEqual(summary(restored), ["10", null], "never infer a debit from a pre-login reading");
  append(second, providerSettings(start + 1251, "openai"), row(start + 1252, "12.08", 12));
  await tracker.refresh();
  assert.deepEqual(summary(), ["12.05", "0.25"], "sort samples across files and providers");
  assert.equal(perWindow(first), "--", "concurrent threads cannot share an attributed charge");
  append(first, row(start + 2000, "22.05"));
  await tracker.refresh();
  assert.deepEqual(summary(), ["22.05", null], "a balance-only grant invalidates the daily delta");
  tracker.bindOfficialCredits(cli("1.20", start + 3000, "account-b", start + 2500));
  assert.deepEqual(summary(), ["1.2", null]);
  tracker.bindOfficialCredits(cli("1.10", start + 4000, "account-b", start + 2500));
  assert.deepEqual(summary(), ["1.1", "0.1"]);
  assert.equal(perWindow(first), "--");
  tracker.bindOfficialCredits({ resumeAccountKey: null });
  assert.deepEqual(summary(), [null, null], "logout hides even a cached balance");
  clock += 86_400_000;
  tracker.bindOfficialCredits(cli("0", clock, "account-b", start + 2500));
  await tracker.refresh();
  assert.deepEqual(summary(), ["0", null], "no subtraction across midnight");
  tracker.bindOfficialCredits(cli("0", ++clock, "account-b", start + 2500));
  assert.deepEqual(summary(), ["0", "0"]);
  const saved = readFileSync(checkpoint, "utf8");
  tracker.bindOfficialCredits(cli("0", ++clock, "account-b", start + 2500));
  assert.equal(readFileSync(checkpoint, "utf8"), saved, "unchanged balances do not rewrite the counter every poll");

  // No local usage can be assigned to an unobserved opening balance or a
  // decrease seen only by a background account poll between two calls.
  const isolated = new LocalCodexTokenTracker({ ...options, officialModelProviders: ["openai"], counterPath: null });
  isolated.bindOfficialCredits(cli(null, null, "isolated", clock));
  const third = uuidAt(clock, 3);
  append(third, sessionMeta(clock, third, "openai"), row(clock + 100, "50", 20), row(clock + 200, "49.7", 22));
  clock += 500;
  isolated.setCurrentThreadId(third);
  await isolated.refresh();
  assert.deepEqual(summary(isolated), ["49.7", null], "a debit observed before an opening sample is incomplete");
  assert.equal(isolated.getThreadView(third).sessionCredits, null);
  isolated.bindOfficialCredits(cli("51", clock - 500, "isolated", clock - 500));
  assert.equal(isolated.getThreadView(third).sessionCredits, "1.3");
  isolated.bindOfficialCredits(cli("49.9", clock - 350, "isolated", clock - 500));
  assert.deepEqual(summary(isolated), ["49.7", "1.3"]);
  assert.equal(isolated.getThreadView(third).sessionCredits, null, "a poll-only debit belongs to no known thread");
} finally {
  rmSync(creditsRoot, { recursive: true, force: true });
}

const agentRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-subagents-"));
try {
  const clock = localNoonTimestamp();
  const start = clock - 90_000;
  const root = uuidAt(start, 1);
  const parentTurn = uuidAt(start + 1000, 2);
  const child = uuidAt(start + 2000, 3);
  const sibling = uuidAt(start + 3000, 4);
  const nested = uuidAt(start + 4000, 5);
  const fork = uuidAt(start + 5000, 6);
  const pending = uuidAt(start + 6000, 7);
  const file = id => path.join(agentRoot, `rollout-${id}.jsonl`);
  const write = (id, lines) => writeFileSync(file(id), [...lines, ""].join("\n"));
  const spawned = (id, parent, name) => sessionMeta(start + 7000, id, "openai", {
    source: { subagent: { thread_spawn: { parent_thread_id: parent, agent_nickname: name } } },
  });
  const round = (n, tokens, input, cached) => [
    turnContext(start + 10_000, uuidAt(start + 10_000, n)),
    tokenCountWithCache(start + 11_000, tokens, tokens, input, cached, input, cached),
  ];
  const metrics = view => Object.fromEntries(toSessionUsageSource(mergeOfficialLocalUsage(null, view))
    .metrics.map(item => [item.id, item]));
  const counts = view => view.subagents.map(agent => agent.tokens).sort((a, b) => a - b);
  const history = new UsageHistory({ now: () => clock });
  const historyTotal = () => history.snapshot().tokenBuckets.reduce((sum, bucket) => sum + bucket.totalTokens, 0);
  const options = { sessionRoot: agentRoot, counterPath: null, officialModelProviders: ["openai"], history };
  const tracker = new LocalCodexTokenTracker({ ...options, now: () => clock });
  const rootHeader = sessionMeta(start, root, "openai");
  write(root, [rootHeader, turnContext(start + 1000, parentTurn),
    tokenCountWithCache(start + 1100, 2_614_206, 2_614_206, 2000, 500, 2000, 500)]);
  // Copied history can have new timestamps and another session header.
  const inherited = [rootHeader, turnContext(start + 8000, parentTurn), tokenCount(start + 9000, 2_614_206)];
  const childRows = [spawned(child, root, "Alpha"), ...inherited, ...round(1, 522_742, 300, 100)];
  write(child, childRows);
  tracker.setCurrentThreadId(root);
  for (let i = 0; i < 2; i++) {
    const view = await tracker.refresh();
    assert.equal(view.currentTaskTokens, 2_614_206);
    assert.deepEqual(counts(view), [522_742]);
    const total = metrics(view).currentTaskTokens;
    assert.deepEqual([total.mainTokens, total.subagentTokens, total.exactTokens], [2_614_206, 522_742, 3_136_948]);
    assert.equal(total.agents[0].tokens, 522_742);
    assert.equal(typeof total.agents[0].name, "string");
    assert.equal(view.todayTokens, 3_136_948, "issue #18 counts the two independent threads once");
    assert.equal(historyTotal(), 3_136_948);
  }

  write(uuidAt(start + 7500, 8), childRows); // same session with a new runtime UUID
  write(sibling, [spawned(sibling, root, "Beta"), ...round(2, 21, 10, 0)]);
  write(nested, [spawned(nested, sibling, "Gamma"), ...round(3, 32, 20, 6)]);
  write(fork, [sessionMeta(start + 5000, fork, "openai", { parent_thread_id: root }), ...round(4, 43, 40, 40)]);
  tracker.setVisibleThreadIds([root, sibling, fork]);
  const parallel = await tracker.refresh();
  assert.deepEqual(counts(parallel), [21, 32, 522_742], "only spawned descendants contribute");
  assert.equal(metrics(parallel).subagentCount.value, "3");
  const cumulative = metrics(parallel).cacheHitRate;
  assert.equal(cumulative.value, "25%");
  assert.ok(Math.abs(cumulative.cacheBreakdown.subagentRate - 100 * 106 / 330) < 1e-9);
  assert.ok(Math.abs(cumulative.cacheBreakdown.combinedRate - 100 * 606 / 2330) < 1e-9,
    "weight by input, excluding repeated events, inherited context, outputs and ordinary forks");
  const branch = tracker.getThreadView(sibling);
  assert.deepEqual(counts(branch), [32], "a second window sees only its own descendants");
  assert.equal(metrics(branch).subagentTokens.value, "32");
  assert.equal(metrics(branch).currentTaskTokens.value, "53");
  assert.equal(metrics(branch).mainThreadTokens.value, "21");
  assert.equal(metrics(branch).cacheHitRate.value, "0%");
  assert.deepEqual(metrics(branch).cacheHitRate.cacheBreakdown,
    { subagentRate: 30, combinedRate: 20, hasSubagents: true, incomplete: false });
  assert.equal(metrics(branch).taskTotalTokens, undefined);
  assert.deepEqual(tracker.getThreadView(fork).subagents, []);
  assert.equal(metrics(tracker.getThreadView(fork)).mainThreadTokens, undefined);
  assert.equal(parallel.todayTokens, 3_136_948 + 21 + 32 + 43);
  assert.equal(historyTotal(), parallel.todayTokens);

  write(pending, [spawned(pending, sibling, "Delta"), tokenCount(start + 7001, 100), ...inherited]);
  await tracker.refresh();
  const partial = tracker.getThreadView(sibling);
  const unknown = partial.subagents.filter(agent => agent.tokens === null);
  assert.equal(unknown.length, 1, "inherited events alone are not a usage sample");
  assert.equal(metrics(partial).subagentTokens.value, "32+");
  assert.equal(metrics(partial).currentTaskTokens.value, "53+");
  assert.equal(metrics({ ...partial, subagents: unknown }).subagentTokens.value, "--");
  assert.equal(metrics({ ...partial, currentTaskTokens: null, subagents: unknown }).currentTaskTokens.value, "--");
  appendFileSync(file(pending), [...round(5, 17, 9, undefined), ""].join("\n"));
  const updated = await tracker.refresh();
  const missingRates = { subagentRate: null, combinedRate: null, hasSubagents: true, incomplete: true };
  assert.deepEqual(metrics(updated).cacheHitRate.cacheBreakdown, missingRates, "missing cache counts are not zero hits");
  assert.deepEqual(counts(updated), [17, 21, 32, 522_742]);
  assert.equal(metrics(tracker.getThreadView(sibling)).currentTaskTokens.value, "70");
  assert.equal(updated.todayTokens, parallel.todayTokens + 17);
  // Replayed sequences with different timestamps have different raw line hashes.
  const replay = uuidAt(start + 12000, 9);
  const sequence = offset => [
    spawned(replay, sibling, "Echo"), turnContext(start + offset, uuidAt(start + 13000, 10)),
    tokenCount(start + offset + 1, 5), tokenCount(start + offset + 2, 12, 7),
  ];
  write(replay, sequence(13000));
  write(uuidAt(start + 14000, 11), sequence(14000));
  const rotated = await tracker.refresh();
  assert.deepEqual(counts(rotated), [12, 17, 21, 32, 522_742]);
  assert.equal(rotated.todayTokens, updated.todayTokens + 12);
  assert.equal(historyTotal(), rotated.todayTokens);

  // One parent turn, five descendants. Attribution can arrive at completion.
  const append = (id, ...rows) => appendFileSync(file(id), [...rows, ""].join("\n"));
  const tag = (row, fields) => {
    const item = JSON.parse(row);
    return JSON.stringify({ ...item, payload: { ...item.payload, ...fields } });
  };
  const t = start + 20000;
  const first = uuidAt(t, 20), second = uuidAt(t + 10000, 21);
  const beta = uuidAt(t + 100, 22), delta = uuidAt(t + 300, 23);
  append(root, taskStarted(t, first), timedReasoning(first, t + 100, t + 2100),
    tokenCountWithCache(t + 2100, 2_614_306, 100, 2080, 540, 80, 40, 20),
    taskComplete(t + 5000, first, null, 5000));
  append(child, tag(turnContext(t + 100, uuidAt(t + 100, 24)), { root_turn_id: first }),
    timedReasoning(uuidAt(t + 100, 24), t + 200, t + 1200),
    tokenCountWithCache(t + 1200, 522_753, 11, 310, 110, 10, 10, 1), tokenCount(t + 6000, 522_755, 2));
  append(sibling, tag(taskStarted(t + 100, beta), { turn_attribution: { parent_turn_id: first } }),
    timedReasoning(beta, t + 300, t + 1300),
    tokenCountWithCache(t + 1300, 33, 12, 15, 1, 5, 1, 7));
  append(nested, tag(taskStarted(t + 200, uuidAt(t + 200, 25)), { turn_attribution: { parent_turn_id: beta } }),
    timedReasoning(uuidAt(t + 200, 25), t + 400, t + 1400),
    tokenCountWithCache(t + 1400, 45, 13, 30, 6, 10, 0, 3), tokenCountWithCache(t + 1401, 45, 13, 30, 6, 10, 0, 3));
  append(pending, taskStarted(t + 300, delta), timedReasoning(delta, t + 500, t + 1500),
    tokenCountWithCache(t + 1500, 31, 14, 11, 0, 2, 0, 12),
    tag(taskComplete(t + 1600, delta), { root_turn_id: first }));
  append(replay, tag(taskStarted(t + 400, uuidAt(t + 400, 26)), { root_turn_id: first }),
    timedReasoning(uuidAt(t + 400, 26), t + 700, t + 1700),
    tokenCountWithCache(t + 1700, 27, 15, 3, 0, 3, 0, 12));
  const answered = await tracker.refresh();
  assert.equal(answered.lastTurnTokens, 100);
  assert.equal(answered.lastTurnCacheHitRate, 50);
  assert.equal(answered.turnOutputSpeed, 10, "parent generated 20 tokens in two seconds despite the five-second task");
  assert.deepEqual(metrics(answered).turnOutputSpeed.speedBreakdown, {
    combinedRate: 10, subagentRate: 12, combinedActive: false,
    agentCount: 5, peakConcurrency: null, incomplete: true,
  }, "a cold read restores the last measured main and child speeds without adding completed agents");
  const answerCache = metrics(answered).lastTurnCacheHitRate;
  assert.equal(answerCache.value, "50%");
  assert.ok(Math.abs(answerCache.cacheBreakdown.subagentRate - 100 * 11 / 30) < 1e-9);
  assert.ok(Math.abs(answerCache.cacheBreakdown.combinedRate - 100 * 51 / 110) < 1e-9);
  const last = metrics(answered).lastTurnTokens;
  assert.deepEqual([last.mainTokens, last.subagentTokens, last.exactTokens], [100, 65, 165]);
  assert.deepEqual(last.agents.map(a => a.tokens).sort((a, b) => a - b), [11, 12, 13, 14, 15]);
  assert.equal(last.value, "165", "late child usage belongs only to the cumulative total");

  append(root, taskStarted(t + 10000, second));
  const prior = metrics(await tracker.refresh()).turnOutputSpeed;
  const previousRates = [10, 10, 12];
  assert.deepEqual([prior.previousSpeed, prior.previousCombinedSpeed, prior.previousSubagentSpeed], previousRates,
    "restore the last valid readings while waiting for the next turn");
  append(child, tag(taskStarted(t + 10100, uuidAt(t + 10100, 27)), { turn_attribution: { root_turn_id: second } }));
  const pendingChild = metrics(await tracker.refresh()).turnOutputSpeed;
  assert.deepEqual([pendingChild.previousSpeed, pendingChild.previousCombinedSpeed, pendingChild.previousSubagentSpeed], previousRates);
  append(root, timedReasoning(second, t + 10200, t + 11200), tokenCountWithCache(t + 11200, 2_614_356, 50, 2105, 540, 25, 0, 25));
  const mainOnly = metrics(await tracker.refresh()).turnOutputSpeed;
  assert.deepEqual([mainOnly.previousSpeed, mainOnly.previousCombinedSpeed, mainOnly.previousSubagentSpeed], [undefined, undefined, 12]);
  assert.equal(mainOnly.speedBreakdown.combinedRate, 25, "an unsampled agent cannot erase a measured main speed");
  assert.equal(mainOnly.subagentActive, false, "an unsampled agent has no speed to contribute");
  append(child, timedReasoning(uuidAt(t + 10100, 27), t + 10400, t + 11400),
    tokenCountWithCache(t + 11400, 522_760, 5, 314, 110, 4, 0, 1));
  const allReady = metrics(await tracker.refresh()).turnOutputSpeed;
  assert.equal(allReady.speedBreakdown.combinedRate, 26);
  assert.equal(allReady.speedBreakdown.subagentRate, 1);
  assert.equal(allReady.previousCombinedSpeed, undefined);
  assert.equal(allReady.previousSubagentSpeed, undefined);
  assert.equal(allReady.subagentActive, true);
  const toolEvent = (at, type, call_id) => JSON.stringify({ type: "response_item", timestamp: new Date(at).toISOString(), payload: { type, call_id } });
  append(child, toolEvent(t + 11500, "function_call", "worker"));
  const toolWait = metrics(await tracker.refresh()).turnOutputSpeed;
  assert.equal(toolWait.subagentActive, false);
  assert.equal(toolWait.waitingForTool, false, "a child tool does not block the main agent");
  assert.equal(toolWait.speedBreakdown.combinedRate, 25, "the main agent alone sets the combined rate while the child waits");
  assert.equal(toolWait.speedBreakdown.subagentRate, 1, "retain the child reading for display only");
  append(child, toolEvent(t + 11600, "function_call_output", "worker"));
  const activeAgain = metrics(await tracker.refresh()).turnOutputSpeed;
  assert.equal(activeAgain.subagentActive, true);
  assert.equal(activeAgain.speedBreakdown.combinedRate, 26);
  append(sibling, turnContext(t + 10200, uuidAt(t + 10200, 28)), tokenCountWithCache(t + 11700, 40, 7, 20, 6, 5, 5));
  const running = metrics(await tracker.refresh());
  assert.equal(running.turnOutputSpeed.previousCombinedSpeed, undefined, "later attribution gaps must not revive a previous reading");
  assert.equal(running.lastTurnTokens.value, "165", "new activity preserves the last completed answer");
  assert.deepEqual(running.lastTurnCacheHitRate, answerCache);
  append(root, taskComplete(t + 12000, second, null, 2000));
  const finished = await tracker.refresh();
  assert.deepEqual(finished.speedBreakdown, { combinedRate: null, subagentRate: null,
    combinedActive: false, agentCount: null, peakConcurrency: null, incomplete: true });
  assert.equal(metrics(finished).lastTurnCacheHitRate.value, "0%");
  assert.deepEqual(metrics(finished).lastTurnCacheHitRate.cacheBreakdown, missingRates, "untagged overlap leaves attribution incomplete");
  const next = metrics(finished).lastTurnTokens;
  assert.equal(next.incomplete, true, "time overlap alone cannot attribute an older untagged event");
  assert.equal(next.value, "55+");
  assert.equal(next.subagentTokens, 5);
  assert.equal(finished.todayTokens, rotated.todayTokens + 165 + 2 + 50 + 5 + 7);
  await tracker.stop();

  // Reopen yesterday's task with only the root selected, including its rotated child.
  const old = new Date(clock);
  for (const filePath of tracker.sessionDiscovery.files) utimesSync(filePath, old, old);
  const restored = new LocalCodexTokenTracker({ ...options, now: () => clock + 86400000 });
  restored.setCurrentThreadId(root);
  const reopened = await restored.refresh();
  assert.deepEqual(counts(reopened), counts(finished));
  assert.equal(metrics(reopened).lastTurnTokens.value, "55+");
  assert.equal(reopened.todayTokens, 0);
  assert.equal(historyTotal(), finished.todayTokens);

  const liveAt = clock + 86400000 - 20000;
  const liveId = uuidAt(liveAt, 30), a = uuidAt(liveAt + 100, 31), b = uuidAt(liveAt + 200, 32);
  const output = (at, total, tokens) => tokenCountWithCache(at, total, 10, 5, 0, 5, 0, tokens);
  append(root, taskStarted(liveAt, liveId));
  append(child, tag(taskStarted(liveAt + 100, a), { root_turn_id: liveId }),
    timedReasoning(a, liveAt + 100, liveAt + 111), output(liveAt + 111, 522_770, 4));
  const tooShort = metrics(await restored.refresh()).turnOutputSpeed;
  assert.equal(tooShort.subagentActive, false, "an 11 ms child batch has no valid reading");
  assert.equal(tooShort.speedBreakdown.combinedRate, null);
  append(child, timedReasoning(a, liveAt + 200, liveAt + 1700), output(liveAt + 1700, 522_780, 4));
  append(sibling, tag(taskStarted(liveAt + 200, b), { root_turn_id: liveId }),
    timedReasoning(b, liveAt + 200, liveAt + 1700), output(liveAt + 1700, 50, 5));
  const waiting = await restored.refresh();
  assert.equal(metrics(waiting).turnOutputSpeed.previousCombinedSpeed, undefined, "incomplete attribution cannot fall back to the main rate");
  assert.equal(metrics(waiting).turnOutputSpeed.previousSubagentSpeed, undefined);
  assert.deepEqual(waiting.speedBreakdown, { combinedRate: 6, subagentRate: 6,
    combinedActive: true, agentCount: 2, peakConcurrency: 2, incomplete: true });
  assert.equal(metrics(waiting).lastTurnTokens.value, "55+");
  append(root, timedReasoning(liveId, liveAt + 1750, liveAt + 2750), output(liveAt + 2750, 2_614_366, 5));
  const liveView = await restored.refresh();
  assert.equal(liveView.turnOutputSpeed, 5);
  assert.deepEqual(metrics(liveView).turnOutputSpeed.speedBreakdown, { ...waiting.speedBreakdown,
    combinedRate: 11, incomplete: false });
  const childA = 4 / 1.5, childB = 5 / 1.5;
  const checkRates = async (combined, children, mainActive, subagentActive) => {
    const speed = metrics(await restored.refresh()).turnOutputSpeed;
    const parts = speed.speedBreakdown;
    assert.equal(speed.waitingForTool, !mainActive);
    assert.equal(speed.subagentActive, subagentActive);
    assert.equal(parts.combinedActive, mainActive || subagentActive);
    assert.ok(Math.abs(parts.combinedRate - combined) < 1e-9, "sum unrounded active rates, not rounded display strings");
    assert.ok(Math.abs(parts.subagentRate - children) < 1e-9, "only generating children contribute to the subagent column");
  };
  append(child, toolEvent(liveAt + 2800, "function_call", "A"));
  await checkRates(5 + childB, childB, true, true);
  append(root, toolEvent(liveAt + 2900, "custom_tool_call", "main"));
  await checkRates(childB, childB, false, true);
  append(sibling, toolEvent(liveAt + 3000, "function_call", "B"));
  await checkRates(childB, childB, false, false); // everyone waiting: hold the last active reading
  append(child, toolEvent(liveAt + 3100, "function_call_output", "A"));
  await checkRates(childA, childA, false, true);
  append(sibling, toolEvent(liveAt + 3200, "function_call_output", "B"));
  await checkRates(6, 6, false, true);
  append(root, toolEvent(liveAt + 3300, "custom_tool_call_output", "main"));
  await checkRates(11, 6, true, true);
  append(child, taskComplete(liveAt + 3600, a));
  await checkRates(5 + childB, childB, true, true);
  append(sibling, taskComplete(liveAt + 3700, b));
  await checkRates(5, childB, true, false);
  append(root, taskComplete(liveAt + 4000, liveId, null, 4000));
  assert.deepEqual((await restored.refresh()).speedBreakdown, { ...liveView.speedBreakdown,
    combinedRate: 5, subagentRate: childB, combinedActive: false }, "completion preserves the last displayed values");

  // Two reused agents whose turns meet at one boundary run serially.
  const at = liveAt + 5000, serial = uuidAt(at, 33);
  append(root, taskStarted(at, serial));
  const retained = metrics(await restored.refresh()).turnOutputSpeed;
  assert.deepEqual([retained.previousSpeed, retained.previousCombinedSpeed, retained.previousSubagentSpeed], [5, 5, childB]);
  append(root, timedReasoning(serial, at, at + 1000), output(at + 1000, 2_614_376, 5));
  const solo = metrics(await restored.refresh()).turnOutputSpeed;
  assert.equal(solo.previousSubagentSpeed, undefined, "a sampled solo turn does not show an older subagent's speed");
  assert.equal(solo.previousCombinedSpeed, undefined);
  for (const [id, offset, total, tokens] of [[child, 1100, 522_790, 4], [sibling, 2300, 60, undefined]]) {
    const turn = uuidAt(at + offset, 34);
    append(id, tag(taskStarted(at + offset, turn), { root_turn_id: serial }));
    const late = metrics(await restored.refresh()).turnOutputSpeed;
    assert.equal(late.previousCombinedSpeed, undefined, "a late subagent cannot undo a live measurement");
    assert.equal(late.previousSubagentSpeed, undefined);
    append(id, timedReasoning(turn, at + offset, at + offset + 1000),
      output(at + offset + 1000, total, tokens), taskComplete(at + offset + 1200, turn));
    await checkRates(5, 4, true, false);
  }
  append(root, taskComplete(at + 4000, serial, null, 4000));
  assert.deepEqual((await restored.refresh()).speedBreakdown, { combinedRate: 5, subagentRate: 4,
    combinedActive: false, agentCount: 2, peakConcurrency: 1, incomplete: true });
  const cold = new LocalCodexTokenTracker({ ...options, now: () => clock + 86400000 });
  cold.setCurrentThreadId(root);
  assert.deepEqual((await cold.refresh()).speedBreakdown, restored.view.speedBreakdown,
    "a completed child with a later sample cannot replace the main rate after reopening");
  await cold.stop();
  await restored.stop();
} finally {
  rmSync(agentRoot, { recursive: true, force: true });
}

const midnightTrackerRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-midnight-token-test-"));
try {
  const sessionRoot = path.join(midnightTrackerRoot, "sessions");
  const counterPath = path.join(midnightTrackerRoot, "official-token-counter.json");
  mkdirSync(sessionRoot, { recursive: true });
  const dayOne = new Date();
  dayOne.setHours(23, 59, 30, 0);
  let trackerNow = dayOne.getTime();
  const dayTwo = new Date(dayOne);
  dayTwo.setDate(dayTwo.getDate() + 1);
  dayTwo.setHours(0, 1, 0, 0);
  const threadId = uuidAt(trackerNow - 60_000, 31);
  const sessionPath = path.join(sessionRoot, `rollout-midnight-${threadId}.jsonl`);
  writeFileSync(sessionPath, [
    sessionMeta(trackerNow - 50_000, threadId, "openai"),
    turnContext(trackerNow - 40_000, uuidAt(trackerNow - 40_000, 32)),
    tokenCount(trackerNow - 30_000, 200, 200),
    "",
  ].join("\n"), "utf8");
  const tracker = new LocalCodexTokenTracker({
    sessionRoot,
    counterPath,
    officialModelProviders: ["openai"],
    now: () => trackerNow,
  });
  tracker.setCurrentThreadId(threadId);
  assert.equal((await tracker.refresh()).todayTokens, 200);

  trackerNow = dayTwo.getTime();
  appendFileSync(sessionPath, [
    turnContext(trackerNow - 20_000, uuidAt(trackerNow - 20_000, 33)),
    tokenCount(trackerNow - 10_000, 260, 60),
    "",
  ].join("\n"), "utf8");
  const dayTwoView = await tracker.refresh();
  assert.equal(dayTwoView.dailyDate, localDateString(trackerNow));
  assert.equal(dayTwoView.todayTokens, 60);
  assert.equal(JSON.parse(readFileSync(counterPath, "utf8")).todayTokens, 60);
} finally {
  rmSync(midnightTrackerRoot, { recursive: true, force: true });
}

const trackerDate = new Date();
const trackerDateKey = localDateString(trackerDate);
const mergeThreadId = "019f8e6a-f751-7963-8474-551fcc730496";
const delayedOfficial = mergeOfficialLocalUsage(missingToday, {
  status: "ready",
  dailyDate: trackerDateKey,
  todayTokens: 90,
  last7DaysTokens: 910000,
  lifetimeTokens: 1300000,
  currentThreadId: mergeThreadId,
  currentTaskTokens: 190,
  lastTurnTokens: 40,
  currentStatus: "completed",
  executionTimeMs: 691323,
  executionTimeEstimated: false,
  executionTimeIncomplete: false,
  executionTimeRunning: false,
  executionTimeUpdatedAt: trackerDate.toISOString(),
  cacheHitRate: 75.25,
  contextCompactions: 3,
}, trackerDate);
assert.equal(delayedOfficial.todayTokens, 90);
assert.equal(delayedOfficial.last7DaysTokens, 910000);
assert.equal(delayedOfficial.lifetimeTokens, 1300000);
assert.equal(delayedOfficial.todayTokenScope, "local-official-conversations");
const delayedSource = toOfficialUsageSource(delayedOfficial, trackerDate.getTime());
assert.equal(delayedSource.metrics.find((item) => item.id === "todayTokens").value, "90");
assert.ok(!delayedSource.metrics.some((item) => ["currentTaskTokens", "lastTurnTokens", "contextCompactions"].includes(item.id)));
const delayedSessionSource = toSessionUsageSource(delayedOfficial, trackerDate.getTime());
for (const currentStatus of ["running", "paused", "quota-paused", "completed", "invalid"]) {
  const item = toSessionUsageSource({ ...delayedOfficial, currentStatus }).metrics.find(row => row.id === "executionTime");
  assert.equal(item.statusCode, currentStatus === "invalid" ? null : currentStatus);
}
assert.equal(delayedSessionSource.label, "本会话");
assert.equal(delayedSessionSource.metrics.find((item) => item.id === "executionTime").value, "11分31秒");
assert.equal(delayedSessionSource.metrics.find((item) => item.id === "executionTime").durationMs, 691323);
assert.equal(delayedSessionSource.metrics.find((item) => item.id === "executionTime").sampledAt, trackerDate.toISOString());
assert.equal(delayedSessionSource.metrics.some((item) => item.id === "currentStatus"), false);
assert.equal(delayedSessionSource.metrics.find((item) => item.id === "autoResume").value, "--");
assert.equal(delayedSessionSource.metrics.find((item) => item.id === "currentTaskTokens").label, "当前会话累计 Token");
assert.equal(delayedSessionSource.metrics.find((item) => item.id === "currentTaskTokens").value, "190");
assert.equal(delayedSessionSource.metrics.find((item) => item.id === "lastTurnTokens").label, "上次回答消耗 Token");
assert.equal(delayedSessionSource.metrics.find((item) => item.id === "lastTurnTokens").value, "40");
assert.equal(delayedSessionSource.metrics.find((item) => item.id === "cacheHitRate").value, "75.3%");
assert.equal(delayedSessionSource.metrics.find((item) => item.id === "contextCompactions").value, "3");
const localZeroOverridesOfficialBucket = mergeOfficialLocalUsage({ ...view, todayTokens: 120 }, {
  dailyDate: trackerDateKey,
  todayTokens: 0,
}, trackerDate);
assert.equal(localZeroOverridesOfficialBucket.todayTokens, 0);
assert.equal(localZeroOverridesOfficialBucket.todayTokenScope, "local-official-conversations");

const reversed = toOfficialUsageSource({ ...view, windows: [...view.windows].reverse() }, now.getTime());
assert.equal(reversed.metrics.find((item) => item.id === "primaryRemaining").value, "68%");
assert.equal(reversed.metrics.find((item) => item.id === "secondaryRemaining").value, "42%");
const fiveHourOnly = toOfficialUsageSource({ ...view, windows: [view.windows[0]] }, now.getTime());
assert.equal(fiveHourOnly.metrics.find((item) => item.id === "primaryRemaining").value, "68%");
assert.equal(fiveHourOnly.metrics.find((item) => item.id === "secondaryRemaining").value, "--");
assert.notEqual(fiveHourOnly.metrics.find((item) => item.id === "primaryReset").value, "--");
const sevenDayOnly = toOfficialUsageSource({ ...view, windows: [view.windows[1]] }, now.getTime());
assert.equal(sevenDayOnly.metrics.find((item) => item.id === "primaryRemaining").value, "--");
assert.equal(sevenDayOnly.metrics.find((item) => item.id === "secondaryRemaining").value, "42%");
assert.notEqual(sevenDayOnly.metrics.find((item) => item.id === "primaryReset").value, "--");
const noOfficialWindows = toOfficialUsageSource({ ...view, windows: [] }, now.getTime());
assert.equal(noOfficialWindows.metrics.find((item) => item.id === "primaryReset").value, "--");
const noSessionUsage = toSessionUsageSource({ ...view, currentThreadId: null, currentStatus: null, currentTaskTokens: null, lastTurnTokens: null, cacheHitRate: null, contextCompactions: null }, now.getTime());
assert.equal(noSessionUsage.status, "unavailable");
assert.equal(noSessionUsage.metrics.length, 11);
assert.ok(noSessionUsage.metrics.every(item => item.value === "--"));

const cctq = normalizeCctqUsageView({
  data: { total_granted: 7500000, total_used: 2500000, unlimited_quota: false, expires_at: 0 },
}, {
  data: { quota_per_unit: 500000, quota_display_type: "CNY" },
}, now.getTime());
assert.equal(cctq.metrics.find((item) => item.id === "usedAmount").value, "¥5.0");
assert.equal(cctq.metrics.find((item) => item.id === "quotaLimit").value, "¥15.0");
assert.equal(cctq.metrics.find((item) => item.id === "expiresAt").value, "永久");
for (const value of [{}, {total_granted:null,total_used:null,expires_at:"garbage"}]) {
  const missing = normalizeCctqUsageView({data:value}, null);
  assert.equal(missing.status, "error");
  assert.deepEqual(missing.metrics.map(metric => metric.value), ["--","--","--"]);
}
assert.equal(normalizeCctqUsageView({data:{total_used:0,total_granted:0,expires_at:0}}, null).status, "ready");

const customProvider = validateApiProviderConfig({
  schemaVersion: 1,
  id: "acme",
  label: "Acme API",
  baseUrl: "https://api.example.com/",
  requests: { usagePath: "/v2/usage", statusPath: null },
  auth: { header: "X-API-Key", scheme: "" },
  response: {
    usageRoot: "result.account",
    statusRoot: "result.account",
    used: "quota.used",
    limit: "quota.limit",
    unlimited: "quota.unlimited",
    expiresAt: "subscription.expires",
    quotaPerUnit: "display.perUnit",
    currency: "display.currency",
    defaultQuotaPerUnit: 100,
    defaultCurrency: "USD",
  },
});
assert.equal(customProvider.baseUrl, "https://api.example.com");
assert.equal(customProvider.auth.header, "X-API-Key");
{
  const saved = process.env.CODEX_USAGE_PROVIDER_CONFIG_SNAPSHOT;
  const override = process.env.CODEX_USAGE_BASE_URL;
  try {
    process.env.CODEX_USAGE_PROVIDER_CONFIG_SNAPSHOT = JSON.stringify(customProvider);
    process.env.CODEX_USAGE_BASE_URL = "https://different.example.test";
    assert.equal(loadApiProviderConfig().baseUrl, customProvider.baseUrl, "an imported key stays bound to its original snapshot");
  } finally {
    if (saved === undefined) delete process.env.CODEX_USAGE_PROVIDER_CONFIG_SNAPSHOT;
    else process.env.CODEX_USAGE_PROVIDER_CONFIG_SNAPSHOT = saved;
    if (override === undefined) delete process.env.CODEX_USAGE_BASE_URL;
    else process.env.CODEX_USAGE_BASE_URL = override;
  }
}
const custom = normalizeApiUsageView({
  result: {
    account: {
      quota: { used: 1234, limit: 5000, unlimited: "false" },
      subscription: { expires: "2026-07-25T00:00:00Z" },
      display: { perUnit: 100, currency: "USD" },
    },
  },
}, null, customProvider, now.getTime());
assert.equal(custom.id, "acme");
assert.equal(custom.label, "Acme API");
assert.equal(custom.accountType, "api-key");
assert.equal(custom.metrics.find((item) => item.id === "usedAmount").value, "$12.3");
assert.equal(custom.metrics.find((item) => item.id === "quotaLimit").value, "$50.0");
assert.equal(custom.metrics.find((item) => item.id === "expiresAt").value, "3天后");

const noLimitProvider = validateApiProviderConfig({
  schemaVersion: 1,
  id: "raw",
  label: "Raw API",
  baseUrl: "http://127.0.0.1:8080",
  requests: { usagePath: "/usage", statusPath: null },
  auth: {},
  response: { used: "used", limit: null, unlimited: null, defaultQuotaPerUnit: 1, defaultCurrency: "" },
});
const noLimit = normalizeApiUsageView({ used: 123 }, null, noLimitProvider, now.getTime());
for (const id of ["session", "official", "api-account", "reset-forecast"]) {
  assert.throws(() => validateApiProviderConfig({...noLimitProvider,id}), /内置/);
}
{
  const directory = mkdtempSync(path.join(os.tmpdir(), "monitor-provider-id-"));
  try {
    const saved = path.join(directory, "provider.json");
    writeFileSync(saved, JSON.stringify({ ...noLimitProvider, id: "official" }));
    assert.throws(() => loadApiProviderConfig(saved), /内置/);
    assert.equal(loadApiProviderConfig(saved, { migrateSourceId: true }).id, "api-key-official");
    assert.equal(JSON.parse(readFileSync(saved, "utf8")).id, "official");
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
assert.equal(noLimit.metrics.find((item) => item.id === "usedAmount").value, "123.0");
assert.equal(noLimit.metrics.find((item) => item.id === "quotaLimit").value, "不限");

const baseProvider = {
  schemaVersion: 1,
  id: "test",
  label: "Test API",
  baseUrl: "https://api.example.com",
  requests: { usagePath: "/usage", statusPath: null },
  auth: {},
  response: { used: "used" },
};
assert.throws(() => validateApiProviderConfig({ ...baseProvider, baseUrl: "https://user:pass@example.com" }), /不能包含凭据/);
assert.throws(() => validateApiProviderConfig({ ...baseProvider, baseUrl: "file:///tmp/data" }), /HTTP/);
assert.throws(() => validateApiProviderConfig({ ...baseProvider, baseUrl: "http://api.example.com" }), /HTTPS/);
assert.throws(() => validateApiProviderConfig({ ...baseProvider, baseUrl: "https://api.example.com?tenant=1" }), /查询参数/);
assert.equal(normalizeCredentialBaseUrl("http://localhost:8080/"), "http://localhost:8080");
assert.equal(normalizeCredentialBaseUrl("http://[::1]:8080/"), "http://[::1]:8080");
assert.throws(() => validateApiProviderConfig({ ...baseProvider, requests: { usagePath: "//evil.example/usage" } }), /站内路径/);
assert.throws(() => validateApiProviderConfig({ ...baseProvider, auth: { header: "X-Key\r\nHost", scheme: "" } }), /请求头/);
assert.throws(() => validateApiProviderConfig({ ...baseProvider, auth: { header: "Cookie", scheme: "" } }), /受保护/);
assert.throws(() => validateApiProviderConfig({ ...baseProvider, credentials: { apiKey: "not-allowed" } }), /不支持的字段/);
assert.throws(() => validateApiProviderConfig({ ...baseProvider, response: { used: "used", secret: "value" } }), /不支持的字段/);
assert.equal(loadApiProviderConfig().id, "cctq");
assert.throws(() => new ApiUsageClient({ provider: baseProvider, apiKey: "line\nbreak" }), /单行 ASCII/);
assert.throws(() => new ApiAccountUsageClient({ token: "line\nbreak", userId: "10530" }), /单行 ASCII/);
assert.throws(() => new ApiAccountUsageClient({ token: "token", userId: "0" }), /用户 ID/);

const directRequestRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-direct-request-test-"));
const originalFetch = globalThis.fetch;
try {
  let apiFetchOptions;
  globalThis.fetch = async (_url, options) => {
    apiFetchOptions = options;
    return new Response('{"used":1}', { status: 200, headers: { "content-type": "application/json" } });
  };
  const directApiClient = new ApiUsageClient({ provider: baseProvider, apiKey: "test-key" });
  assert.deepEqual(await directApiClient.requestJson("https://api.example.com/usage"), { used: 1 });
  assert.equal(apiFetchOptions.redirect, "error");
  assert.equal(apiFetchOptions.headers.Authorization, "Bearer test-key");

  let accountFetchOptions;
  globalThis.fetch = async (_url, options) => {
    accountFetchOptions = options;
    return new Response('{"data":{}}', { status: 200, headers: { "content-type": "application/json" } });
  };
  const directAccountClient = new ApiAccountUsageClient({ baseUrl: "http://127.0.0.1:8080", token: "account-token", userId: "10530", counterPath: path.join(directRequestRoot, "counter.json") });
  assert.deepEqual(await directAccountClient.requestJson("/api/user/self"), { data: {} });
  assert.equal(accountFetchOptions.redirect, "error");
  assert.equal(accountFetchOptions.headers.Authorization, "Bearer account-token");
  assert.throws(() => new ApiAccountUsageClient({ baseUrl: "http://api.example.com", token: "x", userId: "1", counterPath: null }), /HTTPS/);

  globalThis.fetch = async () => new Response(new Uint8Array((2 * 1024 * 1024) + 1), { status: 200 });
  await assert.rejects(() => directApiClient.requestJson("https://api.example.com/usage"), /响应过大/);
} finally {
  globalThis.fetch = originalFetch;
  rmSync(directRequestRoot, { recursive: true, force: true });
}

const resilientProvider = validateApiProviderConfig({
  ...baseProvider,
  requests: { usagePath: "/usage", statusPath: "/status" },
  response: {
    used: "used",
    quotaPerUnit: "quotaPerUnit",
    currency: "currency",
    defaultQuotaPerUnit: 1,
    defaultCurrency: "USD",
  },
});
const apiUpdates = [];
const apiClient = new ApiUsageClient({ provider: resilientProvider, apiKey: "test-key", onUpdate: (value) => apiUpdates.push(value) });
let statusAvailable = true;
let usedAmount = 100;
apiClient.requestJson = async (url) => {
  if (url.endsWith("/status")) {
    if (!statusAvailable) throw new Error("status unavailable");
    return { quotaPerUnit: 100, currency: "CNY" };
  }
  return { used: usedAmount };
};
await apiClient.refresh();
assert.equal(apiUpdates.at(-1).metrics.find((item) => item.id === "usedAmount").value, "¥1.0");
statusAvailable = false;
usedAmount = 250;
await apiClient.refresh();
assert.equal(apiUpdates.at(-1).status, "ready");
assert.equal(apiUpdates.at(-1).metrics.find((item) => item.id === "usedAmount").value, "¥2.5");

let rateLimitNow = 1784700000000;
let rateLimitRequests = 0;
let rateLimited = false;
const rateLimitUpdates = [];
const rateLimitClient = new ApiUsageClient({
  provider: validateApiProviderConfig({ ...baseProvider, response: { used: "used" } }),
  apiKey: "test-key",
  now: () => rateLimitNow,
  onUpdate: (value) => rateLimitUpdates.push(value),
});
rateLimitClient.requestJson = async () => {
  rateLimitRequests += 1;
  if (rateLimited) {
    const error = new Error("rate limited");
    error.status = 429;
    throw error;
  }
  return { used: 12 };
};
await rateLimitClient.refresh();
assert.equal(rateLimitUpdates.at(-1).status, "ready");
const successfulMetrics = rateLimitUpdates.at(-1).metrics;
rateLimited = true;
await rateLimitClient.refresh();
assert.equal(rateLimitUpdates.at(-1).status, "rate-limited");
assert.match(rateLimitUpdates.at(-1).error, /HTTP 429/);
assert.deepEqual(rateLimitUpdates.at(-1).metrics, successfulMetrics);
assert.equal(rateLimitUpdates.at(-1).nextRefreshAt, rateLimitNow + 60000);
rateLimitNow += 30000;
await rateLimitClient.refresh();
assert.equal(rateLimitRequests, 2);
assert.equal(rateLimitUpdates.at(-1).status, "rate-limited");
rateLimitNow += 30000;
rateLimited = false;
await rateLimitClient.refresh();
assert.equal(rateLimitRequests, 3);
assert.equal(rateLimitUpdates.at(-1).status, "ready");

const accountNow = new Date(2026, 6, 22, 12, 0, 0).getTime();
const account = normalizeApiAccountView({ data: { quota: 5000000, used_quota: 1250000 } }, [
  { created_at: Math.floor((accountNow - 10 * 60000) / 1000), prompt_tokens: 1200, completion_tokens: 300, quota: 250000, model_name: "gpt-5.6-sol", use_time: 842 },
  { created_at: Math.floor((accountNow - 3 * 3600000) / 1000), prompt_tokens: 5000, completion_tokens: 700, quota: 400000, model_name: "gpt-5.5", use_time: 1200 },
  { created_at: Math.floor((accountNow - 13 * 3600000) / 1000), prompt_tokens: 100, completion_tokens: 0, quota: 10000, model_name: "gpt-5.5", use_time: 300 },
  { created_at: Math.floor((accountNow - 2 * 86400000) / 1000), prompt_tokens: 10000, completion_tokens: 2000, quota: 800000, model_name: "gpt-5.4", use_time: 1600 },
], { now: accountNow, refreshMs: 90000 });
assert.equal(account.accountType, "api-account");
assert.equal(account.metrics.length, 8);
assert.equal(account.metrics.find((item) => item.id === "balance").value, "¥10.0");
assert.equal(account.metrics.find((item) => item.id === "usedQuota").value, "¥2.5");
assert.equal(account.metrics.find((item) => item.id === "totalTokens").value, "2万");
assert.equal(account.metrics.find((item) => item.id === "todayTokens").value, "7,200");
assert.equal(account.metrics.find((item) => item.id === "todayTokens").label, "今日 Token");
assert.equal(account.metrics.find((item) => item.id === "totalTokens").label, "累计 Token");
assert.equal(account.metrics.find((item) => item.id === "lastQuota").value, "¥0.500");
assert.equal(account.metrics.find((item) => item.id === "lastModel").value, "gpt-5.6-sol");
assert.equal(account.metrics.find((item) => item.id === "lastModel").label, "上次响应模型");
assert.match(account.metrics.find((item) => item.id === "lastRequestAt").value, /^2026-07-22 11:50$/);
assert.equal(account.metrics.find((item) => item.id === "lastLatency").value, "842ms");

const persistedToday = normalizeApiAccountView({ data: { quota: 5000000, used_quota: 1250000 } }, [], {
  now: accountNow,
  persistentTodayTokens: 123456,
});
assert.equal(persistedToday.metrics.find((item) => item.id === "todayTokens").value, "12万");
const partialAccount = normalizeApiAccountView({ data: { quota: 5000000 } }, [
  { created_at: accountNow / 1000, prompt_tokens: 100 },
], { now: accountNow, truncated: true });
for (const id of ["todayTokens", "totalTokens"]) {
  assert.equal(partialAccount.metrics.find(item => item.id === id).value, "--",
    "an incomplete first fetch cannot provide a reliable token baseline");
}

const automaticCounterRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-auto-counter-test-"));
try {
  const automaticCounterPath = path.join(automaticCounterRoot, "counter.json");
  const missingCredentials = new ApiAccountUsageClient({ token: null, userId: null, counterPath: automaticCounterPath });
  await missingCredentials.refresh();
  assert.equal(missingCredentials.refreshing, null, "missing credentials must not leave a completed request latched");
  const accountUpdates = [];
  const accountClient = new ApiAccountUsageClient({ token: "account-token", userId: "10530", counterPath: automaticCounterPath, now: () => accountNow, onUpdate: (value) => accountUpdates.push(value) });
  const requestedLogPages = [];
  accountClient.requestJson = async (pathname, query) => {
    if (pathname === "/api/user/self") return { data: { quota: 1000000, used_quota: 500000 } };
    requestedLogPages.push(query.p);
    if (query.p === 1) return { data: { total: 201, page_size: 100, items: [{ id: 1, created_at: Math.floor(accountNow / 1000), prompt_tokens: 2, completion_tokens: 3 }] } };
    if (query.p === 2) return { data: { page: 2, total: 201, page_size: 100, items: [{ id: 2, created_at: Math.floor(accountNow / 1000) - 1, prompt_tokens: 5, completion_tokens: 7 }] } };
    return { data: { page: 3, total: 201, page_size: 100, items: [{ id: 3, created_at: Math.floor(accountNow / 1000) - 2, prompt_tokens: 11, completion_tokens: 8 }] } };
  };
  await accountClient.refresh();
  assert.equal(accountUpdates.at(-1).status, "ready");
  assert.equal(accountUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "36");
  assert.equal(accountUpdates.at(-1).metrics.find((item) => item.id === "todayTokens").value, "36");
  assert.equal(accountUpdates.at(-1).error, null);
  assert.equal(accountUpdates.at(-1).nextRefreshAt - accountUpdates.at(-1).fetchedAt, 60000);
  assert.deepEqual(requestedLogPages, [1, 2, 3]);
  await accountClient.refresh();
  assert.deepEqual(requestedLogPages, [1, 2, 3, 1, 2]);
  assert.equal(accountUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "36");
  assert.equal(accountUpdates.at(-1).metrics.find((item) => item.id === "todayTokens").value, "36");
  assert.equal(accountUpdates.at(-1).error, null);
  await accountClient.refresh();
  assert.deepEqual(requestedLogPages, [1, 2, 3, 1, 2, 1, 2]);
  assert.equal(accountUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "36");

  const restartedUpdates = [];
  const restartedClient = new ApiAccountUsageClient({ token: "account-token", userId: "10530", counterPath: automaticCounterPath, now: () => accountNow, onUpdate: (value) => restartedUpdates.push(value) });
  restartedClient.requestJson = accountClient.requestJson;
  await restartedClient.refresh();
  assert.equal(restartedUpdates.at(-1).metrics.find((item) => item.id === "todayTokens").value, "36");
  assert.equal(restartedUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "36");

  const incompleteUpdates = [];
  const incompleteClient = new ApiAccountUsageClient({ token: "account-token", userId: "10530", counterPath: automaticCounterPath, now: () => accountNow + 1000, onUpdate: (value) => incompleteUpdates.push(value) });
  incompleteClient.requestJson = async (pathname, query) => {
    if (pathname === "/api/user/self") return { data: { quota: 1000000, used_quota: 500000 } };
    if (query.p === 1) return { data: { total: 201, page_size: 100, items: [{ id: 1, created_at: Math.floor((accountNow + 1000) / 1000), prompt_tokens: 100, completion_tokens: 50 }] } };
    if (query.p === 2) throw new Error("temporary history failure");
    return { data: { page: 3, total: 201, page_size: 100, items: [] } };
  };
  await incompleteClient.refresh();
  assert.equal(incompleteUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "36");
  assert.equal(incompleteUpdates.at(-1).metrics.find((item) => item.id === "todayTokens").value, "36");
  assert.match(incompleteUpdates.at(-1).error, /账本保留原值/);
  for (const badPage of [{ success: false }, { data: {} }, { data: { items: [] } }]) {
    const requested = [];
    incompleteClient.requestJson = async (pathname, query) => {
      if (pathname === "/api/user/self") return { data: { quota: 1000000, used_quota: 500000 } };
      requested.push(query.p);
      if (query.p === 1) return { data: { total: 3, page_size: 1, items: [
        { id: 1001, created_at: Math.floor(accountNow / 1000) + 1, prompt_tokens: 71, completion_tokens: 19 },
      ] } };
      return badPage;
    };
    await incompleteClient.refresh();
    assert.deepEqual(requested, [1, 2], "stop at the first gap instead of fetching every remaining page");
    assert.equal(incompleteClient.view.metrics.find(m => m.id === "totalTokens").value, "36");
    assert.match(incompleteClient.view.error, /账本保留原值/);
    assert.equal(JSON.parse(readFileSync(automaticCounterPath, "utf8")).totalTokens, 36);
  }

  const boundaryClient = new ApiAccountUsageClient({ token: "fixture", userId: "1", counterPath: automaticCounterPath, now: () => accountNow });
  const checkpointSecond = Math.floor(accountNow / 1000);
  const pages = [];
  boundaryClient.requestJson = async (_pathname, { p }) => {
    pages.push(p);
    return { data: { total: 3, page_size: 1, items: [{ id: p, created_at: p < 3 ? checkpointSecond : checkpointSecond - 1 }] } };
  };
  const sameSecond = await boundaryClient.readLogs();
  assert.deepEqual(pages, [1, 2, 3], "same-second records across a page boundary are all fetched");
  assert.deepEqual(sameSecond.items.map((item) => item.id), [1, 2, 3]);
  assert.equal(sameSecond.complete, true);
  boundaryClient.requestJson = async (_pathname, { p }) => ({
    data: { total: 2, page_size: 1, items: [{ id: p, created_at: checkpointSecond + 1 }] },
  });
  assert.equal((await boundaryClient.readLogs()).complete, true,
    "exhausting all available pages is complete even when the provider removed older logs");
  boundaryClient.requestJson = async () => ({
    data: { total: 200000, page_size: 1000, items: [{ created_at: checkpointSecond - 1 }] },
  });
  assert.equal((await boundaryClient.readLogs()).truncated, false,
    "an old history larger than the cap is harmless once the checkpoint has been covered");
} finally {
  rmSync(automaticCounterRoot, { recursive: true, force: true });
}

const counterRoot = mkdtempSync(path.join(os.tmpdir(), "codex-usage-counter-test-"));
try {
  const counterPath = path.join(counterRoot, "counter.json");
  writeFileSync(counterPath, JSON.stringify({
    schemaVersion: 1,
    initialTokens: 500,
    totalTokens: 500,
    checkpointAt: accountNow - 1000,
    recentLogIds: [],
    configuredAt: new Date(accountNow - 1000).toISOString(),
    updatedAt: new Date(accountNow - 1000).toISOString(),
  }));
  const counterUpdates = [];
  let counterNow = accountNow;
  let counterLog = { id: 99, created_at: Math.floor(accountNow / 1000), prompt_tokens: 2, completion_tokens: 3 };
  const counterClient = new ApiAccountUsageClient({ token: "account-token", userId: "10530", counterPath, now: () => counterNow, onUpdate: (value) => counterUpdates.push(value) });
  counterClient.requestJson = async (pathname) => pathname === "/api/user/self"
    ? { data: { quota: 1000000, used_quota: 500000 } }
    : { data: { page: 1, page_size: 100, total: 1, items: [counterLog] } };
  await counterClient.refresh();
  assert.equal(counterUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "505");
  assert.equal(counterUpdates.at(-1).metrics.find((item) => item.id === "todayTokens").value, "5");
  const migratedCounter = JSON.parse(readFileSync(counterPath, "utf8"));
  assert.equal(migratedCounter.schemaVersion, 5);
  assert.equal(migratedCounter.dailyTokens, 5);
  await counterClient.refresh();
  assert.equal(counterUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "505");
  assert.equal(counterUpdates.at(-1).metrics.find((item) => item.id === "todayTokens").value, "5");

  counterNow += 86400000;
  counterLog = { id: 100, created_at: Math.floor(counterNow / 1000), prompt_tokens: 7, completion_tokens: 11 };
  await counterClient.refresh();
  assert.equal(counterUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "523");
  assert.equal(counterUpdates.at(-1).metrics.find((item) => item.id === "todayTokens").value, "18");
  const nextDayCounter = JSON.parse(readFileSync(counterPath, "utf8"));
  assert.equal(nextDayCounter.dailyTokens, 18);
  assert.equal(nextDayCounter.dailyLogIds.length, 1);

  writeFileSync(counterPath, JSON.stringify({
    schemaVersion: 3,
    baselineConfigured: true,
    baselineSnapshotComplete: true,
    initialTokens: 500,
    totalTokens: 500,
    checkpointAt: accountNow + 60000,
    recentLogIds: [],
    dailyDate: "2026-07-22",
    dailyTokens: 0,
    dailyLogIds: [],
  }));
  const delayedUpdates = [];
  const delayedClient = new ApiAccountUsageClient({ token: "account-token", userId: "10530", counterPath, now: () => accountNow, onUpdate: (value) => delayedUpdates.push(value) });
  delayedClient.requestJson = async (pathname) => pathname === "/api/user/self"
    ? { data: { quota: 1000000, used_quota: 500000 } }
    : { data: { page: 1, page_size: 100, total: 1, items: [{ id: 101, created_at: Math.floor(accountNow / 1000), prompt_tokens: 2, completion_tokens: 3 }] } };
  await delayedClient.refresh();
  assert.equal(delayedUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "500");

  writeFileSync(counterPath, JSON.stringify({
    schemaVersion: 4,
    baselineConfigured: true,
    initialTokens: 500,
    totalTokens: 450,
    checkpointAt: accountNow,
    recentLogIds: ["id:102"],
    dailyDate: "2026-07-22",
    dailyTokens: 5,
    dailyLogIds: ["id:102"],
  }));
  const legacyUpdates = [];
  const legacyClient = new ApiAccountUsageClient({ token: "account-token", userId: "10530", counterPath, now: () => accountNow, onUpdate: (value) => legacyUpdates.push(value) });
  legacyClient.requestJson = async (pathname) => pathname === "/api/user/self"
    ? { data: { quota: 1000000, used_quota: 500000 } }
    : { data: { page: 1, page_size: 100, total: 1, items: [{ id: 102, created_at: Math.floor(accountNow / 1000), prompt_tokens: 5, completion_tokens: 0 }] } };
  await legacyClient.refresh();
  assert.equal(legacyUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "500");

  const baselineLog = { id: 1, created_at: Math.floor(accountNow / 1000), prompt_tokens: 2, completion_tokens: 3, quota: 10, model_name: "gpt", use_time: 50 };
  writeFileSync(counterPath, JSON.stringify({
    schemaVersion: 5,
    baselineConfigured: true,
    initialTokens: 500,
    totalTokens: 500,
    checkpointAt: accountNow,
    recentLogIds: [accountLogIdentity(baselineLog)],
    dailyDate: "2026-07-22",
    dailyTokens: 5,
    dailyCheckpointAt: accountNow,
    dailyLogIds: [accountLogIdentity(baselineLog)],
  }));
  const immutableUpdates = [];
  let immutableLog = baselineLog;
  const immutableClient = new ApiAccountUsageClient({ token: "account-token", userId: "10530", counterPath, now: () => accountNow + 2000, onUpdate: (value) => immutableUpdates.push(value) });
  immutableClient.requestJson = async (pathname) => pathname === "/api/user/self"
    ? { data: { quota: 1000000, used_quota: 500000 } }
    : { data: { page: 1, page_size: 100, total: 1, items: [immutableLog] } };
  await immutableClient.refresh();
  assert.equal(immutableUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "500");
  immutableLog = { id: 1, created_at: Math.floor((accountNow + 1000) / 1000), prompt_tokens: 10, completion_tokens: 5, quota: 20, model_name: "gpt", use_time: 60 };
  await immutableClient.refresh();
  assert.equal(immutableUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "515");
  assert.equal(immutableUpdates.at(-1).metrics.find((item) => item.id === "todayTokens").value, "20");
  immutableLog = { ...immutableLog, id: 999 };
  await immutableClient.refresh();
  assert.equal(immutableUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "515");
  immutableLog = { id: 1, created_at: Math.floor((accountNow + 1000) / 1000), prompt_tokens: 7, completion_tokens: 3, quota: 21, model_name: "gpt", use_time: 61 };
  await immutableClient.refresh();
  assert.equal(immutableUpdates.at(-1).metrics.find((item) => item.id === "totalTokens").value, "525");
  assert.equal(immutableUpdates.at(-1).metrics.find((item) => item.id === "todayTokens").value, "30");
} finally {
  rmSync(counterRoot, { recursive: true, force: true });
}

const merged = mergeRateLimitSnapshot(rateLimits.rateLimits, { primary: { usedPercent: 40 }, secondary: null, planType: null });
assert.deepEqual(merged.primary, { usedPercent: 40, windowDurationMins: 300, resetsAt: 1784700000 });
assert.deepEqual(merged.secondary, rateLimits.rateLimits.secondary);
assert.equal(normalizeUsageView(null, null, now).status, "unavailable");

const forecastPayload = {
  schemaVersion: "public-v1",
  dataHealth: { overall: "ok", stale: false },
  viewModel: { probability12h: 0.335, probability24h: 0.558, probability48h: 0.72, probability72h: 0.852 },
  latestTiboActivity: {
    text: "Codex usage has been reset for all paid plans.",
    createdAt: "2026-09-01T08:49:05+08:00",
    sourceUrl: "https://x.com/thsottiaux/status/2094588317245509959",
  },
};
const forecastView = normalizeResetForecastView(forecastPayload, { now: 1000 });
const missingForecast = normalizeResetForecastView(null, { now: 500 });
assert.ok(missingForecast.metrics.every(m => m.value === "--"));
assert.equal(normalizeResetForecastView(null, { previous: missingForecast }).status, "unavailable",
  "a failed first request has no valid previous prediction");
for (const missing of [null, false, "", " ", []]) {
  const broken = { ...forecastPayload, viewModel: { ...forecastPayload.viewModel, probability12h: missing } };
  assert.equal(normalizeResetForecastView(broken).status, "unavailable");
  assert.equal(normalizeResetForecastView(broken, { previous: forecastView }).metrics[0].value, "33.5%");
}
assert.equal(normalizeResetForecastView({ ...forecastPayload,
  viewModel: { ...forecastPayload.viewModel, probability12h: 0 } }).metrics[0].value, "0.0%");
assert.equal(forecastView.accountType, "forecast");
assert.equal(forecastView.status, "ready");
assert.equal(forecastView.resetMethod, "unknown");
for (const [activeWindow, expected] of [
  [{ active: true, kind: "official", noticeKind: "banked" }, "banked"],
  [{ active: true, kind: "official", noticeKind: "forced" }, "forced"],
  [{ active: false, kind: "official", noticeKind: "banked" }, "unknown"],
  [{ active: true, kind: "regular", noticeKind: "forced" }, "unknown"],
  [{ active: true, kind: "official", noticeKind: "new-kind" }, "unknown"],
]) {
  const view = normalizeResetForecastView({ ...forecastPayload, viewModel: { ...forecastPayload.viewModel, activeWindow } });
  assert.equal(view.resetMethod, expected);
  assert.equal(normalizeResetForecastView(null, { previous: view }).resetMethod, expected);
}
assert.deepEqual(forecastView.metrics.map((item) => item.value), ["33.5%", "55.8%", "72.0%", "85.2%"]);
assert.equal(forecastView.latestActivity.text, "Codex usage has been reset for all paid plans.");
assert.equal(forecastView.latestActivity.sourceUrl, "https://x.com/thsottiaux/status/2094588317245509959");
assert.equal(forecastView.latestActivity.nextRefreshAt, 1000 + TIBO_ACTIVITY_REFRESH_MS);
const longPost = "First paragraph\n\n" + "Codex update. ".repeat(40) + "\nLast line 🚀";
assert.equal(normalizeResetForecastView({
  ...forecastPayload,
  latestTiboActivity: { ...forecastPayload.latestTiboActivity, text: longPost },
}).latestActivity.text, longPost);
const changedTiboPayload = {
  ...forecastPayload,
  latestTiboActivity: {
    ...forecastPayload.latestTiboActivity,
    text: "A newer Tibo post.",
    createdAt: "2026-09-01T09:49:05+08:00",
    sourceUrl: "https://x.com/thsottiaux/status/2094588317245509960",
  },
};
assert.equal(normalizeResetForecastView(changedTiboPayload, { previous: forecastView, now: 1000 + 2 * 60 * 1000 }).latestActivity.text, forecastView.latestActivity.text);
assert.equal(normalizeResetForecastView(changedTiboPayload, { previous: forecastView, now: 1000 + TIBO_ACTIVITY_REFRESH_MS }).latestActivity.text, "A newer Tibo post.");
assert.equal(normalizeResetForecastView({ ...forecastPayload, latestTiboActivity: { ...forecastPayload.latestTiboActivity, sourceUrl: "https://example.com/post" } }, { now: 1000 }).latestActivity, null);
assert.equal(normalizeResetForecastView({ schemaVersion: "bad" }, { previous: forecastView, now: 2000 }).status, "stale");
// Hot topics are fetched on demand, independently of the daily edition.
{
  const root = mkdtempSync(path.join(os.tmpdir(), "monitor-topics-"));
  try {
    let now = Date.parse("2026-12-27T01:00Z"), ids = ["a","b","c"], status = 200;
    const requests = [];
    const fallback = "https://aihot.news/items/abcdef";
    const options = { now: () => now, topicsPath: path.join(root, "topics.json"),
      fetchImpl: async (url, init) => {
        requests.push([url, init.headers["If-None-Match"]]);
        if (status !== 200) return new Response(null, { status, headers: { "Retry-After": "900" } });
        return Response.json({ schemaVersion: 1, items: ids.map((title,i) => ({
          title, rank: i+1, id: "article"+i, storyPublicId: title,
          links: { original: "https://x.com.evil.test/story", aihot: fallback },
          sourceNames: ["Source"], latestAt: "2026-12-27T00:30Z"
        })).reverse() }, { headers: { etag: '"top"', "cache-control": "s-maxage=85" } });
      } };
    const feed = new DailyNewsClient(options);
    assert.equal(requests.length, 0);
    await Promise.all([feed.refreshTopics(), feed.refreshTopics(true)]);
    assert.deepEqual(requests, [["https://aihot.news/api/v1/hot-topics", undefined]]);
    const rows = feed.topics.items;
    assert.equal(rows[0].url, fallback);
    assert.deepEqual(rows.map(r => r.change), [null,null,null]);
    assert.equal(feed.view.items.length, 0);
    now += 84999;
    await feed.refreshTopics(true);
    now += 215000;
    await feed.refreshTopics();
    assert.equal(requests.length, 1);
    now++;
    ids = ["b","a","d"];
    await feed.refreshTopics();
    assert.equal(requests[1][1], '"top"');
    assert.deepEqual(feed.topics.items.map(r=>r.change), [1,-1,"new"]);
    const restored = new DailyNewsClient(options);
    assert.deepEqual(restored.topics, feed.topics);
    const saved = restored.topics.items;
    for (status of [304,200]) {
      now += 85000;
      await restored.refreshTopics(true);
      assert.equal(restored.topics.items, saved);
    }
    status = 429;
    now += 85000;
    await restored.refreshTopics(true);
    assert.equal(restored.topics.stale, true);
    assert.equal(restored.topics.items, saved);
    now += 300000;
    const blocked = new DailyNewsClient(options);
    await blocked.refreshTopics();
    assert.equal(requests.length, 5);
    now += 86400000;
    await blocked.refreshTopics();
    assert.deepEqual(blocked.topics.items, []);
    status = 200;
    now += 901000;
    const pending = blocked.refreshTopics();
    blocked.stop();
    await pending;
    assert.deepEqual(blocked.topics.items, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
// News is shared, low-frequency and independent of quota and forecast data.
{
  const root = mkdtempSync(path.join(os.tmpdir(), "codex-news-test-"));
  try {
    let now = Date.parse("2026-12-25T16:40:00Z");
    const interval = 8 * 3600000;
    const source = "Example";
    const url = "https://mp.weixin.qq.com/s/ExampleNews";
    const primaryUrl = "https://daily.ai225.com/api/v1/daily/latest.json";
    const backupUrl = "https://60s.viki.moe/v3/ai-news";
    const hotUrl = "https://aihot.news/api/v1/dailies/latest";
    const picks = "https://aihot.news/api/v1/items?mode=selected&window=24h&limit=100";
    {
      let clock = Date.parse("2026-12-26T01:00Z");
      const log = [];
      const post = "https://x.com/example/status/1234567890";
      const entry = { id: "post", title: "Top", links: { original: post }, source: { name: "Example" } };
      const hotOptions = { now: () => clock, cachePath: path.join(root, "hot.json"),
        fetchImpl: async (endpoint, init) => {
          log.push([endpoint, init.headers["If-None-Match"]]);
          if (log.length > 2) return new Response(null, { status: 304 });
          return Response.json({ schemaVersion: 1, ...(endpoint === hotUrl ? { report: {
            date: "2026-12-26", sections: [{ label: "Models", items: [entry, { title: "Daily",
              links: { original: "https://x.com.evil.example/blog", aihot: "https://aihot.news/items/abcdef012" } }] }],
            flashes: [{ title: "Flash" }], highlights: [{ title: "Highlight" }, entry],
          } } : { items: [{ ...entry, category: "tip", score: 82, reason: "Useful" }] }) },
          { headers: { etag: '"fresh"' } });
        } };
      const hot = new DailyNewsClient(hotOptions);
      await hot.refresh();
      assert.equal(hot.view.provider, "AIHOT");
      assert.deepEqual(hot.view.items.map(row => row.title), ["Top", "Daily", "Flash", "Highlight"]);
      assert.equal(hot.view.items[0].reason, "Useful");
      assert.equal(hot.view.items[0].url, post);
      assert.equal(hot.view.items[1].url, "https://aihot.news/items/abcdef012");
      const resumed = new DailyNewsClient(hotOptions);
      await resumed.refresh({ force: true });
      clock += 7200000;
      await resumed.refresh();
      assert.deepEqual(resumed.view, hot.view);
      assert.deepEqual(log, [[hotUrl, undefined], [picks, undefined], [picks, '"fresh"']]);
      clock = Date.parse("2026-12-27T00:01Z");
      resumed.fetchImpl = async endpoint => endpoint === hotUrl ? new Response(null, { status: 429, headers: { "Retry-After": "900" } })
        : Response.json({ api_version: "v1", date: "2026-12-27", items: [{ title: "Backup" }] });
      await resumed.refresh();
      assert.equal(resumed.view.provider, "AI225");
      assert.equal(resumed.hot.blocked, clock + 900000);
    }
    const options = {
      cachePath: path.join(root, "feed.json"), now: () => now,
      fetchImpl: async (endpoint, init) => {
        calls.push(endpoint);
        assert.equal(init.method, "GET");
        assert.equal(init.redirect, "error");
        assert.equal(init.credentials, "omit");
        assert.deepEqual(init.headers, { Accept: "application/json" });
        if (endpoint === primaryUrl) return Response.json({ api_version: "v1", date: "2026-12-26", items: [] });
        return Response.json(endpoint.includes("?date=")
          ? { date: "2026-12-26", news: [] }
          : { date: "2026-12-25", news: [
            { title: "One", url, source }, { title: " One ", url }, { title: "Two", url: "https://evil.example/" },
            { title: "   " }, { title: "Bad date", date: "2024-01-01" },
          ] });
      },
    };
    const calls = [];
    const feed = new DailyNewsClient(options);
    await Promise.all([feed.refresh(), feed.refresh()]);
    assert.deepEqual(calls, [hotUrl, primaryUrl, backupUrl + "?date=2026-12-26", backupUrl]);
    assert.equal(feed.view.date, "2026-12-25");
    assert.deepEqual(feed.view.items, [{ title: "One", url, source }, { title: "Two", url: null, source: "" }]);
    const reloaded = new DailyNewsClient(options);
    now += interval - 1;
    await reloaded.refresh();
    assert.deepEqual(reloaded.view, feed.view);
    assert.equal(calls.length, 4);
    now++;
    reloaded.fetchImpl = async () => Response.json({ date: "2026-12-26", news: [{title: "Today", url, source}] });
    await reloaded.refresh();
    assert.equal(reloaded.view.date, "2026-12-26");
    const articleUrl = "https://www.qbitai.com/2026/12/519455.html";
    const primaryCalls = [];
    const primaryOptions = {
      now: () => now, cachePath: path.join(root, "primary.json"),
      fetchImpl: async endpoint => {
        primaryCalls.push(endpoint);
        return Response.json({ api_version: "v1", date: "2026-12-26", items: [
          { title: "First", source: "Qbit", url: articleUrl, summary: "First   story", category: "研究", importance: 4 },
          { title: " First ", importance: 2 },
          { title: "Second", importance: 4, url: "https://www.qbitai.com.evil.test/story" },
          { title: "Low", importance: 1 }, { title: "Priority", importance: 5 },
          ...Array.from({ length: 22 }, (_, i) => ({ title: "Item " + i, importance: 3 })),
        ] });
      },
    };
    // An existing 12-title cache from a previous build must be immediately refreshed.
    writeFileSync(primaryOptions.cachePath, JSON.stringify({
      checkedAt: now, date: "2026-12-26", provider: "AI225", failures: 3,
      items: Array.from({ length: 12 }, (_, i) => ({ title: "Old " + i })),
    }));
    const primaryFeed = new DailyNewsClient(primaryOptions);
    assert.equal(primaryFeed.view.items.length, 12);
    await primaryFeed.refresh();
    assert.deepEqual(primaryCalls, [hotUrl, primaryUrl], "a current AI225 edition skips 60s");
    assert.equal(primaryFeed.view.provider, "AI225");
    assert.equal(primaryFeed.view.stale, false);
    assert.equal(primaryFeed.view.items.length, 26);
    assert.deepEqual(primaryFeed.view.items.slice(0, 3), [
      { title: "Priority", importance: 5, url: null, source: "" },
      { title: "First", source: "Qbit", url: articleUrl, summary: "First story", category: "研究", importance: 4 },
      { title: "Second", importance: 4, url: null, source: "" },
    ]);
    assert.equal(primaryFeed.view.items.at(-1).title, "Low");
    const savedFeed = new DailyNewsClient(primaryOptions);
    await savedFeed.refresh();
    assert.deepEqual(primaryCalls, [hotUrl, primaryUrl], "a new cache observes its own refresh schedule");
    assert.deepEqual(savedFeed.view, primaryFeed.view);
    savedFeed.fetchImpl = async endpoint => endpoint === primaryUrl
      ? Response.json({ api_version: "v1", date: "2026-12-25", items: [{ title: "Older" }] })
      : Response.json({ date: "2026-12-26", news: [] });
    await savedFeed.refresh({ force: true });
    assert.equal(savedFeed.view.items[0].title, "Priority", "do not replace a newer cache with yesterday's edition");
    for (const replacement of [true, false]) {
      const seen = [];
      const yesterday = new DailyNewsClient({ now: () => now, fetchImpl: async endpoint => {
        seen.push(endpoint);
        if (endpoint === primaryUrl) return Response.json({ api_version: "v1", date: "2026-12-25", items: [{ title: "Older" }] });
        return Response.json({ date: "2026-12-26", news: replacement ? [{ title: "Today", url, source }] : [] });
      } });
      await yesterday.refresh();
      assert.deepEqual(seen, [hotUrl, primaryUrl, backupUrl + "?date=2026-12-26"]);
      assert.equal(yesterday.view.items[0].title, replacement ? "Today" : "Older");
      assert.equal(yesterday.view.date, replacement ? "2026-12-26" : "2026-12-25");
      assert.equal(yesterday.view.provider, replacement ? "60s" : "AI225");
    }
    for (const fail of [
      () => { throw Error("offline"); },
      () => Response.json({ date: "2026-12-01", news: [{ title: "Outdated" }] }),
      () => new Response("x".repeat(132000), { headers: { "content-type": "application/json" } }),
    ]) {
      now += interval;
      reloaded.fetchImpl = fail;
      await reloaded.refresh();
      assert.equal(reloaded.view.stale, true);
      assert.equal(reloaded.view.items[0].title, "Today");
    }
    const offline = new DailyNewsClient({ fetchImpl: async () => new Response("", { status: 500 }) });
    await offline.refresh();
    assert.equal(offline.view.stale, true);
    assert.deepEqual(offline.view.items, []);
    // A timed-out first lookup can still show yesterday. A restart cannot
    // lose the retry deadline, and success restores the regular interval.
    const retryPath = path.join(root, "retry.json");
    const requests = [];
    const retry = new DailyNewsClient({ now: () => now, cachePath: retryPath,
      fetchImpl: async (endpoint, { signal }) => {
        requests.push(signal);
        if (endpoint.includes("?date=")) throw new DOMException("timeout", "TimeoutError");
        return Response.json({ date: "2026-12-26", news: [{ title: "Yesterday" }] });
      },
    });
    await retry.refresh();
    assert.equal(requests.length, 4);
    assert.notEqual(requests[0], requests[1]);
    assert.equal(retry.view.items[0].title, "Yesterday");
    assert.equal(retry.nextCheck, now + 15 * 60000);
    const again = new DailyNewsClient({ now: () => now, cachePath: retryPath, fetchImpl: async () => {
      requests.push(null);
      return Response.json({ date: "2026-12-27", news: [{ title: "Recovered" }] });
    } });
    now += 15 * 60000 - 1;
    await again.refresh();
    assert.equal(requests.length, 4);
    now++;
    await again.refresh();
    assert.equal(again.view.items[0].title, "Recovered");
    assert.equal(again.view.stale, false);
    assert.equal(again.nextCheck, now + interval);
    let limitedCalls = 0;
    const limited = new DailyNewsClient({ now: () => now, fetchImpl: async endpoint => {
      if (endpoint.startsWith(backupUrl)) limitedCalls++;
      return new Response(null, { status: 429 });
    } });
    for (const minutes of [15, 60, 240, 480, 480]) {
      await limited.refresh();
      now += minutes * 60000;
      assert.equal(limited.nextCheck, now);
    }
    assert.equal(limitedCalls, 5, "do not send a second request when rate limited");
    const stopped = new DailyNewsClient({ now: () => now, fetchImpl: async () => Response.json({ date: "2026-12-27", news: [{title:"Late"}] }) });
    const pending = stopped.refresh();
    stopped.stop();
    await pending;
    assert.deepEqual(stopped.view.items, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// Two sites can refer to the same Tibo reply. A time inferred by the
// publisher is distinct from the day Tibo mentioned and from quota data.
{
  let now = Date.parse("2026-12-29T09:00:00Z"), revision = "first", offline = false;
  const url = "https://x.com/thsottiaux/status/123456789";
  const post = { id: "123456789", author: "thsottiaux", url, publishedAt: "2026-12-29T00:58:05Z",
    text: "明天再重置", originalText: "Another reset tomorrow" };
  const from = "2026-12-29T08:00:00Z", through = "2026-12-30T08:00:00Z";
  const event = { type: "direct_reset", status: "announced", posts: [post],
    schedule: { precision: "date", from, through },
    estimate: { basis: "model", from: "2026-12-30T00:00:00Z", through: "2026-12-30T05:30:00Z" } };
  const other = { kind: "reset_scheduled", scheduleState: "pending", id: post.id, resetType: "global",
    source: { origin: "x", postId: post.id, url, handle: post.author }, announcedAt: post.publishedAt,
    text: post.originalText, schedulePrecision: "date", scheduleWindow: { startAt: from, endAt: through } };
  const did = { ok: true, data: { nextScheduled: other } };
  const hot = { schemaVersion: 1, events: [event], activities: [
    { ...post, url: "https://example.com", publishedAt: from }, { ...post, author: "other", publishedAt: from }, post,
  ] };
  const calls = [];
  const client = new ResetNotices({ now: () => now, onUpdate: () => assert.equal(client.controller, null),
    request: async (endpoint, signal) => {
      calls.push(endpoint);
      if (offline) throw Error("offline");
      if (endpoint.startsWith("https://didcodexreset.com/")) return did;
      if (endpoint.endsWith("/status")) return { schemaVersion: 1, product: "codex", revision };
      return { ...hot, revision };
    },
  });
  const base = { latestActivity: { text: "Older", createdAt: now - 36000000 }, metrics: forecastView.metrics };
  const refresh = async () => {
    now += 600000;
    await client.refresh();
    return client.summary(base);
  };
  await Promise.all([client.refresh(), client.refresh()]);
  const first = client.summary(base);
  assert.equal(first.latestActivity.text, post.text);
  assert.equal(first.resetNotice.corroborated, true);
  assert.equal(first.resetNotice.through, Date.parse(through));
  assert.equal(first.resetNotice.estimateFrom, Date.parse(event.estimate.from));
  assert.deepEqual(Object.keys(first).sort(), ["latestActivity", "resetNotice"]);
  assert.equal(client.summary({ latestActivity: { text: "new", createdAt: now } }).latestActivity.text, "new");
  await client.refresh();
  assert.equal(calls.length, 2);
  assert.equal((await refresh()).resetNotice.corroborated, true);
  assert.equal(calls.filter(url => url.endsWith("/recent")).length, 1);
  assert.equal(calls.filter(url => url.endsWith("codex-resets/status")).length, 1);
  did.data.nextScheduled = null;
  assert.equal((await refresh()).resetNotice.corroborated, false);
  revision = "confirmed";
  event.status = "confirmed";
  did.data.nextScheduled = other;
  assert.equal((await refresh()).resetNotice, null, "a lagging schedule cannot revive a confirmed reset");
  revision = "banked";
  Object.assign(event, { status: "announced", type: "reset_credit" });
  event.estimate.through = "2027-01-01T00:00:00Z";
  const banked = (await refresh()).resetNotice;
  assert.equal(banked.kind, "banked");
  assert.equal(banked.corroborated, false);
  assert.equal(banked.estimateThrough, null);
  offline = true;
  assert.equal((await refresh()).resetNotice.stale, true);
  now = Date.parse(through);
  assert.equal(client.summary(base).resetNotice, null);
  now += 86400000;
  assert.equal(client.summary(base).latestActivity, base.latestActivity);

  now = Date.parse(from);
  const fallback = new ResetNotices({ now: () => now, onUpdate() {}, request: async endpoint => {
    if (endpoint.includes("aihot.news")) throw Error("unavailable");
    return did;
  } });
  await fallback.refresh();
  assert.equal(fallback.summary().resetNotice.provider, "Did Codex Reset");
  assert.equal(fallback.summary().latestActivity.sourceUrl, url);
  assert.equal(fallback.summary().resetNotice.estimateFrom, null);
  did.data.latestGlobal = { kind: "reset_completed", id: "manual:" + post.id };
  now += 600000;
  await fallback.refresh();
  assert.equal(fallback.summary().resetNotice, null);
}
let forecastRequests = 0;
const forecastUpdates = [];
const forecastClient = new ResetForecastClient({
  managed: true,
  onUpdate: (value) => forecastUpdates.push(value),
  fetchImpl: async (_url, options) => {
    forecastRequests += 1;
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    return new Response(JSON.stringify(forecastPayload), { status: 200, headers: { "content-type": "application/json" } });
  },
});
await forecastClient.start();
assert.equal(forecastRequests, 1);
assert.equal(forecastUpdates.at(-1).status, "ready");
await forecastClient.refresh();
assert.equal(forecastRequests, 1);
await forecastClient.stop();
const offlineForecast = new ResetForecastClient({
  managed: true, fetchImpl: async () => { throw new Error("fixture offline"); },
});
await offlineForecast.start();
assert.equal(offlineForecast.view.status, "unavailable");
assert.ok(offlineForecast.view.metrics.every(metric => metric.value === "--"));
await offlineForecast.stop();

{
  const dir = mkdtempSync(path.join(os.tmpdir(), "codex-forecast-"));
  try {
    let now = Date.parse("2026-12-26T09:00:00Z");
    const cachePath = path.join(dir, "forecast.json");
    const options = { managed: true, cachePath, now: () => now,
      fetchImpl: async () => Response.json({ ...forecastPayload, ignored: "do not persist",
        viewModel: { ...forecastPayload.viewModel, activeWindow: { active: true, kind: "official", noticeKind: "forced" } },
      }) };
    const fresh = new ResetForecastClient(options);
    assert.equal(fresh.view.status, "loading");
    await fresh.start();
    const stored = readFileSync(cachePath, "utf8");
    assert.doesNotMatch(stored, /do not persist/);
    const restored = new ResetForecastClient({ ...options, fetchImpl: () => { throw Error("offline"); } });
    assert.equal(restored.view.status, "stale");
    assert.equal(restored.view.resetMethod, "forced");
    assert.equal(restored.view.latestActivity.text, forecastView.latestActivity.text);
    await restored.start();
    assert.deepEqual(restored.view.metrics, fresh.view.metrics);
    assert.equal(readFileSync(cachePath, "utf8"), stored);
    restored.fetchImpl = async () => Response.json(changedTiboPayload);
    await restored.refresh({ force: true });
    assert.equal(restored.view.latestActivity.text, "A newer Tibo post.");
    restored.fetchImpl = async () => Response.json({ ...forecastPayload, latestTiboActivity: null });
    await restored.refresh({ force: true });
    assert.equal(restored.view.latestActivity.stale, true);
    now += 86400000;
    assert.equal(new ResetForecastClient(options).view.status, "loading");
    now -= 86400000;
    writeFileSync(cachePath, stored.replace("0.335", "1000"));
    assert.equal(new ResetForecastClient(options).view.status, "loading");
    await fresh.stop();
    await restored.stop();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
{
  const calls = [];
  const mock = kind => ({ refresh: async ({ force }) => calls.push([kind, force]) });
  const client = Object.assign(Object.create(CombinedUsageClient.prototype), {
    forecast: mock("forecast"), dailyNews: mock("news"), feedRequests: { forecast: 0, news: 0 }, emit() {},
  });
  for (const key of ["news", "news", "bad", "forecast", "forecast"]) client.refreshFeed(key);
  assert.deepEqual(calls, [["news", true], ["forecast", true]]);
}

console.log("PASS: official usage, reset forecast, API account aggregation, generic API mapping, provider validation, CCTQ compatibility, and sparse updates.");

{
  const root = mkdtempSync(path.join(os.tmpdir(),"monitor-account-baseline-"));
  try {
    const options = { sessionRoot:null,counterPath:path.join(root,"counter.json") };
    const tracker = new LocalCodexTokenTracker(options);
    tracker.bindTokenAccount("fixture-old");
    tracker.setOfficialLifetimeTokens(12345);
    tracker.setOfficialLast7DaysTokens(123);
    const viewFor = (key) => mergeOfficialLocalUsage({resumeAccountKey:key},tracker.view);
    assert.equal(viewFor("fixture-old").lifetimeTokens,12345);
    assert.equal(viewFor(null).lifetimeTokens,null);
    assert.equal(viewFor("fixture-new").last7DaysTokens,null);
    tracker.bindTokenAccount("fixture-new");
    tracker.setOfficialLast7DaysTokens(123);
    assert.equal(viewFor("fixture-new").last7DaysTokens,123);
    assert.equal(viewFor("fixture-new").lifetimeTokens,null);
    const restarted = new LocalCodexTokenTracker(options);
    restarted.bindTokenAccount("fixture-old");
    assert.equal(restarted.currentLast7DaysTokens(),null, "restarts cannot pick up a different account's pending token increments");
  } finally {rmSync(root,{recursive:true,force:true});}
}

// Changing the interval replaces the timer, keeping all managed sources synchronized.
{
  const client = Object.create(CombinedUsageClient.prototype);
  Object.assign(client, { refreshMs: 60000, timer: null, emit() {}, official: {}, account: {}, api: {}, forecast: { refreshMs: 300000 } });
  try {
    client.scheduleRefresh();
    const previous = client.timer;
    client.setRefreshInterval(30000);
    assert.notEqual(client.timer, previous);
    assert.equal(previous._destroyed, true);
    assert.equal(client.timer._idleTimeout, 30000);
    assert.ok(client.nextRefreshAt - Date.now() <= 30000);
    for (const source of [client.official, client.account, client.api]) assert.equal(source.refreshMs, 30000);
    assert.equal(client.forecast.refreshMs, 300000);
    const timer = client.timer;
    client.setRefreshInterval(30000);
    assert.equal(client.timer, timer);
    client.setRefreshInterval(60000);
    assert.equal(timer._destroyed, true);
    assert.equal(client.timer._idleTimeout, 60000);
    client.setRefreshInterval(0);
    assert.equal(client.refreshMs, 60000);
  } finally { clearInterval(client.timer); }
}
