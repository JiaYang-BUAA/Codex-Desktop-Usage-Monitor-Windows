(() => {
  const registry = window.__CODEX_USAGE_MONITOR_MODULES__ ||= {};
  const key = "__CODEX_USAGE_DASHBOARD__";
  const esc = v => String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const compact = new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 2 });
  const fmt = n => Number.isFinite(n) ? compact.format(n) : "—";
  const full = n => Number.isFinite(n)?n.toLocaleString("zh-CN"):"—";
  const day = t => {const d=new Date(t);return [d.getFullYear(),d.getMonth()+1,d.getDate()].map((v,i)=>String(v).padStart(i?2:4,"0")).join("-");};
  function summarize(u,range,now=Date.now()){
    range = [1, 7, 30].includes(range) ? range : 30;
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
        if (!daily.has(d.date) || !(d.tokens || d.turns || Object.keys(d.tools ?? {}).length)) continue;
        const bucket=daily.get(d.date);
        if(d.tokens>0){bucket.known=true;bucket.total+=d.tokens;totals.total+=d.tokens;totals.known++;
          for(let h=0;h<24;h++)bucket.hours[h]+=d.hours?.[h]||0;
          if(d.partsKnown&&[d.input,d.cached,d.output].every(Number.isFinite)){totals.input+=d.input;totals.cached+=d.cached;totals.output+=d.output;}else totals.partsKnown=false;}
        tokens+=d.tokens||0;count+=d.turns||0;lastDate=d.date>lastDate?d.date:lastDate;
        for(const [name,n] of Object.entries(d.models??{}))models.set(name,(models.get(name)||0)+n);
        for(const [name,n] of Object.entries(d.tools??{})){tools.set(name,(tools.get(name)||0)+n);sessionTools+=n;}
      }
      if(!tokens&&!count&&!sessionTools)continue;
      sessions.push({id:session.id,project:session.project,tokens,turns:count,tools:sessionTools,date:lastDate});
      if (tokens) projects.set(session.project,(projects.get(session.project)||0)+tokens);
      turns+=count;calls+=sessionTools;
    }
    const rank=m=>[...m].sort((a,b)=>b[1]-a[1]);
    return {...totals,first:day(start),last:day(now),daily:[...daily.values()],stats,sessions,turns,calls,projects:rank(projects),models:rank(models),tools:rank(tools)};
  }
  const css = [
    ':host{all:initial;position:fixed;display:block;outline:none;z-index:1000;overflow:auto;overscroll-behavior:contain;container-type:inline-size;background:var(--bg);color:var(--fg);font:13px/1.5 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;--bg:#f5f6f8;--panel:#fff;--fg:#20242b;--muted:#636c79;--line:#e1e5eb;--accent:#2563eb;--soft:#edf3ff;--track:#e8edf4;scrollbar-color:var(--line) transparent}',
    ':host([data-dark=true]){color-scheme:dark;--bg:#171717;--panel:#222;--fg:#eee;--muted:#aaa;--line:#383838;--soft:#25324a;--track:#323943;--accent:#78a9ff}',
    '*{box-sizing:border-box}button,input,select{font:inherit;color:inherit}button:disabled{cursor:default;opacity:.45}button{cursor:pointer}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}',
    '.wrap{max-width:1640px;margin:auto;padding:25px 28px 38px}.header,.controls,.panelhead,.legendrow{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.header{margin-bottom:18px}h1{font-size:24px;line-height:1.25;letter-spacing:-.6px;margin:0 0 5px;font-weight:650}.muted{color:var(--muted);font-size:12px}',
    '.seg{display:flex;border:1px solid var(--line);border-radius:9px;background:var(--panel);padding:3px}.seg button,.pager button{border:0;background:transparent;padding:6px 12px;border-radius:6px;font-weight:550}.seg button[aria-pressed=true]{background:var(--fg);color:var(--panel)}.pager button{border:1px solid var(--line);background:var(--panel)}.pager[hidden]{display:none}.pager{display:flex;align-items:center;gap:8px;justify-content:flex-end;margin-top:10px}',
    '.cards{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px;margin:0 0 14px}.card,.panel{border:1px solid var(--line);border-radius:12px;background:var(--panel);min-width:0}.card{padding:15px 16px}.card strong{display:block;font-size:24px;margin:8px 0 3px;font-variant-numeric:tabular-nums;letter-spacing:-.4px;overflow-wrap:anywhere}',
    '.grid{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);gap:14px;margin-bottom:14px}.panel{padding:16px 18px}.panel h2{font-size:14px;margin:0;font-weight:650}.panelhead{padding-bottom:11px;border-bottom:1px solid var(--line);margin-bottom:14px}.three{grid-template-columns:repeat(3,minmax(0,1fr))}',
    '.plot{display:flex;gap:clamp(2px, .5cqi, 7px);height:185px;padding:9px 0 0;overflow:hidden}.barcol{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:5px}.bar-track{height:100%;width:100%;display:flex;align-items:flex-end;justify-content:center;border-bottom:1px solid var(--line)}.bar{width:65%;max-width:30px;background:var(--accent);border-radius:3px 3px 0 0;min-height:2px}.bar.unknown{background:var(--track)}.barcol:first-child .bar-label{align-self:flex-start}.barcol:last-child .bar-label{align-self:flex-end}.bar-label{font-size:10px;color:var(--muted);white-space:nowrap}',
    '.composition{display:flex;align-items:center;gap:24px;min-height:190px}.donut{width:142px;height:142px;flex:0 0 142px;border-radius:50%;display:grid;place-items:center}.hole{width:105px;height:105px;border-radius:50%;background:var(--panel);display:grid;place-content:center;text-align:center}.hole b{font-size:21px}.legend{flex:1;display:grid;gap:11px}.legendrow{gap:8px;flex-wrap:nowrap}.dot{display:inline-block;width:9px;height:9px;border-radius:3px;margin-right:7px}',
    '.heat{display:grid;grid-template-columns:38px repeat(24,minmax(0,1fr));gap:3px;align-items:center}.heat span{font-size:10px;color:var(--muted);text-align:center}.cell{height:13px;border-radius:2px;background:var(--track)}.cell:focus-visible{outline:2px solid var(--accent)}',
    '.rank{display:grid;gap:9px;max-height:248px;overflow:auto}.rankitem{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:5px}.rankitem b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.track{height:5px;grid-column:1/-1;border-radius:3px;background:var(--track)}.track i{display:block;height:100%;border-radius:3px;background:var(--accent)}.quota{display:grid;gap:12px}.quota strong{font-size:22px}.quota .track{height:8px}',
    '.tablewrap{overflow:auto;max-height:420px}.table{border-collapse:collapse;width:100%;text-align:left;white-space:nowrap}.table th,.table td{padding:10px 12px;border-bottom:1px solid var(--line)}.table th{font-size:11px;color:var(--muted);font-weight:550;background:var(--panel);position:sticky;top:0}.table td:nth-child(n+3){font-variant-numeric:tabular-nums}.table tr:hover{background:var(--soft)}.search{background:var(--panel);border:1px solid var(--line);border-radius:7px;padding:7px 10px;min-width:145px}.empty{color:var(--muted);padding:28px 4px;text-align:center}.sub{margin-top:14px}.foot{color:var(--muted);font-size:11px;margin:14px 2px}',
    '@container (max-width:1400px){.cards{grid-template-columns:repeat(3,minmax(0,1fr))}.three{grid-template-columns:repeat(2,minmax(0,1fr))}}@container (max-width:1000px){.wrap{padding:16px}.grid,.three{grid-template-columns:1fr}.cards{grid-template-columns:repeat(2,minmax(0,1fr))}.composition{gap:14px}.card strong{font-size:20px}}',
    '.wrap,.controls{min-width:0}.controls{max-width:100%}.search{max-width:100%;min-width:0}.legendrow{overflow-wrap:anywhere}.plot{position:relative}.plot .bar-label{position:absolute;bottom:0}.barcol{padding-bottom:20px}.table td:first-child{max-width:240px;overflow:hidden;text-overflow:ellipsis}',
    '@container (max-width:520px){.composition{flex-direction:column;align-items:stretch}.donut{align-self:center}.wrap{padding:10px}.panel,.card{padding:10px}.heat{gap:2px}.legendrow{flex-wrap:wrap}.seg button{padding:6px}.plot .bar-label{font-size:9px}.barcol:nth-child(26) .bar-label{display:none}}'
  ].join("");

  function mount(){
    window[key]?.dispose?.();
    let navButton=null, host=null, range=30, filter="", order="tokens", page=0;
    let summary=null, lastUsage=null, lastDay=null, lastRevision=null, disposed=false;
    const pageSize=50;
    const state=()=>window.__CODEX_USAGE_MONITOR_STATE__;
    const query=selector=>host.shadowRoot.querySelector(selector);
    const metric=(u,source,id)=>u?.sources?.[source]?.metrics?.find(m=>m.id===id)?.value??"—";
    const card=(label,value,caption)=>'<section class="card"><span class="muted">'+label+'</span><strong>'+esc(value)+'</strong><div class="muted">'+esc(caption)+'</div></section>';
    const panel=(title,label,body)=>'<section class="panel"><div class="panelhead"><h2>'+title+'</h2><span class="muted">'+esc(label)+'</span></div>'+body+'</section>';
    const empty=msg=>'<div class="empty">'+esc(msg)+'</div>';
    function ranks(items,formatter=fmt){
      if(!items.length)return empty("当前日期范围暂无记录");
      const max=Math.max(1,items[0][1]);
      return '<div class="rank">'+items.slice(0,12).map(([label,n])=>'<div class="rankitem" title="'+esc(label)+'"><b>'+esc(label)+'</b><span>'+esc(formatter(n))+'</span><div class="track"><i style="width:'+100*n/max+'%"></i></div></div>').join("")+'</div>';
    }
    function rows(reset=false){
      if(reset)page=0;
      const term=filter.trim().toLowerCase();
      const found=summary.sessions.filter(x=>!term||(x.project+" "+x.id).toLowerCase().includes(term))
        .sort((a,b)=>order==="date"?b.date.localeCompare(a.date):b[order]-a[order]);
      const pages=Math.ceil(found.length/pageSize);
      page=Math.max(0,Math.min(page,pages-1));
      const table=query(".tablewrap"), start=page*pageSize;
      const scroll=reset?0:table.scrollTop;
      query("tbody").innerHTML=found.length?found.slice(start,start+pageSize).map(x=>'<tr><td title="'+esc(x.project)+'">'+esc(x.project)+'</td><td title="'+esc(x.id)+'">'+esc(x.id.slice(-12))+'</td><td>'+full(x.tokens)+'</td><td>'+full(x.turns)+'</td><td>'+full(x.tools)+'</td><td>'+esc(x.date)+'</td></tr>').join(""):'<tr><td colspan="6" class="empty">暂无匹配会话</td></tr>';
      table.scrollTop=scroll;
      query(".pager").hidden=pages<=1;
      query(".pager span").textContent=(page+1)+" / "+pages;
      query(".prev").disabled=page===0;
      query(".next").disabled=page+1>=pages;
    }
    function live(u){
      const official=u.sources?.official;
      const session=id=>metric(u,"session",id);
      const total=metric(u,"official","lifetimeTokens");
      query(".cards > :last-child strong").textContent=Number.isFinite(Number(total))?fmt(Number(total)):total;
      const quotaBar=(label,id)=>{
        const item=official?.metrics?.find(m=>m.id===id);
        const v=item?.value??"—",n=Number.parseFloat(v),at=item?.resetsAt;
        const resetText=Number.isFinite(at)&&at>0
          ?new Date(at<1e12?at*1000:at).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"})
          :"—";
        return '<div><div class="legendrow"><span>'+label+'</span><strong>'+esc(v)+'</strong></div><div class="track"><i style="width:'+(Number.isFinite(n)?Math.max(0,Math.min(100,n)):0)+'%"></i></div><p class="muted">重置 '+esc(resetText)+'</p></div>';
      };
      query(".quota").innerHTML=quotaBar("5 小时剩余","primaryRemaining")+quotaBar("7 天剩余","secondaryRemaining");
      query(".quota").closest(".panel").querySelector(".muted").textContent=official?.status==="ready"?"实时状态":"等待读取或上次数据";
      query(".current").innerHTML=card("累计 Token",session("currentTaskTokens"),"当前会话")+card("上次回答",session("lastTurnTokens"),"Token")+card("执行总耗时",session("executionTime"),"本会话")+card("输出速度",session("lastOutputSpeed"),"正文");
    }
    function render(){
      if(!host)return;
      const stats=state()?.analytics?.dashboardStats;
      const u=state()?.usage;
      const revision=stats?.at??stats;
      const today=day(Date.now());
      if(!stats||stats.error||!Array.isArray(stats.sessions)){
        const text=stats?.error?"未能读取本机会话日志，稍后会自动重试。":"正在加载本机会话日志…";
        if(query(".empty")?.textContent!==text){
          host.shadowRoot.innerHTML='<style>'+css+'</style><main class="wrap"><h1>用量统计</h1><div role="status">'+empty(text)+'</div></main>';
        }
        summary=null;
        return;
      }
      if(summary&&lastRevision===revision&&lastDay===today&&summary.daily.length===range){
        if(lastUsage!==u)live(u??{});
        lastUsage=u;
        return;
      }
      const s=summarize({dashboardStats:stats},range);
      const reset=!summary||summary.daily.length!==range;
      summary=s;lastRevision=revision;lastDay=today;lastUsage=u;
      const max=Math.max(1,...s.daily.map(d=>d.total));
      const bars=s.daily.map((d,i)=>'<div class="barcol" title="'+esc(d.date)+' · '+(d.known?full(d.total)+" Token":"无采集记录")+'"><div class="bar-track"><div class="bar '+(d.known?"":"unknown")+'" style="height:'+(d.known?Math.max(1,100*d.total/max):1)+'%"></div></div><span class="bar-label">'+(i===0||i===s.daily.length-1||range<=7||i%5===0?esc(d.date.slice(5)):"&nbsp;")+'</span></div>').join("");
      const parts=s.partsKnown&&s.known?[["缓存输入",Math.min(s.cached,s.input),"#3979e8"],["非缓存输入",Math.max(0,s.input-s.cached),"#12a89d"],["输出",s.output,"#ec9750"]]:[];
      const partTotal=parts.reduce((n,x)=>n+x[1],0);let stop=0;
      const gradient=parts.map(([,v,c])=>{const from=stop;stop+=partTotal?100*v/partTotal:0;return c+" "+from+"% "+stop+"%";}).join(",");
      const composition=parts.length&&partTotal?'<div class="composition"><div class="donut" style="background:conic-gradient('+gradient+')"><div class="hole"><b>'+fmt(partTotal)+'</b><span class="muted">分类总量</span></div></div><div class="legend">'+parts.map(([name,n,c])=>'<div class="legendrow"><span><i class="dot" style="background:'+c+'"></i>'+name+'</span><div><b>'+fmt(n)+'</b> <span class="muted">'+(n/partTotal*100).toFixed(1)+'%</span></div></div>').join("")+'</div></div>':empty("分类数据尚不可用");
      const heatDays=s.daily.slice(-14);
      const heatMax=Math.max(1,...heatDays.flatMap(d=>d.hours));
      const heat='<div class="heat"><span></span>'+Array.from({length:24},(_,h)=>'<span>'+(h%3===0?h:"")+'</span>').join("")+heatDays.map(d=>'<span>'+d.date.slice(5)+'</span>'+d.hours.map((v,h)=>'<i class="cell" title="'+d.date+' '+h+':00 · '+(v?full(v)+" Token":"无记录")+'" style="'+(v?'background:color-mix(in srgb,var(--accent) '+(15+85*Math.sqrt(v/heatMax)).toFixed(0)+'%,var(--track))':"")+'"></i>').join("")).join("")+'</div>';
      const scroll=host.scrollTop;
      if(!query(".report")){
        host.shadowRoot.innerHTML='<style>'+css+'</style><main class="wrap"><header class="header"><div><h1>用量统计</h1><div class="muted"></div></div><div class="controls"><div class="seg" role="group" aria-label="时间范围">'+[[1,"今天"],[7,"近 7 天"],[30,"近 30 天"]].map(([n,t])=>'<button data-range="'+n+'" aria-pressed="'+(range===n)+'">'+t+'</button>').join("")+'</div></div></header>'+
          '<div class="report"></div>'+
        '<section class="panel sub"><div class="panelhead"><h2>会话明细 <span class="muted"></span></h2><div class="controls"><input class="search" placeholder="搜索项目或会话 ID" value="'+esc(filter)+'" aria-label="搜索会话"><select class="search" aria-label="排序">'+[["tokens","Token 用量"],["date","最近活跃"],["tools","工具调用"],["turns","轮次"]].map(([v,t])=>'<option value="'+v+'" '+(order===v?"selected":"")+'>'+t+'</option>').join("")+'</select></div></div><div class="tablewrap"><table class="table"><thead><tr><th>项目</th><th>会话 ID（尾部）</th><th>Token</th><th>轮次</th><th>工具调用</th><th>最近活跃</th></tr></thead><tbody></tbody></table></div><div class="pager" hidden><button class="prev">上一页</button><span></span><button class="next">下一页</button></div></section>'+
          '<footer class="foot"></footer></main>';
        host.shadowRoot.querySelectorAll("[data-range]").forEach(b=>b.onclick=()=>{range=Number(b.dataset.range);render();});
        query("input.search").oninput=e=>{filter=e.target.value;rows(true);};
        query("select").onchange=e=>{order=e.target.value;rows(true);};
        query(".prev").onclick=()=>{page--;rows();query(".tablewrap").scrollTop=0;};
        query(".next").onclick=()=>{page++;rows();query(".tablewrap").scrollTop=0;};
      }
      query(".header .muted").textContent=s.first+" 至 "+s.last+" · 本机 Codex 用量";
      host.shadowRoot.querySelectorAll("[data-range]").forEach(b=>b.setAttribute("aria-pressed",String(Number(b.dataset.range)===range)));
      query(".report").innerHTML=
        '<div class="cards">'+card("本地 Token",s.known?fmt(s.total):"—","所选时间范围")+card("会话",s.stats?full(s.sessions.length):"—","日志中的活跃会话")+card("缓存命中率",s.known&&s.partsKnown&&s.input?(s.cached/s.input*100).toFixed(1)+"%":"—","缓存输入 / 全部输入")+card("工具调用",s.stats?full(s.calls):"—","本机日志记录")+card("会话轮次",s.stats?full(s.turns):"—","日志中的开始事件")+card("官方累计 Token","—","账户统计")+'</div>'+
        '<div class="grid">'+panel("每日 Token 趋势",range+" 天",'<div class="plot">'+bars+'</div><div class="muted">悬停柱形查看精确值 · 灰色表示无采集记录</div>')+panel("Token 构成","所选周期",composition)+'</div>'+
        '<div class="grid">'+panel("按小时活动热力图","最近 "+heatDays.length+" 天",heat)+panel("订阅额度","",'<div class="quota"></div>')+'</div>'+
        '<div class="grid three">'+panel("项目用量排行","本地日志",ranks(s.projects))+panel("模型用量排行","本地日志",ranks(s.models))+panel("工具调用排行","次数",ranks(s.tools,full))+'</div>'+
        panel("当前会话","实时监视器",'<div class="cards current" style="margin:0;grid-template-columns:repeat(auto-fit,minmax(124px,1fr))"></div>');
      query(".sub h2 span").textContent=s.sessions.length+" 个";
      query(".foot").textContent="Token、排行与会话来自同一批本机可读日志。订阅额度以官方账户数据为准。未估算 API 费用。"+(stats.skipped?" · "+stats.skipped+" 个日志暂不可读":"");
      live(u??{});
      rows(reset);
      host.scrollTop=scroll;
    }
    function anchor(){
      return document.querySelector('nav button[data-sidebar-destination="builtin:skills"]')
        ||document.querySelector('nav button[data-sidebar-destination="builtin:automations"]')
        ||[...document.querySelectorAll("nav button")].find(b=>/^(插件|Plugins|Skills|自动化|Automations)$/.test(b.textContent.trim()));
    }
    function darkTheme(main){
      for(let el=main||document.body;el;el=el.parentElement){
        if(el.classList.contains("dark"))return true;
        if(el.classList.contains("light"))return false;
        const rgba=getComputedStyle(el).backgroundColor.match(/\d+(?:\.\d+)?/g)?.map(Number);
        if(rgba?.length>=3&&(rgba.length<4||rgba[3]>0.5))return rgba[0]+rgba[1]+rgba[2]<384;
      }
      return Boolean(window.matchMedia?.("(prefers-color-scheme: dark)")?.matches);
    }
    function position(){
      if(!host)return;
      const rect=navButton?.closest("nav")?.getBoundingClientRect();
      if(!host.isConnected||!rect||rect.width<10||rect.right<10||rect.height<10){close();return;}
      const main=[...document.querySelectorAll('main,[role="main"],[class*="app-shell-main-content-border-width"]')].find(el=>{
        const r=el.getBoundingClientRect();
        return r.left>=rect.right-2&&r.width>100&&r.height>100;
      });
      const r=main?.getBoundingClientRect(), dark=String(darkTheme(main));
      if(host.dataset.dark!==dark)host.dataset.dark=dark;
      Object.assign(host.style,{left:Math.round(r?.left??rect.right)+"px",top:Math.max(0,Math.round(r?.top??rect.top))+"px",right:"0px",bottom:"0px"});
    }
    function select(){
      if(!navButton)return;
      navButton.setAttribute("aria-pressed",String(Boolean(host)));
      navButton.style.background=host?"var(--color-background-secondary,rgba(128,128,128,.16))":"";
    }
    function show(){
      if(disposed)return;
      if(host){close();return;}
      window.__CODEX_USAGE_CONTEXT_PANEL__?.close?.();
      host=document.createElement("div");
      host.id="codex-usage-dashboard-page";
      host.tabIndex=-1;
      host.attachShadow({mode:"open"});
      document.body.append(host);
      select();
      position();
      if(!host)return;
      render();
      host.focus({preventScroll:true});
      state()?.ensure?.();
    }
    function close(){
      if(!host)return;
      host.remove();host=null;
      if(state()?.analytics)state().analytics.dashboardStats=null;
      summary=lastUsage=lastRevision=null;
      select();
      state()?.ensure?.();
    }
    function sync(){
      if(disposed)return;
      const a=anchor();
      if(!a){
        navButton?.remove();navButton=null;
        close();
        return;
      }
      if(!navButton?.isConnected||navButton.parentElement!==a.parentElement){
        navButton?.remove();
        navButton=document.createElement("button");
        navButton.type="button";
        navButton.id="codex-usage-dashboard-nav";
        navButton.className=a.className;
        navButton.style.cssText="flex-shrink:0;min-height:30px;white-space:nowrap;overflow:hidden;-webkit-app-region:no-drag";
        navButton.setAttribute("aria-label","用量统计");
        navButton.setAttribute("aria-controls","codex-usage-dashboard-page");
        navButton.innerHTML='<span style="display:inline-flex;align-items:center;gap:9px"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 15V9m6 6V3m6 12V6"/></svg><span>用量统计</span></span>';
        navButton.onclick=show;
        select();
      }
      if(a.nextElementSibling!==navButton)a.after(navButton);
      if(host){position();render();}
    }
    function outside(e){
      if(host&&e.target instanceof Element&&e.target.closest("nav")&&!navButton?.contains(e.target))close();
    }
    function keydown(e){
      if(host&&e.key==="Escape"){
        e.preventDefault();e.stopPropagation();
        close();navButton?.focus();
      }
    }
    document.addEventListener("pointerdown",outside,true);
    document.addEventListener("click",outside,true);
    document.addEventListener("keydown",keydown,true);
    window.addEventListener("resize",position);
    const timer=setInterval(sync,900);
    window[key]={
      dispose(){
        if(disposed)return;
        disposed=true;
        clearInterval(timer);
        document.removeEventListener("pointerdown",outside,true);
        document.removeEventListener("click",outside,true);
        document.removeEventListener("keydown",keydown,true);
        window.removeEventListener("resize",position);
        host?.remove();navButton?.remove();
        if(state()?.analytics)state().analytics.dashboardStats=null;
        host=navButton=summary=lastUsage=lastRevision=null;
        delete window[key];
      },
      render,sync,show,close,summarize,isOpen:()=>Boolean(host?.isConnected)
    };
    sync();
  }
  registry.dashboard={mount,summarize};
})();
