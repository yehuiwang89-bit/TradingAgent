import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { analyzeMacro, AnalysisError } from './analysis.mjs';
import { loadCalendar, calendarWindow, watchSymbols } from './calendar.mjs';
import { bitcoin, equitySession } from './market-live.mjs';

const eastern = new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'});
const day = () => eastern.format(new Date());
const ttl = 6 * 3600_000;
const seriesIds = ['CPIAUCSL','PCEPILFE','DFEDTARL','DFEDTARU','UNRATE','T10Y2Y','DGS10'];
const round = value => +value.toFixed(4);
const shift = (date, months) => {
  const d = new Date(date);
  d.setUTCMonth(d.getUTCMonth()+months,1);
  return d.toISOString().slice(0,10);
};

export function observations(rows, today) {
  return rows.filter(({date,value})=>/^\d{4}-\d\d-\d\d$/.test(date) && date<=today &&
    typeof value==='string' && value.trim() && value.trim()!=='.' && Number.isFinite(Number(value)))
    .map(({date,value})=>({date,value:Number(value)})).sort((a,b)=>a.date.localeCompare(b.date));
}

async function series(id, key, today, request, test=false) {
  const params = new URLSearchParams({series_id:id, file_type:'json', api_key:key,
    observation_start:shift(today,-42)});
  const read = async api => {
    const url = api ? 'https://api.stlouisfed.org/fred/series/observations?'+params :
      'https://fred.stlouisfed.org/graph/fredgraph.csv?id='+id;
    const res = await request(url,{signal:AbortSignal.timeout(11000),redirect:'error'});
    if (!res.ok) throw new Error();
    const data = api ? (await res.json()).observations : (await res.text()).split(/\r?\n/).slice(1)
      .map(line=>{const [date,value]=line.split(','); return {date,value};});
    const rows = observations(data,today);
    if (!rows.length || (['CPIAUCSL','PCEPILFE'].includes(id) && rows.length<24)) throw new Error();
    return {rows,api};
  };
  if (key) {
    try { return await read(true); }
    catch { if (test) throw new AnalysisError('FRED 官方 API 测试失败，请检查密钥或网络。'); }
  }
  return read(false);
}

export function calculate(data) {
  const {CPIAUCSL:cpi,UNRATE:jobs,T10Y2Y:spread,DGS10:ten,DFEDTARL:low,DFEDTARU:high,EFFR:effr} = data;
  function indicator(id, rows, extra={}, monthly=false) {
    const {date,value} = rows.at(-1);
    const previous = monthly ? rows.find(p=>p.date===shift(date,-1)) : rows.at(-2);
    const delta = previous?.value==null || value==null ? null : round(value-previous.value);
    return {id,date,value:value==null?null:round(value),delta,...extra,
      history:rows.filter(p=>p.date>=shift(date,-23)).map(p=>({...p,value:p.value==null?null:round(p.value)}))};
  }
  function inflation(id,rows) {
    // A growth rate needs its exact base month. Only the comparison may skip gaps.
    const index = new Map(rows.map(p=>[p.date,p.value]));
    function growth(months) {
      return rows.flatMap(p=>{
        const base=index.get(shift(p.date,-months));
        return base ? [{date:p.date,value:100*(p.value/base-1)}] : [];
      });
    }
    const yoy=growth(12), mom=growth(1);
    const latest=rows.at(-1).date;
    const current=mom.at(-1), previous=mom.at(-2);
    const result=indicator(id,yoy,{
      comparisonDate:yoy.at(-2)?.date,
      mom:current?.date===latest?round(current.value):null,
      momDelta:current?.date===latest && previous?round(current.value-previous.value):null,
      momComparisonDate:previous?.date
    });
    if (result.date!==latest) throw new AnalysisError('最新通胀数据缺少去年同月基数。');
    return result;
  }
  const upper = new Map(high?.map(p=>[p.date,p.value]));
  const rates = effr || low.filter(p=>upper.has(p.date)).map(p=>({...p,upper:upper.get(p.date)}));
  const last = rates.at(-1);
  const changed = rates.findLastIndex(p=>p.value!==last.value || p.upper!==last.upper);
  const yield10 = ten?.at(-1);
  return [
    inflation('E1',cpi),
    inflation('E2',data.PCEPILFE),
    indicator('E3',rates,{upper:last.upper,changeDate:changed<0?null:rates[changed+1].date,
      lastMove:changed<0?null:round(last.value-rates[changed].value)}),
    indicator('E4',jobs,{},true),
    indicator('E5',spread,{yield10,curve:spread.at(-1).value<0?'倒挂':'正常'})
  ];
}

async function fetchIndicators(key, today, request) {
  const results = new Map();
  async function get(id) {
    try { results.set(id,await series(id,key,today,request)); } catch { /* optional or fallback below */ }
  }
  await Promise.all(seriesIds.map(get));
  const low = results.get('DFEDTARL'), high = results.get('DFEDTARU');
  const validRange = low && high && low.rows.at(-1).date===high.rows.at(-1).date &&
    low.rows.at(-1).value<=high.rows.at(-1).value;
  if (!validRange) await get('EFFR');
  const data = Object.fromEntries([...results].map(([id,r])=>[id,r.rows]));
  if (!data.CPIAUCSL || !data.PCEPILFE || !data.UNRATE || !data.T10Y2Y || (!data.EFFR && !validRange))
    throw new AnalysisError('部分 FRED 序列暂不可用，请稍后刷新。');
  const channels = new Set([...results.values()].map(r=>r.api?'API':'CSV'));
  const codes=[['CPIAUCSL'],['PCEPILFE'],validRange?['DFEDTARL','DFEDTARU']:['EFFR'],['UNRATE'],['T10Y2Y','DGS10']];
  const indicators=calculate(data).map((m,i)=>({...m,sources:codes[i].filter(id=>results.has(id))
    .map(id=>({id,channel:results.get(id).api?'API':'CSV'}))}));
  return {indicators,source:[...channels].sort().join(' + '),updatedAt:new Date().toISOString()};
}

// Eastmoney's 100.NDX is the Nasdaq Composite, not the Nasdaq-100.
const markets=[
  {id:'E6',naver:'.INX',east:'SPX',name:'标普500',fallback:'SP500'},
  {id:'E7',naver:'.IXIC',east:'NDX',name:'纳斯达克',fallback:'NASDAQCOM'},
  {id:'E8',naver:'.VIX',fallback:'VIXCLS'},
  {id:'E9',east:'UDI',name:'美元指数',fallback:'DTWEXBGS'}
];
export const vixMood = value=>value<15?'平静':value<20?'正常':value<=30?'警惕':'恐慌';
const eastFeed=codes=>'https://push2.eastmoney.com/api/qt/ulist.np/get?secids='+codes+'&fltt=2&fields=f2,f3,f12,f13,f14,f18,f124';
const eastURL=eastFeed('100.SPX,100.NDX,100.UDI');
const naverURL='https://polling.finance.naver.com/api/realtime/worldstock/index/.INX,.IXIC,.VIX';
const futures=[
  {id:'ES',market:103,east:'ES00Y',name:'小型标普当月连续'},
  {id:'NQ',market:103,east:'NQ00Y',name:'小型纳指当月连续'},
  {id:'GC',market:101,east:'GC00Y',name:'COMEX黄金'},
  {id:'CL',market:102,east:'CL00Y',name:'NYMEX原油'}
];
const futuresURL=eastFeed(futures.map(s=>s.market+'.'+s.east).join(','));
const historyTTL=20*60_000;
const spotTTL=12_000;

async function publicRequest(url,request) {
  const res=await request(url,{signal:AbortSignal.timeout(5500)});
  if (!res.ok) throw new Error('行情请求失败');
  return res;
}

async function primaryHistory(spec,today,request) {
  let rows;
  if (spec.id==='E8') {
    const res=await publicRequest('https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv',request);
    const csv=(await res.text()).trim().split(/\r?\n/).slice(-300);
    rows=csv.map(line=>{
      const [mdy,,,,value]=line.split(',');
      const [month,date,year]=mdy.split('/');
      return {date:[year,month,date].join('-'),value};
    });
  } else {
    const market=spec.market??100;
    const url='https://push2his.eastmoney.com/api/qt/stock/kline/get?secid='+market+'.'+spec.east+
      '&klt=101&fqt=0&lmt=252&end=20500101&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57';
    const {data}=await (await publicRequest(url,request)).json();
    if (data?.market!==market || data.code!==spec.east || data.name!==spec.name) throw new Error('行情标的异常');
    rows=data.klines.map(line=>{
      const [date,,value]=line.split(',');
      return {date,value};
    });
  }
  const history=observations(rows,today).filter(p=>p.value>0);
  if (history.length<60 || Date.parse(today)-Date.parse(history.at(-1).date)>7*86400000)
    throw new Error('日线不足或过期');
  return history;
}

function snapshot(spec,naver,east,today) {
  const n=Array.isArray(naver?.datas) && naver.datas.find(q=>spec.naver && q?.reutersCode===spec.naver);
  const e=Array.isArray(east?.data?.diff) && east.data.diff.find(q=>spec.east && q?.f12===spec.east &&
    q.f14===spec.name && (!spec.market || q.f13===spec.market));
  const quotes=[];
  if (n && n.compareToPreviousClosePriceRaw!=null && n.compareToPreviousClosePriceRaw!=='') {
    const value=Number(n.closePriceRaw);
    const change=Number(n.compareToPreviousClosePriceRaw);
    quotes.push({value,previous:round(value-change),time:Date.parse(n.localTradedAt),
      source:n.reutersCode,provider:'NAVER',closed:n.marketStatus==='CLOSE',delay:n.stockExchangeType?.delayTime});
  }
  if (e) quotes.push({value:e.f2,previous:e.f18,time:e.f124*1000,
    source:e.f12,provider:'东方财富',closed:false,delay:null});
  const valid=quotes.filter(q=>Number.isFinite(q.value) && q.value>0 && Number.isFinite(q.previous) &&
    q.previous>0 && Number.isFinite(q.time) && q.time<=Date.now()+60000 &&
    Date.parse(today)-q.time<7*86400000);
  // Prefer a fresh NAVER quote with a stated delay. Use a newer Eastmoney tick if NAVER lags.
  if (valid.length===2 && valid[1].time-valid[0].time>60000) return valid[1];
  return valid[0];
}

export async function marketMetric(spec,today,request,quote,old,force=false) {
  const {id,fallback}=spec;
  let history,historySource=id==='E8'?'Cboe':'东方财富';
  const now=new Date().toISOString();
  let historyAt=now;
  const reusable=old?.history?.length>=60 && old.historySource && !force &&
    Date.now()-Date.parse(old.historyAt)<historyTTL;
  if (reusable && !(old.source==='DTWEXBGS' && quote)) {
    ({history,historyAt,historySource}=old);
  } else {
    try { history=await primaryHistory(spec,today,request); }
    catch {
      // Never attach a broad-dollar series to a DXY tick, even on a cold start.
      if (old?.history?.length>=60 && old.source!=='DTWEXBGS' && quote &&
          Date.parse(today)-Date.parse(old.date)<7*86400000) {
        ({history,historySource,historyAt}=old);
      } else if ((id==='E9' || spec.market) && quote) {
        history=[];
      } else if (!fallback) {
        throw new Error('没有对应的期货日线');
      } else {
        if (old?.source==='UDI' && Date.parse(today)-Date.parse(old.date)<7*86400000)
          throw new Error('保留较新的 DXY 缓存');
        try {
          history=(await series(fallback,'',today,request)).rows.filter(p=>p.value>0);
          historySource='FRED';
        } catch {
          if (!quote) throw new Error('无可用行情');
          history=[];
        }
      }
    }
  }
  if (history.length<60 && !quote) throw new AnalysisError('行情历史数据不足。');
  let source=historySource==='FRED'?fallback:spec.east || 'VIX';
  let provider=historySource,asOf,closed,delay;
  let previous=history.at(-2)?.value;
  if (quote && source!=='DTWEXBGS') {
    const date=spec.market?tradeDay(quote.time):eastern.format(new Date(quote.time));
    if ((!history.length || date>=history.at(-1).date) && date<=today) {
      if (old?.asOf && Date.parse(old.asOf)>quote.time) throw new Error('行情时间回退');
      history=[...history.filter(p=>p.date<date),{date,value:quote.value}];
      ({previous,source,provider,closed,delay}=quote);
      asOf=new Date(quote.time).toISOString();
    }
  }
  if (!asOf && old?.asOf && (reusable || (spec.market && old.date>=history.at(-1)?.date))) throw new Error('保留上次行情时间');
  if (!history.length || !previous) throw new AnalysisError('报价缺少前收盘');
  const recent=history.slice(-60).map(p=>p.value);
  const {date,value}=history.at(-1);
  if (old && old.date>date && old.source!=='DTWEXBGS' && source!=='DTWEXBGS') throw new Error('保留较新缓存');
  return {id,source,provider,historySource,historyAt,asOf,closed,delay,date,value:round(value),delta:round(value-previous),
    changePct:100*(value/previous-1),low60:recent.length===60?round(Math.min(...recent)):null,
    high60:recent.length===60?round(Math.max(...recent)):null,
    mood:id==='E8'?vixMood(value):undefined,
    history:history.slice(-252).map(p=>({date:p.date,value:round(p.value)})),updatedAt:now};
}

// Globex evening trading starts at 18:00 ET for the next trade date.
const tradeDay=time=>eastern.format(new Date(time+6*3600000));

// Keep percentages, percentage points and index levels separate in the model input.
export function evidence(indicators) {
  const [cpi,pce,rate,unemployment,spread,...market]=indicators;
  function inflation(m) {
    return {date:m.date,yoyPct:m.value,momPct:m.mom,yoyChangePP:m.delta,comparedTo:m.comparisonDate};
  }
  const move=rate.lastMove;
  const lastAdjustment=rate.upper!=null && Number.isFinite(move) && move!==0
    ? `最近一次调整为${move>0?'上调 +':'下调 '}${move.toFixed(2)} 个百分点` : null;
  const facts={
    E1:inflation(cpi),E2:inflation(pce),
    E3:{date:rate.date,...(rate.upper==null?{effrPct:rate.value}:{targetLowPct:rate.value,targetHighPct:rate.upper}),
      changeDate:rate.changeDate,lastMovePP:move,lastAdjustment},
    E4:{date:unemployment.date,unemploymentPct:unemployment.value,changePP:unemployment.delta},
    E5:{spread10y2yPP:spread.value,spreadDate:spread.date,spreadChangePP:spread.delta,curve:spread.curve,
      treasury10yYieldPct:spread.yield10?.value??null,yieldDate:spread.yield10?.date??null}
  };
  for (const {id,source,date,value,changePct,delta,low60,high60,mood} of market)
    facts[id]={source,date,value,changePct,delta,low60,high60,mood};
  return JSON.stringify(facts);
}

const instructions=`仅基于所附美国指标，用中文作宏观定调，不使用工具。只返回 JSON {"regime":"neutral","bullets":["","",""]}。
regime 只能是 easing 偏宽松、neutral 偏中性、tightening 偏紧缩、cautious 高位观察之一。
每句只写不超过16字的中文判断，严禁写数值、百分号、编号。程序自动在每句前加实际数值、利差方向及市场位置，无需重复报数。各数据日期不同，不能推断同日走势。
第一句结合 E1 CPI、E2 核心PCE 的同比和环比，说明 E3 利率政策立场，须含“利率”或“政策”。以 E3.lastAdjustment 为最近一次目标利率调整方向，上调时不得称政策已转宽松，下调时不得称政策已转紧缩。该字段为空时不得从 EFFR 波动推断政策转向。
第二句结合 E4 失业率、E5 长债收益率与曲线判断就业和经济周期，须含“就业”或“周期”。E5 treasury10yYieldPct 是长债收益率，spread10y2yPP 是期限利差。程序会加上利差方向，短评不要再描述利差。
第三句按 E6 标普和 E7 纳指相对各自近六十个交易日高低位、E8 情绪和 E9 美元方向判断风险偏好，第三句必须以“风险偏好”开头，只写风险偏好结论，不能再描述股指位置、美元方向或VIX。DTWEXBGS 是广义美元，不能写 DXY。
Pct 单位为百分数，PP 为百分点，null 缺失。证据如下：`;

export function parseTone(answer, indicators) {
  const bad = new AnalysisError('模型输出不符合宏观证据规范，请重新刷新分析。');
  let parsed;
  try { parsed=JSON.parse(answer.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,'')); } catch { throw bad; }
  if (!['easing','neutral','tightening','cautious'].includes(parsed?.regime) ||
      !Array.isArray(parsed.bullets) || parsed.bullets.length!==3) throw bad;
  const tags = ['[E1][E2][E3]','[E4][E5]','[E6][E7][E8][E9]'];
  const [cpi,pce,,jobs,spread,sp,nasdaq,vix,dollar]=indicators;
  // Compute positions independently so different index scales are never mixed.
  const position=m=>m.high60===m.low60?'持平':m.value<m.low60+(m.high60-m.low60)/3?'低位':
    m.value>m.high60-(m.high60-m.low60)/3?'高位':'中位';
  const level=position(sp)===position(nasdaq)?'大盘处'+position(sp):'两市位置分化';
  const curve=spread.value===0?'走平':spread.value>0?'为正':'倒挂';
  const prefixes=[
    'CPI '+cpi.value.toFixed(2)+'%、核心PCE '+pce.value.toFixed(2)+'%，',
    '失业率'+jobs.value.toFixed(1)+'%，10Y收益率'+spread.yield10.value.toFixed(2)+'%，利差'+curve+'，',
    'VIX'+vix.mood+'，'+(dollar.source==='DTWEXBGS'?'广义':'')+'美元'+(dollar.delta>0?'走强':dollar.delta<0?'走弱':'持平')+'，'+level+'，'
  ];
  const required=[/利率|政策|加息|降息/,/就业|周期|劳动力/,/风险偏好/];
  const bullets = parsed.bullets.map((line,i)=>{
    if (typeof line!=='string') throw bad;
    const text=line.trim().replace(/\s+/g,'').replace(/[。！]$/,'');
    if (text.length>18 || !required[i].test(text) ||
        /[\p{N}零〇一二三壹贰叁四五六七八九十百千万亿两%％\[\]<>]|利差|倒挂|转正|转负|DXY/iu.test(text)) throw bad;
    if (i===2 && (!text.startsWith('风险偏好') || /股指|大盘|美元|高位|低位|VIX/.test(text))) throw bad;
    return prefixes[i]+text+'。'+tags[i];
  });
  return {regime:parsed.regime,bullets,updatedAt:new Date().toISOString()};
}

export function macroService(reportDir, options, readReports) {
  const dir = join(reportDir,'.cache','macro');
  // Keep the secret out of report backups, cached payloads and the installer.
  const config = options?.macroConfig ?? join(process.env.LOCALAPPDATA || join(homedir(),'.config'),'TradingAgent','sources');
  const request = options?.macroFetch ?? fetch;
  const pending = new Map();
  const single = (name,work)=>{
    if (!pending.has(name)) pending.set(name,work().finally(()=>pending.delete(name)));
    return pending.get(name);
  };
  async function read(name,folder=dir) {
    try { return JSON.parse(await readFile(join(folder,name),'utf8')); }
    catch (e) { if (e.code!=='ENOENT' && !(e instanceof SyntaxError)) throw e; }
  }
  async function save(name,value,folder=dir) {
    await mkdir(folder,{recursive:true,mode:0o700});
    const tmp=join(folder,randomUUID()+'.tmp');
    try {
      await writeFile(tmp,JSON.stringify(value),{mode:0o600,flag:'wx'});
      await rename(tmp,join(folder,name));
    } finally { await rm(tmp,{force:true}); }
  }
  async function cached(name,force,valid,load) {
    return single(name,async()=>{
      const old=await read(name);
      if (!force && old && valid(old) && Date.now()-Date.parse(old.updatedAt)<ttl) return old;
      let value;
      try { value=await load(); }
      catch (error) {
        if (old) return {...old,stale:true};
        throw error;
      }
      await save(name,value);
      return value;
    });
  }
  const coreFile='core-v2.json';
  const marketFile=id=>'market-'+id+'.json';
  async function refreshLevel(id,load) {
    const file=marketFile(id);
    const old=await read(file);
    try {
      const level=await load(old);
      if (!old || old.historyAt!==level.historyAt || old.asOf!==level.asOf || old.value!==level.value ||
          old.source!==level.source || old.provider!==level.provider || old.delta!==level.delta ||
          old.closed!==level.closed) await save(file,level);
      return level;
    } catch {
      return old?.provider?{...old,stale:true}:{id,value:null,stale:true};
    }
  }
  let lastAssets;
  async function crossAssets(force) {
    if (!force && lastAssets && Date.now()-lastAssets.checked<spotTTL) return lastAssets.levels;
    return single('assets',async()=>{
      const today=tradeDay(Date.now());
      const feed=publicRequest(futuresURL,request).then(r=>r.json()).catch(()=>null);
      const levels=await Promise.all([
        ...futures.map(spec=>refreshLevel(spec.id,async old=>{
          const quote=snapshot(spec,null,await feed,today);
          return marketMetric(spec,today,request,quote,old,force);
        })),
        refreshLevel('BTC',async old=>{
          try { return await bitcoin(request,old,force); }
          catch (error) {
            if (old?.asOf) throw error;
            if (!force && old?.source==='CBBTCUSD' && Date.now()-Date.parse(old.historyAt)<historyTTL) return old;
            const {rows}=await series('CBBTCUSD','',day(),request);
            const history=rows.filter(p=>p.value>0).slice(-252);
            if (history.length<2) throw error;
            const {date,value}=history.at(-1),previous=history.at(-2).value;
            return {id:'BTC',source:'CBBTCUSD',provider:'FRED',historySource:'FRED',history,
              historyAt:new Date().toISOString(),date,value,delta:value-previous,changePct:100*(value/previous-1)};
          }
        })
      ]);
      lastAssets={levels,checked:Date.now()};
      return levels;
    });
  }
  let latest,naverFeed,naverDue=0;
  async function marketData(today,force) {
    if (!force && latest && Date.now()-latest.checked<spotTTL) return latest.levels;
    return single('quotes',async()=>{
      async function feed(url) {
        try { return await (await publicRequest(url,request)).json(); }
        catch { return null; }
      }
      const due=force || Date.now()>=naverDue;
      const [naver,east]=await Promise.all([due?feed(naverURL):naverFeed,feed(eastURL)]);
      if (due && Array.isArray(naver?.datas)) {
        naverFeed=naver;
        naverDue=Date.now()+Math.min(90000,Number(naver.pollingInterval)||spotTTL);
      }
      const levels=await Promise.all(markets.map(spec=>refreshLevel(spec.id,old=>
        marketMetric(spec,today,request,snapshot(spec,naver,east,today),old,force))));
      latest={levels,checked:Date.now()};
      return levels;
    });
  }
  function ready(indicators) {
    return indicators.length===9 && indicators.every(m=>m?.value!=null) && !!indicators[4].yield10 &&
      [indicators[5],indicators[6]].every(m=>m.low60!=null && m.high60!=null);
  }
  async function readIndicators() {
    const [core,...levels]=await Promise.all([read(coreFile),...markets.map(({id})=>read(marketFile(id)))]);
    const indicators=[...(core?.indicators??[]),...levels];
    if (!ready(indicators))
      throw new AnalysisError('请先刷新并补齐指标。');
    return indicators;
  }
  async function dashboard(key,force) {
    const today=day();
    const symbols=watchSymbols(await readReports());
    const [data,levels,schedule,tone]=await Promise.all([
      cached(coreFile,force,old=>old.keyed===!!key,
        async()=>({...await fetchIndicators(key,today,request),keyed:!!key})),
      marketData(today,force),
      cached('calendar.json',force,old=>old.today===today && old.keyed===!!key && String(old.symbols)===String(symbols),
        async()=>({...await loadCalendar(today,symbols,key,request),keyed:!!key})),
      read('analysis.json')
    ]);
    const indicators=[...data.indicators,...levels];
    const stale=!!data.stale || levels.some(m=>m.stale);
    const complete=ready(indicators);
    const same=complete && tone?.facts===evidence(indicators);
    const keep=complete && tone?.day===today && tone.core===evidence(indicators.slice(0,5));
    return {...data,indicators,coreStale:!!data.stale,stale,complete,calendar:calendarWindow(schedule,today),
      tone:same || keep?tone.result:null,toneChanged:!!keep && !same,today};
  }
  let failedFacts;
  async function analyze(force,secret) {
    const indicators=await readIndicators();
    const facts=evidence(indicators);
    return single('ai:'+facts,async()=>{
      const previous=await read('analysis.json');
      if (!force && previous?.facts===facts) return previous.result;
      if (!force && failedFacts===facts) throw new AnalysisError('上次生成失败，请手动刷新宏观分析。');
      const prompt=instructions+facts;
      let result;
      try {
        const answer=await analyzeMacro(reportDir,options,secret,prompt);
        result=parseTone(answer,indicators);
        failedFacts=undefined;
      } catch (error) {
        failedFacts=facts;
        throw error;
      }
      const core=evidence(indicators.slice(0,5));
      if (evidence((await readIndicators()).slice(0,5))!==core) throw new AnalysisError('宏观指标已更新，请重新刷新。');
      await save('analysis.json',{facts,result,core,day:day()});
      return result;
    });
  }
  return async (path,body,savedKey)=>{
    if (path==='/api/macro/assets') return {levels:await crossAssets(body.force===true),session:equitySession()};
    if (path==='/api/macro/markets') return {levels:await marketData(day(),false)};
    const name='fred.local';
    const key=(await read(name,config))?.key || '';
    if (path==='/api/macro/settings') return {configured:!!key};
    if (path==='/api/macro/save' || path==='/api/macro/test') {
      const value=typeof body.key==='string'?body.key.trim():key;
      if (value && !/^[a-z0-9]{32}$/.test(value)) throw new AnalysisError('请填写 32 位小写字母和数字组成的 FRED Key。');
      const saving=path.endsWith('/save');
      if (!saving || value) {
        try { await series('CPIAUCSL',value,day(),request,true); }
        catch { throw new AnalysisError('连接失败，请检查 FRED 密钥或网络。'); }
      }
      if (saving) {
        if (value) await save(name,{key:value},config);
        else await rm(join(config,name),{force:true});
      }
      return {configured:!!value};
    }
    if (path==='/api/macro/analysis') return analyze(body.force===true,savedKey);
    if (path==='/api/macro') return dashboard(key,body.force===true);
    throw new AnalysisError('未知的宏观请求。');
  };
}
