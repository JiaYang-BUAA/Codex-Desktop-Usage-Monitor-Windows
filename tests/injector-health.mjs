import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { createDesktopRecovery, desktopIdle, parseHandoff, recentHandoff } from "../scripts/desktop-recovery.mjs";
import vm from "node:vm";
import { backendHeartbeatExpression, backendVerificationExpression, CdpSession, nextEndpointLoss, pollMonitorWindows, pollWindowHealth, refreshAnalytics, runOnce, sendUsage } from "../scripts/injector.mjs";
import { syncWindowThread } from "../scripts/current-thread.mjs";

const now = Date.now();
{
  const local = await fs.mkdtemp(path.join(os.tmpdir(), "monitor-recovery-"));
  try {
    const time = new Date(now).toISOString();
    const family = "OpenAI.Codex_2p2nqsd0c76g0";
    const desktop = { version: "26.1.2.3", processId: 456 };
    const event = time + " info [windows-updater] Windows update attempt family=" + family +
      " from=" + desktop.version + " handoffAtMs=" + now + " outcome=handoff source=store trigger=user";
    for (const invalid of ["quit", event.replace("handoff ", "accepted "), event.replace("trigger=user", "trigger=background"),
        event.replace(time, new Date(now+60000).toISOString()), event.replace(family,"Other")]) {
      assert.equal(parseHandoff(invalid, now, desktop.version), null);
    }
    assert.equal(parseHandoff(event, now + 70000, desktop.version), null);
    assert.deepEqual(parseHandoff(event, now, desktop.version), { at: now, attemptId: null, trigger: "user" });
    const attemptId = "01234567-1234-4abc-8234-0123456789ab";
    const idleEvent = event.replace("trigger=user", "trigger=idle") + " attemptId=" + attemptId;
    assert.deepEqual(parseHandoff(idleEvent, now, desktop.version), { at: now, attemptId, trigger: "idle" });
    assert.equal(parseHandoff(idleEvent.replace(attemptId,"-RefreshIdentity"),now,desktop.version).attemptId,null);
    assert.equal(parseHandoff(idleEvent.replace(attemptId,"-RefreshIdentity"),now+60001,desktop.version),null);
    assert.equal(parseHandoff(idleEvent, now + 900000, desktop.version).attemptId, attemptId);
    assert.equal(parseHandoff(idleEvent, now + 900001, desktop.version), null);
    assert.equal(parseHandoff(idleEvent, now, "26.1.2.4"), null);
    assert.equal(parseHandoff(idleEvent.replace(time, new Date(now+6000).toISOString()), now, desktop.version), null);
    const logs = path.join(local, "Packages", family, "LocalCache", "Local", "Codex", "Logs", ...time.slice(0,10).split("-"));
    await fs.mkdir(logs, {recursive:true});
    const desktopLog = path.join(logs, "codex-desktop-fixture-456-t0-i1-000000-0.log");
    await fs.writeFile(desktopLog, "x".repeat(70000) + "\n" + idleEvent);
    assert.equal(await recentHandoff(local, {...desktop, processId: 123}, now), null);
    assert.deepEqual(await recentHandoff(local, desktop, now), { at: now, attemptId, trigger: "idle" });
    const state = path.join(local, "CodexUsageMonitor");
    await fs.mkdir(state);
    // Delayed user update, including midnight rotation, a handoff far outside
    // the old 64 KiB tail and a record straddling the read boundary.
    const lostAt = Date.parse("2026-12-18T00:00:39.560Z");
    const handoffAt = lostAt - 336332;
    const stamp = new Date(handoffAt).toISOString();
    const delayed = event.replace(time, stamp).replace(String(now), String(handoffAt)) + " attemptId=" + attemptId;
    const delayedDesktop = { ...desktop, processId: 789 };
    const delayedDir = path.join(local, "Packages", family, "LocalCache", "Local", "Codex", "Logs", ...stamp.slice(0,10).split("-"));
    await fs.mkdir(delayedDir, {recursive:true});
    const delayedLog = path.join(delayedDir, "codex-desktop-fixture-789-t0-i1-000000-0.log");
    const earlier = delayed.replace(stamp, new Date(handoffAt - 10000).toISOString())
      .replace(String(handoffAt), String(handoffAt - 10000)).replace(attemptId, "01234567-1234-4abc-8234-0123456789ac");
    for (const distance of [65536 + 42, 148549]) {
      await fs.writeFile(delayedLog, earlier + "\r\n" + delayed + "\n" + "x".repeat(distance - delayed.length - 1));
      await fs.utimes(delayedLog, new Date(handoffAt), new Date(handoffAt));
      assert.deepEqual(await recentHandoff(local, delayedDesktop, lostAt), {at:handoffAt,attemptId,trigger:"user"});
    }
    const delayedLaunches = [];
    await fs.writeFile(path.join(state,"state.json"), JSON.stringify({injectorPid:process.pid, desktop:delayedDesktop, port:9335}));
    const delayedRecovery = createDesktopRecovery(9335,{local,now:()=>lostAt+3500,
      spawnImpl: (_,args) => { delayedLaunches.push(args); return {on(){},unref(){}}; }});
    await delayedRecovery.observe(null,1);
    await delayedRecovery.observe(lostAt,0);
    assert.equal(delayedLaunches.length,1);
    const [args] = delayedLaunches;
    assert.ok(args.includes("-UserUpdate"));
    assert.equal(args[args.indexOf("-AttemptId")+1],attemptId);
    assert.equal(args[args.indexOf("-LostAtMs")+1],String(lostAt));
    assert.equal(args[args.indexOf("-HandoffMs")+1],String(handoffAt));
    await fs.appendFile(delayedLog, "x".repeat(4 * 1024 * 1024));
    await fs.utimes(delayedLog, new Date(lostAt), new Date(lostAt));
    assert.equal(await recentHandoff(local, delayedDesktop, lostAt), null, "bounded log scan");
    await fs.writeFile(path.join(state,"state.json"), JSON.stringify({injectorPid:process.pid, desktop, port:9335}));
    const launches = [];
    let clock = now + 5000;
    const recovery = createDesktopRecovery(9335,{local,now:()=>clock,
      spawnImpl: (_,args) => { launches.push(args); return {on(){},unref(){}}; }});
    await recovery.observe(now,0);
    await recovery.observe(null,1);
    await recovery.observe(now,1);
    assert.equal(launches.length,0,"no recovery on cold start or a live socket");
    clock=now;
    await recovery.observe(now,0);
    assert.equal(launches.length,1,"a confirmed handoff can start recovery at first loss");
    const probes=[];
    const waiting=createDesktopRecovery(9335,{local,now:()=>clock,
      probe:async()=>{ probes.push(clock-now); return null; },
      spawnImpl:()=>assert.fail("no handoff must not start a worker")});
    await waiting.observe(null,1);
    for(const ms of [0,100,2900,3000,7999,8000,16000,30000,31000]){
      clock=now+ms;
      await waiting.observe(now,0);
    }
    assert.deepEqual(probes,[0,3000,8000,16000,30000]);
    clock=now+5000;
    clock += 10000;
    await recovery.observe(now,0);
    await recovery.observe(null,1);
    await recovery.observe(null,2);
    await recovery.observe(now+3000,0);
    assert.equal(launches.length,2,"one recovery plus one identity refresh, no restart loop");
    assert.equal(launches[0][launches[0].indexOf("-AttemptId")+1],attemptId);
    assert.ok(launches[1].includes("-RefreshIdentity") && !launches[1].includes("-HandoffMs"));
    assert.equal(launches[0].at(-3), String(now));
    assert.ok(!launches[0].includes("-UserUpdate"), "idle updates retain the notice");
    for (const [line, immediate] of [[event, false], [event + " attemptId=" + attemptId, true]]) {
      const manual = createDesktopRecovery(9335, {local, now:()=>clock,
        probe: async () => parseHandoff(line, now, desktop.version),
        spawnImpl: (_,args) => { launches.push(args); return {on(){},unref(){}}; }});
      await manual.observe(null, 1);
      await manual.observe(now, 0);
      assert.equal(launches.at(-1).includes("-UserUpdate"), immediate);
    }
    const recoveryLog = path.join(state, "desktop-recovery.log");
    let tries = 0;
    const retry = createDesktopRecovery(9335, {local, now:()=>clock, spawnImpl:()=>{
      const child = new EventEmitter();
      child.unref = () => {};
      if (++tries === 1) queueMicrotask(()=>child.emit("error", Object.assign(new Error(),{code:"ENOENT"})));
      else child.pid = 123;
      return child;
    }});
    await retry.observe(null,1);
    await retry.observe(now,0);
    await retry.observe(now,0);
    clock = now + 31000;
    await retry.observe(now,0);
    assert.equal(tries,2,"retry a failed worker spawn, never duplicate a successful one");
    assert.match(await fs.readFile(recoveryLog,"utf8"), /worker-error .*code=ENOENT/);
    await fs.writeFile(desktopLog, "normal quit");
    const quit = createDesktopRecovery(9335, {local, now:()=>clock, spawnImpl:()=>{ tries++; }});
    await quit.observe(null,1);
    for(let i=0;i<5;i++) await quit.observe(now,0);
    assert.equal(tries,2,"a normal exit must not start recovery");
    assert.match(await fs.readFile(recoveryLog,"utf8"), /no-matching-handoff/);
    if (process.platform === "win32") {
      // Use the real hidden PowerShell worker against isolated state. An explicit
      // custom path disqualifies recovery before any desktop or package lookup.
      await fs.writeFile(desktopLog, idleEvent);
      let workerChild;
      const worker = createDesktopRecovery(9335, {local, now:()=>clock, spawnImpl:(exe,args,options)=>{
        workerChild = spawn(exe,args,{...options, timeout:15000,
          env:{...process.env,LOCALAPPDATA:local,CODEX_USAGE_DESKTOP_PATH:"test-disabled"}});
        return workerChild;
      }});
      await worker.observe(null,1);
      await worker.observe(now,0);
      assert.ok(workerChild);
      workerChild.ref();
      if (workerChild.exitCode === null) await once(workerChild,"exit");
      assert.equal(workerChild.exitCode,0);
      const result = await fs.readFile(recoveryLog,"utf8");
      assert.match(result,/worker-started[\s\S]*superseded/,"exit code alone cannot prove the worker ran");
    }
    assert.equal(await desktopIdle(local,now),false,"unknown activity is not idle");
    const sqlite = await import("node:sqlite").catch(()=>null);
    if (sqlite) {
      const history = new sqlite.DatabaseSync(path.join(local,"thread_history_1.sqlite"));
      const queue = new sqlite.DatabaseSync(path.join(local,"queue_1.sqlite"));
      try {
        history.exec("CREATE TABLE thread_turns (started_at INTEGER,status TEXT); INSERT INTO thread_turns VALUES(1,'inProgress'),(2,'completed')");
        queue.exec("CREATE TABLE queued_items (id INTEGER)");
        assert.equal(await desktopIdle(local,now),true);
        queue.exec("INSERT INTO queued_items VALUES (1)");
        assert.equal(await desktopIdle(local,now),false);
        queue.exec("DELETE FROM queued_items");
        history.prepare("INSERT INTO thread_turns VALUES (?, 'inProgress')").run(Math.floor(now/1000)-10);
        assert.equal(await desktopIdle(local,now),false);
        history.prepare("UPDATE thread_turns SET status='completed',started_at=?").run(Math.floor(now/1000)+3);
        assert.equal(await desktopIdle(local,now),false,"user activity after launch blocks restart");
      } finally { history.close(); queue.close(); }
    }
  } finally { await fs.rm(local,{recursive:true,force:true}); }
}
const document = { getElementById: () => ({ shadowRoot: {} }) };
const window = { __CODEX_USAGE_MONITOR_STATE__: { usage: { currentThreadId: "preserve-me" } } };
const context = vm.createContext({ window, document });
const evaluate = (expression) => vm.runInContext(expression, context);
assert.equal(evaluate(backendVerificationExpression(123, now)).backendRunning, false, "leftover panel is not backend liveness");
Object.assign(window.__CODEX_USAGE_MONITOR_STATE__, { checkSubscription: true, refreshForecast: true, refreshNews: true, topicsOpen: () => true, refreshTopics: true });
const feeds = evaluate(backendHeartbeatExpression(123, now));
assert.equal(feeds.refreshForecast, true);
assert.equal(feeds.refreshNews, true);
assert.equal(feeds.checkSubscription, true);
assert.equal(feeds.topicsOpen, true);
assert.equal(feeds.refreshTopics, true);
window.__CODEX_USAGE_MONITOR_STATE__.topicsOpen = () => false;
assert.equal(window.__CODEX_USAGE_MONITOR_STATE__.refreshNews, false);
window.__CODEX_USAGE_MONITOR_STATE__.refreshNews = "https://example.com";
const nextBeat = evaluate(backendHeartbeatExpression(123, now));
assert.equal(nextBeat.refreshForecast, undefined, "one click only requests one refresh");
assert.equal(nextBeat.refreshNews, undefined, "only boolean requests are accepted");
assert.equal(nextBeat.checkSubscription, undefined, "subscription panel open is consumed once");
assert.equal(nextBeat.topicsOpen, undefined);
assert.equal(nextBeat.refreshTopics, undefined);
assert.equal(evaluate(backendVerificationExpression(123, now + 1000)).backendRunning, true);
assert.equal(evaluate(backendVerificationExpression(456, now + 1000)).backendRunning, false, "old process cannot verify its replacement");
assert.equal(evaluate(backendVerificationExpression(123, now + 16000)).backendRunning, false);
document.getElementById = () => null;
evaluate(backendHeartbeatExpression(456, now));
assert.equal(evaluate(backendVerificationExpression(456, now + 1000)).phase, "waiting-composer");
assert.equal(evaluate(backendVerificationExpression(456, now + 1000)).backendRunning, true, "slow/absent Composer is not a stopped daemon");
assert.equal(evaluate(backendVerificationExpression(123, now + 1000)).backendRunning, true, "each candidate owns its own heartbeat");
assert.equal(nextEndpointLoss(null, true, now + 600000).shouldExit, false, "responsive desktop without a page can load arbitrarily slowly");
const loss = nextEndpointLoss(null, false, now);
assert.equal(nextEndpointLoss(loss.missingSince, false, now + 179999).shouldExit, false);
assert.equal(nextEndpointLoss(loss.missingSince, false, now + 180000).shouldExit, true, "closed desktop eventually releases daemon");
assert.deepEqual(nextEndpointLoss(loss.missingSince, true, now + 150000), { missingSince: null, shouldExit: false });

{
  const wake = now + 7 * 3600000;
  const check = (since, time, last, reachable = false) => nextEndpointLoss(since, reachable, time, 180000, last);
  assert.deepEqual(check(now, wake, now + 1000), { missingSince: wake, shouldExit: false },
    "failed probes on both sides of sleep must not kill the watcher");
  assert.equal(check(wake, wake + 179999, wake + 179000).shouldExit, false);
  assert.equal(check(wake, wake + 180000, wake + 179000).shouldExit, true, "real shutdown still releases the watcher");
  assert.equal(check(now, wake, now, true).missingSince, null);
  assert.equal(check(now, now - 3600000, now).missingSince, now - 3600000, "clock rollback");

  const wakeEvents = [];
  const page = {
    __CODEX_USAGE_MONITOR_STATE__: { updateUsage() {} },
    dispatchEvent: event => wakeEvents.push(event.type),
  };
  const renderer = vm.createContext({ window: page, document, Event });
  const entry = { session: { evaluate: source => vm.runInContext(source, renderer) } };
  const first = await pollWindowHealth(entry, now);
  assert.equal(first.heartbeat.phase, "waiting-composer");
  assert.equal(first.heartbeat.rendererReady, true, "an intentionally hidden host needs no reinjection");
  await pollWindowHealth(entry, now + 1000);
  assert.deepEqual(wakeEvents, []);
  await pollWindowHealth(entry, wake);
  await pollWindowHealth(entry, wake + 1000);
  assert.deepEqual(wakeEvents, ["codex-usage-monitor-wake"], "one wake signal after a gap longer than heartbeat retention");
  delete page.__CODEX_USAGE_MONITOR_STATE__;
  const reload = await pollWindowHealth(entry, wake + 2000);
  assert.equal(reload.changed, false);
  assert.equal(reload.heartbeat.rendererReady, false, "detect missing script even without a load event or a thread switch");
}

{
  const threadId = "01a0f260-c8d0-7890-8c72-81e0efc8ace9";
  const marker = { getAttribute: () => threadId, getBoundingClientRect: () => assert.fail("single marker needs no layout") };
  document.querySelectorAll = () => [marker];
  const state = {};
  let requests = 0;
  await syncWindowThread({ evaluate(expression) { requests++; return evaluate(expression); } }, state, backendHeartbeatExpression(789, now));
  assert.equal(requests, 1, "one renderer request per poll");
  assert.equal(state.threadId, threadId);
  assert.equal(evaluate(backendVerificationExpression(789, now)).backendRunning, true);
  delete document.querySelectorAll;

  const inFlight = new Set();
  const calls = [];
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  const tick = () => pollMonitorWindows([{ id: "slow" }, { id: "fast" }], inFlight, async ({ id }) => {
    calls.push(id);
    if (id === "slow") await blocked;
  });
  tick();
  await new Promise(setImmediate);
  tick();
  assert.deepEqual(calls, ["slow", "fast", "fast"], "only the slow window skips a poll");
  release();
  await new Promise(setImmediate);
  assert.equal(inFlight.size, 0);
  tick();
  await new Promise(setImmediate);
  assert.deepEqual(calls.slice(3), ["slow", "fast"]);
}

{
  // Exercise real heartbeat/delivery expressions in separate windows, without
  // letting a fixture touch real Codex log files or a running desktop.
  function makeWindow() {
    const state = {
      openedAt: null, allTime: false, analytics: {},
      updateUsage() {},
      analyticsView() { return this.openedAt ? "dashboardStats" : null; },
      analyticsAllTime() { return this.allTime; },
    };
    const synced = [], commands = [];
    const page = {
      __CODEX_USAGE_MONITOR_STATE__: state,
      __CODEX_USAGE_DASHBOARD__: { sync: () => synced.push(state.analytics.dashboardStats.at) },
    };
    const renderer = vm.createContext({ window: page, document: {
      getElementById: id => id === "codex-usage-dashboard-page" && state.openedAt
        ? { dataset: { openedAt: state.openedAt } } : null,
      querySelectorAll: () => [],
    } });
    const entry = { session: { evaluate(source) {
      commands.push(source);
      return vm.runInContext(source, renderer);
    } } };
    return {
      state, entry, synced, commands,
      async poll() { return (await pollWindowHealth(entry, now)).heartbeat; },
      send(heartbeat, read, current = () => true) {
        return refreshAnalytics(entry, heartbeat, current, read);
      },
    };
  }
  const main = makeWindow(), other = makeWindow();
  const reads = [];
  const recent = { at: now, allTime: false, sessions: [] };
  const full = { at: now + 1, allTime: true, sessions: [] };
  const read = async ({ allTime }) => {
    reads.push(allTime);
    return allTime ? full : recent;
  };
  const closed = await main.poll();
  assert.equal(closed.analyticsOpenedAt, null);
  assert.equal(closed.analyticsReady, false);
  await main.send(closed, read);
  assert.equal(reads.length, 0, "closed panels never read logs");

  main.state.openedAt = "1";
  const opened = await main.poll();
  assert.equal(opened.analyticsOpenedAt, "1");
  assert.equal(opened.checkSubscription, true, "opening the dashboard requests a quota check");
  assert.equal(opened.analyticsReady, false);
  await main.send(opened, read);
  await other.send(await other.poll(), read);
  assert.deepEqual(reads, [false]);
  assert.deepEqual(main.synced, [now]);
  assert.deepEqual(other.state.analytics, {}, "another window does not receive dashboard data");
  const ready = await main.poll();
  assert.equal(ready.analyticsReady, true);
  assert.equal(ready.checkSubscription, undefined, "a visible dashboard does not keep querying");
  await main.send(ready, read);
  assert.equal(reads.length, 1, "heartbeats within the refresh interval share the last read");
  main.entry.analytics.next = 0;
  const before = main.commands.length;
  await main.send(ready, read);
  assert.equal(main.commands.length, before, "an acknowledged snapshot object is not transmitted twice");
  main.state.analytics = {};
  main.entry.analytics.next = 0;
  const reloaded = await main.poll();
  assert.equal(reloaded.analyticsReady, false);
  await main.send(reloaded, read);
  assert.equal(main.synced.length, 2, "a reloaded renderer receives the same cached object again");

  main.entry.analytics.next = 0;
  const slow = Promise.withResolvers();
  const old = main.send(await main.poll(), () => slow.promise);
  await main.send(await main.poll(), read);
  assert.deepEqual(reads, [false, false, false], "no duplicate in-flight reads");
  main.state.allTime = true;
  const fullBeat = await main.poll();
  assert.equal(fullBeat.analyticsReady, false, "a 30-day snapshot cannot satisfy a longer range");
  await main.send(fullBeat, read);
  assert.equal(main.state.analytics.dashboardStats.at, full.at, "an expanded range requests all history immediately");
  slow.resolve(recent);
  await old;
  assert.deepEqual(main.synced, [now, now, full.at], "a delayed short result cannot replace the full view");
  main.state.allTime = false;
  await main.send(await main.poll(), async () => full);
  assert.equal((await main.poll()).analyticsReady, true, "a shorter range can reuse all history");

  // The user may switch ranges or reopen the panel before the next heartbeat.
  other.state.openedAt = "2";
  await other.send(await other.poll(), async () => {
    other.state.allTime = true;
    return recent;
  });
  const beat = await other.poll();
  await other.send(beat, async () => {
    other.state.openedAt = "3";
    return full;
  });
  assert.deepEqual(other.state.analytics, {}, "the renderer rejects obsolete ranges and panel instances");
  await other.send(await other.poll(), async () => recent);
  assert.deepEqual(other.state.analytics, {}, "recent-only snapshots are never delivered as full history");
  other.entry.analytics.next = 0;
  await other.send(await other.poll(), read, () => false);
  assert.deepEqual(other.state.analytics, {}, "a replaced window cannot receive a late result");
  other.entry.analytics.next = 0;
  const delayed = Promise.withResolvers();
  const pending = other.send(await other.poll(), () => delayed.promise);
  other.state.openedAt = null;
  await other.send(await other.poll(), read);
  assert.equal(other.entry.analytics, null);
  delayed.resolve(full);
  await pending;
  assert.deepEqual(other.synced, [], "closing a panel invalidates an in-flight request");

  other.state.openedAt = "4";
  await other.send(await other.poll(), async () => { throw new Error("private-file-path"); });
  assert.equal(other.state.analytics.dashboardStats.error, true);
  assert.equal(other.state.analytics.dashboardStats.allTime, true);
  assert.ok(!JSON.stringify(other.state.analytics).includes("private-file-path"));
  assert.equal(other.entry.analytics.pending, false, "failed reads can be retried");
  other.entry.analytics.next = 0;
  await other.send(await other.poll(), read);
  assert.equal(other.state.analytics.dashboardStats.at, full.at);
  console.log("PASS: on-demand dashboard, range changes, isolated windows, stale results, reloads and retries");
}

{
  const makeRenderer = () => ({ updateUsage(value) { this.usage = value; return true; } });
  const page = { __CODEX_USAGE_MONITOR_STATE__: makeRenderer() };
  const requests = [];
  const session = { evaluate(source) {
    requests.push(source);
    return vm.runInNewContext(source, { window: page });
  } };
  const history = { updatedAt: 1, tokenBuckets: [{ totalTokens: 17 }], quotaSamples: Array(500).fill(98) };
  const sideChat = { currentThreadId: "side", session: { id: "session", metrics: [{ value: "51" }] }, autoResume: { status: "idle" } };
  const usage = { usageHistory: history, currentThreadId: "first", sideChats: [sideChat] };
  assert.equal(await sendUsage(session, usage), true);
  const initial = page.__CODEX_USAGE_MONITOR_STATE__.usage.usageHistory;
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.sideChats[0].session.metrics[0].value, "51");
  await sendUsage(session, { ...usage, currentThreadId: "second", sideChats: [{ ...sideChat, currentThreadId: "new-side" }] });
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.currentThreadId, "second");
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.sideChats[0].currentThreadId, "new-side");
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.usageHistory, initial);
  assert.ok(!requests.at(-1).includes("quotaSamples"), "unchanged chart data stays in the renderer");
  const edition = [{ title: "Example", summary: "Test abstract retained" }];
  const ranks = [{ title: "Top story" }];
  const withNews = (items, stale = false) => ({ ...usage, sources: { "reset-forecast": { dailyNews: { items, stale }, hotTopics: { items: ranks } } } });
  await sendUsage(session, withNews(edition));
  assert.ok(requests.at(-1).includes("Test abstract retained"));
  await sendUsage(session, withNews(edition, true));
  assert.ok(!requests.at(-1).includes("Test abstract retained"));
  const saved = page.__CODEX_USAGE_MONITOR_STATE__.usage.sources["reset-forecast"].dailyNews;
  assert.equal(saved.items.length, 1);
  assert.equal(saved.stale, true);
  await sendUsage(session, withNews([{ title: "Updated edition" }]));
  assert.ok(requests.at(-1).includes("Updated edition"));
  assert.ok(!requests.at(-1).includes("Top story"));
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.sources["reset-forecast"].hotTopics.items[0].title, "Top story");
  await sendUsage(session, { currentThreadId: "second", usageHistory: history });
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.sideChats, undefined, "history reuse cannot revive a closed side chat");
  await sendUsage(session, { ...usage, usageHistory: { ...history, tokenBuckets: [{ totalTokens: 42 }] } });
  const partial = page.__CODEX_USAGE_MONITOR_STATE__.usage.usageHistory;
  assert.equal(partial.tokenBuckets[0].totalTokens, 42);
  assert.equal(partial.quotaSamples, initial.quotaSamples);
  assert.ok(!requests.at(-1).includes(JSON.stringify(history.quotaSamples)), "token updates omit the unchanged quota series");
  await sendUsage(session, withNews(edition));
  page.__CODEX_USAGE_MONITOR_STATE__ = makeRenderer();
  await sendUsage(session, withNews(edition));
  assert.ok(requests.at(-1).includes("Test abstract retained"));
  const changed = { ...usage, usageHistory: { ...history, error: "save failed" } };
  await sendUsage(session, changed);
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.usageHistory.error, "save failed", "same timestamp can carry a new snapshot");
  page.__CODEX_USAGE_MONITOR_STATE__ = makeRenderer();
  await sendUsage(session, changed);
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.usageHistory.tokenBuckets[0].totalTokens, 17, "reload restores the full history");
  // Polling, thread changes and quota updates can arrive together while the
  // renderer has lost its chart cache. Only the latest thread may win.
  page.__CODEX_USAGE_MONITOR_STATE__ = makeRenderer();
  await Promise.all(["A", "B", "C"].map(currentThreadId => sendUsage(session, { ...changed, currentThreadId })));
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.currentThreadId, "C", "cache recovery must not lose a later thread");
  const nextHistory = { ...history, updatedAt: 2, quotaSamples: [...history.quotaSamples, 97] };
  requests.length = 0;
  await Promise.all(Array.from({ length: 10 }, (_, i) =>
    sendUsage(session, { usageHistory: nextHistory, currentTaskTokens: i })));
  assert.equal(requests.filter(source => source.includes("quotaSamples")).length, 1, "one full transfer per new snapshot");
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.usageHistory.quotaSamples.at(-1), 97);
  assert.equal(requests.length, 2, "only send the initial and newest updates during a burst");
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.currentTaskTokens, 9);
  const other = { evaluate: session.evaluate };
  await sendUsage(other, changed);
  assert.ok(requests.at(-1).includes("quotaSamples"), "each new connection receives its own copy");
  const broken = { evaluate() { throw new Error("lost acknowledgement"); } };
  await assert.rejects(sendUsage(broken, changed), /lost acknowledgement/);
  broken.evaluate = session.evaluate;
  await sendUsage(broken, changed);
  assert.ok(requests.at(-1).includes("quotaSamples"), "retry a failed full transfer");
  broken.evaluate = async () => { throw new Error("renderer reloading"); };
  const failed = sendUsage(broken, changed);
  broken.evaluate = session.evaluate;
  const recovered = sendUsage(broken, { ...changed, currentThreadId: "recovered" });
  await assert.rejects(failed, /renderer reloading/);
  assert.equal(await recovered, true, "a previous failure must not strand the next update");
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.currentThreadId, "recovered");
  await sendUsage(session, { usageHistory: null });
  assert.equal(page.__CODEX_USAGE_MONITOR_STATE__.usage.usageHistory, null);
}

// Exercise the actual CLI verification route with an isolated CDP transport.
// Any injected code, settings writes or runtime bindings would fail these checks.
const originalFetch = globalThis.fetch;
const originalSocket = globalThis.WebSocket;
const originalLog = console.log;
const originalExitCode = process.exitCode;
const methods = [];
class FakeSocket extends EventTarget {
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  constructor() { super(); this.readyState = 0; setTimeout(() => { this.readyState = FakeSocket.OPEN; this.dispatchEvent(new Event("open")); }, 0); }
  send(text) {
    const message = JSON.parse(text);
    methods.push(message.method);
    let result = {};
    if (message.method === "Runtime.evaluate") result = { result: { value: evaluate(message.params.expression) } };
    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: message.id, result }) })));
  }
  close() { this.readyState = FakeSocket.CLOSING; queueMicrotask(() => { this.readyState = FakeSocket.CLOSED; this.dispatchEvent(new Event("close")); }); }
}
try {
  globalThis.WebSocket = FakeSocket;
  globalThis.fetch = async () => ({ ok: true, json: async () => [{ id: "main", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9335/devtools/page/main" }] });
  const results = [];
  console.log = (text) => results.push(JSON.parse(text));
  const previousUsage = JSON.stringify(window.__CODEX_USAGE_MONITOR_STATE__);
  await runOnce({ mode: "verify", port: 9335, timeoutMs: 1000, expectedPid: 456 });
  assert.equal(results.at(-1).verified, true);
  assert.equal(JSON.stringify(window.__CODEX_USAGE_MONITOR_STATE__), previousUsage);
  assert.deepEqual([...new Set(methods)].sort(), ["Page.enable", "Runtime.enable", "Runtime.evaluate"]);
  methods.length = 0;
  await runOnce({ mode: "verify", port: 9335, timeoutMs: 1000, expectedPid: 999 });
  assert.equal(results.at(-1).verified, false);
  assert.equal(process.exitCode, 1);
  assert.equal(JSON.stringify(window.__CODEX_USAGE_MONITOR_STATE__), previousUsage);

  // A pop-out can disappear between /json/list and Runtime.enable. That
  // window must not invalidate a matching heartbeat on a different page.
  process.exitCode = originalExitCode;
  const [main] = await (await fetch()).json();
  const gone = { ...main, id: "gone", webSocketDebuggerUrl: main.webSocketDebuggerUrl.replace("/main", "/gone") };
  globalThis.fetch = async () => ({ ok: true, json: async () => [gone, main] });
  const sockets = [];
  globalThis.WebSocket = class extends FakeSocket {
    constructor(url) { super(); this.url = url; sockets.push(this); }
    send(text) {
      if (this.url === gone.webSocketDebuggerUrl) throw new Error("window gone");
      super.send(text);
    }
  };
  await runOnce({ mode: "verify", port: 9335, timeoutMs: 1000, expectedPid: 456 });
  assert.equal(results.at(-1).verified, true);
  assert.equal(results.at(-1).targets[0].verified.backendRunning, false);
  assert.equal(results.at(-1).targets[1].verified.backendRunning, true);
  assert.equal(process.exitCode, originalExitCode);
  assert.equal(sockets.length, 2);
  assert.ok(sockets.every((socket) => socket.readyState === FakeSocket.CLOSED), "failed opens also release their sockets");
  globalThis.WebSocket = FakeSocket;

  // The target ID remains listed, but the socket no longer delivers responses.
  console.log = originalLog;
  const stuck = { session: new CdpSession(main, 50) };
  const peer = { session: new CdpSession(gone, 1000) };
  await Promise.all([stuck.session.open(), peer.session.open()]);
  const send = stuck.session.ws.send.bind(stuck.session.ws);
  const expectTimeout = () => assert.rejects(pollWindowHealth(stuck), { code: "CDP_COMMAND_TIMEOUT" });
  try {
    stuck.session.ws.send = () => {};
    await expectTimeout();
    assert.equal(stuck.session.closed, false, "one slow request is tolerated");
    stuck.session.ws.send = send;
    await pollWindowHealth(stuck);
    stuck.session.ws.send = () => {};
    await expectTimeout();
    assert.equal(stuck.session.closed, false, "a successful heartbeat resets the counter");
    stuck.session.ws.send = () => { throw new Error("Execution context was destroyed"); };
    await assert.rejects(pollWindowHealth(stuck), /context was destroyed/);
    stuck.session.ws.send = () => {};
    await expectTimeout();
    assert.equal(stuck.session.closed, false, "navigation errors break the timeout streak");
    await expectTimeout();
    assert.equal(stuck.session.closed, true, "two consecutive missed replies retire the socket for the next poll");
    assert.equal(stuck.session.pending.size, 0);
    await pollWindowHealth(peer);
    assert.equal(peer.session.closed, false, "the other window is unaffected");
  } finally {
    await Promise.all([stuck.session.close(), peer.session.close()]);
  }

  const session = new CdpSession({ webSocketDebuggerUrl: "ws://127.0.0.1:9335/devtools/page/main" }, 1000);
  await session.open();
  session.ws.send = () => {}; // The renderer disappears with commands in flight.
  const pending = session.send("Runtime.evaluate").then(() => "resolved", (error) => error.message);
  await session.close();
  let timeout;
  const outcome = await Promise.race([pending, new Promise((resolve) => { timeout = setTimeout(() => resolve("still pending"), 100); })]);
  clearTimeout(timeout);
  assert.equal(outcome, "CDP session is closed", "closing a target must settle every in-flight command");
  assert.equal(session.pending.size, 0);
  await assert.rejects(session.send("Runtime.evaluate"), /session is closed/);
  await session.close(); // Idempotent close must preserve rejection semantics.
} finally {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  console.log = originalLog;
  process.exitCode = originalExitCode;
}
console.log("PASS: read-only PID checks, wake grace, lost renderers, isolated socket recovery and stale panel rejection.");
