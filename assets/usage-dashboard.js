(() => {
  const registry = window.__CODEX_USAGE_MONITOR_MODULES__ ||= {};
  const key = "__CODEX_USAGE_DASHBOARD__";
  const esc = v => String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const ranges = [[1,"今天"],[7,"近 7 天"],[14,"近 14 天"],[30,"近 30 天"],
    [90,"近 90 天"],[180,"近 180 天"],[365,"近 365 天"],["all","全部"]];
  const fmt = n => Number.isFinite(n) ? registry.history.tokenDetail(n, false) : "—";
  function tokenMetric(source,id) {
    const item = source?.metrics?.find(m=>m.id===id);
    const value = item?.value ?? "—";
    if(Number.isFinite(item?.exactTokens))return fmt(item.exactTokens)+(item.incomplete?"+":"");
    const raw = String(value).replaceAll(",","");
    return /^\d+$/.test(raw) ? fmt(Number(raw)) : value;
  }
  const full = n => Number.isFinite(n)?n.toLocaleString("zh-CN"):"—";
  const day = t => {const d=new Date(t);return [d.getFullYear(),d.getMonth()+1,d.getDate()].map((v,i)=>String(v).padStart(i?2:4,"0")).join("-");};
  function countTurns(row,first) {
    let count = row.mainTurns ?? row.turns ?? 0;
    for (const [previous, n] of Object.entries(row.continued || {})) {
      if (previous < first) count += n;
    }
    return count;
  }
  function summarize(u,range,now=Date.now()){
    if(!ranges.some(([id])=>id===range))range=30;
    const start=new Date(now);
    start.setHours(0,0,0,0);
    if(range==="all"){
      let first=day(start);
      for(const session of u?.dashboardStats?.sessions??[]){
        for(const row of session.days??[]){
          if(row.date<first && /^\d{4}-\d{2}-\d{2}$/.test(row.date))first=row.date;
        }
      }
      if(!u?.dashboardStats)for(const b of u?.usageHistory?.tokenBuckets??[]){
        if(Number.isFinite(b.start) && day(b.start)<first)first=day(b.start);
      }
      const [year,month,date]=first.split("-").map(Number);
      start.setFullYear(year,month-1,date);
    }else start.setDate(start.getDate()-range+1);
    const daily=new Map();
    for(const d=new Date(start);d.getTime()<=now;d.setDate(d.getDate()+1)){
      const date=day(d);
      daily.set(date,{date,weekday:(d.getDay()+6)%7,total:0,hours:Array(24).fill(0),known:false});
    }
    const totals={total:0,input:0,cached:0,output:0,known:0,partsKnown:true};
    for(const b of u?.dashboardStats ? [] : (u?.usageHistory?.tokenBuckets??[])){
      const d=daily.get(day(b.start));if(!d||b.start>now||!Number.isFinite(b.totalTokens))continue;
      d.total+=b.totalTokens;d.known=true;d.hours[new Date(b.start).getHours()]+=b.totalTokens;
      totals.total+=b.totalTokens;totals.known++;
      if([b.inputTokens,b.cachedInputTokens,b.outputTokens].every(Number.isFinite)){
        totals.input+=b.inputTokens;totals.cached+=b.cachedInputTokens;totals.output+=b.outputTokens;
      }else totals.partsKnown=false;
    }
    const first=day(start);
    const stats=u?.dashboardStats, projects=new Map(), models=new Map(), tools=new Map(), sessions=[];
    const byProject=new Map();
    let turns=0,calls=0;
    for(const session of stats?.sessions??[]){
      let tokens=0,agentTokens=0,count=0,sessionTools=0,lastDate="";
      const billing=[];
      for(const d of session.days??[]){
        if (!daily.has(d.date) || !(d.tokens || d.turns || Object.keys(d.tools ?? {}).length)) continue;
        const bucket=daily.get(d.date);
        if(d.tokens>0){bucket.known=true;bucket.total+=d.tokens;totals.total+=d.tokens;totals.known++;
          for(let h=0;h<24;h++)bucket.hours[h]+=d.hours?.[h]||0;
          if(d.partsKnown&&[d.input,d.cached,d.output].every(Number.isFinite)){totals.input+=d.input;totals.cached+=d.cached;totals.output+=d.output;}else totals.partsKnown=false;}
        tokens+=d.tokens||0;agentTokens+=d.agentTokens||0;count+=countTurns(d,first);lastDate=d.date>lastDate?d.date:lastDate;
        turns+=d.turns||0;
        for(const item of d.billing||[])billing.push(item);
        if(d.tokens>0){
          if(!byProject.has(session.project))byProject.set(session.project,new Map());
          const breakdown=byProject.get(session.project);
          const add=(name,n)=>{
            breakdown.set(name,(breakdown.get(name)||0)+n);
            models.set(name,(models.get(name)||0)+n);
          };
          const entries=Object.entries(d.models??{}).filter(([,n])=>Number.isFinite(n)&&n>0);
          const attributed=entries.reduce((sum,[,n])=>sum+n,0);
          if(attributed<=d.tokens)for(const [name,n] of entries)add(name,n);
          if(attributed!==d.tokens)add("未识别模型",attributed>d.tokens?d.tokens:d.tokens-attributed);
        }
        for(const [name,n] of Object.entries(d.tools??{})){tools.set(name,(tools.get(name)||0)+n);sessionTools+=n;}
      }
      if(!tokens&&!count&&!sessionTools)continue;
      sessions.push({id:session.id,title:session.title,project:session.project,tokens,agentTokens,turns:count,tools:sessionTools,date:lastDate,billing});
      if (tokens) projects.set(session.project,(projects.get(session.project)||0)+tokens);
      calls+=sessionTools;
    }
    const rank=m=>[...m].sort((a,b)=>b[1]-a[1]);
    return {...totals,range,first:day(start),last:day(now),daily:[...daily.values()],stats,sessions,turns,calls,projects:rank(projects),models:rank(models),tools:rank(tools),byProject};
  }
  // Aggregate before formatting. A long range must not turn hundreds of days
  // into sub-pixel bars or silently discard the start of the selected period.
  function trend(daily){
    const unit=daily.length<=31?"日":daily.length<=180?"周":daily.length<=730?"月":daily.length<=2922?"季度":"年";
    const groups=[];
    for(const d of daily){
      const month=Number(d.date.slice(5,7));
      const key=unit==="日"?d.date:unit==="月"?d.date.slice(0,7):
        unit==="季度"?d.date.slice(0,4)+" Q"+Math.ceil(month/3):d.date.slice(0,4);
      let group=groups.at(-1);
      if(!group || (unit==="周"?d.weekday===0:group.key!==key)){
        group={key,first:d.date,last:d.date,total:0,known:false};
        groups.push(group);
      }
      group.last=d.date;
      group.total+=d.total;
      group.known ||= d.known;
    }
    const max=groups.reduce((n,g)=>Math.max(n,g.total),1);
    const bars=groups.map((g,i)=>{
      const date=g.first===g.last?g.first:g.first+" 至 "+g.last;
      const tooltip=date+" · "+(g.known?fmt(g.total)+" Token":"无采集记录");
      const label=unit==="日"||unit==="周"?g.first.slice(5):g.key;
      const show=i===0||i===groups.length-1||i===Math.floor((groups.length-1)/2);
      return '<div class="barcol" title="'+esc(tooltip)+'"><div class="bar-track"><div class="bar '+(g.known?"":"unknown")+'" style="height:'+(g.known?Math.max(1,100*g.total/max):1)+'%"></div></div>'+(show?'<span class="bar-label">'+esc(label)+'</span>':"")+'</div>';
    }).join("");
    return {unit,bars};
  }
  function heatRows(daily){
    if(daily.length<=14)return daily.map(d=>({label:d.date.slice(5).replace("-","/"),title:d.date,hours:d.hours}));
    const rows=Array.from("一二三四五六日",v=>({label:"周"+v,title:"周"+v+"累计",hours:Array(24).fill(0)}));
    for(const d of daily)for(let h=0;h<24;h++)rows[d.weekday].hours[h]+=d.hours[h];
    return rows;
  }

  const mapKey='<div class="map-key">少'+[1,2,3,4,5].map(n=>'<i data-tone="'+n+'"></i>').join("")+'多 <i class="blank"></i>无记录</div>';
  function activityMap(type,title,subtitle,content){
    return `<section class="panel activity ${type}-map"><div class="map-heading"><div><h2>${title}</h2><div class="muted">${subtitle}</div></div>${mapKey}</div>${content}<div class="map-detail">悬停、点选或用方向键查看${type==="year"?"每天":"各时段"}的用量</div></section>`;
  }
  function spot(index,value,max,label,extra=""){
    const detail=label+" · "+(value>0?fmt(value)+" Token":"无记录");
    const tone=value>0?Math.ceil(5*Math.sqrt(value/max)):0;
    return `<button type="button" class="cell" data-spot="${index}" data-tone="${tone}" tabindex="${index===0?0:-1}" aria-label="${detail}" ${extra}></button>`;
  }
  function hourlyMap(s){
    const rows=heatRows(s.daily);
    const values=rows.flatMap(row=>row.hours);
    const max=Math.max(1,...values);
    const mode=s.daily.length>14?"按星期累计":"逐日统计";
    const subtitle=`${s.first} 至 ${s.last} · ${mode} · ${values.filter(n=>n>0).length} 个时段有记录`;
    const axis=Array.from({length:24},(_,h)=>'<span>'+(h%6===0||h===23?h:"")+'</span>').join("");
    const body=rows.map((d,i)=>'<span>'+d.label+'</span>'+d.hours.map((v,h)=>
      spot(24*i+h,v,max,d.title+" "+String(h).padStart(2,"0")+":00")).join("")).join("");
    return activityMap("hour","按小时活动热力图",subtitle,'<div class="heat"><span></span>'+axis+body+'</div>');
  }

  // Calendar days use local midnights, not fixed 24-hour steps across DST.
  // Only the last 365 daily totals are needed, independent of the range above.
  function yearMap(stats,now){
    const d=new Date(now);
    d.setHours(0,0,0,0);
    d.setDate(d.getDate()-364);
    const offset=(d.getDay()+6)%7;
    const totals=new Map();
    for(let i=0;i<365;i++,d.setDate(d.getDate()+1))totals.set(day(d),0);
    for(const session of stats.sessions)for(const row of session.days??[]){
      if(row.tokens>0&&totals.has(row.date))totals.set(row.date,totals.get(row.date)+row.tokens);
    }
    const dates=[...totals.keys()],values=[...totals.values()],max=Math.max(1,...values);
    const subtitle=`本机记录 · ${dates[0]} 至 ${dates.at(-1)} · ${values.filter(n=>n>0).length} 天有记录`;
    const axis=["一","三","五","日"].map((name,i)=>
      `<span style="grid-area:${2*i+2}/1">${name}</span><span class="next-half" style="grid-area:${2*i+11}/1">${name}</span>`).join("");
    const body=dates.map((date,i)=>{
      const week=Math.floor((offset+i)/7),row=(offset+i)%7+2,month=Number(date.slice(5,7));
      const pos=`--week:${week+2};--half:${week%27+2};--shift:${week>=27?9:0}`;
      const label=date.endsWith("-01")?`<span class="month${week===52?" end":week===26?" mid":""}" style="${pos}">${month}月</span>`:"";
      return label+spot(i,values[i],max,date,`data-date="${date}" style="${pos};--row:${row}"`);
    }).join("");
    return activityMap("year","近一年 Token 活动",subtitle,'<div class="year-grid">'+axis+body+'</div>');
  }
  function bindMap(panel){
    const year=panel.classList.contains("year-map");
    const detail=panel.querySelector(".map-detail"),hint=detail.textContent;
    const cells=panel.querySelectorAll("[data-spot]");
    let current=cells[0],selected=null;
    function inspect(cell,pin){
      if(!cell?.hasAttribute("data-spot"))return;
      if(pin){
        current.tabIndex=-1;
        current=selected=cell;
        current.tabIndex=0;
      }
      detail.textContent=cell.getAttribute("aria-label");
    }
    panel.addEventListener("pointerover",e=>inspect(e.target,false));
    panel.addEventListener("pointerleave",()=>{detail.textContent=selected?.getAttribute("aria-label")??hint;});
    for(const name of ["focusin","click"])panel.addEventListener(name,e=>inspect(e.target,true));
    panel.onkeydown=e=>{
      const slot=Number(e.target.dataset.spot);
      if(!Number.isInteger(slot))return;
      const dx=year?7:1,dy=year?1:24;
      const step={ArrowRight:dx,ArrowLeft:-dx,ArrowDown:dy,ArrowUp:-dy}[e.key];
      if(!step)return;
      e.preventDefault();
      cells[slot+step]?.focus();
    };
  }

  // Both ends use a common Token scale. Reserve enough space for two lines
  // of text even when a project contributes a very thin ribbon.
  function flowChart(s){
    const groups=(items,other)=>{
      const buckets=items.slice(0,5).map(([label,total])=>({label,total,names:new Set([label])}));
      if(items.length>5){
        const rest=items.slice(4);
        buckets[4]={label:other+" ("+rest.length+")",total:rest.reduce((v,[,n])=>v+n,0),names:new Set(rest.map(([k])=>k))};
      }
      return buckets;
    };
    const left=groups(s.projects,"其他项目"),right=groups(s.models,"其他模型");
    const paths=[];
    if(!left.length)return {left,html:""};
    const percent=(part,total)=>part*1000<total?"<0.1%":(100*part/total).toFixed(1)+"%";
    const target=new Map();
    right.forEach((group,j)=>group.names.forEach(name=>target.set(name,j)));
    const matrix=left.map(group=>{
      const values=right.map(()=>0);
      for(const project of group.names)for(const [model,n] of s.byProject.get(project))values[target.get(model)]+=n;
      return values;
    });
    const height=224;
    const slot=(g,scale)=>Math.max(41,scale*g.total+10);
    let scale=0,high=Math.min(150/s.total,82/Math.max(...left.concat(right).map(g=>g.total)));
    for(let k=0;k<14;k++){
      const test=(scale+high)/2;
      if([left,right].every(list=>list.reduce((v,g)=>v+slot(g,test),0)<=height))scale=test;
      else high=test;
    }
    for(const list of [left,right]){
      const space=(height-list.reduce((v,g)=>v+slot(g,scale),0))/list.length;
      let y=0;
      for(const g of list){
        const step=slot(g,scale)+space;
        g.center=y+step/2;
        g.cursor=g.center-g.total*scale/2;
        y+=step;
      }
    }
    matrix.forEach((values,i)=>values.forEach((n,j)=>{
      if(!n)return;
      const a=left[i],b=right[j],y=a.cursor,z=b.cursor,h=n*scale;
      a.cursor+=h;b.cursor+=h;
      const label=a.label+" → "+b.label+" · "+fmt(n)+" Token · 占项目 "+percent(n,a.total);
      const d=`M0 ${y} C48 ${y} 52 ${z} 100 ${z} V${z+h} C52 ${z+h} 48 ${y+h} 0 ${y+h} Z`;
      // A small, separate pointer target keeps sub-pixel flows inspectable
      // without changing the weights or inflating adjacent ribbons.
      const fine=h<4?`<path class="fine" d="${d}" pointer-events="none" aria-hidden="true"/>`:"";
      paths.push(`<g data-source-index="${i}">${fine}<path data-flow="${i}" data-target="${j}" role="img" aria-label="${esc(label)}" d="${d}"/></g>`);
    }));
    const labels=(list,isProject)=>list.map(({label,total,center},i)=>{
      const tag=isProject?"button":"div";
      const share=percent(total,s.total);
      const info=label+" · "+fmt(total)+" Token · 占总用量 "+share;
      return `<${tag} class="flow-label" ${isProject?'data-project="'+i+'" aria-pressed="false"':'data-model="'+i+'"'} style="top:${center}px" title="${esc(label)}" aria-label="${esc(info)}"><b>${esc(label)}</b><span>${fmt(total)}<small> · ${esc(share)}</small></span></${tag}>`;
    }).join("");
    const html=`<div class="flow"><div>${labels(left,true)}</div><svg viewBox="0 0 100 ${height}" preserveAspectRatio="none" role="group" aria-label="各项目在不同模型上的 Token 用量">${paths.join("")}</svg><div>${labels(right,false)}</div></div>`;
    return {left,html};
  }

  // Short ranges use dated tiles. For long ranges, page by whole weeks
  // rather than shrinking an arbitrary number of years into one row.
  function calendarChart(daily,offset){
    const weeks=Math.ceil((daily[0].weekday+daily.length)/7);
    const long=daily.length>42;
    const page=Math.max(0,Math.min(offset,Math.ceil(weeks/27)-1));
    const end=weeks-27*page,start=Math.max(0,end-27);
    const visible=daily.slice(Math.max(0,start*7-daily[0].weekday),end*7-daily[0].weekday);
    const max=daily.reduce((v,d)=>Math.max(v,d.total),1);
    const peak=visible.reduce((a,d)=>d.total>a.total?d:a);
    const headers=Array.from("一二三四五六日",(label,i)=>'<span style="grid-area:'+(long?(i+2)+" / 1":"1 / "+(i+1))+'">'+label+'</span>').join("");
    let prevMonth=-4;
    const cells=visible.map((d,i)=>{
      const week=Math.floor((i+visible[0].weekday)/7);
      const pos=long?(d.weekday+2)+" / "+(week+2):(week+2)+" / "+(d.weekday+1);
      const label=d.date+" · "+(d.known?fmt(d.total)+" Token":"无采集记录");
      const intensity=d.total?Math.ceil(5*Math.sqrt(d.total/max)):0;
      let month="";
      if(long && ((!i&&Number(d.date.slice(8))<17)||d.date.endsWith("-01")) && week-prevMonth>=3 && week+2<end-start){
        month=`<span class="cal-month" style="grid-area:1 / ${week+2} / 2 / span 3">${Number(d.date.slice(5,7))}月</span>`;
        prevMonth=week;
      }
      const date=d.date.slice(8)==="01"||!i?Number(d.date.slice(5,7))+"/"+Number(d.date.slice(8)):Number(d.date.slice(8));
      return month+`<button data-day="${d.date}" data-level="${intensity}" aria-label="${label}" aria-pressed="false" style="grid-area:${pos}" ${d.known?"":"disabled"}>${long?"":date}</button>`;
    }).join("");
    const bounds=visible[0].date.slice(2).replaceAll("-","/")+" – "+visible.at(-1).date.slice(2).replaceAll("-","/");
    const pager=weeks>27?`<div class="cal-pages"><button data-weeks="1" aria-label="更早的日期" ${start?"":"disabled"}>‹</button>${bounds}<button data-weeks="-1" aria-label="较新的日期" ${page?"":"disabled"}>›</button></div>`:"";
    const html=`<div class="calendar${long?" weekly":""}" style="--weeks:${end-start}">${headers}${cells}</div>`;
    const note=peak.total?(pager?"本页峰值 ":"峰值日 ")+peak.date.slice(5)+" · "+fmt(peak.total)+" Token":"这段时间暂无记录";
    return {html,pager,page,note};
  }

  const insightsCss=`
    @container (min-width:1001px){.grid.insights{grid-template-columns:minmax(0,1.25fr) minmax(0,1fr)}}
    .insights .panel{display:flex;flex-direction:column}
    .insights .panelhead{margin-bottom:10px;gap:6px}
    .flow{display:grid;grid-template-columns:minmax(0,26%) minmax(0,1fr) minmax(0,25%);height:224px;align-self:stretch;margin:auto 0}
    .flow>div{position:relative}
    .flow svg{width:100%;height:224px}
    .flow [data-source-index="0"],.flow [data-project="0"]{--ink:#4385f5}
    .flow [data-source-index="1"],.flow [data-project="1"]{--ink:#1ba99b}
    .flow [data-source-index="2"],.flow [data-project="2"]{--ink:#9673e3}
    .flow [data-source-index="3"],.flow [data-project="3"]{--ink:#e99a46}
    .flow [data-source-index="4"],.flow [data-project="4"]{--ink:#8995ac}
    .flow g{fill:var(--ink);opacity:.53;cursor:pointer}
    .flow .fine{stroke:var(--ink);stroke-width:.8;vector-effect:non-scaling-stroke}
    .flow .fine+path{stroke:transparent;stroke-width:7;vector-effect:non-scaling-stroke}
    .flow.filtered g{opacity:.1}
    .flow.filtered g.hot{opacity:.83}
    .flow-label{position:absolute;transform:translateY(-50%);width:100%;display:block;font-variant-numeric:tabular-nums;line-height:17px;background:none;border:0;padding:2px 0 2px 8px}
    .flow-label b,.flow-label span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .flow-label b{font-size:12px;font-weight:600}.flow-label small{font-size:inherit}
    .flow-label span,.cal-pages{font-size:11px;color:var(--muted)}
    .flow button{text-align:right;padding:2px 8px 2px 0;border-right:4px solid var(--ink);border-radius:6px 0 0 6px}
    .flow button:hover,.flow button[aria-pressed=true]{background:var(--soft);color:var(--accent)}
    .flow [data-model]{border-left:3px solid var(--track)}
    .flow [data-model].hot{border-color:var(--accent)}
    .chart-info,.cal-scale,.cal-pages,.scope{display:flex;align-items:center;gap:6px;font-variant-numeric:tabular-nums}
    .chart-info{font-size:12px;justify-content:space-between;color:var(--muted);margin-top:10px;min-height:24px}
    .chart-info>span,.scope>span{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
    .chart-info button,.scope button,.cal-pages button{padding:2px 6px;background:var(--soft);color:var(--accent);border:none;border-radius:5px;white-space:nowrap}
    .cal-pages button{font-size:16px;line-height:19px;min-width:24px}
    .calendar{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;text-align:center;font-size:11px;align-content:center;margin:auto 0}
    .calendar span,.cal-scale{color:var(--muted);line-height:19px}
    .calendar button,.cal-scale i{padding:0;border:0;min-width:0;color:var(--fg);border-radius:5px;background:var(--track);line-height:28px;font-variant-numeric:tabular-nums}
    .calendar button:disabled{opacity:1;color:var(--muted);background:color-mix(in srgb,var(--track) 47%,transparent)}
    [data-level="1"]{--level:16%}[data-level="2"]{--level:34%}[data-level="3"]{--level:61%}[data-level="4"]{--level:80%}[data-level="5"]{--level:100%}
    .calendar button:enabled,.cal-scale i{background:color-mix(in srgb,#2563eb var(--level,0%),var(--track))}
    .calendar button:is([data-level="4"],[data-level="5"]){color:#fff}
    :host([data-dark=true]) .calendar button:enabled{color:#fff}
    .calendar button:enabled:hover,.calendar button[aria-pressed=true]{outline:2px solid var(--fg);outline-offset:1px}
    .calendar.weekly{grid-template-columns:16px repeat(var(--weeks),minmax(0,1fr));gap:3px}
    .weekly button{height:21px;border-radius:3px}
    .cal-month{text-align:left;white-space:nowrap}
    .cal-scale{font-size:11px;gap:3px;margin-left:auto;flex-shrink:0}
    .cal-scale i{width:10px;height:10px;border-radius:2px}
    .cal-summary{display:flex;gap:6px 14px;flex-wrap:wrap;font-size:12px;color:var(--muted);margin:3px 0 8px}
    .cal-summary b{color:var(--fg);font-weight:600}
    .scope{margin:0 0 10px;font-size:12px}
    .scope[hidden]{display:none}
    @container (max-width:520px){
      .flow{grid-template-columns:30% 40% 30%}
      .flow-label b{font-size:11px}.flow-label small{display:none}
      .cal-scale{display:none}.calendar.weekly{gap:2px}
    }
  `;
  const dashboardTheme=`
    :host{--bg:#f5f6fb;--fg:#20263d;--muted:#626c85;--line:#e0e4f0;--track:#e9edf6;--accent:#396cd7;--soft:#edf2ff;--violet:#7653c6;--teal:#168c81;--amber:#b97624;--shade:rgba(53,62,106,.04)}
    :host([data-dark=true]){--bg:#15171f;--panel:#1f222e;--fg:#f1f2fe;--muted:#adb5cf;--line:#363b51;--track:#353c50;--soft:#283957;--accent:#90b7ff;--violet:#bea4ff;--teal:#60d3bf;--amber:#f0b96d;--shade:rgba(0,0,0,.1)}
    .panel,.card{box-shadow:0 2px 5px var(--shade);border-radius:14px}
    .header h1{display:flex;gap:10px;align-items:center}
    .header h1 svg{color:var(--accent);width:25px;height:25px}
    .seg button[aria-pressed=true]{background:var(--soft);color:var(--accent)}
    .seg button:hover,.pager button:enabled:hover{background:var(--soft)}
    .cards .card{--tint:var(--accent);position:relative;padding:14px 16px;background:linear-gradient(135deg,color-mix(in srgb,var(--tint) 4%,var(--panel)),var(--panel) 75%)}
    .card:nth-child(2),.card:nth-child(5){--tint:var(--violet)}
    .card:nth-child(3),.card:nth-child(6){--tint:var(--teal)}
    .card:nth-child(4){--tint:var(--amber)}
    .card .stat-name{display:flex;gap:7px;align-items:center;font-size:13px;font-weight:550}
    .stat-name svg{flex:none;width:24px;height:24px;padding:4px;background:color-mix(in srgb,var(--tint) 11%,var(--panel));color:var(--tint);border-radius:7px}
    .card strong{margin:7px 0 2px;line-height:1.25}
    .card:first-child strong{color:var(--accent)}
    .card strong[data-idle-speed]{color:color-mix(in srgb,currentColor 40%,transparent)}
    @media (forced-colors:active){.card strong[data-idle-speed]{color:GrayText}}
    .panelhead{border:0;padding-bottom:0}
    .panel h2{font-size:15px;letter-spacing:.1px}
    .table .session-title{display:block;max-width:clamp(110px,28cqi,420px);overflow:hidden;text-overflow:ellipsis;font-weight:500}
    .session-title+.muted{font-size:11px}
    @container (max-width:900px){.table td:first-child{max-width:clamp(84px,20cqi,180px)}.table th,.table td{padding:8px}}
    .plot{background:repeating-linear-gradient(to bottom,transparent 0,transparent 39px,var(--line) 39px,var(--line) 40px);background-size:100% 160px;background-repeat:no-repeat}
    .bar:not(.unknown){background:linear-gradient(180deg,color-mix(in srgb,var(--accent) 76%,var(--panel)),var(--accent));border-radius:4px 4px 1px 1px}
    .barcol:hover .bar:not(.unknown){background:var(--violet)}
    .quota>div:last-child i,.three .panel:nth-child(2) i{background:var(--violet)}
    .three .panel:last-child i{background:var(--teal)}
    .three .track{height:4px}.three .track i{opacity:.85}
    .activity{--activity-missing:#e8e6ee;--activity-stripe:#d1cedc;--one:#ede9fc;--two:#cfc3f4;--three:#aa95e4;--four:#805fc3;--five:#503292;display:flex;flex-direction:column;padding:21px 22px;gap:15px}
    :host([data-dark=true]) .activity{--activity-missing:#312e38;--activity-stripe:#494455;--one:#443568;--two:#604897;--three:#8969c8;--four:#b194f7;--five:#d6c6ff}
    .map-heading,.map-key{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
    .map-heading{align-items:flex-start}
    .map-heading .muted{font-size:11px;line-height:1.6;margin-top:4px}
    .map-key{gap:4px;font-size:11px;color:var(--muted);padding-top:3px}
    .map-key i,.activity .cell{background:var(--fill);border-radius:3px}
    .map-key .blank,.activity .cell[data-tone="0"]{background:repeating-linear-gradient(135deg,var(--activity-missing) 0 3px,var(--activity-stripe) 3px 4px)}
    .map-key i{width:10px;height:10px}.map-key .blank{margin-left:8px}
    .activity [data-tone="1"]{--fill:var(--one)}.activity [data-tone="2"]{--fill:var(--two)}
    .activity [data-tone="3"]{--fill:var(--three)}.activity [data-tone="4"]{--fill:var(--four)}.activity [data-tone="5"]{--fill:var(--five)}
    .heat,.year-grid{display:grid;gap:3px;color:var(--muted);font-size:11px;line-height:16px;align-items:center;margin:auto 0}
    .heat{grid-template-columns:38px repeat(24,minmax(0,1fr))}
    .heat span{text-align:center}
    .heat span:nth-child(25n+1){text-align:left}
    .year-slot{margin-top:14px}
    .year-grid{grid-template-columns:22px repeat(53,minmax(0,1fr))}
    .year-grid .month,.year-grid .cell{grid-column:var(--week);grid-row:var(--row,1)}
    .year-grid .month{white-space:nowrap}
    .year-grid .end{justify-self:end}
    .year-grid .next-half{display:none}
    .activity .cell{appearance:none;min-width:0;border:0;padding:0;display:block;width:100%;height:clamp(13px,1.5cqi,20px)}
    .year-grid .cell{height:auto;aspect-ratio:1}
    .activity .cell:is(:hover,:focus-visible){outline:2px solid var(--fg);outline-offset:1px;z-index:1}
    .map-detail{font-size:11px;font-variant-numeric:tabular-nums;color:var(--muted);line-height:17px;min-height:17px}
    @container (max-width:800px){
      .year-grid{grid-template-columns:17px repeat(27,minmax(0,1fr))}
      .year-grid .month,.year-grid .cell{grid-column:var(--half);grid-row:calc(var(--row,1) + var(--shift))}
      .year-grid .next-half{display:block}
      .year-grid .mid{justify-self:end}
    }
    @container (max-width:520px){
      .cards .card{padding:12px}.card .stat-name{font-size:12px;gap:4px}
      .activity{padding:14px;gap:12px}.heat,.year-grid{font-size:10px;gap:2px}
      .activity .cell{border-radius:2px}.heat{grid-template-columns:30px repeat(24,minmax(0,1fr))}
      .year-grid .cell{min-height:10px}.year-grid .month{font-size:9px}
    }
  `;
  const css = [
    insightsCss,
    ':host{all:initial;position:fixed;display:block;outline:none;z-index:1000;overflow:auto;overscroll-behavior:contain;container-type:inline-size;background:var(--bg);color:var(--fg);font:13px/1.5 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;--bg:#f5f6f8;--panel:#fff;--fg:#20242b;--muted:#636c79;--line:#e1e5eb;--accent:#2563eb;--soft:#edf3ff;--track:#e8edf4;scrollbar-color:var(--line) transparent}',
    ':host([data-dark=true]){color-scheme:dark;--bg:#171717;--panel:#222;--fg:#eee;--muted:#aaa;--line:#383838;--soft:#25324a;--track:#323943;--accent:#78a9ff}',
    '*{box-sizing:border-box}button,input,select{font:inherit;color:inherit}button:disabled{cursor:default;opacity:.45}button{cursor:pointer}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}',
    '.wrap{max-width:1640px;margin:auto;padding:25px 28px 38px}.header,.controls,.panelhead,.legendrow{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.header{margin-bottom:18px}h1{font-size:24px;line-height:1.25;letter-spacing:-.6px;margin:0 0 5px;font-weight:650}.muted{color:var(--muted);font-size:12px}',
    '.seg{display:flex;flex-wrap:wrap;gap:2px;max-width:100%;border:1px solid var(--line);border-radius:9px;background:var(--panel);padding:3px}.seg button,.pager button{white-space:nowrap;border:0;background:transparent;padding:6px 12px;border-radius:6px;font-weight:550}.seg button[aria-pressed=true]{background:var(--fg);color:var(--panel)}.pager button{border:1px solid var(--line);background:var(--panel)}.pager[hidden]{display:none}.pager{display:flex;align-items:center;gap:8px;justify-content:flex-end;margin-top:10px}',
    '.cards{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px;margin:0 0 14px}.card,.panel{border:1px solid var(--line);border-radius:12px;background:var(--panel);min-width:0}.card{padding:15px 16px}.card strong{display:block;font-size:24px;margin:8px 0 3px;font-variant-numeric:tabular-nums;letter-spacing:-.4px;overflow-wrap:anywhere}',
    '.grid{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);gap:14px;margin-bottom:14px}.panel{padding:16px 18px}.panel h2{font-size:14px;margin:0;font-weight:650}.panelhead{padding-bottom:11px;border-bottom:1px solid var(--line);margin-bottom:14px}.three{grid-template-columns:repeat(3,minmax(0,1fr))}',
    '.plot{display:flex;gap:clamp(1px, .32cqi, 6px);height:185px;padding:9px 0 0;overflow:hidden}.barcol{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:5px}.bar-track{height:100%;width:100%;display:flex;align-items:flex-end;justify-content:center;border-bottom:1px solid var(--line)}.bar{width:65%;max-width:30px;background:var(--accent);border-radius:3px 3px 0 0;min-height:2px}.bar.unknown{background:var(--track)}.barcol:first-child .bar-label{align-self:flex-start}.barcol:last-child .bar-label{align-self:flex-end}.bar-label{font-size:10px;color:var(--muted);white-space:nowrap}',
    '.composition{display:flex;align-items:center;gap:24px;min-height:190px}.donut{width:142px;height:142px;flex:0 0 142px;border-radius:50%;display:grid;place-items:center}.hole{width:105px;height:105px;border-radius:50%;background:var(--panel);display:grid;place-content:center;text-align:center}.hole b{font-size:21px}.legend{flex:1;display:grid;gap:11px}.legendrow{gap:8px;flex-wrap:nowrap}.dot{display:inline-block;width:9px;height:9px;border-radius:3px;margin-right:7px}',
    '.rank{display:grid;gap:9px;max-height:248px;overflow:auto}.rankitem{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:5px}.rankitem b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.track{height:5px;grid-column:1/-1;border-radius:3px;background:var(--track)}.track i{display:block;height:100%;border-radius:3px;background:var(--accent)}.quota{display:grid;gap:12px}.quota strong{font-size:22px}.quota .track{height:8px}',
    '.tablewrap{overflow:auto;max-height:420px}.table{border-collapse:collapse;width:100%;text-align:left;white-space:nowrap}.table th,.table td{padding:10px 12px;border-bottom:1px solid var(--line)}.table th{font-size:11px;color:var(--muted);font-weight:550;background:var(--panel);position:sticky;top:0}.table td:nth-child(n+3){font-variant-numeric:tabular-nums}.table tr:hover{background:var(--soft)}.search{background:var(--panel);border:1px solid var(--line);border-radius:7px;padding:7px 10px;min-width:145px}.empty{color:var(--muted);padding:28px 4px;text-align:center}.sub{margin-top:14px}.foot{color:var(--muted);font-size:11px;margin:14px 2px}',
    '@container (max-width:1400px){.cards{grid-template-columns:repeat(3,minmax(0,1fr))}.three{grid-template-columns:repeat(2,minmax(0,1fr))}}@container (max-width:1000px){.wrap{padding:16px}.grid,.three{grid-template-columns:1fr}.cards{grid-template-columns:repeat(2,minmax(0,1fr))}.composition{gap:14px}.card strong{font-size:20px}}',
    '.wrap,.controls{min-width:0}.controls{max-width:100%}.search{max-width:100%;min-width:0}.legendrow{overflow-wrap:anywhere}.plot{position:relative}.plot .bar-label{position:absolute;bottom:0}.barcol{padding-bottom:20px}.table td:first-child{max-width:240px;overflow:hidden;text-overflow:ellipsis}',
    '@container (max-width:740px){.seg{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}.header .controls,.seg{width:100%}}@container (max-width:310px){.seg button[data-range]{font-size:11px}}',
    '@container (max-width:520px){.composition{flex-direction:column;align-items:stretch}.donut{align-self:center}.wrap{padding:10px}.panel,.card{padding:10px}.heat{gap:2px}.legendrow{flex-wrap:wrap}.seg button{padding:6px}.plot .bar-label{font-size:9px}.header .controls{width:100%}.seg{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));width:100%}.seg button{padding:6px 1px;font-size:12px}}'
  ].join("")+dashboardTheme+(registry.details?.css||"");

  const glyphs={
    "用量统计":"M3 3v18h18 M7 15l5-6 4 3 5-7 M16 5h5v5",
    "本地 Token":"M12 3 2 8l10 5 10-5z M2 12l10 5 10-5 M2 16l10 5 10-5",
    "会话":"M4 4h16v13H9l-5 4z M8 9h8 M8 13h5",
    "缓存命中率":"M4 10a8 8 0 0 1 14-4l2 2 M20 3v5h-5 M20 14a8 8 0 0 1-14 4l-2-2 M4 21v-5h5",
    "工具调用":"M8 6 2 12l6 6 M16 6l6 6-6 6 M14 3l-4 18",
    "会话轮次":"M3 7h17l-4-4 M21 17H4l4 4",
    "官方累计 Token":"M4 20v-7m5 7V9m5 11V4m5 16V7"
  };
  function glyph(name){
    return glyphs[name]?`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${glyphs[name]}"/></svg>`:"";
  }

  function mount(){
    window[key]?.dispose?.();
    let navButton=null, host=null, range=30, filter="", order="tokens", page=0;
    let summary=null, lastUsage=null, lastDay=null, disposed=false;
    let scope=null, calendarPage=0, flowGroups=[], details=null;
    let yearRequested=false, yearObserver=null, yearSnapshot=null, yearDay=null;
    const extendedRange=()=>range==="all"||range>30;
    const needsAllTime=()=>Boolean(host && (extendedRange()||yearRequested));
    function releaseYear(){
      yearObserver?.disconnect();
      yearObserver=null;
      yearRequested=false;
      yearSnapshot=null;
    }
    function renderYear(stats){
      const slot=query(".year-slot");
      slot.hidden=false;
      if(stats===yearSnapshot&&lastDay===yearDay)return;
      yearSnapshot=null;
      if(stats.allTime){
        yearObserver?.disconnect();
        yearObserver=null;
        slot.innerHTML=yearMap(stats,Date.now());
        bindMap(query(".year-map"));
        yearSnapshot=stats;yearDay=lastDay;
        return;
      }
      // Keep the initial 30-day load small. Reuse the dashboard worker's
      // archive snapshot when the user approaches the bottom of the report.
      slot.innerHTML=panel("近一年 Token 活动","",empty("正在准备近一年用量记录…"));
      const request=()=>{
        if(!slot.isConnected||yearRequested)return;
        yearRequested=true;
        yearObserver?.disconnect();
        yearObserver=null;
        state()?.ensure?.();
      };
      if(yearRequested||yearObserver)return;
      if(typeof IntersectionObserver==="function"){
        yearObserver=new IntersectionObserver(entries=>{
          if(entries.some(e=>e.isIntersecting))request();
        },{root:host,rootMargin:"280px 0px"});
        yearObserver.observe(slot);
      }else if(host.clientHeight)request();
    }
    const pageSize=50;
    const state=()=>window.__CODEX_USAGE_MONITOR_STATE__;
    const query=selector=>host.shadowRoot.querySelector(selector);
    const metric=(u,source,id)=>u?.sources?.[source]?.metrics?.find(m=>m.id===id)?.value??"—";
    const card=(label,value,caption)=>'<section class="card"><span class="muted stat-name">'+glyph(label)+label+'</span><strong>'+esc(value)+'</strong><div class="muted">'+esc(caption)+'</div></section>';
    const panel=(title,label,body)=>'<section class="panel"><div class="panelhead"><h2>'+title+'</h2><span class="muted">'+esc(label)+'</span></div>'+body+'</section>';
    const empty=msg=>'<div class="empty">'+esc(msg)+'</div>';
    function ranks(items,formatter=fmt){
      if(!items.length)return empty("当前日期范围暂无记录");
      const max=Math.max(1,items[0][1]);
      return '<div class="rank">'+items.slice(0,12).map(([label,n])=>'<div class="rankitem" title="'+esc(label)+'"><b>'+esc(label)+'</b><span>'+esc(formatter(n))+'</span><div class="track"><i style="width:'+100*n/max+'%"></i></div></div>').join("")+'</div>';
    }
    function scopedSessions(){
      if(scope?.project)return summary.sessions.filter(x=>scope.project.names.has(x.project));
      if(!scope?.date)return summary.sessions;
      const result=[];
      for(const {project,id,title,days=[]} of summary.stats.sessions){
        const d=days.find(d=>d.date===scope.date);
        if(!d)continue;
        const tools=Object.values(d.tools??{}).reduce((a,b)=>a+b,0);
        if(d.tokens||d.turns||tools)result.push({id,title,project,date:d.date,tokens:d.tokens||0,agentTokens:d.agentTokens||0,turns:countTurns(d,d.date),tools,billing:d.billing});
      }
      return result;
    }
    function rows(reset=false){
      if(reset)page=0;
      const term=filter.trim().toLowerCase();
      const found=scopedSessions().filter(x=>!term||(x.project+" "+x.id+" "+(x.title||"")).toLowerCase().includes(term))
        .sort((a,b)=>order==="date"?b.date.localeCompare(a.date):b[order]-a[order]);
      query(".sub h2 span").textContent=found.length+" 个";
      query(".scope").hidden=!scope;
      query(".scope span").textContent=scope?.date?"仅统计 "+scope.date+" 当天用量":scope?.project?"项目 · "+scope.project.label:"";
      for(const button of host.shadowRoot.querySelectorAll("[data-show-sessions]")){
        button.hidden=!(button.dataset.showSessions==="date"?scope?.date:scope?.project);
        button.textContent="查看 "+found.length+" 个会话 ↓";
      }
      const pages=Math.ceil(found.length/pageSize);
      page=Math.max(0,Math.min(page,pages-1));
      const table=query(".tablewrap"), start=page*pageSize;
      const scroll=reset?0:table.scrollTop;
      details.update(found,found.slice(start,start+pageSize),scope?.date||summary.first,scope?.date||summary.last,summary.stats,reset);
      table.scrollTop=scroll;
      query(".pager").hidden=pages<=1;
      query(".pager span").textContent=(page+1)+" / "+pages;
      query(".prev").disabled=page===0;
      query(".next").disabled=page+1>=pages;
    }
    function highlightFlow(el){
      const flow=query(".flow");
      if(!flow)return;
      const project=el?.dataset.project??el?.dataset.flow;
      const model=el?.dataset.model??el?.dataset.target;
      const index=project==null?flowGroups.indexOf(scope?.project):Number(project);
      const source=el?project:index<0?undefined:String(index);
      flow.classList.toggle("filtered",source!=null||model!=null);
      for(const path of flow.querySelectorAll("[data-flow]")){
        path.parentElement.classList.toggle("hot",(source==null||path.dataset.flow===source)&&(model==null||path.dataset.target===model));
      }
      for(const label of flow.querySelectorAll("[data-model]"))label.classList.toggle("hot",label.dataset.model===model);
      const info=query("[data-flow-info]");
      info.textContent=el?.getAttribute("aria-label")??(scope?.project?scope.project.label+" · "+fmt(scope.project.total)+" Token":"悬停查看模型占比 · 点击项目筛选会话");
      info.title=info.textContent;
    }
    function setScope(next){
      scope=next;
      for(const button of host.shadowRoot.querySelectorAll("button[data-project],button[data-day]")){
        const pressed=button.hasAttribute("data-day")?scope?.date===button.dataset.day:flowGroups[button.dataset.project]===scope?.project;
        button.setAttribute("aria-pressed",String(pressed));
      }
      highlightFlow();
      const note=query("[data-calendar-info]");
      note.textContent=query('.calendar button[aria-pressed="true"]')?.getAttribute("aria-label")??note.dataset.calendarInfo;
    }
    function renderInsights(s){
      const flow=flowChart(s);
      flowGroups=flow.left;
      if(scope?.project){
        const match=flowGroups.find(g=>g.names.size===scope.project.names.size&&[...g.names].every(name=>scope.project.names.has(name)));
        scope=match?{project:match}:null;
      }
      const cal=calendarChart(s.daily,calendarPage);
      calendarPage=cal.page;
      const hours=Array(24).fill(0);
      for(const d of s.daily)d.hours.forEach((n,i)=>hours[i]+=n);
      const peak=hours.indexOf(Math.max(...hours));
      const active=s.daily.filter(d=>d.total>0).length;
      const caption=`<div class="cal-summary"><span>活跃 <b>${active} / ${s.daily.length} 天</b></span>${hours[peak]?' <span>高峰时段 <b>'+peak+':00 – '+(peak+1)+':00</b></span>':""}<span class="cal-scale">少<i data-level="1"></i><i data-level="2"></i><i data-level="3"></i><i data-level="4"></i><i data-level="5"></i>多</span></div>`;
      const detail=(type,attr)=>`<div class="chart-info"><span ${attr}></span><button hidden data-show-sessions="${type}"></button></div>`;
      const target=query(".insights");
      target.innerHTML=panel("项目 → 模型","按 Token 用量",flow.html?flow.html+detail("project","data-flow-info"):empty("当前日期范围暂无记录"))+
        `<section class="panel"><div class="panelhead"><h2>活跃日历</h2>${cal.pager||'<span class="muted">点击日期筛选会话</span>'}</div>${caption}${cal.html}${detail("date",'data-calendar-info="'+cal.note+'"')}</section>`;
      if(scope?.date&&!query('.calendar button[data-day="'+scope.date+'"]:enabled'))scope=null;
      setScope(scope);
      const block=query(".flow");
      if(block){
        const hover=e=>highlightFlow(e.target.closest("[data-flow],[data-project],[data-model]"));
        for(const name of ["pointerover","focusin"])block.addEventListener(name,hover);
        for(const name of ["pointerleave","focusout"])block.addEventListener(name,()=>highlightFlow());
      }
      const calendar=query(".calendar");
      const info=query("[data-calendar-info]");
      for(const name of ["pointerover","focusin"])calendar.addEventListener(name,e=>{
        if(e.target.dataset.day)info.textContent=e.target.getAttribute("aria-label");
      });
      for(const name of ["pointerleave","focusout"])calendar.addEventListener(name,()=>{
        info.textContent=calendar.querySelector('[aria-pressed="true"]')?.getAttribute("aria-label")??cal.note;
      });
      target.onclick=e=>{
        const el=e.target.closest("button,[data-flow]");
        if(!el)return;
        const data=el.dataset;
        if(data.showSessions){
          query(".sub").scrollIntoView?.({block:"start"});
          return;
        }
        if(data.weeks){
          calendarPage+=Number(data.weeks);
          renderInsights(s);
        }else if(data.day)setScope(scope?.date===data.day?null:{date:data.day});
        else {
          const project=flowGroups[data.project??data.flow];
          setScope(project===scope?.project?null:{project});
        }
        rows(true);
      };
    }
    function refreshSpeed(){
      const node=query(".current > :last-child strong");
      const speed=state()?.combinedOutputSpeed?.();
      const text=speed?.value??"--";
      if(node.textContent!==text)node.textContent=text;
      const hint=speed?.previous?speed.hint:"";
      if(node.title!==hint)node.title=hint;
      node.toggleAttribute("data-idle-speed",Boolean(speed?.idle||speed?.previous));
    }
    function live(u){
      const official=u.sources?.official;
      const session=id=>metric(u,"session",id);
      query(".cards > :last-child strong").textContent=tokenMetric(official,"lifetimeTokens");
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
      query(".current").innerHTML=card("累计 Token",tokenMetric(u.sources?.session,"currentTaskTokens"),"当前会话")+card("上次回答",tokenMetric(u.sources?.session,"lastTurnTokens"),"Token")+card("执行总耗时",session("executionTime"),"本会话")+card("综合输出速度","--","主 Agent + 子 Agent");
      refreshSpeed();
    }
    function render(){
      if(!host)return;
      const stats=state()?.analytics?.dashboardStats;
      const u=state()?.usage;
      const today=day(Date.now());
      if(summary && summary.stats===stats && summary.range===range && lastDay===today){
        if(lastUsage!==u)live(u??{});
        else refreshSpeed();
        lastUsage=u;
        return;
      }
      if(!query(".report")){
        host.shadowRoot.innerHTML='<style>'+css+'</style><main class="wrap"><header class="header"><div><h1>用量统计</h1><div class="muted"></div></div><div class="controls"><div class="seg" role="group" aria-label="时间范围">'+ranges.map(([n,t])=>'<button data-range="'+n+'" aria-pressed="'+(range===n)+'">'+t+'</button>').join("")+'</div></div></header>'+
          '<div class="report"></div>'+
        '<section class="panel sub"><div class="panelhead"><h2>会话明细 <span class="muted"></span></h2><div class="controls"><input class="search" placeholder="搜索名称、项目或 ID" value="'+esc(filter)+'" aria-label="搜索名称、项目或会话 ID"><select class="search" aria-label="排序">'+[["tokens","Token 用量"],["date","最近活跃"],["tools","工具调用"],["turns","轮次"]].map(([v,t])=>'<option value="'+v+'" '+(order===v?"selected":"")+'>'+t+'</option>').join("")+'</select></div></div><div class="tablewrap"><table class="table"><thead><tr><th>项目</th><th>会话名称 / ID</th><th>Token</th><th>轮次</th><th>工具调用</th><th>最近活跃</th></tr></thead><tbody></tbody></table></div><div class="pager" hidden><button class="prev">上一页</button><span></span><button class="next">下一页</button></div></section>'+
          '<div class="year-slot" hidden></div><footer class="foot"></footer></main>';
        query("h1").insertAdjacentHTML("afterbegin",glyph("用量统计"));
        query(".sub .controls").insertAdjacentHTML("afterbegin",'<button type="button" class="cost-button" data-cost aria-pressed="false" title="按相同 Token 用量折算人民币">¥ 费用估算</button>');
        query(".table thead th:nth-child(3)").insertAdjacentHTML("afterend",'<th data-cost-column hidden>API 估算</th>');
        query(".table thead th:nth-child(5)").title="主会话轮数。跨日轮次的用量按发生日期归属，子 Agent 不另算一轮。";
        query(".tablewrap").insertAdjacentHTML("beforebegin",'<div class="cost-overview" hidden></div>');
        details=registry.details.mount(host.shadowRoot,{esc,full,fmt});
        query(".tablewrap").insertAdjacentHTML("beforebegin",'<div class="scope" hidden><span></span><button data-clear-scope>取消筛选 ×</button></div>');
        query("[data-clear-scope]").onclick=()=>{setScope(null);rows(true);};
        host.shadowRoot.querySelectorAll("[data-range]").forEach(b=>b.onclick=()=>{range=b.dataset.range==="all"?"all":Number(b.dataset.range);render();});
        query("input.search").oninput=e=>{filter=e.target.value;rows(true);};
        query("select").onchange=e=>{order=e.target.value;rows(true);};
        query(".prev").onclick=()=>{page--;rows();query(".tablewrap").scrollTop=0;};
        query(".next").onclick=()=>{page++;rows();query(".tablewrap").scrollTop=0;};
      }
      host.shadowRoot.querySelectorAll("[data-range]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.range===String(range))));
      const waiting=extendedRange() && !stats?.allTime;
      if(!stats || stats.error || !Array.isArray(stats.sessions) || waiting){
        const message=stats?.error?"未能读取本机会话日志，稍后会自动重试。":
          extendedRange()?"正在加载本机完整历史，包含归档会话…":"正在加载本机会话日志…";
        if(query(".report [role=status]")?.textContent!==message){
          query(".header .muted").textContent="本机 Codex 用量";
          query(".report").innerHTML='<div role="status">'+empty(message)+'</div>';
          query(".sub").hidden=true;
          query(".year-slot").hidden=true;
          query(".foot").textContent="";
        }
        details.reset();
        summary=null;
        return;
      }
      query(".sub").hidden=false;
      const s=summarize({dashboardStats:stats},range);
      const reset=!summary||summary.range!==range;
      if(reset){scope=null;calendarPage=0;}
      summary=s;lastDay=today;lastUsage=u;
      const {unit,bars}=trend(s.daily);
      const parts=s.partsKnown&&s.known?[["缓存输入",Math.min(s.cached,s.input),"#3979e8"],["非缓存输入",Math.max(0,s.input-s.cached),"#12a89d"],["输出",s.output,"#ec9750"]]:[];
      const partTotal=parts.reduce((n,x)=>n+x[1],0);let stop=0;
      const gradient=parts.map(([,v,c])=>{const from=stop;stop+=partTotal?100*v/partTotal:0;return c+" "+from+"% "+stop+"%";}).join(",");
      const composition=parts.length&&partTotal?'<div class="composition"><div class="donut" style="background:conic-gradient('+gradient+')"><div class="hole"><b>'+fmt(partTotal)+'</b><span class="muted">分类总量</span></div></div><div class="legend">'+parts.map(([name,n,c])=>'<div class="legendrow"><span><i class="dot" style="background:'+c+'"></i>'+name+'</span><div><b>'+fmt(n)+'</b> <span class="muted">'+(n/partTotal*100).toFixed(1)+'%</span></div></div>').join("")+'</div></div>':empty("分类数据尚不可用");
      const scroll=host.scrollTop;
      const focused=host.shadowRoot.activeElement;
      const mapFocus=focused?.hasAttribute("data-spot")&&!reset?
        [focused.closest(".year-map")?".year-map":".hour-map",focused.dataset.spot]:null;
      query(".header .muted").textContent=s.first+" 至 "+s.last+" · 本机 Codex 用量";
      query(".report").innerHTML=
        '<div class="cards">'+card("本地 Token",s.known?fmt(s.total):"—","所选时间范围")+card("会话",s.stats?full(s.sessions.length):"—","日志中的活跃会话")+card("缓存命中率",s.known&&s.partsKnown&&s.input?(s.cached/s.input*100).toFixed(1)+"%":"—","缓存输入 / 全部输入")+card("工具调用",s.stats?full(s.calls):"—","本机日志记录")+card("会话轮次",s.stats?full(s.turns):"—","日志中的开始事件")+card("官方累计 Token","—","账户统计")+'</div>'+
        '<div class="grid">'+panel("Token 趋势","按"+unit+"汇总 · "+s.daily.length+" 天",'<div class="plot">'+bars+'</div><div class="muted">悬停查看各期用量 · 灰色表示无采集记录</div>')+panel("Token 构成","所选周期",composition)+'</div>'+
        '<div class="grid insights"></div>'+
        '<div class="grid">'+hourlyMap(s)+panel("订阅额度","",'<div class="quota"></div>')+'</div>'+
        '<div class="grid three">'+panel("项目用量排行","本地日志",ranks(s.projects))+panel("模型用量排行","本地日志",ranks(s.models))+panel("工具调用排行","次数",ranks(s.tools,full))+'</div>'+
        panel("当前会话","实时监视器",'<div class="cards current" style="margin:0;grid-template-columns:repeat(auto-fit,minmax(124px,1fr))"></div>');
      renderInsights(s);
      bindMap(query(".hour-map"));
      renderYear(stats);
      if(mapFocus)query(mapFocus[0]+' [data-spot="'+mapFocus[1]+'"]')?.focus({preventScroll:true});
      query(".foot").textContent="用量按本机可读日志统计。订阅额度以官方账户数据为准。"+(stats.skipped?" · "+stats.skipped+" 个日志暂不可读":"");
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
      host=document.createElement("div");
      host.id="codex-usage-dashboard-page";
      host.dataset.openedAt=String(performance.timeOrigin + performance.now());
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
      details?.reset();details=null;
      releaseYear();
      host.remove();host=null;
      if(state()?.analytics)state().analytics.dashboardStats=null;
      scope=null;flowGroups=[];
      summary=lastUsage=null;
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
        details?.reset();details=null;
        releaseYear();
        if(disposed)return;
        disposed=true;
        clearInterval(timer);
        document.removeEventListener("pointerdown",outside,true);
        document.removeEventListener("click",outside,true);
        document.removeEventListener("keydown",keydown,true);
        window.removeEventListener("resize",position);
        host?.remove();navButton?.remove();
        if(state()?.analytics)state().analytics.dashboardStats=null;
        host=navButton=summary=lastUsage=null;
        delete window[key];
      },
      acceptTurns:(ticket,data)=>details?.acceptTurns(ticket,data)??false,
      render,sync,show,close,summarize,needsAllTime,isOpen:()=>Boolean(host?.isConnected)
    };
    sync();
  }
  registry.dashboard={mount,summarize};
})();
