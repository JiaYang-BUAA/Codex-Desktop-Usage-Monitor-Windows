import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { UsageHistory } from '../scripts/usage/history.mjs';
import { LocalCodexTokenTracker, UsageClient } from '../scripts/usage-client.mjs';

const temp=await fs.mkdtemp(path.join(os.tmpdir(),'usage-history-'));
let now=Date.now();
const at=now-3600000;
try {
  const filePath=path.join(temp,'history.json');
  const store=new UsageHistory({filePath,now:()=>now});
  const event={timestamp:at,tokens:120,inputTokens:100,cachedInputTokens:70,outputTokens:20};
  assert.equal(store.recordToken(event,'turn:1'),true);
  assert.equal(store.recordToken(event,'turn:1'),false);
  assert.equal(store.snapshot().tokenBuckets[0].totalTokens,120);
  store.flush(true);
  {
    const live = path.join(temp,'usage-history.json');
    const archive = path.join(temp,'usage-history-archive.json');
    const before = await fs.readFile(filePath,'utf8');
    await fs.writeFile(live,before);
    const late = () => now + 32*86400000;
    const rollover = new UsageHistory({filePath:live,now:late});
    await fs.writeFile(archive,'{');
    rollover.flush(true);
    assert.equal(await fs.readFile(live,'utf8'),before);
    assert.equal(await fs.readFile(archive,'utf8'),'{');
    await fs.unlink(archive);
    rollover.flush(true);
    assert.deepEqual(JSON.parse(await fs.readFile(live,'utf8')).tokenBuckets,[]);
    await fs.writeFile(live,before);
    new UsageHistory({filePath:live,now:late}).flush(true);
    const saved = JSON.parse(await fs.readFile(archive,'utf8'));
    assert.deepEqual(saved.tokenBuckets,JSON.parse(before).tokenBuckets);
    assert.equal(saved.seen,undefined);
  }
  const restored=new UsageHistory({filePath,now:()=>now});
  {
    const ledgerPath = path.join(temp, "multi-batch.json");
    const history = new UsageHistory({filePath:ledgerPath, now:()=>now});
    const previous = history.snapshot();
    for (let i=0; i<4097; i++) history.recordToken(event, "event-" + i);
    assert.equal(history.snapshot().quotaSamples, previous.quotaSamples);
    history.recordQuota({quotaObservedAt:now, windows:[{windowDurationMins:10080,remainingPercent:50}]});
    assert.equal(previous.quotaSamples.length, 0);
    assert.equal(history.snapshot().quotaSamples.length, 1);
    history.flush(true);
    const reloaded = new UsageHistory({filePath:ledgerPath, now:()=>now});
    assert.deepEqual(reloaded.seen, history.seen);
    assert.equal(reloaded.recordToken(event, "event-4096"), false);
  }
  assert.equal(restored.recordToken(event,'turn:1'),false,'restart must not double count');
  restored.recordToken({...event,tokens:80,outputTokens:null},'turn:2');
  assert.equal(restored.snapshot().tokenBuckets[0].totalTokens,200);
  assert.equal(restored.snapshot().tokenBuckets[0].outputTokens,null,'missing components remain unknown');
  const quota={quotaObservedAt:now,planType:'pro',windows:[{limitId:'codex',windowDurationMins:300,remainingPercent:55,resetsAt:123},{limitId:'codex',windowDurationMins:10080,remainingPercent:0,resetsAt:456}]};
  restored.recordQuota(quota);
  restored.recordQuota({...quota,quotaObservedAt:null});
  restored.recordQuota(quota);
  assert.equal(restored.snapshot().quotaSamples.length,1);
  assert.equal(restored.snapshot().quotaSamples[0].primaryRemaining,null);
  assert.equal(restored.snapshot().quotaSamples[0].secondaryRemaining,0,'real zero must remain zero');
  now+=60000;
  restored.recordQuota({...quota,quotaObservedAt:now,windows:[{limitId:'spark',windowDurationMins:10080,remainingPercent:90}]});
  assert.equal(restored.snapshot().quotaSamples.length,1,'model-specific pool must not replace main');
  restored.recordQuota({...quota,quotaObservedAt:now,windows:[{limitId:'codex',windowDurationMins:10079,remainingPercent:99,resetsAt:999}]});
  assert.equal(restored.snapshot().quotaSamples.length,2,'reset/change sample retained');
  assert.equal(restored.snapshot().quotaSamples.at(-1).secondaryRemaining,99,'history uses the same near-weekly duration as the subscription panel');
  now+=32*86400000;
  assert.equal(restored.snapshot().tokenBuckets.length,0);
  assert.equal(restored.snapshot().quotaSamples.length,0);

  // Old files have observation times but no continuity metadata. A dense hour
  // gets sparser as it ages, without filling actual gaps in the original file.
  const minute = 60_000;
  const migrationPath = path.join(temp, 'legacy-quota.json');
  const clock = Date.now();
  const oldStart = clock - 72 * 60 * minute;
  const recentStart = clock - 2 * 60 * minute;
  const stable = (time, offset = 0) => ({
    at: time, primaryRemaining: null, primaryResetsAt: null,
    secondaryRemaining: 0, secondaryResetsAt: 1_800_000_000 + offset,
  });
  const denseHour = start => Array.from({length: 61}, (_, i) => stable(start + i * minute, i % 2));
  const lateOld = oldStart + 82 * minute;
  const legacy = {
    ...JSON.parse(await fs.readFile(filePath, 'utf8')),
    quotaSamples: [...denseHour(oldStart), stable(lateOld), ...denseHour(recentStart)],
  };
  await fs.writeFile(migrationPath, JSON.stringify(legacy));
  const migrated = new UsageHistory({filePath: migrationPath, now: () => clock});
  const compressed = migrated.snapshot().quotaSamples;
  const oldHour = compressed.filter(s => s.at < lateOld);
  const recentHour = compressed.filter(s => s.at >= recentStart);
  for (const [hour, start, step] of [[oldHour, oldStart, 15], [recentHour, recentStart, 5]]) {
    assert.equal(hour[0].at, start);
    assert.equal(hour.at(-1).at, start + 60 * minute);
    assert.ok(hour.length >= 60 / step && hour.length <= 60 / step + 2, 'stable observations follow the age-specific cadence');
    assert.ok(hour.every(s => s.primaryRemaining === null && s.secondaryRemaining === 0));
  }
  assert.ok(oldHour.slice(1).some((s, i) => s.at - oldHour[i].at > 10 * minute && s.continuousFromPrevious === true));
  const isolated = compressed.find(s => s.at === lateOld);
  assert.ok(isolated, 'keep the isolated observation between two outages');
  assert.notEqual(isolated.continuousFromPrevious, true);
  assert.notEqual(recentHour[0].continuousFromPrevious, true);
  migrated.flush(true);
  const persisted = JSON.parse(await fs.readFile(migrationPath, 'utf8'));
  assert.deepEqual(persisted.quotaSamples, compressed);
  assert.deepEqual(persisted.tokenBuckets, legacy.tokenBuckets);
  assert.deepEqual(persisted.seen, legacy.seen);
  assert.deepEqual(new UsageHistory({filePath: migrationPath, now: () => clock}).snapshot().quotaSamples, compressed,
    'loading an already compacted history keeps its samples and known gaps');

  // A one-second correction to one window must not move its anchor every
  // time the other window changes. Keep the observations on both sides of
  // each percentage change, real reset, and subsequent loss of coverage.
  const live = new UsageHistory({now: () => clock});
  const start = clock - 30 * minute;
  const resets = 1_800_000_000;
  function observe(store, time, primary, secondary, primaryReset = resets, secondaryReset = resets) {
    store.recordQuota({quotaObservedAt: time, planType: 'plus', windows: [
      {limitId:'codex', windowDurationMins:300, remainingPercent:primary, resetsAt:primaryReset},
      {limitId:'codex', windowDurationMins:10080, remainingPercent:secondary, resetsAt:secondaryReset},
    ]});
  }
  observe(live, start, 20, 0);
  observe(live, start + minute, 20, 0, resets + 1);
  observe(live, start + 2 * minute, 20, 1, resets + 1);
  observe(live, start + 3 * minute, 20, 1, resets + 2);
  observe(live, start + 4 * minute, 20, 1, resets + 2);
  observe(live, start + 5 * minute, 20, 1, resets + 2, resets + 7 * 86400);
  observe(live, start + 6 * minute, 20, 1, resets + 2, resets + 7 * 86400);
  observe(live, start + 20 * minute, null, 1, null, resets + 7 * 86400);
  const transitions = live.snapshot().quotaSamples;
  assert.deepEqual(transitions.map(s => (s.at - start) / minute), [0, 1, 2, 3, 4, 5, 6, 20]);
  assert.equal(transitions.at(-1).primaryRemaining, null);
  assert.notEqual(transitions.at(-1).continuousFromPrevious, true);

  const frequentPath = path.join(temp, 'frequent-quota.json');
  const frequent = new UsageHistory({filePath: frequentPath, now: () => clock});
  for (let i = 0; i <= 120; i++) {
    observe(frequent, clock - (121 - i) * 30_000, 20, 1, resets + (i % 2));
  }
  const stableHour = frequent.snapshot().quotaSamples;
  assert.ok(stableHour.length >= 12 && stableHour.length <= 14, '30-second refreshes retain five-minute history');
  assert.equal(stableHour.at(-1).at, clock - 30_000);
  observe(frequent, clock, 20, 1);
  observe(frequent, clock - 1000, 20, 90);
  frequent.flush(true);
  const lastOnRestart = new UsageHistory({filePath: frequentPath, now: () => clock}).snapshot().quotaSamples.at(-1);
  assert.equal(lastOnRestart.at, clock, 'shutdown saves the last stable observation between scheduled samples');
  assert.equal(lastOnRestart.secondaryRemaining, 1, 'out-of-order input cannot replace a pending observation');

  const busy = new UsageHistory({now: () => clock});
  for (let i = 0; i <= 10_000; i++) {
    observe(busy, clock - (10_000 - i) * 1000, 50, i % 2);
  }
  const capped = busy.snapshot().quotaSamples;
  assert.equal(capped.length, 10_000, 'enforce the cap even if every observation changes');
  assert.equal(capped.at(-1).at, clock);

  // A damaged entry must not leave aggregates loaded without their event ledger.
  now=Date.now();
  const saved=JSON.parse(await fs.readFile(filePath,'utf8'));
  const malformed=[
    {...saved,tokenBuckets:[...saved.tokenBuckets,null]},
    {...saved,seen:[['invalid-identity',at]]},
    {...saved,quotaSamples:[null]},
  ];
  for (const data of malformed) {
    await fs.writeFile(filePath,JSON.stringify(data));
    const damaged=new UsageHistory({filePath,now:()=>now});
    assert.match(damaged.snapshot().error,/历史文件不可读/);
    assert.equal(damaged.snapshot().tokenBuckets.length,0,'discard all partial aggregates');
    assert.equal(damaged.seen.size,0,'discard all partial deduplication state');
    assert.equal(damaged.recordToken(event,'turn:1'),true);
    assert.equal(damaged.snapshot().tokenBuckets[0].totalTokens,120,'replaying a damaged file must not double count');
  }

  // A failed atomic replace is throttled, keeps the in-memory data, removes its
  // temporary file, and clears the warning after a later successful save.
  const blockedPath=path.join(temp,'blocked-history.json');
  await fs.mkdir(blockedPath);
  const retry=new UsageHistory({filePath:blockedPath,now:()=>now});
  retry.recordToken(event,'retry-event');
  retry.flush();
  assert.match(retry.snapshot().error,/历史记录保存失败/);
  assert.equal(retry.dirty,true);
  assert.equal((await fs.readdir(temp)).some(name=>name.startsWith('blocked-history.json.') && name.endsWith('.tmp')),false);
  await fs.rmdir(blockedPath);
  now+=1000;
  retry.flush();
  await assert.rejects(fs.stat(blockedPath),{code:'ENOENT'},'do not retry the full ledger every scan');
  now+=30000;
  retry.flush();
  assert.equal(retry.dirty,false);
  assert.equal(retry.snapshot().error,null,'a recovered write must clear its warning');
  assert.equal(new UsageHistory({filePath:blockedPath,now:()=>now}).recordToken(event,'retry-event'),false);
  retry.recordToken(event,'shutdown-event');
  retry.flush(true);
  assert.equal(JSON.parse(await fs.readFile(blockedPath,'utf8')).tokenBuckets[0].totalTokens,240,'shutdown bypasses the save throttle');

  // Integration with existing incremental parser: unchanged scans and tracker restart.
  now=Date.now();
  const sessions=path.join(temp,'sessions');await fs.mkdir(sessions);
  const stamp=new Date(now-1000).toISOString();
  const id='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const log=[{timestamp:stamp,type:'session_meta',payload:{id,model_provider:'openai'}},{timestamp:stamp,type:'turn_context',payload:{turn_id:'turn-a',model_provider:'openai'}},{timestamp:stamp,type:'event_msg',payload:{type:'token_count',info:{last_token_usage:{total_tokens:120,input_tokens:100,cached_input_tokens:70,output_tokens:20},total_token_usage:{total_tokens:120,input_tokens:100,cached_input_tokens:70}}}}].map(v=>JSON.stringify(v)).join('\n')+'\n';
  await fs.writeFile(path.join(sessions,`rollout-${id}.jsonl`),log);
  const integration=new UsageHistory({now:()=>now});
  for(let i=0;i<2;i++){
    const tracker=new LocalCodexTokenTracker({sessionRoot:sessions,counterPath:path.join(temp,'counter.json'),officialModelProviders:['openai'],history:integration,now:()=>now});
    await tracker.refresh();await tracker.refresh();await tracker.stop();
  }
  assert.equal(integration.snapshot().tokenBuckets.reduce((s,b)=>s+b.totalTokens,0),120);
  const client=new UsageClient({command:'unused',onUpdate:()=>{}});
  client.rateLimits={rateLimits:{limitId:'codex',secondary:{usedPercent:20,windowDurationMins:10080}}};
  client.ensureConnected=async()=>({request:async method=>{if(method==='account/rateLimits/read')throw new Error('offline');return {};}});
  await client.refresh();
  assert.equal(client.view.quotaObservedAt,null,'cached quota must not become a new observation on read failure');

  const dom=new JSDOM('<div id="host"></div>',{runScripts:'outside-only',pretendToBeVisual:true,url:'https://codex.local/'});
  const w=dom.window,host=w.document.getElementById('host');
  host.attachShadow({mode:'open'}).innerHTML='<div class="usage-popover"><div class="usage-columns"><div class="usage-column-meta"><button class="usage-settings-trigger" data-toggle-settings>设置</button></div></div></div>';
  const historyScript = await fs.readFile(new URL('../assets/usage-history.js',import.meta.url),'utf8');
  w.eval(historyScript);
  const today=new Date();today.setHours(1,0,0,0);const sampleTime=Math.min(+today,Date.now()-60000);
  const data={updatedAt:now,tokenBuckets:[{start:sampleTime,totalTokens:500}],quotaSamples:[{at:sampleTime,secondaryRemaining:0,secondaryResetsAt:1},{at:sampleTime+1000,secondaryRemaining:100,secondaryResetsAt:2}]};
  const render=w.__CODEX_USAGE_MONITOR_MODULES__.history.render;
  render(host,data,false);
  const entry = host.shadowRoot.querySelector('[data-history-open]');
  assert.equal(entry.textContent,'历史');
  assert.equal(entry.nextElementSibling,host.shadowRoot.querySelector('[data-toggle-settings]'));
  assert.equal(entry.className,entry.nextElementSibling.className);
  entry.click();
  assert.equal(host.dataset.historyOpen,'true');
  assert.equal(host.shadowRoot.querySelectorAll('svg').length,2);
  assert.match(host.shadowRoot.querySelector('.usage-history-panel').textContent,/本机记录/);
  const choice=host.shadowRoot.querySelector('[data-history-choice="range:7"]');choice.click();
  assert.equal(host.dataset.historyRange,'7');
  render(host,{...data,updatedAt:now+1},false);
  assert.equal(host.shadowRoot.querySelector('[data-history-choice="range:7"]').getAttribute('aria-pressed'),'true');
  const base = Date.now() - 86400000;
  const point = (minutes, secondaryRemaining, secondaryResetsAt, continuousFromPrevious) => ({
    at: base + minutes * 60000, secondaryRemaining, secondaryResetsAt, continuousFromPrevious,
  });
  render(host, {...data, updatedAt: now + 2, quotaSamples: [
    point(0, 80, 100), point(15, 80, 101, true), point(16, 80, 102),
    point(17, 79, 102, false), point(33, 78, 102), point(34, null, 102), point(35, 78, 102, true),
  ]}, false);
  const segments = host.shadowRoot.querySelector('.usage-history-line').getAttribute('d').match(/M[^M]+/g);
  assert.equal(segments.length, 5, 'honor explicit and legacy gaps, resets and missing windows');
  assert.match(segments[0], /^M[^H]+H/, 'join verified continuous observations spaced 15 minutes apart');
  assert.equal(host.shadowRoot.querySelectorAll('.usage-history-reset').length, 1,
    'ignore a one-second wobble, but detect a two-second change from the stable anchor');
  const dense = Array.from({ length: 601 }, (_, i) => point(i / 2, i === 1 ? 40 : 90, 100));
  render(host, {...data, updatedAt: now + 3, quotaSamples: dense}, false);
  assert.match(host.shadowRoot.querySelector('.usage-history-line').getAttribute('d'), /V56\.40H[\d.]+V19\.40/,
    'a brief drop between displayed hover points must remain in the step curve');
  assert.ok(host.shadowRoot.querySelectorAll('.usage-history-dot').length <= 301, 'bound interactive chart nodes');
  const fragmented = Array.from({ length: 1000 }, (_, i) => point(i, i % 60, 100, false));
  render(host, {...data, updatedAt: now + 4, quotaSamples: fragmented}, false);
  const dots = host.shadowRoot.querySelectorAll('.usage-history-dot');
  assert.ok(dots.length <= 301, 'the hover point limit applies across all segments, including isolated samples');
  assert.equal(dots[0].dataset.historyFocus, 'quota:secondary:' + fragmented[0].at);
  assert.equal(dots[dots.length - 1].dataset.historyFocus, 'quota:secondary:' + fragmented.at(-1).at);
  const isolatedPath = host.shadowRoot.querySelector('.usage-history-line');
  assert.equal((isolatedPath.getAttribute('d').match(/M/g) || []).length, fragmented.length, 'preserve every isolated observation');
  assert.equal(isolatedPath.getAttribute('stroke-linecap'), 'round');
  assert.equal((isolatedPath.getAttribute('d').match(/h0/g) || []).length, fragmented.length, 'draw singleton subpaths without connecting gaps');
  host.shadowRoot.querySelector('[data-history-choice="window:primary"]').click();
  assert.match(host.shadowRoot.querySelector('.usage-history-panel').textContent,/暂无此周期/);
  host.shadowRoot.querySelector('[data-history-close]').click();assert.equal(host.dataset.historyOpen,'false');
  const {renderCharts} = w.__CODEX_USAGE_MONITOR_MODULES__.history;
  host.dataset.open = 'true';
  renderCharts(host, data, false, true);
  const toolbar = host.shadowRoot.querySelector('.usage-chart-toolbar');
  const caption = () => toolbar.querySelector('.usage-activity-title:not([inert])');
  assert.equal(toolbar.querySelector('[data-chart-heading]').textContent, '近 7 天用量图表');
  const greeting = toolbar.querySelector('.usage-chart-greeting');
  assert.equal(greeting.textContent.trim(), '新年快乐！');
  assert.ok(greeting.lastElementChild.matches('img[alt=""][src^="data:image/webp;base64,"]'));
  assert.equal(host.shadowRoot.querySelector('.usage-chart-slide .usage-activity-title'), null);
  assert.equal(caption().querySelector('strong').textContent, '小时活跃度');
  assert.match(caption().querySelector('.usage-activity-meta').textContent, /个小时有记录/);
  for (const label of ['每日 Token', 'Token 构成', '缓存命中率']) {
    toolbar.querySelector('[data-chart-step="1"]').click();
    assert.equal(toolbar.querySelectorAll('.usage-activity-title:not([inert])').length, 1);
    assert.equal(caption().querySelector('strong').textContent, label);
    assert.equal(!!caption().querySelector('.usage-activity-meta'), label !== 'Token 构成');
  }
  for (let i = 0; i < 3; i++) toolbar.querySelector('[data-chart-step="-1"]').click();
  assert.equal(caption().querySelector('strong').textContent, '小时活跃度');
  host.shadowRoot.querySelector('[data-chart-step="1"]').click();
  const daily = () => caption().querySelector('.usage-activity-meta').textContent;
  assert.match(daily(), /500/);
  entry.click();
  const newer = {...data, updatedAt: now + 5, tokenBuckets:[{start:sampleTime,totalTokens:875}]};
  render(host, newer, false);
  renderCharts(host, newer, false, true);
  assert.match(daily(), /500/, 'do not rebuild the hidden slides during a history refresh');
  host.shadowRoot.querySelector('[data-history-close]').click();
  assert.match(daily(), /875/, 'back displays the new daily total without waiting for another usage event');
  entry.click();
  renderCharts(host, newer, false, false);
  host.shadowRoot.querySelector('[data-history-close]').click();
  assert.equal(host.shadowRoot.querySelector('.usage-activity'), null, 'back respects a disabled chart setting');

  // Monday to Sunday in local time. Counts reflect occupied slots, not
  // wall-clock duration, token magnitude, or the number of calls in a slot.
  const chartNow = +new Date(2026, 11, 20, 23, 30);
  w.Date.now = () => chartNow;
  const bucket = (day, hour, totalTokens = 10) => ({start: +new Date(2026, 11, 14 + day, hour), totalTokens});
  const repeated = (days, hours) => days.flatMap(day => hours.map(h => bucket(day,h)));
  const titleNodes = () => [...host.shadowRoot.querySelectorAll('.usage-activity-footer [data-title]')];
  const badgeKey = 'codex-usage-monitor-badges-v1';
  let revision = 0;
  const profileTitles = (tokenBuckets, english = false, profile) => {
    w.localStorage.removeItem(badgeKey);
    renderCharts(host, {updatedAt: ++revision, tokenBuckets}, english, true, profile);
    return titleNodes().map(node => node.textContent.trim());
  };
  const titles = (buckets, english) => profileTitles(buckets, english).slice(0, 2);
  const three = [0,1,2], five = [0,1,2,3,4], allDays = [...five,5,6];
  assert.deepEqual(profileTitles([]), ['探索中','探索中','探索中','探索中']);
  assert.deepEqual(titles([...repeated(three, [22]), ...repeated(allDays,[0]).map(b => ({...b,totalTokens:0})),
    bucket(-1,0), bucket(7,1), bucket(0,22), bucket(0,22,99999999)]), ['探索中','探索中']);
  assert.deepEqual(titles(repeated(five,[9,10,11,13,14,16,17])), ['标准打工人','朝九晚五']);
  const slot = index => host.shadowRoot.querySelector(`[data-activity-slot="${index}"]`);
  assert.match(slot(0).title, /00:00-01:00\n无采集记录$/);
  assert.match(slot(13).title, /13:00-14:00\n10 Token$/);
  slot(13).dispatchEvent(new w.MouseEvent("mouseover", { bubbles: true }));
  assert.match(host.shadowRoot.querySelector(".usage-activity-detail").textContent, /13:00-14:00 · 10 Token$/);
  const nights = [...repeated(three,[22,23]), ...repeated([1,2,3],[0,1])];
  assert.equal(titles(nights)[0], '夜猫子');
  const [schedule, rhythm] = titleNodes();
  const tipFor = node => host.shadowRoot.getElementById(node.getAttribute('aria-describedby'));
  assert.equal(tipFor(schedule).getAttribute('role'), 'tooltip');
  assert.match(tipFor(schedule).textContent,/3 个夜间时段/);
  assert.match(tipFor(schedule).textContent,/22:00–02:00/);
  assert.match(tipFor(rhythm).textContent,/工作节奏/);
  for (const node of [schedule, rhythm]) assert.equal(tipFor(node).querySelector('small'), null);
  assert.ok(!schedule.closest('[aria-hidden="true"]'), 'titles stay outside the decorative legend');
  schedule.focus();
  assert.deepEqual(titles(repeated(allDays,[22,23]), true), ['Night owl','Perfect week']);
  assert.equal(host.shadowRoot.querySelector('.usage-activity-title:not([inert]) strong').textContent, 'Hourly activity');
  assert.equal(host.shadowRoot.querySelector('.usage-chart-greeting').textContent.trim(), 'Happy New Year!');
  assert.equal(host.shadowRoot.activeElement, titleNodes()[0], 'a data refresh retains focus on the same dimension');
  assert.match(tipFor(titleNodes()[0]).textContent, /22:00–02:00/);
  for (const node of titleNodes().slice(0,2)) assert.equal(tipFor(node).querySelector('small'), null);
  assert.match(tipFor(titleNodes()[1]).textContent, /Work rhythm/);
  const hour = host.shadowRoot.querySelector('[data-activity-slot="22"]');
  hour.focus();
  assert.match(host.shadowRoot.querySelector('.usage-activity-detail').textContent, /22:00-23:00 · 10 Token$/);
  assert.match(slot(23).title, /23:00-24:00\n10 Token$/);
  assert.equal(titleNodes().length, 4);
  assert.equal(host.shadowRoot.querySelectorAll('[data-activity-slot][tabindex="0"]').length, 1);
  assert.equal(host.shadowRoot.querySelectorAll('.usage-chart-slide[inert] [data-title]').length, 0);
  for (const [hours, name] of [
    [[2,3], '修仙选手'], [[5,6], '晨型选手'], [[12,13], '午休卷王'], [[18,19], '下班才是开始'],
    [[0,1,2,3,4], '美式作息'], [Array.from({length:16},(_,i)=>i), '全天候选手'],
  ]) assert.equal(titles(repeated(three,hours))[0], name);
  assert.deepEqual(titles(repeated(three,[14,16])), ['标准打工人','摸鱼大师']);
  assert.equal(titles([bucket(0,6),bucket(0,7),bucket(1,12),bucket(1,13),bucket(2,18),bucket(2,19)])[0], '随缘玩家');
  assert.equal(titles([...repeated(three,[10]),...repeated([5,6],[8,9,10,11])])[1], '周末战士');
  assert.equal(titles(repeated([...five,5],[9,21]))[1], '996 选手');
  assert.equal(titles(repeated(three,[14,15,16,17]))[1], '马拉松选手');
  assert.equal(titles([...repeated([0,1,2,3],[19,20]),bucket(0,21,500)])[1], '爆发型选手');
  assert.equal(titles(repeated(three,[10,11]))[1], '佛系玩家');
  assert.equal(titles(repeated(three,[10,11,12]))[1], '稳步推进');
  assert.notEqual(titles([...repeated(three,[14,15,16,17]),bucket(0,23,1e9)])[0], '夜猫子');
  const week = repeated(allDays,[22,23]);
  const profile = {lifetime:12_345_678_901, agents:{count:42,days:6,peak:12}};
  const groupLabel = () => host.shadowRoot.querySelector('.usage-titles').getAttribute('aria-label');
  assert.deepEqual(profileTitles(week, false, profile), ['夜猫子','全勤劳模','Token 黑洞','Agent 军团指挥官']);
  assert.equal(groupLabel(), '用量称号');
  assert.match(tipFor(titleNodes()[2]).textContent, /123\.46亿/);
  assert.match(tipFor(titleNodes()[3]).textContent, /42 个子 Agent.*6 天.*12 个/);
  assert.match(tipFor(titleNodes()[3]).querySelector('small').textContent, /含嵌套任务。$/);
  assert.deepEqual(profileTitles(week, true, profile), ['Night owl','Perfect week','Token vortex','Agent chief']);
  assert.equal(groupLabel(), 'Usage badges');
  assert.match(tipFor(titleNodes()[3]).querySelector('small').textContent, /including nested ones\.$/);
  for (const [n, name] of [[1,'初出茅庐'],[1e6,'精打细算'],[1e7,'火力全开'],[5e7,'Token 巨鲸']]) {
    assert.equal(profileTitles([bucket(0,12,n),bucket(-1,12,1e9),bucket(7,12,1e9)],false,{lifetime:1e8-1})[2],name);
  }
  for (const [lifetime, name] of [[1e8,'Token 富豪'],[1e9,'亿万富翁'],[1e10,'Token 黑洞']]) {
    assert.equal(profileTitles([],false,{lifetime})[2],name);
  }
  for (const [count, peak, name] of [[0,0,'独行侠'],[1,1,'团队协作'],[4,4,'项目经理'],
    [5,5,'多线程大脑'],[12,6,'AI 工厂厂长'],[30,15,'Agent 军团指挥官']]) {
    assert.equal(profileTitles(week,false,{agents:{count,days:peak ? count / peak : 0,peak}})[3],name);
  }
  assert.equal(profileTitles(week,false,{agents:null})[3],'探索中');
  w.localStorage.removeItem(badgeKey);
  const sameHistory = {updatedAt:revision, tokenBuckets:week};
  titleNodes()[3].focus();
  renderCharts(host,sameHistory,false,true,profile);
  assert.equal(host.shadowRoot.activeElement,titleNodes()[3]);
  assert.match(titleNodes()[3].textContent,/Agent 军团指挥官/);
  entry.click();
  render(host,sameHistory,false);
  renderCharts(host,sameHistory,false,true,{...profile,lifetime:1e8});
  host.shadowRoot.querySelector('[data-history-close]').click();
  assert.match(titleNodes()[2].textContent,/Token 富豪/);

  // Pick the strongest qualifying time band, but keep the runner-up in the tooltip.
  assert.equal(titles(repeated(five,[9,10,11,14,15,16,22,23]))[0], '标准打工人');
  assert.match(tipFor(titleNodes()[0]).textContent, /夜猫子/);
  assert.deepEqual(titles(repeated(allDays,[13,14,15,16,17,22])), ['午后起飞','连招大师']);
  assert.equal(titles(repeated(five,[8,9]))[0], '早八战士');
  assert.equal(titles(repeated(five,[6,22]))[0], '早晚双修');
  assert.equal(titles(Array.from({length:24},(_,h)=>bucket(h%7,h)))[0], '钟点收集家');
  assert.equal(titles(repeated(five,[10,11,17,18]))[1], '梅开二度');
  const relay = [...repeated([0,2,4,6],[23]), ...repeated([1,3,5],[0])];
  assert.equal(titles(relay)[1], '跨日接力');
  assert.notEqual(titles([...relay.slice(0,-1),bucket(5,1)])[1], '跨日接力', '01:00 is not adjacent to 23:00');

  const dailyHundredM = allDays.map(day => bucket(day,14,1e8));
  const company = {lifetime:1e10, agents:{count:192,days:7,peak:66}};
  assert.deepEqual(profileTitles(dailyHundredM,false,company).slice(2), ['日更一亿','一人公司']);
  assert.match(tipFor(titleNodes()[2]).textContent, /Token 黑洞/);
  assert.deepEqual(profileTitles(dailyHundredM,true,company).slice(2), ['100M a day','One-person firm']);
  const nearMiss = [...dailyHundredM.slice(0,-1),bucket(6,14,1e8-1)];
  assert.equal(profileTitles(nearMiss,false,company)[2], '亿级暴击');
  assert.match(tipFor(titleNodes()[2]).textContent,/12\/14 14:00/);
  for (const [amount,name] of [[1e8,'亿点点'],[5e8,'算力巨鳄'],[1e9,'十亿吞金兽']]) {
    const spread = Array.from({length:20},(_,i)=>bucket(i%5,9+Math.floor(i/5),amount/20));
    assert.equal(profileTitles(spread,false,company)[2],name);
  }
  const burst = n => [bucket(0,12,n), ...repeated([1,2],[10,11,12]).map(b=>({...b,totalTokens:100_000}))];
  assert.equal(profileTitles(burst(900_000))[2],'一发入魂');
  assert.notEqual(profileTitles(burst(899_999))[2],'一发入魂');
  for (const [count,days,peak,name] of [
    [100,5,25,'百团大战'], [90,3,50,'撒豆成兵'], [1000,6,200,'千军万马'], [7,7,1,'每日一召'],
    [12,3,9,'一键摇人'], [2,1,2,'左右护法'], [3,1,3,'三剑客'],
  ]) {
    assert.equal(profileTitles(week,false,{agents:{count,days,peak}})[3], name);
  }

  // Keep the same browser-local history through refreshes, renderer replacement
  // and new side panels. All fixtures below use local dates, not elapsed hours.
  const rolling = Array.from({length:19},(_,i)=>i).flatMap(day =>
    [13,14,15,16,17,22].map(h => bucket(day,h,h === 14 ? 2e8 : 10)));
  const show = (day, tokenBuckets, profile, {hour=23,english=false,panel=host}={}) => {
    w.Date.now = () => +new Date(2026,11,14 + day,hour,30);
    w.__CODEX_USAGE_MONITOR_MODULES__.history.renderCharts(panel,{updatedAt:++revision,tokenBuckets},english,true,profile);
    return [...panel.shadowRoot.querySelectorAll('[data-title]')].map(n=>n.textContent.trim());
  };
  const tip = index => tipFor(titleNodes()[index]).textContent;
  w.localStorage.removeItem(badgeKey);
  const initial = show(6,rolling,company);
  assert.deepEqual(initial,['午后起飞','连招大师','日更一亿','一人公司']);
  assert.ok(w.localStorage.getItem(badgeKey));
  assert.match(tip(1),/全勤劳模/);
  assert.doesNotMatch(tip(1),/马拉松选手/);
  for (const title of ['亿级暴击','十亿吞金兽','Token 黑洞']) assert.ok(tip(2).includes(title),title);
  assert.doesNotMatch(tip(2),/算力巨鳄|亿点点|Token 巨鲸|亿万富翁|Token 富豪/);
  for (const title of ['撒豆成兵','百团大战']) assert.ok(tip(3).includes(title),title);
  assert.doesNotMatch(tip(3),/项目经理|Agent 军团指挥官|AI 工厂厂长|多线程大脑/);
  assert.deepEqual(show(6,rolling,company),initial);
  assert.deepEqual(show(7,rolling,company,{english:true}).slice(2),['100M a day','One-person firm']);
  const side = w.document.body.appendChild(w.document.createElement('div'));
  side.dataset.open = 'true';
  side.dataset.sideChat = 'true';
  side.attachShadow({mode:'open'}).innerHTML = '<div class="usage-columns"></div>';
  assert.deepEqual(show(8,rolling,company,{panel:side}),initial);
  const thirdDay = show(8,rolling,company);
  assert.deepEqual(thirdDay,initial);
  const next = show(9,rolling,company,{hour:22});
  assert.notEqual(next[3],initial[3],'three local dates elapsed even before 72 hours');
  w.eval(historyScript);
  assert.deepEqual(show(9,rolling,company,{panel:side}),next);
  assert.deepEqual(show(10,rolling,company),next);
  const third = show(12,rolling,company);
  assert.deepEqual(new Set([initial[3],next[3],third[3]]),new Set(['一人公司','撒豆成兵','百团大战']));
  const fourth = show(15,rolling,company);
  assert.equal(fourth[3],initial[3],'after every candidate has appeared, display the least recent one');
  assert.deepEqual(new Set([initial,next,third,fourth].map(a=>a[2])),new Set(['日更一亿','亿级暴击','十亿吞金兽','Token 黑洞']));
  assert.equal(show(15,rolling,{agents:{count:2,days:1,peak:2}})[3],'左右护法','switch immediately on lost eligibility');
  side.remove();

  const complete = rolling.filter(b => b.start <= chartNow);
  const six = {count:126,days:6,peak:30};
  w.localStorage.removeItem(badgeKey);
  show(6,complete,company);
  const midnight = show(7,complete,{agents:{...six,previous:company.agents}},{hour:0});
  assert.deepEqual(midnight.slice(1),['连招大师','日更一亿','一人公司']);
  for(const i of [1,2,3]) assert.match(tip(i),/截至昨日/);
  assert.equal(host.shadowRoot.querySelectorAll('[data-activity-slot]').length,168);
  assert.equal(host.shadowRoot.querySelectorAll('[data-activity-slot]:not([data-level="missing"]):not([data-level="future"])').length,36,
    'the grace window never adds an eighth day to the live heatmap');
  const expired = show(8,complete,{agents:{count:105,days:5,peak:30,previous:six}},{hour:0});
  for(const i of [1,2,3]) assert.notEqual(expired[i],midnight[i],'missing yesterday expires the grace period');

  w.localStorage.removeItem(badgeKey);
  const dailyAgent = {count:7,days:7,peak:1};
  show(6,week,{agents:dailyAgent});
  const sixAgents = {count:6,days:6,peak:1};
  const grace = show(7,week,{agents:{...sixAgents,previous:dailyAgent}},{hour:0});
  assert.equal(grace[1],'全勤劳模');
  assert.equal(grace[3],'每日一召');
  for(const i of [1,3]) assert.match(tip(i),/截至昨日/);
  const back = show(7,[...week,bucket(7,1)],{agents:{...dailyAgent,previous:dailyAgent}},{hour:1});
  for(const i of [1,3]) {
    assert.equal(back[i],grace[i]);
    assert.doesNotMatch(tip(i),/截至昨日/,'today now qualifies in its own right');
  }
  const missed = show(9,[...week,bucket(7,1)],{agents:{count:5,days:5,peak:1,previous:sixAgents}},{hour:0});
  for(const i of [1,3]) assert.notEqual(missed[i],grace[i]);

  // An existing value can remain readable while writes fail due to a full store.
  w.localStorage.removeItem(badgeKey);
  const write = w.Storage.prototype.setItem;
  w.Storage.prototype.setItem = () => { throw new w.DOMException('Full','QuotaExceededError'); };
  try {
    assert.equal(show(6,rolling,company)[3], '一人公司');
    const alternate = show(9,rolling,company)[3];
    assert.notEqual(alternate, '一人公司');
    assert.equal(show(10,rolling,company)[3], alternate);
  } finally { w.Storage.prototype.setItem = write; }
  show(12,rolling,company);
  assert.ok(w.localStorage.getItem(badgeKey));

  renderCharts(host, null, false, false);
  assert.equal(titleNodes().length,0);
  w.Date.now = Date.now;
  dom.window.close();
  console.log('Usage history persistence, dedup, retention, quota freshness and chart interaction tests passed.');
} finally {await fs.rm(temp,{recursive:true,force:true});}
