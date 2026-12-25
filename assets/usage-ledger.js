(() => {
  const registry = window.__CODEX_USAGE_MONITOR_MODULES__;
  const { calculate, validate } = registry.pricing;
  function createText(english) {
    const t = (zh, en) => english ? en : zh;
    const types = { input: t("普通输入", "Input"), cached: t("缓存读取", "Cached"), output: t("普通输出", "Output"), reasoning: t("推理输出", "Reasoning") };
    const labels = { number: t("轮次", "Turn"), requests: t("请求", "Requests"), turn: t("本轮", "This turn"), turnCost: t("本轮费用", "Turn cost"), total: t("累计", "Total"), cost: t("累计费用", "Total cost"), hit: t("缓存命中", "Cache hit"), speed: t("Token 输出速度", "Output speed"), ...types };
    const requests = count => count + t(" 次请求", count === 1 ? " request" : " requests");
    return { t, types, labels, requests, english };
  }
  const translations = { zh: createText(false), en: createText(true) };
  const defaultFields = ["number", "turn", "turnCost", "total", "cost"];
  function read() {
    const raw = registry.pricingStore.read();
    const prices = validate(raw?.rules) ?? { rules: [], profiles: [] };
    const fields = raw?.fields ?? defaultFields;
    // Keep the user's field order even when all price rules are temporarily disabled.
    const visible = prices.profiles.length ? fields : fields.filter(id => id !== "turnCost" && id !== "cost");
    return { ...prices, fields, enabled: raw?.enabled === true, visible: visible.length ? visible : ["number", "turn", "total"] };
  }
  const money = (value, places = 6) => value == null ? "—"
    : value > 0 && value < 10 ** -places ? "<¥" + (10 ** -places).toFixed(places) : "¥" + value.toFixed(places);
  const number = value => value.toLocaleString("en-US");
  const short = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });
  const hit = bill => !bill.incomplete && (bill.input + bill.cached) ? (100 * bill.cached / (bill.input + bill.cached)).toFixed(1) + "%" : "—";
  const count = (data, id, format = number) => data.incomplete ? "—" : format(data[id]);
  const element = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const button = (text, click, cls) => {
    const node = element("button", text, cls);
    node.type = "button";
    node.onclick = click;
    return node;
  };
  const css = `
    .tm {--line:color-mix(in srgb,currentColor 13%,transparent);--sub:color-mix(in srgb,currentColor 66%,transparent);
      --accent:light-dark(#087456,#64dcba);--wash:color-mix(in srgb,var(--accent) 8%,transparent);
      font:normal 13px/1.5 "Segoe UI","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums; text-align:left}
    .tm hr{border:0;border-bottom:1px solid var(--line);margin:14px 0}
    :host([data-history-open=true]) .tm{display:none}
    .tm *{box-sizing:border-box}
    .tm button,.tm input,.tm select{font:inherit;color:inherit;line-height:1.55;border:1px solid var(--line);border-radius:7px;background:transparent;padding:5px 9px;min-width:0}
    .tm button{cursor:pointer;white-space:nowrap}
    .tm button:hover,.tm button[aria-pressed=true]{color:var(--accent);background:var(--wash)}
    .tm button:focus-visible,.tm input:focus-visible,.tm select:focus-visible {outline:2px solid var(--accent)}
    .tm button.primary{background:#087456;color:white;padding-inline:16px}
    .tm nav{display:flex;gap:3px;flex-wrap:wrap;border-bottom:1px solid var(--line);padding-bottom:8px}
    .tm nav button{border:0;font-weight:600}
    .tm nav button:last-child{margin-left:auto}
    .tm-main{container-type:inline-size;padding:12px 4px 2px;max-height:min(56vh,480px);overflow:auto;overscroll-behavior:contain}
    .tm-main:empty{display:none}
    .tm p{margin:8px 0 0;color:var(--sub);font-size:12px;overflow-wrap:anywhere}
    .tm .error{color:light-dark(#a93418,#ffad97)}
    .tm-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
    .tm-card{border:1px solid var(--line);padding:11px 14px;border-radius:10px;overflow-wrap:anywhere}
    .tm-card:first-child{background:var(--wash);border-color:transparent}
    .tm-card strong{display:block;font-size:clamp(16px,2.4vw,23px);font-weight:620;letter-spacing:-.4px;margin:2px 0;color:var(--accent)}
    .tm th:first-child,.tm td:first-child{position:sticky;left:0;background:Canvas}
    .tm-card span{color:var(--sub);font-size:12px}
    .tm table{border-collapse:collapse;min-width:100%;margin:8px 0;font-size:12px;white-space:nowrap}
    .tm td,.tm th{border-bottom:1px solid var(--line);text-align:right;padding:8px 5px}
    .tm td:first-child,.tm th:first-child{text-align:left}
    .tm th{color:var(--sub);font-weight:500}
    .tm .amount{font-weight:600;color:var(--accent)}
    .tm-actions,.tm-fields{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px}
    .tm-fields button{font-size:12px}
    .tm-actions strong{margin-right:auto}
    .tm-row{display:grid;grid-template-columns:auto 1.3fr 1.6fr repeat(4,1fr) auto;gap:6px;align-items:end;margin:10px 0}
    .tm-row input[type=checkbox]{width:16px;height:16px;margin:8px 4px;cursor:pointer}
    .tm-row input{width:100%;display:block;margin-top:4px;color:CanvasText}
    .tm label{font-size:12px;color:var(--sub);min-width:0}
    .tm label input[type=checkbox]{accent-color:var(--accent);vertical-align:middle}
    :host([data-ledger-open=true]) .usage-columns,:host([data-ledger-open=true]) .usage-activity{display:none!important}
    :host([data-ledger-open=true]) .usage-popover{border-radius:14px;color:CanvasText}
    :host([data-ledger-bar=true]) .usage-summary{color:CanvasText}
    :host([data-ledger-open=false]) .tm nav{margin-bottom:10px}
    :host([data-ledger-bar=true][data-backend=disconnected]) .usage-summary-items{display:none}
    :host([data-ledger-bar=true]) .usage-summary-items{display:flex;overflow-x:auto;scrollbar-width:none;transform:none;width:auto;gap:0}
    :host([data-ledger-bar=true]) .usage-summary-item{flex:none;padding:0 5px;font-weight:500;font-size:inherit}
    :host([data-ledger-bar=true]) .usage-summary-item::before{display:none}
    :host([data-ledger-bar=true]) .usage-summary-item[data-metric=number]{color:light-dark(#087456,#64dcba);font-weight:650}
    :host([data-ledger-bar=true]) .usage-summary-item[data-metric=total]{border-left:1px solid color-mix(in srgb,currentColor 20%,transparent);padding-left:9px}
    :host([data-ledger-standard=true][data-ledger-wrap=true]) .usage-summary{height:34px;padding:1px 3px}
    :host([data-ledger-standard=true][data-ledger-wrap=true]) .usage-summary-items{display:grid;grid-template-columns:auto auto auto;grid-template-rows:repeat(2,15px);font-size:11px}
    :host([data-ledger-standard=true][data-ledger-wrap=true]) .usage-summary-item{padding-inline:3px;border:0}
    :host([data-ledger-standard=true][data-ledger-wrap=true]) .usage-summary-item:first-child{grid-row:span 2}
    :host([data-ledger-speed=true][data-ledger-wrap=true]) .usage-summary{height:34px;padding:1px 3px}
    :host([data-ledger-speed=true][data-ledger-wrap=true]) .usage-summary-items{display:grid;grid-template-columns:repeat(var(--tm-cols),max-content);grid-template-rows:repeat(2,15px);grid-auto-flow:row;font-size:11px}
    :host([data-ledger-speed=true][data-ledger-wrap=true]) .usage-summary-item{padding-inline:3px;border:0}
    @media(max-width:500px){.tm nav button{padding:4px;font-size:12px}}
    @container(max-width:550px){.tm-row{grid-template-columns:repeat(3,minmax(0,1fr))}.tm-card{padding:7px}.tm nav button{padding:4px 6px}}
  `;
  function table(parent, header, rows) {
    const grid = element("table");
    for (const [i, values] of [header, ...rows].entries()) {
      const tr = element("tr");
      for (const value of values) tr.append(element(i ? "td" : "th", value, i && String(value).startsWith("¥") ? "amount" : ""));
      grid.append(tr);
    }
    parent.append(grid);
  }

  function settings(parent, config, saved, { t, labels, types, english }) {
    const base = registry.pricingStore.read();
    const fields = [...config.fields];
    const enabled = element("input");
    enabled.type = "checkbox";
    enabled.checked = config.enabled;
    const label = element("label");
    label.append(enabled, t(" 在输入框显示轮次和费用", " Show turns and costs in the composer"));
    const rows = element("div");
    const hint = element("p");
    function updateHint() {
      hint.textContent = !rows.children.length
        ? t("尚未添加渠道。点「＋ 添加价格」填写单价，保存后即可查看费用。", "No rates yet. Add a rate and save to see cost estimates.")
        : rows.querySelector("[name=active]:checked")
          ? t("模型 ID 填 * 作为通用价，指定模型优先。每个模型可保存多条价格，仅启用一个渠道。", "Use * for a default rate. Specific models take priority. Enable only one channel per model.")
          : t("没有启用的渠道，保存后将隐藏费用。勾选渠道可恢复费用估算。", "All channels are off. Enable one to show estimates.");
    }
    function add(profile) {
      const row = element("div", null, "tm-row");
      const active = element("input");
      active.name = "active";
      active.type = "checkbox";
      active.checked = profile.active !== false;
      active.onchange = updateHint;
      const label = element("label", t("启用", "On"));
      label.append(active);
      row.append(label);
      for (const [id, title] of Object.entries({ name: t("渠道名称", "Channel"), model: t("模型 ID", "Model ID"), ...types })) {
        const field = element("label", title);
        const input = element("input");
        input.name = id;
        input.value = profile[id] ?? "";
        input.maxLength = id === "model" ? 128 : id === "name" ? 64 : 16;
        if (types[id]) input.inputMode = "decimal";
        field.append(input);
        row.append(field);
      }
      row.append(button(t("移除", "Remove"), () => { row.remove(); updateHint(); }));
      rows.append(row);
    }
    config.rules.forEach(add);
    updateHint();
    const head = element("div", null, "tm-actions");
    head.append(element("strong", t("估算单价 · 元 / 百万 Token", "Rates · CNY per million tokens")), button(t("＋ 添加价格", "＋ Add rate"), () => {
      if (rows.children.length < 20) {
        add({});
        updateHint();
        rows.lastChild.querySelector("[name=name]").focus();
      } else message.textContent = t("最多添加 20 条价格。", "You can add up to 20 rates.");
    }));
    const choices = element("div", null, "tm-fields");
    function refresh() {
      choices.replaceChildren();
      for (const id of Object.keys(labels)) {
        const index = fields.indexOf(id);
        const toggle = button((index < 0 ? "" : (index + 1) + " · ") + labels[id], () => {
          if (index < 0) fields.push(id);
          else fields.splice(index, 1);
          refresh();
          choices.children[Object.keys(labels).indexOf(id)].focus();
        });
        toggle.setAttribute("aria-pressed", String(index >= 0));
        choices.append(toggle);
      }
    }
    refresh();
    const actions = element("div", null, "tm-actions");
    const readError = registry.pricingStore.error();
    const message = element("p", readError && english
      ? "Could not read turn-pricing.json. Check the file and restart the monitor." : readError, "error");
    message.setAttribute("role", "alert");
    const draftRules = () => Array.from(rows.children, row =>
      Object.fromEntries([...row.querySelectorAll("input")].map(input => [input.name, input.type === "checkbox" ? input.checked : input.value])));
    const draft = () => JSON.stringify([draftRules(), fields, enabled.checked]);
    const original = draft();
    const submit = button(t("保存并重算", "Save & recalculate"), async () => {
      if (base !== registry.pricingStore.read()) {
        message.textContent = t("其他窗口已更新配置，请取消并重新打开计费设置。", "Another window updated pricing. Cancel and reopen Pricing.");
        return;
      }
      const prices = validate(draftRules());
      if (!prices || !fields.length) {
        message.textContent = !prices ? t("请填写渠道和模型，每个模型只启用一个渠道。单价须为非负数，最多 6 位小数。", "Enter a channel and model. Enable one channel per model. Use nonnegative rates with up to 6 decimal places.") : t("请至少选择一项状态栏指标。", "Select at least one bar metric.");
        return;
      }
      const controls = parent.querySelectorAll("input, button");
      for (const control of controls) control.disabled = true;
      message.textContent = "";
      submit.textContent = t("正在保存…", "Saving…");
      try {
        await registry.pricingStore.save({ rules: prices.rules, fields, enabled: enabled.checked });
      } catch (error) {
        message.textContent = english
          ? base !== registry.pricingStore.read()
            ? "Another window updated pricing. Cancel and reopen Pricing."
            : "Could not save pricing. Check the monitor and local write permissions."
          : error.message || "无法保存计费设置，请稍后重试。";
        return;
      } finally {
        for (const control of controls) control.disabled = false;
        submit.textContent = t("保存并重算", "Save & recalculate");
      }
      if (actions.isConnected) saved();
    }, "primary");
    actions.append(submit, button(t("取消", "Cancel"), () => saved()));
    parent.append(head, rows, hint,
      element("hr"), label, element("p", t("按点选顺序排列。取消后重新勾选可移到末尾。", "Metrics appear in selection order. Deselect and reselect to move one to the end.")), choices, actions, message);
    // Refresh a pristine form on a broadcast, without discarding in-progress edits.
    return () => base !== registry.pricingStore.read() && !submit.disabled && original === draft();
  }
  function viewFor(ledger, config, { t, types, requests }) {
    const bill = rows => {
      const result = calculate(rows, config.profiles);
      if (rows.some(row => row.incomplete)) {
        result.tokens += rows.reduce((sum, row) => sum + (row.unclassified || 0), 0);
        result.incomplete = true;
        result.cost = null;
        for (const id of Object.keys(types)) result.fees[id] = null;
      }
      return result;
    };
    const current = bill(ledger.current), total = bill(ledger.total);
    const turn = ledger.number ? t("第 ", "Turn ") + ledger.number + t(" 轮", "") : t("轮次未知", "Unknown turn");
    const values = {
      number: turn, requests: requests(current.requests),
      turn: t("本轮 ", "Turn ") + short.format(current.tokens), turnCost: money(current.cost, 4),
      total: t("累计 ", "Total ") + short.format(total.tokens), cost: money(total.cost, 4),
      hit: t("命中 ", "Hit ") + hit(total),
      speed: Number.isFinite(ledger.averageSpeed) ? ledger.averageSpeed.toFixed(1) + " tok/s" : "—",
    };
    for (const id of Object.keys(types)) values[id] = types[id] + " " + count(total, id, short.format);
    return { ledger, current, total, turn, bill, values };
  }

  function detail(parent, view, config, tab, { t, types, requests }) {
    if (!view) {
      parent.append(element("p", t("等待当前会话的用量记录…", "Waiting for usage data for this session…")));
      return;
    }
    const { ledger, current, total, turn, bill } = view;
    const priced = config.profiles.length > 0;
    if (tab === 1) {
      parent.append(element("strong", t("最近 20 轮 · 含关联子 Agent", "Last 20 turns · Includes linked subagents")));
      table(parent, [t("轮次", "Turn"), t("请求", "Requests"), ...Object.values(types), t("总 Token", "Total tokens"), ...(priced ? [t("估算费用", "Estimate")] : [])],
        ledger.history.map(entry => {
          const line = bill(entry.rows);
          return [entry.number, line.requests, ...Object.keys(types).map(id => count(line, id)), number(line.tokens), ...(priced ? [money(line.cost)] : [])];
        }));
    } else {
      const cards = element("div", null, "tm-cards");
      for (const [title, data] of [[turn + (ledger.running ? t(" · 进行中", " · In progress") : ""), current], [t("会话累计", "Session total"), total]]) {
        const card = element("div", title, "tm-card");
        const tokens = number(data.tokens) + t(" Token", " tokens");
        card.append(element("strong", priced ? money(data.cost) : tokens),
          element("span", (priced ? tokens + " · " : "") + requests(data.requests)));
        cards.append(card);
      }
      parent.append(cards);
      const pair = (tokens, cost) => priced ? [tokens, cost] : [tokens];
      const columns = [...pair(t("本轮 Token", "Turn tokens"), t("本轮费用", "Turn cost")), ...pair(t("累计 Token", "Total tokens"), t("累计费用", "Total cost"))];
      table(parent, [t("分类", "Category"), ...columns],
        Object.entries(types).map(([id, title]) => [title, ...pair(count(current, id), money(current.fees[id])), ...pair(count(total, id), money(total.fees[id]))]));
      if (ledger.childTotal?.length) {
        const child = bill(ledger.childCurrent || []), all = bill(ledger.childTotal);
        table(parent, [t("已含子 Agent", "Included"), ...columns],
          [[t("子任务小计", "Subagents"), ...pair(number(child.tokens), money(child.cost)), ...pair(number(all.tokens), money(all.cost))]]);
      }
      parent.append(element("p", t("本轮平均输出速度　", "Average output speed this turn: ") + view.values.speed));
      parent.append(element("p", t("缓存命中率　 本轮 ", "Cache hit rate · Turn ") + hit(current) + t("　 ·　 累计 ", " · Total ") + hit(total)));
    }
    if (ledger.unassigned) parent.append(element("p", t("有 ", "") + number(ledger.unassigned) + t(" 个子任务 Token 未匹配到有效轮次，仅计入会话累计。", " subagent tokens could not be matched to a turn and count only toward the session total.")));
    if (total.incomplete) parent.append(element("p", priced
      ? t("部分记录缺少分类，保留总量，相关分类与费用暂不显示。", "Some records lack a breakdown. Totals are retained, but affected categories and estimates are unavailable.")
      : t("部分记录缺少分类，保留总量，相关分类暂不显示。", "Some records lack a breakdown. Totals are retained, but affected categories are unavailable."), "error"));
    if (!priced) return;
    if (total.missing.length) parent.append(element("p", t("请在计费设置中补充价格：", "Add rates in Pricing for: ") + total.missing.join(t("、", ", ")), "error"));
    const rates = new Set(ledger.total.map(row => config.profiles.find(p => p.model === row.model.toLowerCase()) ?? config.profiles.find(p => p.model === "*")));
    const names = [...rates].filter(Boolean).map(p => p.name + (p.model === "*" ? t("（通用价）", " (default)") : ""));
    parent.append(element("p", (names.length ? names.join(t("、", ", ")) + " · " : "") + t("按当前价格估算，包含已识别的子 Agent。", "Estimated at current rates, including linked subagents.")));
  }

  const panels = new WeakMap();
  function mount(host, redraw, initial) {
    const root = element("section", null, "tm");
    const nav = element("nav");
    const body = element("div", null, "tm-main");
    const panel = { tab: initial, body, nav };
    function change(index) {
      panel.tab = index;
      panel.signature = null;
      body.replaceChildren();
      redraw();
    }
    for (let index = 0; index < 4; index++) {
      nav.append(button("", () => { if (index !== panel.tab) change(index); }));
    }
    root.append(element("style", css), nav, body);
    root.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        host.shadowRoot.querySelector(".usage-summary").click();
        host.shadowRoot.querySelector(".usage-summary").focus();
      }
      event.stopPropagation();
    });
    root.addEventListener("change", event => event.stopPropagation());
    host.shadowRoot.querySelector(".usage-columns").before(root);
    panel.reset = () => change(registry.pricingStore.read()?.enabled === true ? 0 : 3);
    panels.set(host, panel);
    return panel;
  }

  function render(host, ledger, redraw, language = "zh") {
    const text = translations[language] ?? translations.zh;
    const { t, labels } = text;
    const enabled = registry.pricingStore.read()?.enabled === true;
    const panel = panels.get(host) || mount(host, redraw, enabled ? 0 : 3);
    const { nav, body, tab } = panel;
    if (text !== panel.text) {
      panel.text = text;
      panel.signature = null;
      const names = [t("用量与费用", "Usage & costs"), t("轮次明细", "Turn history"),
        t("计费设置", "Pricing"), t("用量概览", "Overview")];
      names.forEach((name, i) => { nav.children[i].textContent = name; });
      if (tab === 2) body.replaceChildren();
    }
    const showDetail = host.dataset.open === "true" && (tab === 0 || tab === 1);
    // Keep the default overview free of ledger aggregation and pricing work.
    const config = enabled || showDetail || tab === 2 ? read() : null;
    const view = (enabled || showDetail) && Array.isArray(ledger?.current)
      && Array.isArray(ledger?.total) && Array.isArray(ledger?.history)
      ? viewFor(ledger, config, text) : null;
    const fields = config?.visible;
    const useBar = Boolean(view && enabled);
    host.dataset.ledgerBar = String(useBar);
    host.dataset.ledgerStandard = String(useBar && fields.join() === defaultFields.join());
    const speedRow = useBar && fields.includes("speed") && fields.length > 3;
    host.dataset.ledgerSpeed = String(speedRow);
    if (speedRow) host.style.setProperty("--tm-cols", String(Math.ceil(fields.length / 2)));
    host.dataset.ledgerOpen = String(tab !== 3);
    for (const [i, node] of [...nav.children].entries()) node.setAttribute("aria-pressed", String(tab === i));
    if (host.dataset.open === "true" && tab !== 3) {
      if (tab === 2) {
        if (!body.children.length || panel.refreshForm?.()) {
          body.replaceChildren();
          panel.refreshForm = settings(body, config, panel.reset, text);
        }
      } else {
        const signature = JSON.stringify([ledger, config.profiles, tab]);
        if (signature !== panel.signature) {
          panel.signature = signature;
          const scroll = body.scrollTop;
          body.replaceChildren();
          detail(body, view, config, tab, text);
          body.scrollTop = scroll;
        }
      }
    }
    return useBar ? fields.map(id => ({
      source: { id: "ledger", label: t("会话估算", "Session estimate") },
      metric: { id, label: labels[id], value: view.values[id], display: view.values[id],
        ...(id === "speed" && { hint: t("本轮主、子 Agent 按有效生成时长加权的平均速度", "Average speed of the main agent and subagents this turn, weighted by generation time") }) },
    })) : null;
  }

  registry.ledgerPanel = Object.freeze({ render });
})();
