(() => {
  const registry = window.__CODEX_USAGE_MONITOR_MODULES__ ||= {};
  const key = "__CODEX_USAGE_DASHBOARD__";
  const esc = v => String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const fmt = n => Number.isFinite(n) ? new Intl.NumberFormat("zh-CN",{notation:"compact",maximumFractionDigits:2}).format(n) : "—";
  const full = n => Number.isFinite(n)?n.toLocaleString("zh-CN"):"—";
  const day = t => {const d=new Date(t);return [d.getFullYear(),d.getMonth()+1,d.getDate()].map((v,i)=>String(v).padStart(i?2:4,"0")).join("-");};
  function summarize(u,range,now=Date.now()){
    const start=new Date(now);start.setHours(0,0,0,0);start.setDate(start.getDate()-range+1);
    const daily=new Map();
    for(let i=0;i<range;i++){const d=new Date(start);d.setDate(d.getDate()+i);daily.set(day(d),{date:day(d),total:0,hours:Array(24).fill(0),known:false});}
    const totals={total:0,input:0,cached:0,output:0,known:0,partsKnown:true};
    for(const b of u?.dashboardStats ? [] : (u?.usageHistory?.tokenBuckets??[])){
      const d=daily.get(day(b.start));if(!d||b.start>now||!Number.isFinite(b.totalTokens))continue;
      d.total+=b.totalTokens;d.known=true;d.hours[new Date(b.start).getHours()]+=b.totalTokens;
      totals.total+=b.totalTokens;totals.known++;
      if([b.inputTokens,b.cachedInputTokens,b.outputTokens].every(Number.isFinite)){
        totals.input+=b.inputTokens;totals.cached+=b.cachedInputTokens;totals.output+=b.outputTokens;
      }else totals.partsKnown=false;
    }
    const stats=u?.dashboardStats, projects=new Map(), models=new Map(), tools=new Map(), sessions=[];
    let turns=0,calls=0;
    for(const session of stats?.sessions??[]){
      let tokens=0,count=0,sessionTools=0,lastDate="";
      for(const d of session.days??[]){
        if(!daily.has(d.date))continue;
        const bucket=daily.get(d.date);
        if(d.tokens>0){bucket.known=true;bucket.total+=d.tokens;totals.total+=d.tokens;totals.known++;
          for(let h=0;h<24;h++)bucket.hours[h]+=d.hours?.[h]||0;
          if(d.partsKnown&&[d.input,d.cached,d.output].every(Number.isFinite)){totals.input+=d.input;totals.cached+=d.cached;totals.output+=d.output;}else totals.partsKnown=false;}
        tokens+=d.tokens;count+=d.turns;lastDate=d.date>lastDate?d.date:lastDate;
        for(const [name,n] of Object.entries(d.models??{}))models.set(name,(models.get(name)||0)+n);
        for(const [name,n] of Object.entries(d.tools??{})){tools.set(name,(tools.get(name)||0)+n);sessionTools+=n;}
      }
      if(!tokens&&!count&&!sessionTools)continue;
      sessions.push({id:session.id,project:session.project,tokens,turns:count,tools:sessionTools,date:lastDate});
      projects.set(session.project,(projects.get(session.project)||0)+tokens);turns+=count;calls+=sessionTools;
    }
    const rank=m=>[...m].sort((a,b)=>b[1]-a[1]);
    return {...totals,first:day(start),last:day(now),daily:[...daily.values()],stats,sessions,turns,calls,projects:rank(projects),models:rank(models),tools:rank(tools)};
  }
  const css = [
    ':host{all:initial;position:fixed;display:block;z-index:1000;overflow:auto;background:var(--bg);color:var(--fg);font:13px/1.5 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;--bg:#f5f6f8;--panel:#fff;--fg:#20242b;--muted:#636c79;--line:#e1e5eb;--accent:#2563eb;--soft:#edf3ff;--track:#e8edf4;scrollbar-color:var(--line) transparent}',
    ':host([data-dark=true]){--bg:#171717;--panel:#222;--fg:#eee;--muted:#aaa;--line:#383838;--soft:#25324a;--track:#323943;--accent:#78a9ff}',
    '*{box-sizing:border-box}button,input,select{font:inherit;color:inherit}button{cursor:pointer}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}',
    '.wrap{max-width:1640px;margin:auto;padding:25px 28px 38px}.header,.controls,.panelhead,.legendrow{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.header{margin-bottom:18px}h1{font-size:24px;line-height:1.25;letter-spacing:-.6px;margin:0 0 5px;font-weight:650}.muted{color:var(--muted);font-size:12px}',
    '.seg{display:flex;border:1px solid var(--line);border-radius:9px;background:var(--panel);padding:3px}.seg button,.close{border:0;background:transparent;padding:6px 12px;border-radius:6px;font-weight:550}.seg button[aria-pressed=true]{background:var(--fg);color:var(--panel)}.close{border:1px solid var(--line);background:var(--panel)}',
    '.cards{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px;margin:0 0 14px}.card,.panel{border:1px solid var(--line);border-radius:12px;background:var(--panel);min-width:0}.card{padding:15px 16px}.card strong{display:block;font-size:24px;margin:8px 0 3px;font-variant-numeric:tabular-nums;letter-spacing:-.4px;overflow-wrap:anywhere}',
    '.grid{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);gap:14px;margin-bottom:14px}.panel{padding:16px 18px}.panel h2{font-size:14px;margin:0;font-weight:650}.panelhead{padding-bottom:11px;border-bottom:1px solid var(--line);margin-bottom:14px}.three{grid-template-columns:repeat(3,minmax(0,1fr))}',
    '.plot{display:flex;gap:7px;height:185px;padding:9px 0 0;overflow:hidden}.barcol{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:5px}.bar-track{height:150px;width:100%;display:flex;align-items:flex-end;justify-content:center;border-bottom:1px solid var(--line)}.bar{width:65%;max-width:30px;background:var(--accent);border-radius:3px 3px 0 0;min-height:2px}.bar.unknown{background:var(--track)}.bar-label{font-size:10px;color:var(--muted);white-space:nowrap}',
    '.composition{display:flex;align-items:center;gap:24px;min-height:190px}.donut{width:142px;height:142px;flex:0 0 142px;border-radius:50%;display:grid;place-items:center}.hole{width:105px;height:105px;border-radius:50%;background:var(--panel);display:grid;place-content:center;text-align:center}.hole b{font-size:21px}.legend{flex:1;display:grid;gap:11px}.legendrow{gap:8px;flex-wrap:nowrap}.dot{display:inline-block;width:9px;height:9px;border-radius:3px;margin-right:7px}',
    '.heat{display:grid;grid-template-columns:44px repeat(24,minmax(5px,1fr));gap:3px;align-items:center}.heat span{font-size:10px;color:var(--muted);text-align:center}.cell{height:13px;border-radius:2px;background:var(--track)}.cell:focus-visible{outline:2px solid var(--accent)}',
    '.rank{display:grid;gap:9px;max-height:248px;overflow:auto}.rankitem{display:grid;grid-template-columns:1fr auto;gap:5px}.rankitem b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.track{height:5px;grid-column:1/-1;border-radius:3px;background:var(--track)}.track i{display:block;height:100%;border-radius:3px;background:var(--accent)}.quota{display:grid;gap:12px}.quota strong{font-size:22px}.quota .track{height:8px}',
    '.tablewrap{overflow:auto;max-height:420px}.table{border-collapse:collapse;width:100%;text-align:left;white-space:nowrap}.table th,.table td{padding:10px 12px;border-bottom:1px solid var(--line)}.table th{font-size:11px;color:var(--muted);font-weight:550;background:var(--panel);position:sticky;top:0}.table td:nth-child(n+3){font-variant-numeric:tabular-nums}.table tr:hover{background:var(--soft)}.search{background:var(--panel);border:1px solid var(--line);border-radius:7px;padding:7px 10px;min-width:145px}.empty{color:var(--muted);padding:28px 4px;text-align:center}.sub{margin-top:14px}.foot{color:var(--muted);font-size:11px;margin:14px 2px}',
    '@media(max-width:1400px){.cards{grid-template-columns:repeat(3,minmax(0,1fr))}.three{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:1000px){.wrap{padding:16px}.grid,.three{grid-template-columns:1fr}.cards{grid-template-columns:repeat(2,minmax(0,1fr))}.composition{gap:14px}.card strong{font-size:20px}}'
  ].join("");
  function mount(){
    window[key]?.dispose?.();
    let navButton=null,host=null,range=30,filter="",order="tokens",lastUsage,open=false;
    const state=()=>window.__CODEX_USAGE_MONITOR_STATE__?.usage;
    const metric=(u,source,id)=>u?.sources?.[source]?.metrics?.find(m=>m.id===id)?.value??"—";
    const card=(label,value,caption)=>'<section class="card"><span class="muted">'+label+'</span><strong>'+esc(value)+'</strong><div class="muted">'+esc(caption)+'</div></section>';
    const panel=(title,label,body)=>'<section class="panel"><div class="panelhead"><h2>'+title+'</h2><span class="muted">'+esc(label)+'</span></div>'+body+'</section>';
    const empty=msg=>'<div class="empty">'+esc(msg)+'</div>';
    function ranks(items,formatter=fmt){
      if(!items.length)return empty("当前日期范围暂无记录");
      const max=Math.max(1,...items.map(x=>x[1]));
      return '<div class="rank">'+items.slice(0,12).map(([label,n])=>'<div class="rankitem" title="'+esc(label)+'"><b>'+esc(label)+'</b><span>'+esc(formatter(n))+'</span><div class="track"><i style="width:'+100*n/max+'%"></i></div></div>').join("")+'</div>';
    }
    function rows(s){
      const found=s.sessions.filter(x=>(x.project+" "+x.id).toLowerCase().includes(filter.toLowerCase())).sort((a,b)=>order==="date"?b.date.localeCompare(a.date):b[order]-a[order]);
      return found.length?found.map(x=>'<tr><td>'+esc(x.project)+'</td><td title="'+esc(x.id)+'">'+esc(x.id.slice(-12))+'</td><td>'+full(x.tokens)+'</td><td>'+full(x.turns)+'</td><td>'+full(x.tools)+'</td><td>'+esc(x.date)+'</td></tr>').join(""):'<tr><td colspan="6" class="empty">暂无匹配会话</td></tr>';
    }
    function render(){
      if(!host)return;
      const u=state()??{},s=summarize({...u,dashboardStats:u.dashboardStats??window.__CODEX_USAGE_DASHBOARD_STATS__},range);
      const official=id=>metric(u,"official",id),session=id=>metric(u,"session",id);
      const max=Math.max(1,...s.daily.map(d=>d.total));
      const bars=s.daily.map((d,i)=>'<div class="barcol" title="'+esc(d.date)+' · '+(d.known?full(d.total)+" Token":"无采集记录")+'"><div class="bar-track"><div class="bar '+(d.known?"":"unknown")+'" style="height:'+(d.known?Math.max(1,100*d.total/max):1)+'%"></div></div><span class="bar-label">'+(i===0||i===s.daily.length-1||range<=7||i%5===0?esc(d.date.slice(5)):"&nbsp;")+'</span></div>').join("");
      const parts=s.partsKnown&&s.known?[["缓存输入",Math.min(s.cached,s.input),"#3979e8"],["非缓存输入",Math.max(0,s.input-s.cached),"#12a89d"],["输出",s.output,"#ec9750"]]:[];
      const partTotal=parts.reduce((n,x)=>n+x[1],0);let stop=0;
      const gradient=parts.map(([,v,c])=>{const from=stop;stop+=partTotal?100*v/partTotal:0;return c+" "+from+"% "+stop+"%";}).join(",");
      const composition=parts.length&&partTotal?'<div class="composition"><div class="donut" style="background:conic-gradient('+gradient+')"><div class="hole"><b>'+fmt(partTotal)+'</b><span class="muted">分类总量</span></div></div><div class="legend">'+parts.map(([name,n,c])=>'<div class="legendrow"><span><i class="dot" style="background:'+c+'"></i>'+name+'</span><div><b>'+fmt(n)+'</b> <span class="muted">'+(n/partTotal*100).toFixed(1)+'%</span></div></div>').join("")+'</div></div>':empty("分类数据尚不可用");
      const heatMax=Math.max(1,...s.daily.flatMap(d=>d.hours));
      const heat='<div class="heat"><span></span>'+Array.from({length:24},(_,h)=>'<span>'+(h%3===0?h:"")+'</span>').join("")+s.daily.slice(-14).map(d=>'<span>'+d.date.slice(5)+'</span>'+d.hours.map((v,h)=>'<i class="cell" tabindex="0" title="'+d.date+' '+h+':00 · '+(v?full(v)+" Token":"无记录")+'" style="'+(v?'background:color-mix(in srgb,var(--accent) '+(15+85*Math.sqrt(v/heatMax)).toFixed(0)+'%,var(--track))':"")+'"></i>').join("")).join("")+'</div>';
      const quotaBar=(label,id,reset)=>{const v=official(id),n=Number.parseFloat(v);const at=u.sources?.official?.metrics?.find(m=>m.id===id)?.resetsAt;const resetText=Number.isFinite(at)&&at>0?new Date(at<1e12?at*1000:at).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"}):reset?official(reset):"—";return '<div><div class="legendrow"><span>'+label+'</span><strong>'+esc(v)+'</strong></div><div class="track"><i style="width:'+(Number.isFinite(n)?Math.max(0,Math.min(100,n)):0)+'%"></i></div><p class="muted">重置 '+esc(resetText)+'</p></div>';};
      const prior=host.shadowRoot.querySelector("input.search"),focus=prior===host.shadowRoot.activeElement&&prior!==null,selection=focus?[prior.selectionStart,prior.selectionEnd]:null,scroll=host.scrollTop;
      host.shadowRoot.innerHTML='<style>'+css+'</style><main class="wrap"><header class="header"><div><h1>用量统计</h1><div class="muted">'+esc(s.first)+' 至 '+esc(s.last)+' · 本机 Codex 用量</div></div><div class="controls"><div class="seg" role="group" aria-label="时间范围">'+[[1,"今天"],[7,"近 7 天"],[30,"近 30 天"]].map(([n,t])=>'<button data-range="'+n+'" aria-pressed="'+(range===n)+'">'+t+'</button>').join("")+'</div><button class="close usage-settings">监视器设置</button><button class="close back">返回聊天</button></div></header>'+
        '<div class="cards">'+card("本地 Token",s.known?fmt(s.total):"—","所选时间范围")+card("会话",s.stats?full(s.sessions.length):"—","日志中的活跃会话")+card("缓存命中率",s.known&&s.partsKnown&&s.input?(s.cached/s.input*100).toFixed(1)+"%":"—","缓存输入 / 全部输入")+card("工具调用",s.stats?full(s.calls):"—","本机日志记录")+card("会话轮次",s.stats?full(s.turns):"—","日志中的开始事件")+card("官方累计 Token",(Number.isFinite(Number(official("lifetimeTokens")))?fmt(Number(official("lifetimeTokens"))):official("lifetimeTokens")),"账户统计")+'</div>'+
        '<div class="grid">'+panel("每日 Token 趋势",range+" 天",'<div class="plot">'+bars+'</div><div class="muted">悬停柱形查看精确值 · 灰色表示无采集记录</div>')+panel("Token 构成","所选周期",composition)+'</div>'+
        '<div class="grid">'+panel("按小时活动热力图","最近 "+Math.min(14,range)+" 天",heat)+panel("订阅额度",u.sources?.official?.status==="ready"?"实时状态":"等待读取或上次数据",'<div class="quota">'+quotaBar("5 小时剩余","primaryRemaining","primaryReset")+quotaBar("7 天剩余","secondaryRemaining",null)+'</div>')+'</div>'+
        '<div class="grid three">'+panel("项目用量排行","本地日志",ranks(s.projects))+panel("模型用量排行","本地日志",ranks(s.models))+panel("工具调用排行","次数",ranks(s.tools,full))+'</div>'+
        panel("当前会话","实时监视器",'<div class="cards" style="margin:0;grid-template-columns:repeat(auto-fit,minmax(124px,1fr))">'+card("累计 Token",session("currentTaskTokens"),"当前会话")+card("上次回答",session("lastTurnTokens"),"Token")+card("执行总耗时",session("executionTime"),"本会话")+card("输出速度",session("lastOutputSpeed"),"tok/s")+'</div>')+
        '<section class="panel sub"><div class="panelhead"><h2>会话明细 <span class="muted">'+s.sessions.length+' 个</span></h2><div class="controls"><input class="search" placeholder="搜索项目或会话 ID" value="'+esc(filter)+'" aria-label="搜索会话"><select class="search" aria-label="排序">'+[["tokens","Token 用量"],["date","最近活跃"],["tools","工具调用"],["turns","轮次"]].map(([v,t])=>'<option value="'+v+'" '+(order===v?"selected":"")+'>'+t+'</option>').join("")+'</select></div></div><div class="tablewrap"><table class="table"><thead><tr><th>项目</th><th>会话 ID（尾部）</th><th>Token</th><th>轮次</th><th>工具调用</th><th>最近活跃</th></tr></thead><tbody>'+rows(s)+'</tbody></table></div></section>'+
        '<footer class="foot">Token、排行与会话来自同一批本机可读日志，日志缺失时使用监视器聚合缓存。订阅额度以官方账户数据为准。未估算 API 费用。'+(s.stats?.skipped?" · "+s.stats.skipped+" 个日志暂不可读":"")+(u.usageHistory?.error?" · "+esc(u.usageHistory.error):"")+'</footer></main>';
      host.scrollTop=scroll;
      host.shadowRoot.querySelectorAll("[data-range]").forEach(b=>b.onclick=()=>{range=Number(b.dataset.range);render();});
      host.shadowRoot.querySelector(".back").onclick=close;
      host.shadowRoot.querySelector(".usage-settings").onclick=()=>window.__CODEX_USAGE_MONITOR_STATE__?.openDashboardSettings?.();
      host.shadowRoot.querySelector("input.search").oninput=e=>{filter=e.target.value;host.shadowRoot.querySelector("tbody").innerHTML=rows(s);};
      host.shadowRoot.querySelector("select").onchange=e=>{order=e.target.value;host.shadowRoot.querySelector("tbody").innerHTML=rows(s);};
      if(focus){const field=host.shadowRoot.querySelector("input.search");field.focus();field.setSelectionRange(...selection);}
    }
    function anchor(){return document.querySelector('button[data-sidebar-destination="builtin:skills"]')||[...document.querySelectorAll("nav button")].find(b=>/^(插件|Plugins|Skills)$/.test(b.textContent.trim()));}
    function position(){
      if(!host)return;
      const rect=navButton?.closest("nav")?.getBoundingClientRect();
      if(!rect||rect.width<10){close();return;}
      const main=[...document.querySelectorAll('main,[role="main"],[class*="app-shell-main-content-border-width"]')].find(el=>{const r=el.getBoundingClientRect();return r.x>=rect.right-2&&r.width>100&&r.height>100});
      const r=main?.getBoundingClientRect(),bg=main?getComputedStyle(main).backgroundColor:getComputedStyle(document.body).backgroundColor,rgb=bg.match(/\d+(?:\.\d+)?/g)?.map(Number);
      host.dataset.dark=String(Boolean(rgb?.length>=3&&rgb[0]+rgb[1]+rgb[2]<300||document.documentElement.classList.contains("dark")));
      Object.assign(host.style,{left:Math.round(r?.left??rect.right)+"px",top:Math.round(r?.top??rect.top)+"px",right:"0px",bottom:"0px"});
    }
    function show(){
      if(open){close();return;}
      window.__CODEX_USAGE_CONTEXT_PANEL__?.close?.();open=true;navButton?.setAttribute("aria-pressed","true");if(navButton)navButton.style.background="var(--color-background-secondary,rgba(128,128,128,.16))";host=document.createElement("div");host.id="codex-usage-dashboard-page";host.attachShadow({mode:"open"});document.body.append(host);position();
      if(!host)return;render();host.shadowRoot.querySelector(".back")?.focus();
    }
    function close(){window.__CODEX_USAGE_MONITOR_STATE__?.closeDashboardSettings?.();open=false;host?.remove();host=null;navButton?.setAttribute("aria-pressed","false");if(navButton)navButton.style.background="";}
    function sync(){
      const a=anchor();
      if(a&&(!navButton?.isConnected||navButton.parentElement!==a.parentElement)){
        navButton?.remove();navButton=document.createElement("button");navButton.type="button";navButton.id="codex-usage-dashboard-nav";navButton.className=a.className;
        navButton.setAttribute("aria-pressed",String(open));navButton.setAttribute("aria-label","用量统计");
        navButton.innerHTML='<span style="display:inline-flex;align-items:center;gap:9px"><span aria-hidden="true" style="font-size:17px;line-height:1">▥</span><span>用量统计</span></span>';
        navButton.onclick=show;a.after(navButton);
      }
      if(open){position();const revisions=[state(),window.__CODEX_USAGE_DASHBOARD_STATS__];if(!lastUsage||revisions[0]!==lastUsage[0]||revisions[1]!==lastUsage[1]){lastUsage=revisions;render();}}
    }
    function outside(e){if(open&&e.target instanceof Element&&e.target.closest("nav")&&!e.target.closest("#codex-usage-dashboard-nav"))close();}
    function keydown(e){if(e.key==="Escape"&&open){close();navButton?.focus();}}
    document.addEventListener("pointerdown",outside,true);document.addEventListener("keydown",keydown);window.addEventListener("resize",position);
    const timer=setInterval(sync,900);sync();
    window[key]={dispose(){clearInterval(timer);close();navButton?.remove();document.removeEventListener("pointerdown",outside,true);document.removeEventListener("keydown",keydown);window.removeEventListener("resize",position);delete window[key];},render,show,close,summarize};
  }
  registry.dashboard={mount,summarize};
})();
