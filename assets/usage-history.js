(() => {
  const registry = window.__CODEX_USAGE_MONITOR_MODULES__ ||= {};
  const num = v => typeof v === "number" && Number.isFinite(v);
  const esc = v => String(v).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const compact = n => new Intl.NumberFormat(undefined,{notation:"compact",maximumFractionDigits:1}).format(n);
  const tokenDetail = (n, english) => english ? n.toLocaleString()
    : n >= 100000000 ? `${(n / 100000000).toFixed(2)}亿`
      : n >= 10000 ? `${Math.round(n / 10000)}万` : String(Math.round(n));
  const dateLabel = (at, hourly) => new Date(at).toLocaleString(undefined, hourly ? {hour:"2-digit",minute:"2-digit"} : {month:"2-digit",day:"2-digit"});
  const css = `.usage-history-button{font:inherit;color:inherit;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:transparent;border-radius:6px;padding:5px 9px;cursor:pointer;min-height:28px}
    .usage-history-button:hover,.usage-history-button[aria-pressed="true"]{background:color-mix(in srgb,currentColor 10%,transparent)}
    .usage-history-button:focus-visible,.usage-history-chart [tabindex]:focus-visible{outline:2px solid #3b82f6;outline-offset:2px}
    .usage-history-panel{width:100%;font-size:11px;line-height:1.5;color:#334155}
    .usage-history-header,.usage-history-controls,.usage-history-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px}
    .usage-history-controls{justify-content:flex-start}.usage-history-header strong{font-size:14px}.usage-history-caption{font-size:10px;opacity:.72;margin:5px 0}
    .usage-history-card{border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:8px;padding:10px;margin-top:8px}
    .usage-history-chart{display:block;width:100%;height:108px;overflow:visible}.usage-history-chart text{fill:currentColor;font:9px system-ui}
    .usage-history-detail{min-height:30px;font-variant-numeric:tabular-nums;font-size:10px;margin-top:3px;overflow-wrap:anywhere}
    .usage-history-grid{stroke:currentColor;opacity:.12;stroke-dasharray:2 4}.usage-history-bar{fill:#3b82f6}.usage-history-line{stroke:#16a085;stroke-width:2;fill:none}.usage-history-dot{fill:#16a085}
    @media(prefers-color-scheme:dark){.usage-history-panel{color:#e2e8f0}.usage-history-bar{fill:#75a7fa}.usage-history-line{stroke:#62cfb5}.usage-history-dot{fill:#62cfb5}}
    :host([data-history-open="true"]) .usage-columns{display:none}
    .usage-history-empty{padding:26px 4px;opacity:.7;text-align:center}.usage-history-reset{stroke:currentColor;opacity:.45;stroke-dasharray:3 3}
    :host([data-history-open="true"]) .usage-activity{display:none}
    .usage-activity{--activity-0:#eee9f8;--activity-1:#d4c8ee;--activity-2:#ad97db;--activity-3:#8163b9;--activity-4:#50318a;
      --activity-missing:#e8e6ee;--activity-stripe:#d1cedc;box-sizing:border-box;width:100%;margin-top:10px;
      padding:9px 10px;border:1px solid color-mix(in srgb,currentColor 15%,transparent);border-radius:8px;font-size:11px;line-height:1.5}
    .usage-chart-toolbar{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:10px;margin-bottom:6px}
    [data-chart-heading]{padding-inline-end:10px;border-inline-end:1px solid color-mix(in srgb,currentColor 42%,transparent);line-height:1.1;white-space:nowrap}
    .usage-chart-titles{display:grid;align-items:center}
    .usage-chart-greeting{display:none}
    @container (min-width:540px){
      .usage-chart-toolbar{display:flex}
      .usage-chart-titles{flex:1;min-width:0}
      .usage-chart-greeting{display:flex;align-items:center;gap:5px;margin-right:5px;font-weight:600;white-space:nowrap;color:light-dark(#b54b37,#ffad92)}
    }
    @container (max-width:589px){.usage-chart-greeting:lang(en){display:none}}
    .usage-chart-nav{display:flex;align-items:center;gap:6px;white-space:nowrap;font-variant-numeric:tabular-nums}
    .usage-chart-nav button{min-height:24px;min-width:26px;padding:1px 4px;font-size:14px;line-height:1}
    .usage-chart-nav button[aria-disabled="true"]{opacity:.35;cursor:default}
    .usage-chart-track{display:grid;grid-template-areas:"chart"}
    .usage-chart-slide{grid-area:chart;display:flex;flex-direction:column;min-width:0;padding:2px 2px 6px;box-sizing:border-box}
    .usage-chart-slide[inert],.usage-activity-title[inert]{visibility:hidden}
    .usage-chart-slide .usage-activity-detail{min-height:16px;margin-top:auto;padding-top:5px}
    .usage-stat-columns{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;align-items:end;margin-top:10px;position:relative}
    .usage-stat-column{appearance:none;min-width:0;background:none;border:0;color:inherit;font:inherit;cursor:pointer;padding:0;text-align:center}
    .usage-stat-column:focus-visible{outline:1px solid currentColor;outline-offset:-1px;border-radius:3px}
    .usage-stat-column i{display:flex;height:110px;align-items:end;justify-content:center;border-bottom:1px solid color-mix(in srgb,currentColor 16%,transparent)}
    .usage-stat-column b{display:block;width:56%;max-width:34px;background:var(--activity-3);border-radius:3px 3px 0 0}
    .usage-stat-column b[data-level="missing"]{height:3px;border-radius:0}
    .usage-stat-date{font-size:10px;opacity:.76;display:block;margin-top:4px;white-space:nowrap}
    .usage-cache-plot{height:110px;position:relative;margin-top:10px;background:repeating-linear-gradient(to bottom,color-mix(in srgb,currentColor 14%,transparent) 0 1px,transparent 1px 25%)}
    .usage-cache-plot svg{position:absolute;inset:0;width:100%;height:100%;color:#14836e}
    .usage-cache-plot path{stroke:currentColor;stroke-width:2;vector-effect:non-scaling-stroke;fill:none}
    .usage-cache-plot circle{fill:currentColor}
    .usage-cache-plot .usage-stat-columns{height:100%;margin:0;align-items:stretch}
    .usage-cache-plot .usage-stat-column:hover{background:color-mix(in srgb,currentColor 6%,transparent)}
    .usage-cache-plot + .usage-stat-columns{margin-top:0;text-align:center}
    .usage-token-composition{display:flex;height:13px;margin-top:13px;border-radius:4px;overflow:hidden;background:var(--activity-missing)}
    .usage-token-cached{background:var(--activity-3)}.usage-token-input{background:#368fb1}.usage-token-output{background:#d29531}
    .usage-token-parts{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 12px;margin:10px 0;font-variant-numeric:tabular-nums}
    .usage-token-parts dd{margin:0;text-align:right}.usage-token-parts i{display:inline-block;width:7px;height:7px;border-radius:2px;margin-right:5px}
    @media(prefers-color-scheme:dark){.usage-cache-plot svg{color:#75d0b9}}
    .usage-activity-title{grid-area:1/1;display:flex;flex-wrap:wrap;align-items:baseline;gap:0 9px;min-width:0}
    .usage-activity-meta,.usage-activity-key{opacity:.76}
    .usage-activity-grid{display:grid;gap:3px;margin-top:5px;padding:3px 2px}
    .usage-activity-row{display:grid;grid-template-columns:28px repeat(24,minmax(0,1fr));align-items:center;gap:2px}
    .usage-activity-axis{font-size:9px;text-align:center;opacity:.72}
    .usage-activity-axis span:nth-child(2){text-align:left}.usage-activity-axis span:last-child{justify-self:end}
    .usage-activity-day{font-size:10px;font-variant-numeric:tabular-nums}
    .usage-activity-cell,.usage-activity-sample{border-radius:2px;border:0}
    .usage-activity-cell{appearance:none;width:100%;min-width:0;height:11px;padding:0;cursor:pointer}
    .usage-activity-cell:hover,.usage-activity-cell:focus-visible{outline:1px solid currentColor;outline-offset:1px}
    .usage-activity [data-level="0"]{background:var(--activity-0)}.usage-activity [data-level="1"]{background:var(--activity-1)}
    .usage-activity [data-level="2"]{background:var(--activity-2)}.usage-activity [data-level="3"]{background:var(--activity-3)}
    .usage-activity [data-level="4"]{background:var(--activity-4)}
    .usage-activity [data-level="missing"]{background:repeating-linear-gradient(135deg,var(--activity-missing) 0 3px,var(--activity-stripe) 3px 4px)}
    .usage-activity [data-level="future"]{background:transparent;border:1px dotted color-mix(in srgb,currentColor 20%,transparent)}
    .usage-activity{container-type:inline-size}
    .usage-activity-footer{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin-top:4px;padding-right:2px}
    .usage-activity-legend{font-size:10px;max-width:100%}
    .usage-activity-legend::after{content:attr(data-hint);display:block;visibility:hidden;height:0;overflow:hidden}
    .usage-activity-key{display:flex;align-items:center;gap:4px;white-space:nowrap}
    .usage-activity-sample{display:inline-block;width:8px;height:8px}.usage-activity-sample[data-level="missing"]{margin-left:4px}
    .usage-titles{position:relative;display:grid;grid-template-columns:repeat(4,max-content);justify-items:end;
      gap:6px;margin-left:auto;text-align:left}
    .usage-title-pair{display:flex;--ink:#6341a2}
    .usage-title{display:inline-flex;align-items:center;gap:4px;cursor:help;white-space:nowrap;
      font:inherit;font-size:10px;font-weight:600;line-height:16px;padding:1px 7px;border-radius:6px;
      color:var(--ink);background:color-mix(in srgb,currentColor 9%,transparent)}
    .usage-title-pair[data-kind="rhythm"]{--ink:#087263}
    .usage-title-pair[data-kind="tokens"]{--ink:#955108}
    .usage-title-pair[data-kind="agents"]{--ink:#205caa}
    .usage-title svg{width:12px;height:12px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
    .usage-title:hover,.usage-title:focus-visible{outline:1px solid currentColor;outline-offset:1px}
    .usage-title-tip{display:none;position:absolute;z-index:2;left:50%;transform:translateX(-50%);bottom:calc(100% + 5px);pointer-events:none;
      box-sizing:border-box;width:min(256px,96cqi);padding:8px 10px;border-radius:8px;font-size:11px;line-height:1.55;
      color:CanvasText;background:Canvas;border:1px solid color-mix(in srgb,currentColor 18%,transparent);
      box-shadow:0 3px 12px rgba(0,0,0,.14);overflow-wrap:anywhere}
    .usage-title-tip strong{display:block;margin-bottom:3px;color:var(--ink)}
    .usage-title-tip small{display:block;opacity:.8;font-size:10px;margin-top:4px}
    .usage-earned{display:block;margin-top:6px;padding-top:5px;border-top:1px solid color-mix(in srgb,currentColor 14%,transparent);font-size:10px}
    .usage-earned b{color:var(--ink)}.usage-earned>span{display:flex;gap:6px;justify-content:space-between}
    .usage-earned>span>span:last-child{text-align:right;opacity:.8;font-variant-numeric:tabular-nums}
    .usage-title:hover + .usage-title-tip,.usage-titles:not(:has(.usage-title:hover)) .usage-title:focus-visible + .usage-title-tip{display:block}
    @container (max-width:440px){
      .usage-chart-toolbar{font-size:10px;gap:6px}
      [data-chart-heading]{padding-inline-end:6px}
      .usage-activity-title,.usage-chart-nav{column-gap:5px}
      .usage-activity-meta{font-size:9px}
      .usage-title{padding-inline:4px;gap:3px}
      .usage-titles{gap:4px}
      .usage-title-tip{left:auto;right:0;transform:none}
    }
    @container (max-width:310px){
      [data-chart-heading]{padding:0;border:0}
      .usage-chart-nav{grid-column:3}
      .usage-chart-titles{grid-area:2/1/3/-1}
    }
    @container (max-width:410px){.usage-titles[lang="en"]{grid-template-columns:repeat(2,max-content)}}
    @container (max-width:369px){.usage-titles{grid-template-columns:repeat(2,max-content)}}
    @media(prefers-color-scheme:dark){.usage-title-pair{--ink:#cbb3ff}.usage-title-pair[data-kind="rhythm"]{--ink:#78dbc7}
      .usage-title-pair[data-kind="tokens"]{--ink:#ffbf70}.usage-title-pair[data-kind="agents"]{--ink:#8fc0ff}}
    @media(forced-colors:active){.usage-title{outline:1px solid CanvasText}}
    .usage-activity-detail{margin:5px 0 0;font-size:10px;font-variant-numeric:tabular-nums}
    @media(prefers-color-scheme:dark){.usage-activity{--activity-0:#353041;--activity-1:#52446f;--activity-2:#7960a5;
      --activity-3:#ad91d9;--activity-4:#d5bffd;--activity-missing:#312e38;--activity-stripe:#494455}}
    @media(max-height:700px){.usage-stat-column i,.usage-cache-plot{height:84px}.usage-activity-cell{height:9px}}
  `;
  const activityHours = Array.from({ length: 24 }, (_, hour) => hour);

  function dailyRows(data, now) {
    const today = new Date(now);
    const rows = Array.from({ length: 8 }, (_, index) => ({
      day: new Date(today.getFullYear(), today.getMonth(), today.getDate() - 7 + index),
      values: Array(24).fill(null),
      buckets: [],
    }));
    const byDay = new Map(rows.map(row => [+row.day, row]));
    for (const bucket of Array.isArray(data?.tokenBuckets) ? data.tokenBuckets : []) {
      if (!num(bucket?.start) || bucket.start < +rows[0].day || bucket.start > now
        || !num(bucket.totalTokens) || bucket.totalTokens < 0) continue;
      const at = new Date(bucket.start);
      const row = byDay.get(+new Date(at.getFullYear(), at.getMonth(), at.getDate()));
      if (!row) continue;
      const hour = at.getHours();
      row.values[hour] = (row.values[hour] ?? 0) + bucket.totalTokens;
      row.buckets.push(bucket);
    }
    return rows;
  }

  // All windows share one local record of badge IDs and local calendar dates.
  // Read it when rendering the heatmap, and write once only when a choice changes.
  const rotationKey = "codex-usage-monitor-badges-v1";
  let unsavedRotation = null;
  function badgeRotation(day, visible) {
    const today = Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / 86400000;
    let state;
    try { state = unsavedRotation || JSON.parse(localStorage.getItem(rotationKey) || "{}"); }
    catch { state = {}; }
    if (!state || typeof state !== "object" || Array.isArray(state)) state = {};
    let changed = false;
    function choose(key, options) {
      if (!options.length) return null;
      const old = state[key];
      const seen = old?.seen && typeof old.seen === "object" ? old.seen : {};
      const current = options.find(item => item.id === old?.id);
      const valid = n => Number.isInteger(n) && n > 0 && n <= today;
      if (current && valid(old.since) && (today - old.since < 3 || options.length === 1)) return current;
      const last = item => valid(seen[item.id]) ? seen[item.id] : -1;
      const pool = options.filter(item => item !== current || options.length === 1);
      const pick = pool.reduce((best,item) => last(item) < last(best) ? item : best);
      if (visible) {
        state[key] = { id:pick.id, since:today, seen:{ ...seen, [pick.id]:today } };
        changed = true;
      }
      return pick;
    }
    function save() {
      if (!changed) return;
      try { localStorage.setItem(rotationKey, JSON.stringify(state)); unsavedRotation = null; }
      catch { unsavedRotation = state; }
    }
    return { choose, save };
  }

  function activityTitles(rows, previousDay, visible, english, text, { lifetime, agents } = {}) {
    // Count occupied clock hours. The extra date is used only for streaks.
    function summarize({ day, values }) {
      const hours = activityHours.filter(h => values[h] > 0);
      let run = 0, longest = 0;
      for (const h of activityHours) {
        run = values[h] > 0 ? run + 1 : 0;
        longest = Math.max(longest, run);
      }
      return { hours, longest, weekday: day.getDay() !== 0 && day.getDay() !== 6,
        tokens: hours.reduce((n,h) => n + values[h], 0) };
    }
    const rotation = badgeRotation(rows[6].day, visible);
    const days = rows.map(summarize);
    const prior = [summarize(previousDay), ...days.slice(0,6)];
    const active = days.filter(d => d.hours.length);
    const slots = active.reduce((n,d) => n + d.hours.length, 0);
    const count = test => active.filter(test).length;
    const pct = n => Math.round(100*n/slots) + "%";
    const enough = active.length >= 3 && slots >= 6;
    const pending = text(`近 7 天有 ${active.length} 天、${slots} 个小时记录到用量。至少需要 3 天、6 个不同的小时才能判断。`,
      `Usage in ${slots} hourly slots across ${active.length} days. At least 6 slots across 3 days are needed.`);
    const grace = text("截至昨日的 7 天", "7 days through yesterday");
    const amount = n => tokenDetail(n, english).replace(/\.00亿$/, "亿");
    const item = (id, name, detail, fact, symbol, note) => ({id, name, detail, fact, symbol, note});
    const dayCount = n => text(`${n} 天`, `${n} days`);

    function schedule() {
      const choices = [];
      if (!enough) return choices;
      if (new Set(active.flatMap(d => d.hours)).size === 24) choices.push(item("clock", text("钟点收集家","Clock collector"),
        text("把近 7 天的记录叠在一起，24 个钟点全都点亮了。","All 24 hours of the clock lit up across the week."), "24/24"));
      const full = count(d => d.hours.length >= 16);
      if (full >= 3) choices.push(item("full", text("全天候选手","All-rounder"),
        text(`有 ${full} 天的用量分布在至少 16 个不同小时。`,`Usage spanned at least 16 distinct hours on ${full} days.`), dayCount(full)));
      const split = count(d => d.hours.some(h => h >= 5 && h < 9) && d.hours.at(-1) >= 22);
      if (split >= 4) choices.push(item("split", text("早晚双修","Dawn to dusk"),
        text(`有 ${split} 天在 05:00–09:00 和 22:00 以后都有记录。`,`Active at 05:00–09:00 and from 22:00 on ${split} days.`), dayCount(split)));
      const periods = [
        [22, 6, .60, text("美式作息", "Night shift")],
        [2, 5, .20, text("修仙选手", "Up till dawn")],
        [22, 2, .20, text("夜猫子", "Night owl")],
        [8, 10, .40, text("早八战士", "8 AM club"), false, 4],
        [5, 9, .30, text("晨型选手", "Early bird")],
        [12, 14, .25, text("午休卷王", "Lunch sprinter")],
        [13, 18, .40, text("午后起飞", "Afternoon ace"), false, 4],
        [18, 22, .35, text("下班才是开始", "After hours")],
        [9, 18, .55, text("标准打工人", "Office regular"), true],
      ];
      const matches = [];
      for (const [from, to, share, name, weekdays, minimum = 3] of periods) {
        if (from === 22 && to === 6 && (count(d => d.hours.some(h => h >= 22 || h < 2)) < 3
          || count(d => d.hours.some(h => h >= 2 && h < 6)) < 3)) continue;
        const dates = new Set();
        let hits = 0;
        days.forEach(({hours, weekday}, i) => {
          if (weekdays && !weekday) return;
          for (const h of hours) {
            if (from < to ? h >= from && h < to : h >= from || h < to) {
              dates.add(from > to && h < to ? i - 1 : i);
              hits++;
            }
          }
        });
        if (dates.size < minimum || hits / slots < share) continue;
        const range = [from, to].map(h => String(h).padStart(2, "0") + ":00").join("–");
        const unit = weekdays ? "个工作日" : from > to ? "个夜间时段" : "天";
        const symbol = from === 22 || from === 2 ? "moon" : from === 13 ? "plane" : from === 5 || from === 8 ? "sun" : null;
        matches.push({ hits, choice:item(`period-${from}-${to}`, name, text(
          `${range} 的用量覆盖 ${dates.size} ${unit}。共 ${slots} 个小时有记录，其中 ${hits} 个在这个时段，占 ${pct(hits)}。`,
          `Usage during ${range} on ${dates.size} ${weekdays ? "weekdays" : from > to ? "nights" : "days"}. That’s ${hits} of ${slots} active hours (${pct(hits)}).`),
          `${range} · ${pct(hits)}`, symbol) });
      }
      choices.push(...matches.sort((a,b) => b.hits - a.hits).map(m => m.choice));
      if (!choices.length) choices.push(item("free", text("随缘玩家","Free spirit"),
        text(`${active.length} 天有 ${slots} 个小时记录到用量，尚无固定的高频时段。`,`${slots} active hours across ${active.length} days, with no clear time of day.`)));
      return choices;
    }

    function rhythm() {
      const choices = [];
      if (!enough) return choices;
      const weekend = active.filter(d => !d.weekday);
      const weekendSlots = weekend.reduce((n,d) => n+d.hours.length, 0);
      if (weekend.length === 2 && weekendSlots >= slots/2) choices.push(item("weekend", text("周末战士","Weekend warrior"),
        text(`周六、周日都有用量，周末占全部活跃小时的 ${pct(weekendSlots)}。`,`Both weekend days were active and accounted for ${pct(weekendSlots)} of active hours.`),pct(weekendSlots)));
      const longDays = count(d => d.hours.some(h => h >= 6 && h <= 9) && d.hours.at(-1) >= 21);
      if (longDays >= 5 && active.length >= 6) choices.push(item("996",text("996 选手","Long days"),
        text(`${active.length} 天有用量，其中 ${longDays} 天在 06:00–10:00 和 21:00 以后都有记录。`,`Active on ${active.length} days, with morning and late evening usage on ${longDays}.`),dayCount(longDays)));
      const relays = days.slice(1).filter((d,i) => days[i].hours.at(-1) === 23 && d.hours[0] === 0).length;
      if (relays >= 3) choices.push(item("relay",text("跨日接力","Midnight relay"),
        text(`有 ${relays} 次连亮了 23 点和次日 0 点两格。`,`The 23:00 and following 00:00 slots both lit up on ${relays} nights.`),text(`${relays} 次`,`${relays} nights`)));
      const all = active.length === 7;
      const priorAll = prior.every(d => d.hours.length);
      const combos = week => week.filter(d => d.longest >= 5).length;
      const comboWeek = all && combos(days) >= 4 ? days : priorAll && combos(prior) >= 4 ? prior : null;
      if (comboWeek) {
        const best = Math.max(...comboWeek.map(d => d.longest));
        const hits = combos(comboWeek);
        choices.push(item("combo", text("连招大师","Combo master"),text(
          `连续 7 天全勤，其中 ${hits} 天至少连亮 5 格。单日最长连击为 ${best} 格。`,
          `Active all 7 days. ${hits} days with runs of 5+ slots. Best run: ${best} slots.`),
          comboWeek === prior ? grace : text(`${hits} 天连亮 5 格以上`,`${hits} days with 5+ slots`),"bolt",comboWeek === prior ? grace : null));
      }
      const breaks = count(d => d.hours.some((h,i,a) => h >= 16 && a[i-1] >= 5 && a[i-1] < 12));
      if (breaks >= 4) choices.push(item("breaks",text("梅开二度","Second wind"),
        text(`有 ${breaks} 天上午就有记录，12:00–16:00 留白，到了 16 点后又有一波。`,`On ${breaks} days, activity resumed at or after 16:00 following a midday break.`),dayCount(breaks)));
      if (all || priorAll) choices.push(item("perfect", text("全勤劳模","Perfect week"),
        text("连续 7 天都有用量，工作日和周末都没缺席。","Usage was recorded on all 7 days, including the weekend."),all ? dayCount(7) : grace,null,all ? null : grace));
      const office = count(d => d.weekday && d.hours.every(h => h >= 9 && h < 18));
      if (office >= 4 && !weekendSlots) choices.push(item("office",text("朝九晚五","Nine to five"),
        text(`${office} 个工作日的用量全部集中在 09:00–18:00，周末暂无用量记录。`,`Usage stayed within 09:00–18:00 on ${office} weekdays with no weekend usage.`),dayCount(office)));
      const runs = count(d => d.longest >= 4);
      if (!comboWeek && runs >= 3) choices.push(item("marathon",text("马拉松选手","Marathoner"),
        text(`有 ${runs} 天出现连续 4 小时或更长的用量记录。`,`At least 4 consecutive hourly slots on ${runs} days.`),dayCount(runs)));
      const volumes = active.map(d => d.tokens).sort((a,b) => b-a);
      const top = (volumes[0] + volumes[1]) / volumes.reduce((a,b) => a+b);
      if (active.length >= 4 && top >= .7) choices.push(item("sprint",text("爆发型选手","Sprinter"),
        text(`用量最高的两天贡献了近 7 天 ${Math.round(top*100)}% 的 Token。`,`The busiest two days accounted for ${Math.round(top*100)}% of recorded tokens.`),`${Math.round(top*100)}%`));
      const scattered = count(d => d.weekday && d.hours.length >= 2 && d.longest === 1);
      if (scattered >= 3) choices.push(item("scattered",text("摸鱼大师","Quick breaks"),
        text(`有 ${scattered} 个工作日分多次出现用量，记录间都隔了至少一个小时。`,`Usage appeared in non-adjacent hours on ${scattered} weekdays.`),dayCount(scattered)));
      if (slots <= 2 * active.length) choices.push(item("easy",text("佛系玩家","Easygoing"),
        text(`${active.length} 天共 ${slots} 个小时有记录，平均每个活跃日不超过 2 个小时。`,`${slots} slots across ${active.length} days, at most 2 per day on average.`),text(`日均 ${(slots/active.length).toFixed(1)} 格`,`${(slots/active.length).toFixed(1)} slots/day`)));
      if (!choices.length) choices.push(item("steady",text("稳步推进","Steady pace"),
        text(`近 7 天中有 ${active.length} 天出现用量，共覆盖 ${slots} 个小时。`,`Usage covered ${slots} hourly slots across ${active.length} of the last 7 days.`)));
      return choices;
    }

    function volume() {
      const choices = [];
      const week = active.reduce((sum, d) => sum+d.tokens, 0);
      const weekly = text(`本机近 7 天记录了 ${amount(week)} Token。`,`Locally recorded in 7 days · ${amount(week)} tokens`);
      const daily = days.every(d => d.tokens >= 1e8) ? days : prior.every(d => d.tokens >= 1e8) ? prior : null;
      if (daily) {
        const minimum = amount(Math.min(...daily.map(d => d.tokens)));
        const total = amount(daily.reduce((sum,d) => sum+d.tokens,0));
        choices.push(item("daily",text("日更一亿","100M a day"),text(
          `连续 7 天每天至少 1 亿 Token，合计 ${total}。最少的一天也有 ${minimum}。`,
          `At least 100M tokens on each of 7 days. Total: ${total}. Quietest day: ${minimum}.`),
          daily === prior ? grace : text(`最低 ${minimum}`,`Min. ${minimum}`),"medal",daily === prior ? grace : null));
      }
      const peak = Math.max(0,...rows.flatMap(row => row.values));
      if (peak >= 1e8 || (enough && week >= 1e6 && peak / week >= .6)) {
        const row = rows.find(r => r.values.includes(peak));
        const time = `${row.day.getMonth()+1}/${row.day.getDate()} ${String(row.values.indexOf(peak)).padStart(2,"0")}:00`;
        const big = peak >= 1e8;
        choices.push(item(big ? "burst":"hit",big ? text("亿级暴击","100M burst") : text("一发入魂","One big hit"),text(
          `${time} 这一格就用了 ${amount(peak)} Token，占近 7 天 ${amount(week)} 的 ${Math.round(100*peak/week)}%。`,
          `The ${time} slot alone recorded ${amount(peak)} tokens, ${Math.round(100*peak/week)}% of the 7-day total (${amount(week)}).`),
          text(`单小时 ${amount(peak)}`,`${amount(peak)} in one hour`),"bolt"));
      }
      const tier = [[1e9,"十亿吞金兽","Billion club"],[5e8,"算力巨鳄","Half a billion"],[1e8,"亿点点","Just 100M"],
        [5e7,"Token 巨鲸","Token whale"],[1e7,"火力全开","Full throttle"],[1e6,"精打细算","Token saver"],[1,"初出茅庐","Getting started"]].find(([n]) => week >= n);
      const lifetimeTier = [[1e10,"Token 黑洞","Token vortex"],[1e9,"亿万富翁","Billionaire"],[1e8,"Token 富豪","Token tycoon"]].find(([n]) => lifetime >= n);
      if (tier) {
        const [n,zh,en] = tier;
        const name = text(zh,en);
        const rule = n === 1 ? text("不足 100 万 Token。","Under 1M tokens.") : text(`本档至少 ${amount(n)} Token。`,`This tier starts at ${amount(n)} tokens.`);
        choices.push(item(`week-${n}`,name,weekly,text(`7 天 ${amount(week)}`,`${amount(week)} in 7 days`),null,rule));
      }
      if (lifetimeTier) {
        const [n,zh,en] = lifetimeTier;
        const award = item(`lifetime-${n}`,text(zh,en),text(
          `官方订阅累计使用 ${amount(lifetime)} Token，已达到 ${amount(n)} 的门槛。`,
          `Your subscription total of ${amount(lifetime)} tokens reached the ${amount(n)} tier.`),
          text(`累计 ${amount(lifetime)}`,`${amount(lifetime)} lifetime`),null,week ? weekly : null);
        if (week < 1e8 && !daily && peak < 1e8 && choices.length <= 1) choices.unshift(award);
        else choices.push(award);
      }
      return choices;
    }
    function teamwork() {
      const choices = [];
      if (!agents) return choices;
      const {count:n, days:used, peak, previous} = agents;
      const company = a => a?.days === 7 && a.count >= 100;
      const daily = a => a?.days === 7 && a.count === 7;
      function add(id,zh,en,rule,summary,source = agents,symbol) {
        const {count,days,peak} = source;
        const past = source !== agents;
        const note = (past ? grace+" · " : "") + rule + text(" · 本机未归档会话去重，含嵌套任务。"," · Distinct local, unarchived agents including nested ones.");
        choices.push(item(id,text(zh,en),text(
          `7 天新建 ${count} 个子 Agent，分布在 ${days} 天，单日最多 ${peak} 个。`,
          `${count} new subagents across ${days} of 7 days, with up to ${peak} in one day.`),past ? grace : summary,symbol,note));
      }
      const total = text(`7 天 ${n} 个`,`${n} in 7 days`);
      const high = text(`单日 ${peak} 个`,`${peak} in one day`);
      if (n >= 1000) add("thousand","千军万马","Legion",text("一周至少 1000 个","1,000+ in a week"),total);
      if (company(agents) || company(previous)) add("company","一人公司","One-person firm",text("每天都在招人，一周至少 100 个","Hiring daily, 100+ in a week"),total,company(agents) ? agents : previous,"office");
      if (peak >= 50) add("army","撒豆成兵","Instant army",text("单日至少 50 个","50+ in a day"),high);
      if (n >= 100 && n < 1000) add("hundred","百团大战","Century club",text("一周至少 100 个","100+ in a week"),total);
      if (daily(agents) || (daily(previous) && used === 6 && n === 6)) add("summon","每日一召","Daily summon",text("每天恰好 1 个","Exactly one a day"),dayCount(7),daily(agents) ? agents : previous);
      if (n >= 12 && peak/n >= .75) add("rally","一键摇人","All hands",text("一周至少 12 个，至少四分之三集中在同一天","12+ in a week, 75% or more in one day"),`${Math.round(100*peak/n)}%`);
      if (n >= 30 && n < 100) add("chief","Agent 军团指挥官","Agent chief",text("一周至少 30 个","30+ in a week"),total);
      if (n >= 12 && n < 30) add("factory","AI 工厂厂长","AI foreman",text("一周至少 12 个","12+ in a week"),total);
      if (peak >= 5 && peak < 50) add("multi","多线程大脑","Multitasker",text("单日至少 5 个","5+ in a day"),high);
      if (n >= 4 && n < 12) add("lead","项目经理","Project lead",text("一周至少 4 个","4+ in a week"),total);
      if (n === 3 && used === 1) add("trio","三剑客","Three musketeers",text("一周 3 个，同一天集齐","All three on the same day"),high);
      else if (n === 2 && used === 1) add("duo","左右护法","Dynamic duo",text("一周 2 个，同一天集齐","Both on the same day"),high);
      else if (n > 0 && n <= 3) add("team","团队协作","Team player",text("一周 1–3 个","1–3 in a week"),total);
      if (!choices.length && !n && enough) choices.push(item("solo",text("独行侠","Solo pilot"),
        text("近期有用量，但没有记录到新建的子 Agent。","Recent activity, with no new subagents recorded."),null,null,
        text("仅统计近 7 天本机可读的未归档会话。","Based on local, unarchived sessions over 7 days.")));
      return choices;
    }
    const symbols = {
      moon: '<path d="M20.8 13.2A9 9 0 0 1 10.8 3.2a9 9 0 1 0 10 10Z"/>',
      sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
      plane: '<path d="M2 10 22 2l-8 20-3-9-9-3Zm9 3L22 2"/>',
      bolt: '<path d="M14 2 4 14h7l-1 8 10-12h-7l1-8Z"/>',
      medal: '<circle cx="12" cy="9" r="6.5"/><path d="m7 14-2 8 7-3 7 3-2-8"/>',
      office: '<path d="M3 21h18M5 21V3h10v18m0-13h4v13M9 7h2m-2 4h2m-2 4h2"/>',
    };
    function badge(key, label, options, icon) {
      const chosen = rotation.choose(key, options);
      const fallback = key === "agents"
        ? text("还没有足够的本机会话记录来判断子 Agent 的使用习惯。","More local session records are needed to assess agent use.")
        : key === "tokens" ? text("本机近 7 天暂无用量记录，且暂无累计成就。","No local usage over 7 days or lifetime milestone yet.") : pending;
      const { name, detail, note, symbol } = chosen || {name:text("探索中","Exploring"), detail:fallback};
      const title = esc(label+" · "+name);
      const others = options.filter(o => o !== chosen);
      const more = others.length ? `<span class="usage-earned"><b>${text("同时达成","Also earned")}</b>${others.map(o =>
        `<span><span>${esc(o.name)}</span><span>${esc(o.fact)}</span></span>`).join("")}</span>` : "";
      return `<span class="usage-title-pair" data-kind="${key}"><span class="usage-title" role="img" tabindex="0" data-title="${key}" aria-label="${title}" aria-describedby="usage-tip-${key}">
          <svg viewBox="0 0 24 24" aria-hidden="true">${symbols[symbol] || icon}</svg>${esc(name)}</span>
        <span class="usage-title-tip" id="usage-tip-${key}" role="tooltip"><strong>${title}</strong>${esc(detail)}
          ${note ? `<small>${esc(note)}</small>` : ""}${more}</span></span>`;
    }
    const markup = `<div class="usage-titles" role="group" lang="${text("zh-CN","en")}" aria-label="${text("用量称号","Usage badges")}">
      ${badge("schedule", text("作息习惯","Time of day"), schedule(), '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>')}
      ${badge("rhythm", text("工作节奏","Work rhythm"), rhythm(), '<path d="M2 12h5l3-8 4 16 3-8h5"/>')}
      ${badge("tokens", text("Token 消耗","Token usage"), volume(), '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0"/>')}
      ${badge("agents", text("Agent 使用习惯","Agent use"), teamwork(), '<rect x="9" y="2" width="6" height="6" rx="1.5"/><path d="M12 8v4M5 16v-4h14v4"/><rect x="2" y="16" width="6" height="6" rx="1.5"/><rect x="16" y="16" width="6" height="6" rx="1.5"/>')}
    </div>`;
    rotation.save();
    return markup;
  }

  function heatmap(rows, now, english, text, formatDay, selectedIndex, titles) {
    const recorded = rows.flatMap(row => row.values).filter(value => value !== null);
    const max = Math.max(1, ...recorded);
    const axis = activityHours.map(hour => `<span>${hour % 6 === 0 || hour === 23 ? hour : ""}</span>`).join("");
    const cells = rows.map(({ day, values }, index) => {
      const date = esc(formatDay(day));
      const hours = activityHours.map(hour => {
        const time = new Date(day);
        time.setHours(hour, 0, 0, 0);
        const value = values[hour];
        const future = +time > now;
        const skipped = time.getHours() !== hour;
        const level = value !== null
          ? (value === 0 ? 0 : 1 + [0.1, 0.35, 0.65].filter(cutoff => value / max > cutoff).length)
          : (future || skipped ? "future" : "missing");
        const detail = value !== null ? `${tokenDetail(value, english)} Token`
          : skipped ? text("本地时钟跳过此小时", "Hour skipped by local clock")
          : future ? text("时段未到", "Hour has not started") : text("无采集记录", "No record");
        const period = `${date} ${String(hour).padStart(2, "0")}:00-${String(hour + 1).padStart(2, "0")}:00`;
        const description = esc(detail);
        const slot = index * 24 + hour;
        return `<button type="button" class="usage-activity-cell" data-level="${level}" data-activity-slot="${slot}"
          tabindex="${String(slot) === selectedIndex ? 0 : -1}" title="${period}\n${description}" aria-label="${period} · ${description}"></button>`;
      }).join("");
      return `<div class="usage-activity-row"><span class="usage-activity-day">${date}</span>${hours}</div>`;
    }).join("");
    const hint = text("悬停或用方向键查看本地每小时的 Token。", "Hover or use the arrow keys to inspect hourly tokens.");
    return `<div class="usage-activity-title"><strong>${text("小时活跃度", "Hourly activity")}</strong><span class="usage-activity-meta">${text(
      `${recorded.length} 个小时有记录`, `${recorded.length} recorded hours`)}</span></div>
      <div class="usage-activity-grid">
        <div class="usage-activity-row usage-activity-axis" aria-hidden="true"><span></span>${axis}</div>${cells}
      </div>
      <div class="usage-activity-footer">
        <div class="usage-activity-legend" data-hint="${hint}">
          <div class="usage-activity-key" aria-hidden="true">${text("少", "Low")}${[0,1,2,3,4].map(
            level => `<i class="usage-activity-sample" data-level="${level}"></i>`).join("")}${text("多", "High")}
            <i class="usage-activity-sample" data-level="missing"></i>${text("无记录", "No record")}</div>
          <p class="usage-activity-detail" aria-live="polite">${hint}</p>
        </div>
        ${titles}
      </div>`;
  }

  function sumField(buckets, key) {
    if (!buckets.length || buckets.some(bucket => !num(bucket[key]) || bucket[key] < 0)) return null;
    return buckets.reduce((sum, bucket) => sum + bucket[key], 0);
  }

  function dailyChart(rows, text, formatDay, formatTokens) {
    const totals = rows.map(row => sumField(row.buckets, "totalTokens"));
    const maximum = Math.max(1, ...totals);
    const bars = rows.map(({ day }, index) => {
      const value = totals[index];
      const date = esc(formatDay(day));
      const label = `${date} · ${value === null ? text("无采集记录", "No record") : formatTokens(value) + " Token"}`;
      const bar = value === null ? '<b data-level="missing"></b>'
        : `<b style="height:${value ? Math.max(2, value / maximum * 100) + "%" : "2px"}"></b>`;
      return `<button type="button" class="usage-stat-column" data-chart-point="${index}" aria-label="${esc(label)}" title="${esc(label)}">
        <i aria-hidden="true">${bar}</i><span class="usage-stat-date">${date}</span></button>`;
    });
    const sum = totals.some(value => value !== null) ? formatTokens(totals.reduce((total, value) => total + (value ?? 0), 0)) : "—";
    return `<div class="usage-activity-title"><strong>${text("每日 Token", "Daily tokens")}</strong>
      <span class="usage-activity-meta">${text("已采集合计", "Recorded total")} · ${sum}</span></div>
      <div class="usage-stat-columns">${bars.join("")}</div>
      <p class="usage-activity-detail" aria-live="polite">${text("悬停或聚焦柱形查看当天记录。", "Hover or focus a bar to inspect that day's records.")}</p>`;
  }

  function compositionChart(buckets, text, formatTokens) {
    const total = sumField(buckets, "totalTokens");
    const cached = sumField(buckets, "cachedInputTokens");
    const input = sumField(buckets, "inputTokens");
    const output = sumField(buckets, "outputTokens");
    const uncached = input !== null && cached !== null && cached <= input ? input - cached : null;
    const parts = [
      [text("缓存输入", "Cached input"), cached, "cached"],
      [text("未缓存输入", "Uncached input"), uncached, "input"],
      [text("输出", "Output"), output, "output"],
    ];
    const complete = total > 0 && parts.every(([, value]) => value !== null) && cached + uncached + output === total;
    const bar = complete ? `<div class="usage-token-composition" aria-hidden="true">${parts.map(([, value, color]) =>
      `<span class="usage-token-${color}" style="width:${value / total * 100}%"></span>`).join("")}</div>` : "";
    return `<div class="usage-activity-title"><strong>${text("Token 构成", "Token breakdown")}</strong></div>${bar}
      <dl class="usage-token-parts">${parts.map(([label, value, color]) => `<dt><i class="usage-token-${color}"></i>${label}</dt>
        <dd>${value === null ? "—" : formatTokens(value)}${complete ? " · " + (value / total * 100).toFixed(1) + "%" : ""}</dd>`).join("")}</dl>
      <p class="usage-activity-detail">${complete ? text("占比按近 7 天已记录的总 Token 计算。", "Shares of recorded tokens over 7 days.")
        : text("分项或合计不可核对时，显示已记录的数值。", "Recorded counts are shown when the breakdown cannot be reconciled.")}</p>`;
  }

  function cacheChart(rows, text, formatDay) {
    const dates = rows.map(row => esc(formatDay(row.day)));
    const rates = rows.map(({ buckets }) => {
      const input = sumField(buckets, "inputTokens");
      const cached = sumField(buckets, "cachedInputTokens");
      return input > 0 && cached !== null && cached <= input ? cached / input * 100 : null;
    });
    const floor = Math.min(98, Math.floor(Math.min(100, ...rates.filter(num)) / 2) * 2);
    let line = "", points = "", connected = false;
    const buttons = rates.map((rate, index) => {
      if (rate !== null) {
        const x = index * 100 + 50;
        const y = 80 - 76 * (rate - floor) / (100 - floor);
        line += `${connected ? "L" : "M"}${x},${y}`;
        points += `<circle cx="${x}" cy="${y}" r="3"/>`;
      }
      connected = rate !== null;
      const label = `${dates[index]} · ${rate === null ? text("无命中率记录", "No cache rate") : rate.toFixed(1) + "%"}`;
      return `<button type="button" class="usage-stat-column" data-chart-point="${index}" aria-label="${esc(label)}" title="${esc(label)}"></button>`;
    });
    return `<div class="usage-activity-title"><strong>${text("缓存命中率", "Cache hit rate")}</strong>
        <span class="usage-activity-meta">${line ? `${floor}%–100%` : text("暂无有效记录", "No valid records")}</span></div>
      <div class="usage-cache-plot"><svg viewBox="0 0 700 84" preserveAspectRatio="none" aria-hidden="true">
        <path d="${line}"/>${points}</svg><div class="usage-stat-columns">${buttons.join("")}</div></div>
      <div class="usage-stat-columns" aria-hidden="true">${dates.map(date => `<span class="usage-stat-date">${date}</span>`).join("")}</div>
      <p class="usage-activity-detail" aria-live="polite">${text("每日缓存输入 ÷ 全部输入。", "Daily cached input ÷ total input.")}</p>`;
  }

  function selectChart(card, index) {
    const track = card.querySelector(".usage-chart-track");
    const titles = card.querySelector(".usage-chart-titles").children;
    const slides = Array.from(track.children);
    const selected = Math.max(0, Math.min(index, slides.length - 1));
    card.dataset.chart = String(selected);
    slides.forEach((slide, i) => {
      slide.toggleAttribute("inert", i !== selected);
      titles[i].toggleAttribute("inert", i !== selected);
    });
    card.querySelector("[data-chart-count]").textContent = `${selected + 1} / ${slides.length}`;
    card.querySelector('[data-chart-step="-1"]').setAttribute("aria-disabled", String(selected === 0));
    card.querySelector('[data-chart-step="1"]').setAttribute("aria-disabled", String(selected === slides.length - 1));
  }

  function renderCharts(host, data, english, enabled, profile) {
    host._usageChartsEnabled = enabled;
    host._usageProfile = profile;
    const shadow = host.shadowRoot;
    let card = shadow.querySelector(".usage-activity");
    if (!enabled) {
      card?.remove();
      return;
    }
    if (host.dataset.open !== "true" || host.dataset.historyOpen === "true") return;
    const now = Date.now();
    const currentHour = new Date(now);
    currentHour.setMinutes(0, 0, 0);
    const signature = JSON.stringify([data?.updatedAt, +currentHour, english, profile]);
    if (card?.dataset.signature === signature) return;
    if (!card) {
      card = document.createElement("section");
      card.className = "usage-activity";
      card.innerHTML = `<div class="usage-chart-toolbar"><strong data-chart-heading></strong><div class="usage-chart-titles"></div>
        <span class="usage-chart-greeting"><span></span><img alt="" width="22" height="22" style="border-radius:50%" src="data:image/webp;base64,UklGRrwCAABXRUJQVlA4ILACAADQDQCdASogACAAPl0kjUWjoiEb9AA4BcSygFiGSjWi5Ac7D4K9hco1e5VBX+L/3z8wOYDuL/8Lxg0aH0gfFr/c+RT53/3P9y+AH+Pf0T/P/mt3o/Rj/YAuo0xzhWnLAd/cUTwHxtPfa30u53k2A30lh92S9e/nsAD+zgeGeJGNnrfErb6b+l+R7M9UgY+JnVO7KNOjBtWt2O63W65ln/udTJazlZb/iY/z6WXtjyIhxG9WfyJT67U4RQ2C8xi6SsyWdbbb61Dsf9KARZ5+eq/xltjgfEAHCXbTs77G7tXTisYYTCSklRJjX62gFkES977YfazJXqsnyfwr0k7v0bMWyJ/H/K/U52CYo671dGJ4/Sv18zidnB8bqdN7w/svnZG+196e8zvd0iO6IGLnz59WLf/+Cebmi7vRVSPNkh7MvviDEZkJ6OTj/COHr5z8vgMS3OLqp96dQRYinsTxe9xx1//kUSbSGtACgTp8oZfdzHfDW3v5FDbZ0dS0SNHP99+Sp8+Yr+9P3Pl18hYgUv9mXfPD8jW7dkhdYBWZ45iDkT9niY+Ahm/JGEOo8B7MKleJPaA/O8/F75z6yw7mjwP/TJ/4Kdveh/viKw3yJN2cjsmeAP0zBxH7/4xRwjctYxMoniztiNT8ZdpbE6GwHZU8uCDP3VnB9kmxUSBe6m8PE2iE99AyVZOuVIxAD+4E/vIkrrabOz4NeC2kFa7QT8UY4SU3o1FDvjyqQmKMLj9VKcIFx8niV97Wp5o2HM06cnju/F9KMGDtkgp41UxPQ8ooV2h9FElNOIcDjpf0UpljwXp6tD3mDitBBLx2PvcdI/o/SIEGLLE11s3H4Pxl9Jc04/ttpERmuN7jEs9vB/F0t9cgv8rMPLK/6T2a/9taVCp3iAOw4uBiHYIVA0aIMAAA"></span><div class="usage-chart-nav">
        <button type="button" class="usage-history-button" data-chart-step="-1">‹</button>
        <span data-chart-count aria-live="polite"></span>
        <button type="button" class="usage-history-button" data-chart-step="1">›</button></div></div>
        <div class="usage-chart-track"></div>`;
      shadow.querySelector(".usage-columns").after(card);
      card.addEventListener("focusin", showActivityDetail);
      card.addEventListener("mouseover", showActivityDetail);
      card.addEventListener("click", showActivityDetail);
      card.addEventListener("keydown", navigateActivity);
      for (const button of card.querySelectorAll("[data-chart-step]")) {
        button.addEventListener("click", () => {
          const previous = Number(card.dataset.chart);
          selectChart(card, previous + Number(button.dataset.chartStep));
          if (previous !== 0 && card.dataset.chart === "0") {
            card.dataset.signature = "";
            renderCharts(host, host._usageHistory?.data, host._usageHistory?.english, true, host._usageProfile);
          }
          window.__CODEX_USAGE_MONITOR_STATE__?.ensure?.();
        });
      }
    }
    const text = (zh, en) => english ? en : zh;
    const heading = text("近 7 天用量图表", "Usage charts · 7 days");
    card.lang = text("zh-CN", "en");
    card.setAttribute("aria-label", heading);
    card.querySelector("[data-chart-heading]").textContent = heading;
    card.querySelector(".usage-chart-greeting span").textContent = text("新年快乐！", "Happy New Year!");
    card.querySelector('[data-chart-step="-1"]').setAttribute("aria-label", text("上一张图表", "Previous chart"));
    card.querySelector('[data-chart-step="1"]').setAttribute("aria-label", text("下一张图表", "Next chart"));
    const focus = shadow.activeElement;
    const index = Number(card.dataset.chart || 0);
    const selectedHour = card.querySelector('[data-activity-slot][tabindex="0"]')?.dataset.activitySlot || "0";
    const formatDay = new Intl.DateTimeFormat(english ? "en" : "zh-CN", { month: "numeric", day: "numeric" }).format;
    const formatTokens = value => tokenDetail(value, english);
    const [previousDay, ...rows] = dailyRows(data, now);
    const markup = [
      heatmap(rows, now, english, text, formatDay, selectedHour, activityTitles(rows,previousDay,index === 0,english,text,profile)),
      dailyChart(rows, text, formatDay, formatTokens),
      compositionChart(rows.flatMap(row => row.buckets), text, formatTokens),
      cacheChart(rows, text, formatDay),
    ];
    const track = card.querySelector(".usage-chart-track");
    track.innerHTML = markup.map(content => `<section class="usage-chart-slide">${content}</section>`).join("");
    // Stack all four captions in the toolbar so paging never moves the navigation.
    card.querySelector(".usage-chart-titles").replaceChildren(...track.querySelectorAll(".usage-activity-title"));
    card.dataset.signature = signature;
    selectChart(card, index);
    if (focus?.dataset.activitySlot !== undefined) track.querySelector(`[data-activity-slot="${focus.dataset.activitySlot}"]`)?.focus({ preventScroll: true });
    if (focus?.dataset.chartPoint !== undefined) track.children[index]?.querySelector(`[data-chart-point="${focus.dataset.chartPoint}"]`)?.focus({ preventScroll: true });
    if (focus?.dataset.title) track.querySelector(`[data-title="${focus.dataset.title}"]`)?.focus({ preventScroll: true });
  }

  function showActivityDetail(event) {
    const cell = event.target.closest("[data-activity-slot], [data-chart-point]");
    if (!cell) return;
    const card = cell.closest(".usage-chart-slide");
    card.querySelector(".usage-activity-detail").textContent = cell.getAttribute("aria-label");
    if (event.type === "focusin" && cell.hasAttribute("data-activity-slot")) {
      card.querySelector('[data-activity-slot][tabindex="0"]').tabIndex = -1;
      cell.tabIndex = 0;
    }
  }

  function navigateActivity(event) {
    const cell = event.target.closest("[data-activity-slot]");
    const steps = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 24, ArrowUp: -24 };
    if (!cell || !Object.hasOwn(steps, event.key)) return;
    event.preventDefault();
    const next = Number(cell.dataset.activitySlot) + steps[event.key];
    event.currentTarget.querySelector(`[data-activity-slot="${next}"]`)?.focus();
  }

  function render(host, data, english = false) {
    const shadow = host.shadowRoot;
    host._usageHistory = { data, english };
    const text = (zh,en) => english ? en : zh;
    const settingsButton = shadow.querySelector('.usage-column-meta [data-toggle-settings]');
    if (!shadow.querySelector('[data-history-style]')) { const style=document.createElement('style');style.dataset.historyStyle='';style.textContent=css;shadow.append(style); }
    if (settingsButton && !shadow.querySelector('[data-history-open]')) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = settingsButton.className;
      button.dataset.historyOpen = '';
      button.onclick = () => {
        host.dataset.historyOpen = 'true';
        const state = host._usageHistory;
        render(host, state.data, state.english);
        window.__CODEX_USAGE_MONITOR_STATE__?.ensure?.();
        shadow.querySelector('[data-history-close]')?.focus();
      };
      settingsButton.before(button);
    }
    const openButton=shadow.querySelector('[data-history-open]');
    if(openButton) {openButton.textContent=text('历史','History');openButton.setAttribute('aria-expanded',String(host.dataset.historyOpen==='true'));}
    let panel=shadow.querySelector('.usage-history-panel');
    if(host.dataset.historyOpen!=='true') {if(panel) panel.hidden=true;return;}
    if(!panel){panel=document.createElement('section');panel.className='usage-history-panel';shadow.querySelector('.usage-popover').prepend(panel);}
    panel.hidden=false;
    const range=['1','7','30'].includes(host.dataset.historyRange)?host.dataset.historyRange:'1';
    const windowKey=host.dataset.historyWindow==='primary'?'primary':'secondary';
    const now=Date.now();const today=new Date(now);today.setHours(0,0,0,0);
    const start=new Date(today);start.setDate(start.getDate()-Number(range)+1);
    const signature=JSON.stringify([data?.updatedAt,data?.error,range,windowKey,english,today.getTime(),Math.floor(now/60000)]);
    if(panel.dataset.signature===signature)return;
    panel.dataset.signature=signature;
    const focused=shadow.activeElement;
    const focusKey=focused?.getAttribute?.('data-history-choice');
    const focusPoint=focused?.getAttribute?.('data-history-focus');
    const focusClose=focused?.hasAttribute?.('data-history-close');
    const hourly=range==='1'; const buckets=[];
    for(let i=0;i<(hourly?24:Number(range));i++) {const d=new Date(start);hourly?d.setHours(i):d.setDate(d.getDate()+i);const end=new Date(d);hourly?end.setHours(end.getHours()+1):end.setDate(end.getDate()+1);buckets.push({start:+d,end:+end,total:0,known:false});}
    for(const b of (Array.isArray(data?.tokenBuckets)?data.tokenBuckets:[]).slice(-800)) {if(!num(b.start)||!num(b.totalTokens)||b.totalTokens<0)continue;const bucket=buckets.find(v=>b.start>=v.start&&b.start<v.end);if(bucket){bucket.total+=b.totalTokens;bucket.known=true;}}
    const total=buckets.reduce((n,b)=>n+b.total,0);const max=Math.max(1,...buckets.map(b=>b.total));
    const W=376,H=108,L=35,R=370,T=12,B=86;const plotW=R-L;
    const button=(label,kind,value,selected)=>`<button type="button" class="usage-history-button" data-history-choice="${kind}:${value}" aria-pressed="${selected}">${label}</button>`;
    const grid=`<line class="usage-history-grid" x1="${L}" y1="${T}" x2="${R}" y2="${T}"/><line class="usage-history-grid" x1="${L}" y1="${B}" x2="${R}" y2="${B}"/>`;
    let tokenSvg=grid+`<text x="0" y="16">${esc(compact(max))}</text><text x="18" y="${B}">0</text>`;
    for(const [i,b] of buckets.entries()) {const x=L+i*plotW/buckets.length+2,w=Math.max(2,plotW/buckets.length-4),height=(B-T)*b.total/max;
      const label=`${dateLabel(b.start,hourly)} · ${b.known?tokenDetail(b.total,english)+' Token':text('无记录','No record')}`;
      if(b.known)tokenSvg+=`<rect class="usage-history-bar" tabindex="0" role="img" aria-label="${esc(label)}" data-history-detail="${esc(label)}" data-history-focus="token:${b.start}" x="${x}" y="${B-Math.max(1,height)}" width="${w}" height="${Math.max(1,height)}" rx="2"><title>${esc(label)}</title></rect>`;
      else if(b.start<=now)tokenSvg+=`<path d="M${x},${B}h${w}" stroke="currentColor" opacity=".25"><title>${esc(label)}</title></path>`;
    }
    tokenSvg+=`<text x="${L}" y="104">${esc(dateLabel(+start,hourly))}</text><text x="${R}" y="104" text-anchor="end">${esc(dateLabel(buckets.at(-1).start,hourly))}</text>`;
    const samples=(Array.isArray(data?.quotaSamples)?data.quotaSamples:[]).slice(-10000).filter(s=>num(s.at)&&s.at>=+start&&s.at<=now).sort((a,b)=>a.at-b.at);
    const valueKey=windowKey+'Remaining',resetKey=windowKey+'ResetsAt';
    const valid=s=>num(s?.[valueKey])&&s[valueKey]>=0&&s[valueKey]<=100;
    const end=hourly?buckets.at(-1).end:Math.max(+start+3600000,now);
    const x=at=>L+(at-start)/(end-start)*plotW,y=p=>B-p/100*(B-T);
    let quotaSvg = grid + '<text x="0" y="16">100%</text><text x="12" y="86">0%</text>';
    const paths = [], resets = [];
    let segment = null, resetAnchor = null;
    for (const sample of samples) {
      if (!valid(sample)) {
        segment = null;
        resetAnchor = null;
        continue;
      }
      const previous = segment?.at(-1);
      const resetAt = sample[resetKey];
      const resetChanged = num(resetAt) && num(resetAnchor) && Math.abs(resetAt - resetAnchor) > 1;
      if (resetChanged) resets.push(sample);
      const continuous = typeof sample.continuousFromPrevious === 'boolean'
        ? sample.continuousFromPrevious : previous && sample.at - previous.at <= 600000;
      if (!previous || !continuous || resetChanged) {
        segment = [];
        paths.push(segment);
      }
      segment.push(sample);
      if (num(resetAt) && (resetChanged || !num(resetAnchor))) resetAnchor = resetAt;
    }
    // Keep separate subpaths for outages and resets, but one SVG element.
    // A zero-length stroke with round caps also shows an isolated reading.
    let quotaPath = "";
    for (const points of paths) {
      const first = points[0];
      let d = `M${x(first.at).toFixed(2)},${y(first[valueKey]).toFixed(2)}`;
      if (points.length === 1) d += "h0";
      for (let i = 1; i < points.length; i++) {
        const sample = points[i];
        if (sample[valueKey] !== points[i - 1][valueKey]) {
          d += `H${x(sample.at).toFixed(2)}V${y(sample[valueKey]).toFixed(2)}`;
        } else if (i === points.length - 1) {
          d += `H${x(sample.at).toFixed(2)}`;
        }
      }
      quotaPath += d;
    }
    if (quotaPath) quotaSvg += `<path class="usage-history-line" stroke-linecap="round" d="${quotaPath}"/>`;
    const known = samples.filter(valid), last = known.at(-1);
    const stride = Math.max(1, Math.ceil(known.length / 300));
    for (const [i, sample] of known.entries()) {
      if (i % stride !== 0 && sample !== last) continue;
      const label = `${new Date(sample.at).toLocaleString()} · ${sample[valueKey].toFixed(1)}%`;
      quotaSvg += `<circle class="usage-history-dot" cx="${x(sample.at)}" cy="${y(sample[valueKey])}" r="2.5" tabindex="0" role="img" aria-label="${esc(label)}" data-history-detail="${esc(label)}" data-history-focus="quota:${windowKey}:${sample.at}"><title>${esc(label)}</title></circle>`;
    }
    for(const s of resets.slice(-30))quotaSvg+=`<line class="usage-history-reset" x1="${x(s.at)}" x2="${x(s.at)}" y1="${T}" y2="${B}"><title>${text('重置时间变化','Reset time changed')}</title></line>`;
    quotaSvg+=`<text x="${L}" y="104">${esc(dateLabel(+start,hourly))}</text><text x="${R}" y="104" text-anchor="end">${esc(dateLabel(hourly?end-60000:end,hourly))}</text>`;
    panel.innerHTML=`<div class="usage-history-header"><strong>${text('用量历史','Usage history')}</strong><button type="button" data-history-close class="usage-history-button">${text('返回','Back')}</button></div>
      <div class="usage-history-controls">${['1','7','30'].map(v=>button(v==='1'?text('今日','Today'):v+text(' 天',' days'),'range',v,range===v)).join('')}</div>
      <div class="usage-history-card"><div class="usage-history-heading"><strong>${text('Token · 本机记录','Tokens · local records')}</strong><span>${esc(compact(total))}</span></div>${buckets.some(b=>b.known)?`<svg class="usage-history-chart" viewBox="0 0 ${W} ${H}" aria-label="${text('Token 用量柱状图','Token usage bar chart')}">${tokenSvg}</svg>`:`<div class="usage-history-empty">${text('此时段暂无已采集的 Token 记录','No collected token records in this period')}</div>`}<div class="usage-history-detail">${text('悬停或键盘聚焦查看数值；短横线表示无记录。','Hover or focus for values; dashes mean no records.')}</div></div>
      <div class="usage-history-card"><div class="usage-history-heading"><strong>${text('额度剩余','Quota remaining')}</strong><span>${last?last[valueKey].toFixed(1)+'%':'--'}</span></div><div class="usage-history-controls">${button(text('5 小时','5 hours'),'window','primary',windowKey==='primary')}${button(text('7 天','7 days'),'window','secondary',windowKey==='secondary')}</div>${known.length?`<svg class="usage-history-chart" viewBox="0 0 ${W} ${H}" aria-label="${text('额度剩余阶梯图','Remaining quota step chart')}">${quotaSvg}</svg>`:`<div class="usage-history-empty">${text('暂无此周期的额度记录','No quota samples for this window')}</div>`}<div class="usage-history-detail">${text('从启用后开始记录；断线留空，虚线标记重置时间变化。','Recorded since enabled; gaps stay blank, dashed markers indicate reset-time changes.')}</div></div>
      <p class="usage-history-caption">${text('本机时区 · 仅已采集记录，可能不完整；Token 不含其他设备用量。','Local timezone · collected records may be incomplete; tokens exclude other devices.')}</p>${data?.error?`<p class="usage-history-caption">${esc(data.error)}</p>`:''}`;
    panel.querySelector('[data-history-close]').onclick = () => {
      host.dataset.historyOpen = 'false';
      const { data, english } = host._usageHistory;
      render(host, data, english);
      renderCharts(host, data, english, host._usageChartsEnabled, host._usageProfile);
      window.__CODEX_USAGE_MONITOR_STATE__?.ensure?.();
      shadow.querySelector('[data-history-open]')?.focus();
    };
    panel.querySelectorAll('[data-history-choice]').forEach(b=>b.onclick=()=>{const[k,v]=b.dataset.historyChoice.split(':');host.dataset[k==='range'?'historyRange':'historyWindow']=v;render(host,host._usageHistory.data,english);panel.querySelector(`[data-history-choice="${k}:${v}"]`)?.focus();});
    for(const node of panel.querySelectorAll('[data-history-detail]')){const show=()=>{node.closest('.usage-history-card').querySelector('.usage-history-detail').textContent=node.dataset.historyDetail;};node.onmouseenter=show;node.onfocus=show;}
    if(focusKey)panel.querySelector(`[data-history-choice="${focusKey}"]`)?.focus();
    else if(focusPoint)panel.querySelector(`[data-history-focus="${focusPoint}"]`)?.focus();
    else if(focusClose)panel.querySelector('[data-history-close]')?.focus();
  }
  registry.history={render, renderCharts, tokenDetail};
})();
