const base = 'https://stockanalysis.com';
const eastern = new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York', year:'numeric',month:'2-digit',day:'2-digit'});
const isoDate = s => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s));
const round = n => Math.round(n * 100) / 100;

export function dailyBars(payload, cutoff) {
  const rows = JSON.parse(payload).data;
  const days = new Map();
  for (const {t,o,h,l,c,v} of rows) {
    if (!isoDate(t) || t > cutoff || ![o,h,l,c].every(x => Number.isFinite(x) && x > 0) ||
        l > Math.min(o,c) || h < Math.max(o,c) || !Number.isFinite(v) || v < 0) continue;
    days.set(t, {date:t, open:o, high:h, low:l, close:c, volume:v});
  }
  return [...days.values()].sort((a,b) => a.date.localeCompare(b.date));
}

// Read only known scalar and numeric fields from the page. Never execute page scripts.
function field(html, key) {
  const quoted = html.match(new RegExp('(?:^|[,{])' + key + ':("(?:[^"\\\\]|\\\\.)*")'))?.[1];
  return quoted ? JSON.parse(quoted) : '';
}

export function financials(html, symbol, cutoff) {
  const start = html.indexOf('statement:"overview",period:"quarterly"');
  if (start < 0 || field(html,'ticker') !== symbol) return {};
  const page = html.slice(start);
  const identity = {name:field(html,'titleName'),company:field(html,'nameFull'),exchange:field(html,'exchange')};
  const updated = field(page,'lastUpdated');
  const period = page.match(/overviewPeriods:\{datekey:\["([\d-]+)"/)?.[1];
  if (!isoDate(period) || !isoDate(updated) || period > updated || updated > cutoff ||
      !/details:\{[^{}]*currency:"USD"/.test(page)) return identity;
  const fields = {revenue:'revenue',netIncomeCommon:'netinccmn',operatingCashFlow:'ncfo',capex:'capex',freeCashFlow:'fcf'};
  const quarter = {period, updated, currency:'USD'};
  for (const [name, key] of Object.entries(fields)) {
    const raw = page.match(new RegExp('[,{]' + key + ':\\[(-?\\d+(?:\\.\\d+)?)(?=[,\\]])'))?.[1];
    if (raw && Number.isFinite(Number(raw))) quarter[name] = Number(raw);
  }
  if (quarter.revenue != null && quarter.netIncomeCommon != null) identity.quarter = quarter;
  return identity;
}

function feedEntries(xml) {
  const tag = (block, name) => (block.match(new RegExp('<'+name+'>([\\s\\S]*?)</'+name+'>'))?.[1] || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replaceAll('&amp;','&').replaceAll('&quot;','"').replaceAll('&#39;',"'").trim();
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([,item]) => ({
    title:tag(item,'title'), url:tag(item,'link'), time:tag(item,'pubDate'), via:'Yahoo Finance RSS'
  }));
}

function pageEntries(html) {
  const start = html.lastIndexOf('news:{');
  if (start < 0) return [];
  return html.slice(start).split('{url:"').slice(1,41).map(part => {
    const block = '{url:"' + part;
    return {title:field(block,'title'), url:field(block,'url'), time:field(block,'time'), via:'Stock Analysis'};
  });
}

function headlines(entries, symbol, name, cutoff) {
  const terms = [symbol, name].filter(Boolean).map(s => s.replace(/[.*+?^$@{}()|[\]\\]/g,'\\$&'));
  const related = new RegExp('\\b(?:' + terms.join('|') + ')\\b','i');
  const news = [], hosts = new Set();
  for (const item of entries) {
    const stamp = Date.parse(item.time);
    if (!Number.isFinite(stamp) || stamp > Date.now() || !related.test(item.title) || !URL.canParse(item.url)) continue;
    const day = eastern.format(stamp);
    const url = new URL(item.url);
    if (day > cutoff || Date.parse(cutoff) - Date.parse(day) > 14*86400000 ||
        url.protocol !== 'https:' || url.username || url.password || item.title.length > 240) continue;
    const source = url.hostname.replace(/^www\./,'');
    if (hosts.has(source) || news.some(n => n.label === item.title)) continue;
    hosts.add(source);
    news.push({source, label:item.title, url:url.href, asOf:day, via:item.via});
  }
  return news;
}

export async function publicData({symbol, date}, request = fetch) {
  const page = base + '/stocks/' + symbol.toLowerCase() + '/';
  const quarterUrl = page + 'financials/?p=quarterly';
  const issues = [];
  async function load(label,url,parse) {
    try {
      const result = await request(url, {signal:AbortSignal.timeout(15000),
        headers:{'User-Agent':'TradingAgentsLocalDashboard/1.0 (individual research; Node.js 24)'}});
      if (!result.ok) { issues.push(label+' HTTP '+result.status); return; }
      return parse(await result.text());
    } catch { issues.push(label+' 请求失败或数据格式异常'); }
  }
  const [bars,financial,feed,articles] = await Promise.all([
    load('日线',base+'/api/symbol/s/'+symbol+'/history?range=3M', raw => dailyBars(raw,date)),
    load('季报',quarterUrl, raw => financials(raw,symbol,date)),
    load('新闻订阅','https://feeds.finance.yahoo.com/rss/2.0/headline?s='+symbol+'&region=US&lang=en-US',feedEntries),
    load('公司新闻',page,pageEntries)
  ]);
  const sources = [];
  const data = {...financial, sources, issues, fetchedAt:new Date().toISOString()};
  if (bars?.length) {
    const last = bars.at(-1);
    data.daily = bars;
    data.quote = {...last, currency:'USD'};
    if (bars.length > 1) data.quote.changePercent = round((last.close/bars.at(-2).close-1)*100);
    for (const n of [5,20,50]) {
      if (bars.length >= n) data.quote['ma'+n] = round(bars.slice(-n).reduce((sum,b)=>sum+b.close,0)/n);
    }
    sources.push({id:'M1',source:'Stock Analysis',label:symbol+' 日线 · 美元',asOf:last.date,url:page+'history/'});
  } else issues.push('缺少截止日内的行情');
  if (data.quarter) {
    sources.push({id:'F1',source:'Stock Analysis',label:'季度财务摘要 · 截至 '+data.quarter.period,asOf:data.quarter.updated,url:quarterUrl});
  } else issues.push('缺少截止日前可核实的美元季报');
  const news = headlines([...(articles || []),...(feed || [])],symbol,data.name,date);
  // Keep both feeds represented and prefer direct reporting over commentary.
  const first = news.filter(n=>['reuters.com','wsj.com','bloomberg.com','cnbc.com','finance.yahoo.com'].includes(n.source));
  const selected = [...new Set([...first, ...news])].slice(0,6);
  selected.forEach((article,i) => sources.push({id:'N'+(i+1),...article}));
  if (!selected.length) issues.push('近 14 天内未找到相关标题');
  return data;
}

export function evidenceFor(data) {
  const {company, name, exchange, quote, quarter, issues, sources} = data;
  return JSON.stringify({company,name,exchange,M1:quote,F1:quarter,issues,
    headlines:sources.filter(s=>s.id.startsWith('N')).map(({id,source,asOf,label})=>({id,source,asOf,label}))});
}
