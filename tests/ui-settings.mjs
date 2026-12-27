import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createUiSettingsStore,
  MAX_UI_SETTINGS_BYTES,
  mergeUiSettingsEdit,
  normalizeUiSettings,
  readUiSettingsFile,
  resolveUiSettingsPath,
  writeUiSettingsFile,
} from "../scripts/ui-settings.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-usage-ui-settings-"));
const settingsPath = path.join(root, "state", "ui-settings.json");
const threadId = "019fb3b1-2638-7bb0-9a90-ec83b5bca0f2";
try {
  assert.equal(resolveUiSettingsPath({ CODEX_USAGE_UI_SETTINGS_PATH: settingsPath }), settingsPath);
  assert.equal(resolveUiSettingsPath({ LOCALAPPDATA: root }), path.join(root, "CodexUsageMonitor", "ui-settings.json"));
  assert.equal(normalizeUiSettings(null), null);
  const migratedDuration = normalizeUiSettings({
    metrics: { session: ["currentStatus", "autoResume", "executionTime"], official: ["currentStatus"] },
    metricOrder: ["session:currentStatus", "session:autoResume", "session:executionTime", "official:currentStatus"],
  });
  assert.deepEqual(migratedDuration.metrics.session, ["executionTime", "autoResume"]);
  assert.deepEqual(migratedDuration.metrics.official, ["executionTime"]);
  assert.deepEqual(migratedDuration.metricOrder, ["session:executionTime", "session:autoResume", "official:executionTime"]);
  assert.deepEqual(normalizeUiSettings(migratedDuration), migratedDuration, "duration selection migration is idempotent");
  const previousTaskTotal = normalizeUiSettings({
    metrics: { session: ["lastTurnTokens", "taskTotalTokens", "currentTaskTokens"], official: ["primaryRemaining"] },
    metricOrder: ["session:lastTurnTokens", "official:primaryRemaining", "session:taskTotalTokens", "session:currentTaskTokens"],
  });
  assert.deepEqual(previousTaskTotal.metrics.session, ["lastTurnTokens", "currentTaskTokens"]);
  assert.deepEqual(previousTaskTotal.metricOrder, ["session:lastTurnTokens", "official:primaryRemaining", "session:currentTaskTokens"]);
  assert.deepEqual(normalizeUiSettings(previousTaskTotal), previousTaskTotal);
  const removedTaskTotal = mergeUiSettingsEdit(previousTaskTotal, { metrics: { session: ["lastTurnTokens"] } },
    { key: "metric", source: "session", metric: "taskTotalTokens", checked: false });
  assert.deepEqual(removedTaskTotal.metrics.session, ["lastTurnTokens"]);
  assert.deepEqual(removedTaskTotal.metricOrder, ["session:lastTurnTokens", "official:primaryRemaining"]);
  assert.deepEqual(normalizeUiSettings({
    metrics: {
      official: ["secondaryRemaining", "currentTaskTokens", "secondaryRemaining", "bad metric"],
      "../unsafe": ["todayTokens"],
    },
    apiKeyMetricsVersion: -1,
    officialMetricsVersion: 2,
    unifiedMetricsVersion: 1,
    minimalMode: true,
    countdownVisualization: false,
    refreshEvery30Seconds: false,
    englishUi: true,
    updateNotifications: false,
    metricOrder: ["official:secondaryRemaining", "bad", "official:secondaryRemaining", "api-account:balance"],
    secret: "must-not-persist",
  }), {
    schemaVersion: 2,
    metrics: { official: ["secondaryRemaining", "currentTaskTokens"] },
    metricOrder: ["official:secondaryRemaining", "api-account:balance"],
    apiKeyMetricsVersion: 0,
    officialMetricsVersion: 2,
    unifiedMetricsVersion: 1,
    minimalMode: true,
    countdownVisualization: false,
    refreshEvery30Seconds: false,
    englishUi: true,
    updateNotifications: false,
    autoResume: false,
    autoResumeSharedMessage: false,
    showApiColumns: true,
    showHourlyActivity: true,
    showUsageDashboard: true,
    autoResumeMessage: "继续",
    autoResumeThreads: {},
  });

  const first = await createUiSettingsStore(settingsPath);
  const base = normalizeUiSettings({ metrics: { official: [] }, autoResumeThreads: { [threadId]: { enabled: false, message: "old" } } });
  const globalEdit = mergeUiSettingsEdit(base, { ...base, englishUi: true }, { key: "englishUi" });
  const hiddenDashboard = mergeUiSettingsEdit(globalEdit, { ...base, showUsageDashboard: false }, { key: "showUsageDashboard" });
  assert.deepEqual(hiddenDashboard, { ...globalEdit, showUsageDashboard: false });
  const hiddenCharts = mergeUiSettingsEdit(hiddenDashboard, { ...base, showHourlyActivity: false }, { key: "showHourlyActivity" });
  assert.deepEqual(hiddenCharts, { ...hiddenDashboard, showHourlyActivity: false }, "a stale window cannot undo a dashboard edit");
  assert.equal(mergeUiSettingsEdit(hiddenCharts, base, { key: "showUsageDashboard" }).showUsageDashboard, true);
  const messageEdit = mergeUiSettingsEdit(globalEdit, { ...base, autoResumeThreads: { [threadId]: { enabled: false, message: "new" } } }, { key: "threadMessage", threadId });
  const toggleEdit = mergeUiSettingsEdit(messageEdit, { ...base, autoResumeThreads: { [threadId]: { enabled: true, message: "old" } } }, { key: "threadEnabled", threadId });
  assert.equal(toggleEdit.englishUi, true);
  assert.deepEqual(toggleEdit.autoResumeThreads[threadId], { enabled: true, message: "new" });
  const addMetric = (previous, metric) => mergeUiSettingsEdit(previous, { ...base, metrics: { official: [metric] } }, { key: "metric", source: "official", metric, checked: true });
  const selections = addMetric(addMetric(toggleEdit, "primaryRemaining"), "secondaryRemaining");
  assert.deepEqual(selections.metrics.official, ["primaryRemaining", "secondaryRemaining"]);
  assert.deepEqual(normalizeUiSettings({ ...selections, monitorPet: "random" }), selections, "retired preferences do not affect existing selections");
  const staleLayout = mergeUiSettingsEdit(selections, base, { key: "layout", base: JSON.stringify([base.metricOrder, base.metrics, base.minimalMode]) });
  assert.deepEqual(staleLayout, selections, "a stale automatic migration cannot reverse newer choices");
  const fullThreads = Object.fromEntries(Array.from({ length: 128 }, (_, index) => [
    "019fb3b1-2638-7bb0-9a90-" + String(index).padStart(12, "0"), { enabled: index !== 0, message: "custom" },
  ]));
  const newTask = { autoResumeThreads: { [threadId]: { enabled: true, message: "继续" } } };
  const enable = { key: "threadEnabled", threadId };
  assert.throws(() => mergeUiSettingsEdit({ ...base, autoResumeThreads: fullThreads }, newTask, enable), /autoResumeCapacity/);
  const disposableId = Object.keys(fullThreads)[0];
  const staleRemoval = { key: "forgetThread", threadId: disposableId, message: "older" };
  assert.ok(mergeUiSettingsEdit({ ...base, autoResumeThreads: fullThreads }, {}, staleRemoval).autoResumeThreads[disposableId]);
  fullThreads[disposableId].message = "继续";
  const replaced = mergeUiSettingsEdit({ ...base, autoResumeThreads: fullThreads }, newTask, enable);
  assert.equal(Object.keys(replaced.autoResumeThreads).length, 128);
  assert.equal(replaced.autoResumeThreads[disposableId], undefined);
  assert.equal(replaced.autoResumeThreads[threadId].enabled, true);
  assert.equal(first.current, null);
  await first.save({
    metrics: { official: ["secondaryRemaining", "currentTaskTokens"], "api-account": [], "quota-token": ["wholeEstimateTokens"] },
    unifiedMetricsVersion: 1,
    minimalMode: false,
    countdownVisualization: true,
    refreshEvery30Seconds: true,
    englishUi: false,
    updateNotifications: true,
    autoResume: true,
    showApiColumns: false,
    showResetForecast: false,
    showHourlyActivity: false,
    showUsageDashboard: false,
    showQuotaToken: false,
    metricOrder: ["official:secondaryRemaining", "quota-token:wholeEstimateTokens", "api-account:balance"],
    autoResumeMessage: "请继续完成当前任务",
    autoResumeThreads: { [threadId]: { enabled: true, message: "请继续完成当前任务" }, invalid: { enabled: true, message: "bad" } },
  });
  await first.flush();

  const restarted = await createUiSettingsStore(settingsPath);
  assert.deepEqual(restarted.current.metrics, {
    official: ["secondaryRemaining", "currentTaskTokens"],
    "api-account": [],
  });
  assert.equal(restarted.current.countdownVisualization, true);
  assert.equal(restarted.current.refreshEvery30Seconds, true);
  assert.equal(restarted.current.updateNotifications, true);
  assert.equal(restarted.current.autoResume, true);
  assert.equal(restarted.current.showApiColumns, false);
  assert.equal(Object.hasOwn(restarted.current, "showResetForecast"), false, "legacy settings cannot hide the forecast and resume column");
  assert.equal(restarted.current.showHourlyActivity, false);
  assert.equal(restarted.current.showUsageDashboard, false);
  assert.equal(normalizeUiSettings({ showHourlyActivity: false }).showUsageDashboard, true);
  assert.equal(normalizeUiSettings({}).showHourlyActivity, true);
  assert.equal(Object.hasOwn(restarted.current, "showQuotaToken"), false, "the retired feature switch is dropped while loading old settings");
  assert.deepEqual(restarted.current.metricOrder, ["official:secondaryRemaining", "api-account:balance"]);
  assert.equal(restarted.current.autoResumeMessage, "请继续完成当前任务");
  await restarted.save({ ...restarted.current, autoResumeSharedMessage: true });
  const reloaded = await createUiSettingsStore(settingsPath);
  assert.equal(reloaded.current.autoResumeSharedMessage, true);
  assert.deepEqual(restarted.current.autoResumeThreads, { [threadId]: { enabled: true, message: "请继续完成当前任务" } });
  assert.equal(normalizeUiSettings({ autoResumeMessage: "\n" }).autoResumeMessage, "继续");
  assert.equal(normalizeUiSettings({ autoResumeMessage: "x".repeat(501) }).autoResumeMessage, "继续");
  assert.equal(JSON.parse(await fs.readFile(settingsPath, "utf8")).secret, undefined);

  await fs.writeFile(settingsPath, "not-json", "utf8");
  assert.equal(await readUiSettingsFile(settingsPath), null);

  const blockedDirectory = path.join(root, "blocked");
  await fs.writeFile(blockedDirectory, "temporarily unavailable directory");
  const retryPath = path.join(blockedDirectory, "ui-settings.json");
  const retryStore = await createUiSettingsStore(retryPath);
  const retryValue = { englishUi: true };
  await assert.rejects(retryStore.save(retryValue));
  await fs.unlink(blockedDirectory);
  await fs.mkdir(blockedDirectory);
  await retryStore.save(retryValue);
  assert.equal((await readUiSettingsFile(retryPath)).englishUi, true,
    "an identical save retries after a transient persistence failure");
  await Promise.all([retryStore.save({ englishUi: false }), retryStore.save({ englishUi: true })]);
  assert.equal((await readUiSettingsFile(retryPath)).englishUi, true,
    "queued saves still persist the newest settings");

  // Exercise both ordinary Chinese and the longest possible JSON encoding of
  // a valid 500-character message, rather than relying on ASCII fixtures.
  for (const message of ["继".repeat(500), "\ud800".repeat(500)]) {
    const autoResumeThreads = Object.fromEntries(Array.from({ length: 128 }, (_, index) => [
      `019fb3b1-2638-7bb0-9a90-${String(index).padStart(12, "0")}`,
      { enabled: true, message },
    ]));
    const largeSettings = normalizeUiSettings({ autoResumeThreads, autoResumeMessage: message });
    assert.ok(Buffer.byteLength(JSON.stringify(largeSettings, null, 2), "utf8") <= MAX_UI_SETTINGS_BYTES);
    await writeUiSettingsFile(settingsPath, largeSettings);
    assert.deepEqual(await readUiSettingsFile(settingsPath), largeSettings,
      "every accepted per-thread message survives a restart at maximum capacity");
  }
  await fs.writeFile(settingsPath, " ".repeat(MAX_UI_SETTINGS_BYTES + 1));
  assert.equal(await readUiSettingsFile(settingsPath), null, "oversized input is still rejected");
  console.log("PASS: monitor-owned UI settings validation, atomic persistence, and restart recovery.");
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
