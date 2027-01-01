const regimes = {
  easing:['偏宽松','bullish'],neutral:['偏中性','neutral'],
  tightening:['偏紧缩','bearish'],cautious:['高位观察','neutral']
};
const definitions = {
  E1:['CPI 同比','美国季调消费者价格指数相对上年同月的变化。季调同比可能与新闻常用的未季调口径不同。'],
  E2:['核心 PCE 同比','美国个人消费支出价格指数剔除食品和能源后的同比变化，反映基础通胀趋势。'],
  E3:['联邦基金目标','美联储设定的联邦基金利率目标区间。折线分别表示上下限，变化按上次调整计算。'],
  E4:['失业率','美国劳动力中正在找工作但没有工作的人口占比，使用季调月度数据。'],
  E5:['美债利差','10 年期减 2 年期美债收益率。负值代表倒挂。两项数据的可用日期可能不同。'],
  E6:['标普 500','美国大型股的综合表现，涨跌幅相对前一个交易日收盘价计算。','SP:SPX'],
  E7:['纳斯达克','纳斯达克综合指数。涨跌幅相对前一个交易日收盘价计算。','NASDAQ:IXIC'],
  E8:['VIX 恐慌指数','标普 500 期权隐含的未来 30 天波动率预期。低于 15 为平静，15 至不足 20 为正常，20 至 30 为警惕，高于 30 为恐慌。','CBOE:VIX'],
  E9:['美元指数','DXY 衡量美元相对一篮子主要货币的表现。','TVC:DXY'],
  ES:['标普 500 期货','CME 小型标普 500 指数连续合约（ES），单位为指数点。','CME_MINI:ES1!'],
  NQ:['纳指 100 期货','CME 小型纳斯达克 100 指数连续合约（NQ），跟踪纳斯达克 100 指数，与纳斯达克综合指数成分不同。','CME_MINI:NQ1!'],
  GC:['黄金期货','COMEX 黄金连续合约（GC），以美元/金衡盎司计价。','COMEX:GC1!'],
  CL:['WTI 原油期货','NYMEX 轻质低硫原油连续合约（CL），以美元/桶计价。','NYMEX:CL1!'],
  BTC:['比特币','BTC/USD 现货，全天交易。日线和前收盘按 UTC 零点划分。','COINBASE:BTCUSD']
};
const assetUnits={ES:'ES',NQ:'NQ',GC:'美元/盎司',CL:'美元/桶',BTC:'BTC/USD'};
const pointsText = v=>v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const marketColor = m=>['E6','E7'].includes(m.id)||assetUnits[m.id]?direction(m.changePct):'';
const pct = v=>v==null?'—':v.toFixed(2)+'%';
const moveText = v=>v==null?'上期缺失':v===0?'持平':(v>0?'↑ ':'↓ ')+Math.abs(v).toFixed(2)+' 个百分点';
const stamp = date=>new Date(date).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const easternClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'America/New_York',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const easternDate=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'});
function marketLabel(m) {
  if (m.stale) return '上次缓存';
  if (!m.asOf) return '日线';
  if (m.closed) return m.delay ? '收盘 · 延迟 '+m.delay+' 分钟' : '收盘';
  if (m.delay>0) return '延迟 '+m.delay+' 分钟';
  if (m.id==='BTC') return Date.now()-Date.parse(m.asOf)<60000?'实时':'最近成交';
  if (Date.now()-Date.parse(m.asOf)>5*60000) return '最近报价';
  return m.delay===0?'实时':'最新报价';
}
function metricInfo(m) {
  let [name,definition,tv]=definitions[m.id];
  if (tv) {
    const broad=m.source==='DTWEXBGS';
    const source=m.provider+' · '+m.source+(m.history.length>1 && m.provider!==m.historySource?' / 日线 '+m.historySource:'');
    if (m.id==='E9') name=broad?'广义美元指数':'美元指数 DXY';
    const note=marketLabel(m);
    const date=m.asOf?easternDate.format(new Date(m.asOf)):m.date;
    const at=m.asOf?' '+easternClock.format(new Date(m.asOf))+' ET':'';
    if (assetUnits[m.id] && m.id!=='BTC') definition+=m.asOf?' 涨跌幅较前结算，夜盘归入下一交易日。连续合约换月时可能跳空。':' 日线涨跌幅较上一交易日收盘。';
    if (m.id==='BTC' && m.provider==='Bitstamp') tv='BITSTAMP:BTCUSD';
    if (m.source==='CBBTCUSD') definition='Coinbase 美元现货的 FRED 日线，涨跌幅较上一条日线。';
    definition+=` 报价时间为 ${date}${at}（${note}）。`;
    const change=m.id==='E8' ? (m.delta>0?'+':'')+m.delta.toFixed(2)+' 点' : percent(m.changePct);
    if (broad) definition='DXY 暂不可用，显示美联储贸易加权广义美元指数（日线）。TradingView 链接打开 DXY，两者的货币篮子和基期不同。';
    return {name,definition,tv,source,note,change,date:date+at,value:pointsText(m.value)};
  }
  if (m.id==='E3' && m.upper==null) {
    name='有效利率';
    definition='目标区间不可用，改用纽约联储公布的实际隔夜联邦基金交易有效利率。';
  }
  const source=m.sources.map(s=>'FRED '+s.channel+' · '+s.id).join(' / ');
  const date=['E1','E2','E4'].includes(m.id)?m.date.slice(0,7):m.date;
  const value=m.upper==null?pct(m.value):pct(m.value)+'–'+pct(m.upper);
  const change=m.id==='E3'?moveText(m.lastMove):moveText(m.delta);
  const note={
    E1:'环比 '+pct(m.mom),E2:'环比 '+pct(m.mom),
    E3:m.changeDate?'上次调整 '+m.changeDate.slice(5):'暂无调整记录',
    E4:'较上月 · 季调',E5:m.curve+' · 10Y '+pct(m.yield10?.value)
  }[m.id];
  let comparison='';
  if (m.comparisonDate) {
    const prev=m.comparisonDate.slice(0,7);
    comparison='较 '+(prev.slice(0,4)===date.slice(0,4)?prev.slice(5):prev)+' 月';
    definition+=` 同比较 ${prev} 变化 ${moveText(m.delta)}。同比和环比均按自然月计算，折线只连接有效观测值。`;
    if (m.momDelta!=null) definition+=` 环比为 ${pct(m.mom)}，较 ${m.momComparisonDate.slice(0,7)} 变化 ${moveText(m.momDelta)}。`;
  }
  if (m.id==='E5' && m.yield10) definition+=` 10 年期收益率 ${pct(m.yield10.value)}（${m.yield10.date}）。`;
  if (m.changeDate) definition+=' 上次调整日期为 '+m.changeDate+'。';
  return {name,source,definition,date,value,change,note,comparison,tv};
}

function trend(m,full=false) {
  if (m.history.length<2) return '<span class="trend no-history">历史暂缺</span>';
  const start=new Date(m.date);
  start.setUTCMonth(start.getUTCMonth()-11,1);
  const points=full?m.history:m.source?m.history.slice(-60):m.history.filter(p=>p.date>=start.toISOString().slice(0,10));
  const values=points.flatMap(p=>[p.value,p.upper]).filter(Number.isFinite);
  if (!values.length) return '';
  const lo=Math.min(...values), hi=Math.max(...values);
  const width=full?640:156, height=full?202:46;
  const first=Date.parse(points[0].date), span=Date.parse(m.date)-first;
  const x=p=>3+(width-6)*(Date.parse(p.date)-first)/(span||1);
  const y=v=>hi===lo ? height/2 : 4+(height-8)*(hi-v)/(hi-lo);
  const lines=(m.upper!=null?['upper','value']:['value']).map(key=>{
    let path='',last;
    for (const p of points) {
      if (p[key]==null) continue;
      const step=last && m.upper!=null;
      path+=(!last?'M':step?'H':'L')+x(p).toFixed(2)+(step?'V':' ')+y(p[key]).toFixed(2);
      last=p;
    }
    return `<path d="${path}" vector-effect="non-scaling-stroke"/>`+
      (last?`<circle cx="${x(last)}" cy="${y(last[key])}" r="2.2" fill="currentColor"/>`:'');
  }).join('');
  const grid=full?[0,.25,.5,.75,1].map(n=>`<path class="trend-grid" d="M0 ${4+n*(height-8)}h${width}"/>`).join(''):'';
  return `<svg class="trend ${marketColor(m)}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" fill="none" stroke="currentColor" aria-hidden="true">${grid}${lines}</svg>`;
}

function showMetric(m) {
  const info=metricInfo(m), history=m.history;
  const link=info.tv?`<a href="https://www.tradingview.com/chart/?symbol=${encodeURIComponent(info.tv)}" target="_blank" rel="noopener noreferrer">↗ TradingView</a>`:'';
  modal(info.name,`<div class="metric-detail">
    <div class="metric-source"><small>${escape(info.source)} · ${info.tv?'近 '+history.length+' 个交易日':'近两年'}</small>${link}</div>
    <strong id="trendValue"></strong>
    <div class="trend-plot">${trend(m,true)}<i></i></div>
    <div class="trend-axis"><span>${history[0].date}</span><span>${m.date}</span></div>
    <input type="range" aria-label="查看历史观测值" min="0" max="${history.length-1}" value="${history.length-1}">
    <p>${escape(info.definition)}</p>
  </div>`);
  if (history.length<2) {
    $('#trendValue').textContent=info.date+'　'+info.value;
    $('.metric-detail input').hidden=true;
    $('.trend-axis').hidden=true;
    return;
  }
  const plot=$('.trend-plot'), input=$('.metric-detail input');
  const first=Date.parse(history[0].date),span=Date.parse(m.date)-first;
  function select(i) {
    const p=history[i];
    $('#trendValue').textContent=p.date+'　'+(info.tv?pointsText(p.value):pct(p.value))+(p.upper==null?'':'–'+pct(p.upper));
    $('.trend-plot i').style.left=(100*(Date.parse(p.date)-first)/(span||1))+'%';
    input.value=String(i);
  }
  input.oninput=()=>select(+input.value);
  plot.onpointermove=event=>{
    const rect=plot.getBoundingClientRect();
    const target=first+span*(event.clientX-rect.left)/rect.width;
    select(history.reduce((best,p,i)=>Math.abs(Date.parse(p.date)-target)<Math.abs(Date.parse(history[best].date)-target)?i:best,0));
  };
  select(history.length-1);
}

function metricCard(m) {
  if (m.value==null) return `<button class="metric" id="metric-${m.id}" disabled><span>${definitions[m.id][0]}</span>
    <strong>—</strong><small>数据暂不可用，请刷新</small></button>`;
  const i=metricInfo(m);
  const mood=m.mood?`<b class="mood">${m.mood}</b>`:'';
  const basis=assetUnits[m.id]?(m.asOf?(m.id==='BTC'?'较 UTC 前收':'较前结算'):'较前收'):i.comparison;
  const comparison=basis?`<em>${basis}</em>`:'';
  const unit=assetUnits[m.id]?`<small>${assetUnits[m.id]}</small>`:'';
  const note=m.stale?'上次缓存':i.note;
  const feed=i.tv?`<span class="feed">${escape(m.provider)} · ${escape(note)}</span>`:'';
  return `<button class="metric" id="metric-${m.id}" aria-label="查看${i.name}历史明细">
    <span class="metric-title">${i.name}${mood}${unit}</span><strong>${i.value}</strong>
    <span class="metric-change"><b class="${marketColor(m)}">${i.change}</b>${comparison}</span>
    ${trend(m)}<span class="metric-meta"><time>${i.date}</time>${feed || `<small>${note}</small>`}</span></button>`;
}
function renderIndicators(data,onlyMarkets=false) {
  if (!onlyMarkets) $('#indicators').innerHTML=data.indicators.slice(0,5).map(metricCard).join('');
  if (!onlyMarkets) $('#markets').innerHTML=data.indicators.slice(5).map(metricCard).join('');
  updateMetrics(data.indicators.slice(onlyMarkets?5:0),onlyMarkets);
}
function updateMetrics(levels,refresh) {
  // Keep the button nodes so citations, keyboard focus and the highlight survive ticks.
  for (const m of levels) {
    const button=$('#metric-'+m.id);
    if (!button) continue;
    if (refresh) {
      const template=document.createElement('template');
      template.innerHTML=metricCard(m);
      const next=template.content.firstElementChild;
      button.replaceChildren(...next.childNodes);
      button.disabled=m.value==null;
      button.ariaLabel=next.ariaLabel;
    }
    if (m.value!=null) button.onclick=()=>showMetric(m);
  }
}

function renderTone(tone) {
  const badge=$('#regime'),body=$('#toneBody');
  body.replaceChildren();
  badge.hidden=!tone;
  $('#toneStatus').textContent='';
  if (!tone) return;
  const [label,color]=regimes[tone.regime];
  badge.textContent=label;
  badge.className='badge '+color;
  const ul=document.createElement('ul');
  ul.className='points';
  for (const line of tone.bullets) {
    const li=document.createElement('li');
    for (const part of line.split(/(\[E[1-9]\]|[+-]?\d+(?:\.\d+)?%[，。]?)/)) {
      if (/^\[E/.test(part)) {
        const id=part.slice(1,-1);
        const m=macroData.indicators.find(m=>m.id===id);
        const i=metricInfo(m);
        li.append(CitationBadge({id,asOf:i.date,label:[i.name,i.value,i.change,i.comparison,i.note].filter(Boolean).join(' · '),
          macroTarget:$('#metric-'+id)},'',{},null));
      } else if (part.includes('%')) {
        const amount=document.createElement('span');
        amount.className='amount';
        amount.textContent=part;
        li.append(amount);
      } else li.append(part);
    }
    ul.append(li);
  }
  body.append(ul);
  toneStamp(tone);
}
function toneStamp(tone) {
  const old=easternDate.format(new Date(tone.updatedAt))!==macroData.today;
  $('#toneStatus').textContent='DeepSeek · '+stamp(tone.updatedAt)+(old?' · 往日分析，点击刷新更新':macroData.toneChanged?' · 行情已变，可手动刷新':'');
}
function renderCalendar(c) {
  const days=$('#calendarDays');
  const dot=type=>`<i class="dot ${type}"></i>`;
  days.innerHTML=c.days.map((day,i)=>{
    const events=c.events.filter(e=>e.date===day);
    const marks=[...new Set(events.map(e=>e.type))].map(dot).join('');
    return `<button aria-pressed="false" data-day="${day}" aria-label="${day}，${events.length} 条事件">
      <span>${i?'周'+'日一二三四五六'[new Date(day).getUTCDay()]:'今天'}</span>
      <b>${day.slice(5).replace('-','/')}</b><span>${marks}</span></button>`;
  }).join('');
  function reportButton(event,title) {
    return `<button class="earnings-link" data-symbol="${escape(event.symbol)}">${escape(title)} ↗</button>`;
  }
  function filter(day='') {
    $('#allDates').ariaPressed=String(!day);
    for (const button of days.children) button.ariaPressed=String(button.dataset.day===day);
    const events=c.events.filter(e=>!day||day===e.date);
    $('#events').innerHTML=events.map(e=>{
      const stock=e.type==='earnings';
      const title=stock?reportButton(e,e.symbol+' 季度财报'+(e.estimated?' · 预计':'')):escape(e.title);
      return `<div class="event-row">
        <time>${e.date.slice(5).replace('-','/')}　${e.time}</time>
        <b class="event-label ${e.type}">${stock?'财报':'宏观'}</b><div>${title}</div><small>${e.source}</small>
      </div>`;
    }).join('')||`<p>${day?'当天':'未来 14 天'}暂无已公布事件</p>`;
  }
  days.onclick=e=>{
    const button=e.target.closest('button');
    if (button) filter(button.ariaPressed==='true'?'':button.dataset.day);
  };
  $('#allDates').onclick=()=>filter();
  filter();
  const next=c.nearest;
  const notes=[];
  if (next) notes.push('最近自选财报　'+reportButton(next,next.symbol+' · '+next.days+' 天后')+
    '　'+next.date+' '+next.time+(next.estimated?'（预计）':''));
  else if (!c.count) notes.push('添加美股历史报告后，这里会同步自选财报日程。');
  else if (!c.events.some(e=>e.type==='earnings')) notes.push('暂无可确认的下一场自选财报。');
  if (c.unknown.length) notes.push('下次日期待公布 · '+escape(c.unknown.join('、')));
  if (c.failed.length) notes.push('财报日程请求失败 · '+escape(c.failed.join('、')));
  if (!c.coverage) notes.push('部分日期超出内置官方日程范围，请核对最新发布安排。');
  if (macroData.keyed && !c.api) notes.push('FRED 日程暂不可用，已使用公开日程。');
  $('#calendarNote').innerHTML=notes.map(n=>`<div>${n}</div>`).join('');
  $('.schedule').onclick=async event=>{
    const symbol=event.target.closest('[data-symbol]')?.dataset.symbol;
    if (!symbol) return;
    const find=()=>list.find(r=>!r.invalid && !r.demo && r.symbol.toUpperCase()===symbol);
    if (!find()) await refresh();
    const r=find();
    if (!r) return loadMacro();
    $('#query').value='';
    $('#filters').reset();
    showPage('research');
    await openReport(r.filename);
    $('.entry[aria-current=true]')?.scrollIntoView({block:'nearest'});
  };
}

let macroData, macroBusy=false, tonePending=false;
const macroPost=(path,body={})=>api('/api/macro'+path,{method:'POST',body:JSON.stringify(body),
  headers:{'Content-Type':'application/json',...(path==='/analysis'&&desktop&&hasSavedKey?{'X-Use-Saved-Key':'1'}:{})}});
function busyMacro(busy) {
  macroBusy=busy;
  $('#reloadMacro').disabled=busy || tonePending;
  $('#refreshTone').disabled=busy || tonePending || !macroData || macroData.stale || !macroData.complete;
}
async function loadTone(force=false) {
  if (desktop && !hasSavedKey) {
    $('#toneStatus').textContent='请在全局设置中保存 DeepSeek 密钥，再刷新宏观分析。';
    return;
  }
  if (tonePending) return;
  tonePending=true;
  busyMacro(false);
  $('#toneStatus').textContent='正在生成宏观分析…';
  const previous=macroData.toneChanged;
  macroData.toneChanged=false;
  try {
    macroData.tone=await macroPost('/analysis',{force});
    renderTone(macroData.tone);
  } catch (error) {
    macroData.toneChanged ||= previous;
    $('#toneStatus').textContent=(macroData.tone?'保留上次分析 · ':'')+error.message;
  } finally { tonePending=false; busyMacro(false); }
}
async function loadMacro(force=false) {
  if (macroBusy || tonePending) return;
  if (guest) { $('#macroStatus').textContent='宏观看板仅限本机使用'; $('#reloadMacro').disabled=true; return; }
  void loadAssets(force);
  busyMacro(true);
  const status=$('#macroStatus');
  status.textContent='正在读取宏观指标、市场行情与财报日程…';
  try {
    const d=macroData=await macroPost('',{force});
    marketStatus(d);
    renderIndicators(d);
    renderCalendar(d.calendar);
    renderTone(d.tone);
    if (!d.tone) {
      if (d.stale || !d.complete) $('#toneStatus').textContent='数据不完整或已过期，暂不生成定调。';
      else await loadTone();
    }
  } catch (error) {
    status.textContent=error.message;
  } finally { busyMacro(false); }
}
function marketStatus(d) {
  const time=new Date().toLocaleTimeString('zh-CN',{hour12:false});
  $('#macroStatus').textContent=(d.stale?'部分数据未更新 · ':'')+'宏观 '+stamp(d.updatedAt)+' · 行情检查 '+time;
}

let assetLoading=false, sessionClock;
function showSession() {
  if (!sessionClock || document.hidden || $('#macro').hidden) return;
  const {open,until,estimated}=sessionClock;
  const remaining=Math.ceil((until-Date.now())/1000);
  const el=$('#equityClock');
  if (remaining<=0) {
    el.textContent='正在核对交易时段…';
    return;
  }
  const days=Math.floor(remaining/86400);
  const clock=[Math.floor(remaining/3600)%24,Math.floor(remaining/60)%60,remaining%60]
    .map(n=>String(n).padStart(2,'0')).join(':');
  el.textContent=(open?'美股交易中 · 距收盘 ':'美股休市 · 距开盘 ')+(estimated?'约 ':'')+(days?days+' 天 ':'')+clock;
  el.title='美股常规交易时段 · 本地时间 '+stamp(until)+(open?' 收盘':' 开盘');
}
setInterval(showSession,1000);
async function loadAssets(force=false) {
  if (assetLoading || guest || $('#macro').hidden) return;
  assetLoading=true;
  const status=$('#assetStatus'),grid=$('#crossAssets');
  if (!grid.childElementCount) status.textContent='正在读取行情…';
  try {
    const {levels,session}=await macroPost('/assets',{force});
    sessionClock=session;
    showSession();
    const refresh=!!grid.childElementCount;
    if (!refresh) grid.innerHTML=levels.map(metricCard).join('');
    updateMetrics(levels,refresh);
    status.textContent=(levels.some(m=>m.stale)?'部分报价未更新':'近 60 日')+' · 每 15 秒检查';
  } catch {
    status.textContent='行情检查失败，稍后自动重试';
  } finally { assetLoading=false; }
}
let checking=false;
async function pollMarkets() {
  if (guest || document.hidden || $('#macro').hidden) return;
  void loadAssets();
  if (!macroData || macroBusy || checking) return;
  const current=macroData;
  checking=true;
  try {
    const {levels}=await macroPost('/markets');
    if (current!==macroData || macroBusy || $('#macro').hidden) return;
    const previous=current.indicators.slice(5);
    const changed=levels.some((m,i)=>m.value!==previous[i].value || m.date!==previous[i].date ||
      m.delta!==previous[i].delta || m.source!==previous[i].source);
    current.indicators.splice(5,4,...levels);
    current.stale=current.coreStale || levels.some(m=>m.stale);
    current.complete=!!current.indicators[4].yield10 && current.indicators.every(m=>m.value!=null) &&
      levels.slice(0,2).every(m=>m.low60!=null && m.high60!=null);
    marketStatus(current);
    renderIndicators(current,true);
    if (changed) {
      current.toneChanged=true;
      if (current.tone && !tonePending) toneStamp(current.tone);
    }
    busyMacro(false);
  } catch {
    $('#macroStatus').textContent='行情检查失败，保留上次报价，稍后自动重试';
  } finally { checking=false; }
}
setInterval(pollMarkets,15000);
document.addEventListener('visibilitychange',pollMarkets);
$('#reloadMacro').onclick=()=>loadMacro(true);
$('#refreshTone').onclick=()=>loadTone(true);

async function fredSettings(action='settings') {
  const input=$('#fredKey'),status=$('#fredStatus');
  if (desktop) {
    $('#modelKeyForm').hidden=false;
    $('#modelHelp').textContent=hasSavedKey?'DeepSeek 密钥已加密保存，可在使用说明中清除。':'请保存 DeepSeek 密钥，供个股投研和宏观定调使用。';
  }
  if (guest) {
    $('#modelHelp').textContent='访客请在新建分析时填写自己的密钥。';
    $('#fredForm').hidden=true;
    status.textContent='仅可在本机设置数据源。';
    return;
  }
  const key=input.value.trim();
  const controls=$('#fredForm').querySelectorAll('button,input');
  controls.forEach(b=>b.disabled=true);
  status.textContent=action==='settings'?'':'正在连接…';
  try {
    const test=action==='test';
    if (action==='save'&&!key) { status.textContent='请先输入要保存的密钥。'; return; }
    const body=action==='clear'?{key:''}:key && action!=='settings'?{key}:{};
    const result=await macroPost('/'+(action==='clear'?'save':action),body);
    if (!test) {
      input.value='';
      input.placeholder=result.configured?'已保存 · 输入新密钥可替换':'未设置 · 使用公开通道';
      $('#clearFred').hidden=!result.configured;
    }
    status.textContent=(test?'测试通过 · ':action==='save'?'已保存 · ':action==='clear'?'已清除 · ':'')+
      (result.configured?'FRED 官方 API':'FRED 公开 CSV');
  } catch (error) { status.textContent=error.message; }
  finally { controls.forEach(b=>b.disabled=false); }
}
$('#fredForm').onsubmit=e=>{e.preventDefault();fredSettings('save');};
$('#testFred').onclick=()=>fredSettings('test');
$('#clearFred').onclick=()=>fredSettings('clear');

if (desktop) {
  $('#modelKeyForm').onsubmit=e=>{
    e.preventDefault();
    const input=$('#modelKey');
    if (!/^sk-[a-zA-Z0-9_-]{12,200}$/.test(input.value.trim())) {
      $('#modelHelp').textContent='请检查 DeepSeek API Key 格式。';
      return;
    }
    desktop.postMessage('save:'+input.value.trim());
    input.value='';
  };
  desktop.addEventListener('message',({data})=>{
    $('#modelHelp').textContent=data==='saved'?'DeepSeek 密钥已加密保存，可在使用说明中清除。':'尚未保存 DeepSeek 密钥。';
  });
}
