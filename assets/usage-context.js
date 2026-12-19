(() => {
  const registry = window.__CODEX_USAGE_MONITOR_MODULES__ ||= {};
  const ID="codex-context-tab", PAGE="codex-context-page", STATE="__CODEX_USAGE_CONTEXT_PANEL__";
  const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const n=v=>Number.isFinite(v)?v.toLocaleString("zh-CN"):"—";
  const short=v=>Number.isFinite(v)?new Intl.NumberFormat("zh-CN",{notation:"compact",maximumFractionDigits:2}).format(v):"—";
  const ms=v=>Number.isFinite(v)?(v>=60000?Math.floor(v/60000)+"m "+Math.round(v%60000/1000)+"s":(v/1000).toFixed(1)+"s"):"—";
  const pct=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)&&y>0?(100*x/y).toFixed(1)+"%":"—";
  const clock=t=>Number.isFinite(t)?new Date(t).toLocaleTimeString("zh-CN",{hour12:false}):"—";
  const css=[
    ':host{all:initial;display:block;position:fixed;container-type:inline-size;overflow:auto;overscroll-behavior:contain;z-index:1001;background:var(--bg);color:var(--fg);font:13px/1.5 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;--bg:#f5f6f8;--panel:#fff;--fg:#24272d;--muted:#626b79;--line:#e0e4eb;--accent:#2868dd;--soft:#ebf2ff;--track:#e9edf3}:host([data-dark=true]){--bg:#181818;--panel:#222;--fg:#f0f0f0;--muted:#a9a9a9;--line:#393939;--accent:#80acff;--soft:#25324a;--track:#343942}',
    '*{box-sizing:border-box}button,select{font:inherit;color:inherit;cursor:pointer}button:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.wrap{max-width:1750px;margin:auto;padding:20px 24px 32px}.top,.head,.line,.controls{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}.top{margin-bottom:15px}.top h1{font-size:22px;letter-spacing:-.5px;margin:0 0 3px}.muted{color:var(--muted);font-size:12px}.btn{border:1px solid var(--line);background:var(--panel);padding:6px 12px;border-radius:7px}.btn[aria-pressed=true]{background:var(--fg);color:var(--panel)}',
    '.cards{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px;margin-bottom:12px}.card,.panel{background:var(--panel);border:1px solid var(--line);border-radius:10px;min-width:0}.card{padding:12px 14px}.card b{font-size:23px;display:block;margin:3px 0;line-height:1.3;font-variant-numeric:tabular-nums}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-bottom:12px}.panel{padding:14px 16px}.head{padding-bottom:9px;border-bottom:1px solid var(--line);margin-bottom:12px}.head h2{font-size:14px;font-weight:650;margin:0}.three{grid-template-columns:repeat(3,minmax(0,1fr))}.empty{padding:24px;text-align:center;color:var(--muted)}',
    '.composition{display:flex;align-items:center;gap:22px;min-height:160px}.donut{width:132px;height:132px;flex:0 0 132px;border-radius:50%;display:grid;place-items:center}.hole{width:96px;height:96px;display:grid;place-content:center;background:var(--panel);border-radius:50%;text-align:center}.hole b{font-size:19px}.legend{display:grid;gap:10px;flex:1}.dot{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px}.track{height:7px;border-radius:4px;overflow:hidden;background:var(--track)}.track i{height:100%;display:block;border-radius:4px;background:var(--accent)}.rank{display:grid;gap:9px;max-height:200px;overflow:auto}.rankitem{display:grid;grid-template-columns:1fr auto;gap:4px}.rankitem span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.rankitem .track{grid-column:1/-1}',
    '.capacity{font-size:26px;font-weight:650;letter-spacing:-.5px;margin:5px 0 12px}.capacity span{font-size:13px;color:var(--muted);font-weight:400}.stack{display:flex;height:18px;border-radius:5px;overflow:hidden;background:var(--track);margin:12px 0}.stack i{display:block;height:100%}.taglist{display:flex;gap:6px;flex-wrap:wrap}.tag{border-radius:5px;padding:4px 8px;background:var(--track);font-size:12px}.chart{display:flex;align-items:flex-end;height:174px;gap:3px;overflow:auto;border-bottom:1px solid var(--line);padding:8px 2px 0}.chart button{flex:1;min-width:4px;max-width:25px;border:0;background:none;padding:0;height:100%;display:flex;align-items:flex-end;justify-content:center;border-radius:4px}.chart button:hover,.chart button[aria-pressed=true]{background:var(--soft)}.chart button i{width:100%;min-height:2px;background:#14a89a;border-radius:3px 3px 0 0;display:block}.chart button[aria-pressed=true] i{background:var(--accent)}.chart-axes{display:flex;justify-content:space-between;color:var(--muted);font-size:11px;margin-top:5px}.selected{padding:10px 12px;margin-top:12px;background:var(--soft);border-radius:7px}.selected b{font-variant-numeric:tabular-nums}',
    '.tablewrap{overflow:auto;max-height:330px}.table{width:100%;border-collapse:collapse;white-space:nowrap;text-align:left}.table th,.table td{padding:8px 11px;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}.table th{font-size:11px;color:var(--muted);position:sticky;top:0;background:var(--panel)}.table tr:hover{background:var(--soft)}.foot{color:var(--muted);font-size:11px;margin:14px 0 0}.sub{margin-top:12px}.small{font-size:11px}.event{display:grid;grid-template-columns:auto 1fr;gap:8px;padding:7px 0;border-bottom:1px solid var(--line)}@container (max-width:1200px){.cards{grid-template-columns:repeat(3,minmax(0,1fr))}.three{grid-template-columns:repeat(2,minmax(0,1fr))}}@container (max-width:850px){.wrap{padding:14px}.grid,.three{grid-template-columns:1fr}.cards{grid-template-columns:repeat(2,minmax(0,1fr))}.composition{gap:14px}}',
    '@container (max-width:510px){.composition{flex-wrap:wrap}.cards{gap:6px}.card,.panel{padding:10px}.wrap{padding:10px}.card b{font-size:19px}.controls{gap:6px}}'
  ].join("");
  const section=(title,caption,html)=>'<section class="panel"><div class="head"><h2>'+esc(title)+'</h2><span class="muted">'+esc(caption)+'</span></div>'+html+'</section>';
  const empty=t=>'<div class="empty">'+esc(t)+'</div>';
  const card=(title,value,caption)=>'<section class="card"><span class="muted">'+esc(title)+'</span><b>'+esc(value)+'</b><span class="muted">'+esc(caption)+'</span></section>';
  function ranking(rows,format=n){
    if(!rows?.length)return empty("暂无相关记录");
    const max=Math.max(1,...rows.map(r=>r[1]));
    return '<div class="rank">'+rows.slice(0,14).map(([k,v])=>'<div class="rankitem"><span title="'+esc(k)+'">'+esc(k)+'</span><b>'+esc(format(v))+'</b><div class="track"><i style="width:'+100*v/max+'%"></i></div></div>').join("")+'</div>';
  }
  function donut(rows,total,formatter){
    const valid=rows.filter(r=>Number.isFinite(r[1])&&r[1]>=0);
    const sum=valid.reduce((a,r)=>a+r[1],0);
    if(!sum)return empty("缺少可展示的分类数据");
    let end=0;const gradient=valid.map(([,value,color])=>{const start=end;end+=value/sum*100;return color+" "+start+"% "+end+"%";}).join(",");
    return '<div class="composition"><div class="donut" style="background:conic-gradient('+gradient+')"><div class="hole"><b>'+esc(formatter(total??sum))+'</b><span class="muted">合计</span></div></div><div class="legend">'+valid.map(([label,value,color])=>'<div class="line"><span><i class="dot" style="background:'+color+'"></i>'+esc(label)+'</span><span><b>'+esc(formatter(value))+'</b> <span class="muted">'+pct(value,sum)+'</span></span></div>').join("")+'</div></div>';
  }
  function mount(){
    window[STATE]?.dispose?.();
    let tabs=null,button=null,chatButton=null,host=null,openedThread=null,mode="request",selected=-1,last=null;
    const state=()=>window.__CODEX_USAGE_MONITOR_STATE__;
    function thread(){
      const monitor=state();
      // A narrow composer can hide the bar without invalidating the chat header.
      if(!monitor?.host?.isConnected || (!monitor.health.ok && monitor.health.reason!=="insufficient-composer-width"))return null;
      return monitor.usage.currentThreadId;
    }
    const context=()=>{
      const data=state()?.analytics.sessionContext;
      return openedThread && data?.threadId===openedThread && thread()===openedThread ? data : null;
    };
    function position(){
      if(!host)return;
      const head=tabs?.closest("[data-app-shell-main-titlebar]");
      const r=head?.getBoundingClientRect();
      if(!host.isConnected || !r || r.width<10 || !r.height){close();return;}
      const page=[...document.querySelectorAll('[data-app-shell-active-page="true"]')]
        .map(el=>el.getBoundingClientRect())
        .find(b=>b.width>0 && b.height>0 && b.left<r.right && b.right>r.left);
      const left=page?.left??r.left, top=Math.max(r.bottom,page?.top??0);
      const right=Math.min(innerWidth,page?.right??r.right), bottom=Math.min(innerHeight,page?.bottom??innerHeight);
      if(right<=left || bottom<=top){close();return;}
      const html=document.documentElement;
      const dark=html.classList.contains("dark") || getComputedStyle(html).colorScheme==="dark" ||
        (!html.classList.contains("light") && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
      host.dataset.dark=String(!!dark);
      Object.assign(host.style,{left:left+"px",top:top+"px",width:(right-left)+"px",height:(bottom-top)+"px"});
    }
    function render(){
      if(!host)return;
      const d=context(), root=host.shadowRoot, scroll=host.scrollTop, oldChartScroll=root.querySelector(".chart")?.scrollLeft, initialSelection=selected<0;
      const header='<header class="top"><div><h1>会话上下文</h1><div class="muted">仅统计当前会话 · '+esc(d?.lastModel||"本机日志")+'</div></div><div class="controls"><span class="muted">'+(d?.updatedAt?"日志更新 "+esc(clock(d.updatedAt)):"等待数据")+'</span></div></header>';
      if(!d||d.status!=="ready"){
        root.innerHTML='<style>'+css+'</style><main class="wrap">'+header+section("上下文统计","",empty(d?.reason||"正在读取当前会话的本机日志…"))+'</main>';
        return;
      }
      const t=d.totals||{},input=t.input,cached=t.cached,output=t.output,reason=t.reasoning;
      const parts=Number.isFinite(input)&&Number.isFinite(cached)&&Number.isFinite(output)?[
        ["缓存输入",Math.min(input,cached),"#3979e8"],["非缓存输入",Math.max(0,input-cached),"#1bb5a4"],
        ...(Number.isFinite(reason)?[["推理输出（输出子集）",Math.min(output,reason),"#9668de"],["其他输出",Math.max(0,output-reason),"#ed9b43"]]:[["输出",output,"#ed9b43"]])]:[];
      const colors=["#3979e8","#9668de","#1bb5a4","#ed9b43","#ed6ca5","#8a96aa"];
      const timeRows=(d.timing||[]).map(([k,v],i)=>[k,v,colors[i%colors.length]]);
      const timeTotal=timeRows.reduce((a,r)=>a+r[1],0);
      const used=d.lastInput,limit=d.capacity,ratio=Number.isFinite(used)&&Number.isFinite(limit)&&limit>0?Math.min(100,100*used/limit):0;
      const capacity='<div class="capacity">'+short(used)+' <span>/ '+short(limit)+' Token</span></div><div class="stack"><i title="最近一次请求输入" style="background:#3979e8;width:'+ratio+'%"></i></div><div class="line"><span>最近请求输入占用</span><b>'+pct(used,limit)+'</b></div><p class="muted">输入计数取自最近已记录的模型请求，不能预知下一次注入或压缩后的窗口。</p>';
      const list=mode==="request"?d.timeline:d.turns;
      const displayed=(list||[]).slice(-100),max=Math.max(1,...displayed.map(r=>r.input||r.total||0));
      if(selected<0||selected>=displayed.length)selected=displayed.length-1;
      const detail=displayed[selected],prior=displayed[selected-1];
      const breakdown=detail&&Number.isFinite(detail.input)&&Number.isFinite(detail.cached)?[["缓存输入",Math.min(detail.cached,detail.input),"#3979e8"],["非缓存输入",Math.max(0,detail.input-detail.cached),"#1bb5a4"]]:[];
      const browser=detail?'<div class="line"><b>'+esc(mode==="request"?"选中请求":"选中轮次")+'</b><span class="muted">输入 '+n(detail.input)+' Token</span></div><div class="stack">'+breakdown.map(([,v,c])=>'<i style="background:'+c+';width:'+(detail.input?100*v/detail.input:0)+'%"></i>').join("")+'</div>'+breakdown.map(([label,v,color])=>'<details style="margin:7px 0;padding:8px;border:1px solid var(--line);border-radius:6px"><summary style="cursor:pointer"><i class="dot" style="background:'+color+'"></i>'+esc(label)+' · '+n(v)+' Token <span class="muted">'+pct(v,detail.input)+'</span></summary><p class="muted">来自所选记录的官方输入计数。'+(label==="缓存输入"?"命中缓存的输入部分。":"未命中缓存的输入部分。")+'</p></details>').join("")+'<div class="line" style="margin-top:11px"><span>输出 Token</span><b>'+n(detail.output)+'</b></div><div class="line"><span>其中推理 Token</span><b>'+n(detail.reasoning)+'</b></div><p class="muted">内容来源的消息数量见「输入输出事件」，日志没有逐类别 Token 明细。</p>':empty("暂无请求信息");
      const chart=displayed.length?'<div class="chart">'+displayed.map((r,i)=>'<button data-point="'+i+'" aria-label="第 '+(i+1)+' 项，'+n(r.input||r.total)+' Token" title="'+esc(clock(r.at??r.startedAt))+' · '+esc(n(r.input??r.total))+' Token" aria-pressed="'+(i===selected)+'"><i style="height:'+Math.max(1,100*(r.input??r.total??0)/max)+'%"></i></button>').join("")+'</div><div class="chart-axes"><span>'+esc(clock(displayed[0].at??displayed[0].startedAt))+'</span><span>'+esc(clock(displayed.at(-1).at??displayed.at(-1).startedAt))+'</span></div>':empty("暂无模型请求记录");
      const details=detail?'<div class="selected"><b>'+(mode==="request"?"模型请求":"会话轮次")+' '+(selected+1)+' / '+displayed.length+'</b><div class="taglist" style="margin-top:9px">'+[["时间",clock(detail.at??detail.startedAt)],["输入",n(detail.input)],["缓存",pct(detail.cached,detail.input)],["输出",n(detail.output)],["推理",n(detail.reasoning)],["Token",n(detail.total)],["输入变化",prior&&Number.isFinite(detail.input)&&Number.isFinite(prior.input)?(detail.input-prior.input>0?"+":"")+n(detail.input-prior.input):"—"],["耗时",ms(detail.durationMs)]].map(([k,v])=>'<span class="tag">'+esc(k)+' '+esc(v)+'</span>').join("")+'</div></div>':'';
      const eventList=(d.contextEvents||[]).slice(-8).reverse().map(e=>'<div class="event"><span class="muted">'+esc(clock(e.at))+'</span><span>'+esc(e.type)+'</span></div>').join("")||empty("未记录压缩或新增工具定义");
      const events='<div class="taglist"><span class="tag">压缩 '+n(d.compactions)+'</span><span class="tag">新增工具定义 '+n(d.additions)+'</span><span class="tag">识别技能文件读取 '+n(d.skillReads)+'</span></div>'+eventList;
      const rows=(d.turns||[]).slice().reverse().map((r,i)=>'<tr><td>'+esc(clock(r.startedAt??r.completedAt))+'</td><td>'+esc(r.model)+'</td><td>'+n(r.requests)+'</td><td>'+n(r.total)+'</td><td>'+pct(r.cached,r.input)+'</td><td>'+n(r.tools)+'</td><td>'+ms(r.durationMs)+'</td><td>'+ms(r.firstTokenMs)+'</td></tr>').join("");
      root.innerHTML='<style>'+css+'</style><main class="wrap">'+header+
        '<div class="cards">'+card("轮次",n(d.turnCount),"日志中的会话轮次")+card("模型请求",n(d.requestCount),d.exact+" 条逐请求 · "+d.fallback+" 条旧格式")+card("Token 消耗",short(t.total),"本会话累计")+card("缓存命中",pct(cached,input),"输入缓存")+card("工具调用",n(d.toolCount),"本机会话调用")+card("轮次耗时",ms(d.elapsedMs),"已完成轮次")+'</div>'+
        '<div class="grid">'+section("Token 统计","输入 / 输出 / 推理",donut(parts,t.total,short))+section("耗时统计","事件时长合计（可能重叠）",donut(timeRows,timeTotal,ms)+'<p class="muted">平均首字延迟 '+esc(ms(d.meanFirstTokenMs))+' · 轮次耗时与事件累计时长采用不同口径。</p>')+'</div>'+
        '<div class="grid">'+section("当前上下文",d.lastModel||"模型",capacity)+section("上下文事件","基于日志元数据",events)+'</div>'+
        '<div class="grid three">'+section("输入输出事件","次数",ranking(d.items))+section("工具调用","次数",ranking(d.tools))+section("命令执行","次数",ranking(d.commands))+'</div>'+
        '<div class="grid"><section class="panel"><div class="head"><h2>上下文时间线</h2><div class="controls"><span class="muted">输入 Token · 点击柱形查看详情</span><button class="btn" data-mode="request" aria-pressed="'+(mode==="request")+'">请求</button><button class="btn" data-mode="turn" aria-pressed="'+(mode==="turn")+'">轮次</button></div></div>'+chart+details+'</section>'+section("上下文浏览器",mode==="request"?"按请求":"按轮次",browser)+'</div>'+
        '<section class="panel sub"><div class="head"><h2>轮次明细</h2><span class="muted">最近 '+(d.turns||[]).length+' 轮</span></div><div class="tablewrap"><table class="table"><thead><tr><th>开始时间</th><th>模型</th><th>请求数</th><th>Token</th><th>缓存命中</th><th>工具</th><th>耗时</th><th>首字延迟</th></tr></thead><tbody>'+ (rows||'<tr><td colspan="8">暂无记录</td></tr>')+'</tbody></table></div></section>'+
        '<footer class="foot">统计来自指定会话的本机日志。系统提示、工具定义、用户消息等内容类别的精确 Token 分摊未由 Codex 日志提供，因此以可验证的缓存/输入/输出及事件数展示。界面仅接收统计元数据，不显示提示词、工具参数、命令内容或工具输出原文。时间线保留最近 100 项，累计值覆盖可读日志中的全部轮次。</footer></main>';
      host.scrollTop=scroll;
      const plot=root.querySelector(".chart");if(plot)plot.scrollLeft=initialSelection?plot.scrollWidth:(oldChartScroll??0);
      root.querySelectorAll("[data-mode]").forEach(b=>b.onclick=()=>{mode=b.dataset.mode;selected=-1;render();});
      root.querySelectorAll("[data-point]").forEach(b=>b.onclick=()=>{selected=Number(b.dataset.point);render();});
    }
    function selectTab(contextActive) {
      for(const [tab,active] of [[chatButton,!contextActive],[button,contextActive]]) {
        if(!tab)continue;
        tab.setAttribute("aria-selected",String(active));
        tab.tabIndex=active?0:-1;
        tab.style.color=active?"#3979e8":"";
        tab.style.borderBottomColor=active?"#3979e8":"transparent";
      }
    }
    function close(){
      if(!host)return;
      host.remove();host=null;openedThread=null;last=null;selectTab(false);
      delete state()?.analytics.sessionContext;
      state()?.ensure?.();
    }
    function show(){
      if(host)return;
      openedThread=thread();if(!openedThread)return;
      window.__CODEX_USAGE_DASHBOARD__?.close?.();host=document.createElement("div");host.id=PAGE;host.setAttribute("role","tabpanel");host.setAttribute("aria-labelledby",ID);host.attachShadow({mode:"open"});document.body.append(host);
      selectTab(true);mode="request";selected=-1;position();
      if(host){last=context();render();state()?.ensure?.();}
    }
    function showChat(){window.__CODEX_USAGE_DASHBOARD__?.close?.();close();}
    function sync(){
      const id=thread(),head=document.querySelector("[data-app-shell-main-titlebar]"),title=head?.querySelector("button.conversation-header-control"),anchor=title?.parentElement;
      if(!id||!anchor||!title.getBoundingClientRect().width||title.closest('[inert],[aria-hidden="true"],[data-app-shell-active-page="false"]')){close();tabs?.remove();tabs=null;button=null;chatButton=null;return;}
      if(!tabs?.isConnected||tabs.parentElement!==anchor.parentElement){
        tabs?.remove();tabs=document.createElement("div");tabs.id="codex-conversation-tabs";tabs.setAttribute("role","tablist");tabs.setAttribute("aria-label","会话视图");
        tabs.style.cssText="display:inline-flex;align-items:center;gap:2px;flex-shrink:0;margin-left:10px;pointer-events:auto;-webkit-app-region:no-drag";
        function createTab(tabId,label,onClick){
          const tab=document.createElement("button");tab.type="button";tab.id=tabId;tab.textContent=label;tab.setAttribute("role","tab");
          tab.style.cssText="-webkit-app-region:no-drag;pointer-events:auto;flex-shrink:0;font:inherit;font-size:13px;padding:5px 10px 6px;background:transparent;border:0;border-bottom:2px solid transparent;cursor:pointer;white-space:nowrap";
          tab.onclick=onClick;return tab;
        }
        chatButton=createTab("codex-chat-tab","对话",showChat);button=createTab(ID,"上下文",show);button.setAttribute("aria-controls",PAGE);tabs.append(chatButton,button);anchor.after(tabs);selectTab(Boolean(host));
        tabs.addEventListener("keydown",e=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;e.preventDefault();const next=e.key==="Home"?chatButton:e.key==="End"?button:e.target===chatButton?button:chatButton;next.click();next.focus();});
      }
      if(host&&openedThread!==id){close();return;}
      if(host){
        position();
        const value=context();
        if(value!==last){
          const rows=mode==="request"?last?.timeline:last?.turns;
          if(selected===Math.min(100,rows?.length??0)-1)selected=-1;
          last=value;
          render();
        }
      }
    }
    function outside(e){if(host&&e.target instanceof Element&&e.target.closest("nav"))close();}
    function keydown(e){if(e.key==="Escape"&&host){close();chatButton?.focus();}}
    document.addEventListener("pointerdown",outside,true);document.addEventListener("keydown",keydown);window.addEventListener("resize",position);
    const timer=setInterval(sync,800);sync();
    window[STATE]={show,close,sync,isOpen:()=>Boolean(host?.isConnected),dispose(){clearInterval(timer);close();tabs?.remove();document.removeEventListener("pointerdown",outside,true);document.removeEventListener("keydown",keydown);window.removeEventListener("resize",position);delete window[STATE];}};
  }
  registry.contextPanel={mount};
})();
