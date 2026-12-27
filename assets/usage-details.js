(() => {
  const registry = window.__CODEX_USAGE_MONITOR_MODULES__ ||= {};
  const money = value => !Number.isFinite(value) ? "—" : value > 0 && value < .01 ? "<¥0.01"
    : "¥" + value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const stamp = at => Number.isFinite(at) ? new Date(at).toLocaleString("zh-CN", {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }) : "—";
  const pageSize = 20;

  function mount(root, { esc, full, fmt }) {
    const pricing = registry.pricing;
    const query = selector => root.querySelector(selector);
    const table = query(".tablewrap");
    const body = table.querySelector("tbody");
    const toggle = query("[data-cost]");
    const totals = query(".cost-overview");
    const priceHeading = table.querySelector("[data-cost-column]");
    let selected = null, showCost = false, current, timer, sequence = 0;
    const stampId = root.host.dataset.openedAt;
    const estimate = row => {
      const result = pricing.calculate(row.billing || []);
      const complete = result.cost != null && result.tokens === row.tokens && result.pricedTokens === row.tokens;
      const amount = complete ? money(result.cost) : result.subtotal != null ? money(result.subtotal) + " *" : "—";
      const note = complete ? "同量 API 估算，按标准单价折算人民币"
        : (result.subtotal != null ? "仅已匹配部分" : "暂无法估算") + " · 已计价 " + full(result.pricedTokens) + " / " + full(row.tokens) + " Token"
        + (result.missing.length ? "\n缺少单价 " + result.missing.join("、") : "")
        + (result.incomplete ? "\n部分用量分类不全" : "");
      return { amount, note, result, complete };
    };
    function renderCosts() {
      totals.hidden = priceHeading.hidden = !showCost;
      toggle.setAttribute("aria-pressed", String(showCost));
      if (!showCost) { totals.replaceChildren(); return; }
      const { found } = current;
      const all = { tokens: 0, billing: [] };
      for (const row of found) {
        all.tokens += row.tokens;
        for (const item of row.billing || []) all.billing.push(item);
      }
      const { amount, note, result, complete } = estimate(all);
      const open = totals.querySelector("details")?.open;
      const models = new Map();
      for (const row of all.billing) {
        const rates = pricing.lookup(row.model, row.long);
        const key = (rates?.model || row.model || "未记录模型") + (rates?.long ? " · 长上下文" : "");
        models.set(key, rates);
      }
      const matched = complete ? "已覆盖全部用量" : result.pricedTokens > 0
        ? "* 仅已匹配部分 · " + full(result.pricedTokens) + " / " + full(all.tokens) + " Token"
        : "缺少可用单价或用量分类";
      totals.innerHTML = `<div class="cost-summary"><span>同量 API 估算</span><strong title="${esc(note)}">${esc(amount)}</strong>
        <span class="muted">${full(found.length)} 个会话 · ${all.tokens ? esc(matched) : "暂无用量"}</span></div>
        <details ${open ? "open" : ""}><summary>计价依据</summary>
        <p>按筛选结果及各模型的标准 API 单价折算，不代表订阅或 Credits 实扣。缓存读取单计，推理已计入输出。适用长上下文价的模型，单次输入含缓存超过 ${full(pricing.longThreshold)} Token 时整次按长价计。仅估算 Token，不含工具等附加费用。</p>
        <div class="rates"><b>模型</b><b>普通输入</b><b>缓存读取</b><b>输出</b>${
          [...models].sort(([a],[b]) => a.localeCompare(b)).map(([name, rate]) =>
            `<span>${esc(name)}</span>${["input","cached","output"].map(key => `<span>${rate?.[key] != null ? "$" + rate[key] : "—"}</span>`).join("")}`).join("")
        }</div><p>每百万 Token 的美元价格 · <a href="${esc(pricing.pricingUrl)}" target="_blank" rel="noreferrer">OpenAI ${pricing.pricingDate}</a>
        · 1 美元 ≈ ${pricing.usdCny} 元 · <a href="${esc(pricing.fxUrl)}" target="_blank" rel="noreferrer">汇率 ${pricing.fxDate}</a></p></details>`;
    }

    function sessionRow(row) {
      const { project, id, title, tokens, agentTokens, turns, tools, date } = row;
      const suffix = esc(id.slice(-12));
      const name = title ? `<span class="session-title" dir="auto" title="${esc(title)}">${esc(title)}</span> <span class="muted">${suffix}</span>` : suffix;
      const exact = agentTokens > 0 ? `综合 ${full(tokens)} Token\n主 Agent ${full(tokens-agentTokens)} Token\n子 Agent ${full(agentTokens)} Token` : full(tokens) + " Token";
      const cost = showCost && estimate(row);
      const expanded = selected?.id === id;
      return `<tr data-session="${esc(id)}" class="session-line" aria-expanded="${expanded}"><td title="${esc(project)}"><button class="expand" aria-expanded="${expanded}" aria-label="${expanded ? "收起" : "展开"} ${esc(title || suffix)} 的逐轮用量"></button>${esc(project)}</td>
        <td title="${esc(id)}">${name}</td><td title="${esc(exact)}">${fmt(tokens)}</td>${cost ? `<td title="${esc(cost.note)}">${esc(cost.amount)}</td>` : ""}
        <td>${full(turns)}</td><td>${full(tools)}</td><td>${esc(date)}</td></tr>` +
        (expanded ? `<tr class="turn-container"><td colspan="${showCost ? 7 : 6}"><section class="turns" aria-label="逐轮用量"></section></td></tr>` : "");
    }
    function turnRow(row, unassigned = false) {
      const bill = estimate(row);
      const values = bill.result;
      const known = !values.incomplete && values.tokens === row.tokens;
      const rates = Number.isFinite(row.averageSpeed) ? " · 平均输出 " + row.averageSpeed.toFixed(1) + " tok/s" : "";
      const number = unassigned ? "未归属" : "第 " + full(row.number) + " 轮";
      const parts = row.billing || [];
      const count = n => Number.isFinite(n) && n >= 1000000 ? fmt(n) : full(n);
      const cell = n => `<span title="${full(n)}">${count(n)}</span>`;
      const time = unassigned ? "计入会话" : stamp(row.at);
      const cached = known ? values.cached : null;
      const output = known ? values.output + (values.reasoning ?? 0) : null;
      return `<details class="turn" data-key="${esc(selected.id + "/" + (unassigned ? "unassigned" : row.at + "/" + row.number))}"><summary class="turn-grid"><span>${number}</span><span class="muted">${esc(time)}</span>
        <b title="${full(row.tokens)} Token">${count(row.tokens)}</b>${cell(known ? values.input + cached : null)}${cell(cached)}${cell(output)}${cell(row.agentTokens)}
        ${showCost ? `<span title="${esc(bill.note)}">${esc(bill.amount)}</span>` : ""}</summary>
        <div class="turn-more">${unassigned ? "<div>缺少可靠的主轮关联，或子 Agent 在主轮结束后产生用量。</div>" : ""}
        <div>主 Agent ${full(row.tokens-row.agentTokens)} · 子 Agent ${full(row.agentTokens)} · ${full(values.requests)} 次请求${rates}</div>
        ${parts.map(p => {
          const rate = showCost && estimate({ billing: [p], tokens: p.input + p.output + (p.unclassified || 0) });
          const known = !p.incomplete, split = p.reasoning != null;
          const tier = pricing.lookup(p.model,p.long)?.long ? " · 长上下文" : "";
          return `<div><b>${esc(p.model || "未记录模型")}</b>${tier} · ${known ? `普通输入 ${full(p.input-p.cached)} · 缓存 ${full(p.cached)} · ${split ? "普通输出 " + full(p.output-p.reasoning) + " · 推理 " + full(p.reasoning) : "输出合计 " + full(p.output) + "（未拆分推理）"}` : "用量分类不全"}${rate ? " · " + esc(rate.amount) : ""}</div>`;
        }).join("")}</div></details>`;
    }
    const opened = () => new Set(Array.from(body.querySelectorAll(".turn[open]"), node => node.dataset.key));
    function turns(keep = opened()) {
      const slot = query(".turns");
      if (!slot || !selected) return;
      const data = selected.data;
      if (!data) {
        slot.innerHTML = '<div class="muted" role="status">正在读取本会话的轮次…</div>';
        return;
      }
      if (data.error) {
        slot.innerHTML = '未能读取逐轮用量。<button data-turn="retry">重试</button>';
        return;
      }
      const pages = Math.ceil(data.total/pageSize);
      const page = Math.floor(data.offset/pageSize) + 1;
      slot.dataset.cost = String(showCost);
      slot.innerHTML = `<div class="turn-head"><b>逐轮用量</b><span class="muted">所选日期内 ${full(data.total)} 轮 · 由新到旧</span>
        ${pages > 1 ? `<button data-turn="prev" ${page===1?"disabled":""}>上一页</button><span>${page} / ${pages}</span><button data-turn="next" ${page>=pages?"disabled":""}>下一页</button>` : ""}
        <button data-turn="close">收起</button></div>
        ${!data.rows.length && !data.unassigned ? '<div class="muted">该会话暂无可展示的轮次</div>' :
          `<div class="turn-grid muted"><span>轮次</span><span>时间</span><span>总 Token</span><span>输入</span><span>缓存</span><span>输出</span><span>子 Agent</span>${showCost ? "<span>估算</span>" : ""}</div>
          ${data.rows.map(row => turnRow(row)).join("")}${data.unassigned ? turnRow(data.unassigned,true) : ""}
          <div class="muted turn-tip">输入含缓存，输出含推理，子 Agent 已计入总量。点击轮次查看分项。</div>`}`;
      if (keep.size) for (const turn of slot.querySelectorAll(".turn")) turn.open = keep.has(turn.dataset.key);
    }
    function reset() {
      clearTimeout(timer);
      selected = null;
    }
    function align() {
      const row = query(".session-line[aria-expanded=true]");
      if (row) table.scrollTop += row.getBoundingClientRect().top - table.getBoundingClientRect().top - table.querySelector("thead").getBoundingClientRect().height;
    }
    function paint() {
      const scroll = table.scrollTop;
      const keep = opened();
      body.innerHTML = current.visible.map(sessionRow).join("") ||
        '<tr><td colspan="' + (showCost ? 7 : 6) + '" class="empty">暂无匹配会话</td></tr>';
      turns(keep);
      table.scrollTop = scroll;
    }
    function acceptTurns(ticket, data) {
      if (!selected || selected.ticket !== ticket || !table.isConnected) return false;
      clearTimeout(timer);
      selected.ticket = null;
      if (selected.data && !data?.error && JSON.stringify(selected.data) === JSON.stringify(data)) return true;
      selected.data = data && Array.isArray(data.rows) ? data : { error: true };
      turns();
      if (selected.align) align();
      selected.align = false;
      return true;
    }
    function request(offset, reveal = false) {
      clearTimeout(timer);
      const ticket = stampId + "-" + ++sequence;
      selected.ticket = ticket;
      selected.align = reveal;
      if (reveal) { selected.data = null; turns(); }
      const { from, to } = current;
      try {
        timer = setTimeout(() => acceptTurns(ticket, null), 30000);
        window.__codexUsageMonitorReadTurns(JSON.stringify({ ticket, sessionId: selected.id, from, to, offset }));
      } catch { acceptTurns(ticket, null); }
    }
    toggle.onclick = () => {
      showCost = !showCost;
      renderCosts();
      paint();
    };
    body.onclick = event => {
      const line = event.target.closest(".session-line");
      const action = event.target.closest("[data-turn]")?.dataset.turn;
      if (line && !event.target.closest("button") && window.getSelection()?.toString()) return;
      if (line || action === "close") {
        const id = line?.dataset.session || selected?.id;
        const close = !id || selected?.id === id;
        reset();
        if (!close) selected = { id };
        paint();
        const button = [...body.querySelectorAll(".session-line")].find(r => r.dataset.session === id)?.querySelector("button");
        button?.focus({ preventScroll: true });
        if (selected) request(0, true);
      } else if (selected && action) {
        const offset = selected.data?.offset || 0;
        request(Math.max(0, offset + (action === "prev" ? -pageSize : action === "next" ? pageSize : 0)), true);
      }
    };
    function update(found, visible, from, to, snapshot, restart) {
      if (restart || !visible.some(row => row.id === selected?.id)) reset();
      const refresh = selected && snapshot !== current?.snapshot;
      current = { found, visible, from, to, snapshot };
      renderCosts();
      paint();
      if (refresh) request(selected.data?.offset || 0);
    }
    return { update, acceptTurns, reset };
  }

  const css = `
    .cost-button,.turns button { padding:5px 10px; border-radius:7px; border:1px solid var(--line); background:var(--panel); font-size:12px; font-weight:550 }
    .cost-button { padding:7px 11px; font-size:13px; white-space:nowrap }
    .cost-button[aria-pressed=true],.cost-button:hover,.turns button:enabled:hover { color:var(--accent);background:var(--soft) }
    .cost-overview:not([hidden]) { border-radius:9px;background:color-mix(in srgb,var(--soft) 65%,var(--panel));padding:12px 14px;margin:12px 0 }
    .cost-summary { display:flex;gap:6px 12px;align-items:center;flex-wrap:wrap }
    .cost-summary strong { font-variant-numeric:tabular-nums;color:var(--accent);font-size:18px }
    .cost-overview details { margin-top:5px; font-size:12px; color:var(--muted) }
    .cost-overview summary, .cost-overview a { color:var(--accent);cursor:pointer }
    .cost-overview summary { width:fit-content }
    .rates { display:grid;grid-template-columns:minmax(84px,2fr) repeat(3,minmax(0,1fr));gap:6px 12px;max-width:630px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere }
    .rates b { color:var(--fg) }
    .session-line { cursor:pointer }
    .session-line[aria-expanded=true] { background:var(--soft) }
    .session-line .expand { width:22px;height:24px;vertical-align:middle;padding:0;margin:0 3px 0 -5px;border:0;color:var(--muted);background:none }
    .expand::before { display:inline-block;content:"";width:6px;height:6px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg) }
    .expand[aria-expanded=true]::before { transform:rotate(45deg);color:var(--accent) }
    .table > thead > tr > th { z-index:2 }
    .table .turn-container > td:first-child { padding:0;max-width:none;white-space:normal;overflow:visible }
    .table .turn-container:hover { background:none }
    .turns { background:color-mix(in srgb,var(--bg) 60%,var(--panel));border-left:2px solid var(--accent);padding:10px 14px;font-size:12px; min-width:620px; font-variant-numeric:tabular-nums }
    .turns[data-cost=true] { min-width:695px }
    .turn-head { display:flex;align-items:center;gap:8px;margin-bottom:8px }
    .turn-head .muted { margin-right:auto }
    .turn-grid { display:grid;align-items:center;text-align:right;gap:8px;grid-template-columns:95px 96px repeat(5,minmax(63px,1fr));padding:7px 4px }
    .turn-grid>:nth-child(-n+2) { text-align:left }
    .turn-grid>* { min-width:0;overflow-wrap:anywhere }
    .turns[data-cost=true] .turn-grid { grid-template-columns:95px 96px repeat(5,minmax(63px,1fr)) minmax(82px,1fr) }
    .turn { border-top:1px solid var(--line) }
    .turn summary { cursor:pointer;list-style:none }
    .turn summary:hover { color:var(--accent) }
    .turn summary::-webkit-details-marker { display:none }
    .turn summary>:first-child:before { content:"›";display:inline-block;font-size:15px;line-height:12px;margin-right:7px;color:var(--muted) }
    .turn[open] summary>:first-child:before { transform:rotate(90deg) }
    .turn-more { padding:4px 12px 10px 18px;line-height:1.9;overflow-wrap:anywhere;color:var(--muted) }
    .turn-more b { color:var(--fg) }
    .turn-tip { padding:9px 4px 3px }
    @container (max-width:800px) {
      .turns,.turns[data-cost=true] { position:sticky; left:0; min-width:0; width:calc(100cqi - 105px); max-width:100%; padding:8px }
      .turn-grid,.turns[data-cost=true] .turn-grid { grid-template-columns:minmax(65px,1fr) 90px 1fr 1fr; gap:5px }
      .turns[data-cost=true] .turn-grid { grid-template-columns:minmax(65px,1fr) 90px 1fr 1fr 1fr }
      .turn-grid>:nth-child(n+4):nth-child(-n+6) { display:none }
      .turn-head { flex-wrap:wrap;gap:5px }
      .turn-head button { padding:4px 7px }
    }
    @container (max-width:520px) {
      .turns,.turns[data-cost=true] { width:calc(100cqi - 76px) }
      .sub .session-line td:first-child { max-width:72px }
      .sub .session-line .session-title { max-width:96px }
      .sub .session-line td:nth-child(2) { max-width:104px; overflow:hidden; text-overflow:ellipsis }
      .turn-head .muted { order:1; width:100% }
      .turn-head b { margin-right:auto }
      .turn-grid,.turns[data-cost=true] .turn-grid { grid-template-columns:1.2fr 1fr 1fr }
      .turns[data-cost=true] .turn-grid { grid-template-columns:1.2fr 1fr 1fr 1fr }
      .turn-grid>:nth-child(2) { display:none }
    }
    @container (max-width:720px) {
      .sub .controls { width:100%;gap:6px }
      .sub input.search { flex:1 1 110px }
      .sub table th,.sub table td { padding:7px }
    }
  `;
  registry.details = Object.freeze({ mount, css });
})();
