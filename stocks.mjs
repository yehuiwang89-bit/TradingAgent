import { eastFeed, easternMidnight, publicRequest, stockSession } from './market-live.mjs';

const eastern = new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'});
const eastCode = symbol=>symbol.replace(/[.-]/,'_');
const reuters = symbol=>symbol.replace(/[.-]([A-Z])$/,(_,c)=>c.toLowerCase());
const number = value=>value==null || value==='' ? NaN : Number(String(value).replaceAll(',',''));
const markets = [105,106,107];

function snapshot(symbol,naver,east,now) {
  const session=stockSession(now);
  const n=naver.find(n=>typeof n?.symbolCode==='string' && n.symbolCode.replace(' ','_')===eastCode(symbol) &&
    (!n.currencyType || n.currencyType.code==='USD'));
  const e=east.find(e=>e?.f12===eastCode(symbol) && markets.includes(e.f13));
  const market=e?.f13 || ({NYS:106,AMS:107}[n?.stockExchangeType?.code] || 105);
  const choices=[];
  function add(provider,price,changePct,time,extended='') {
    if (!(price>0) || !Number.isFinite(price) || !Number.isFinite(changePct) ||
        !Number.isFinite(time) || time>now+60000) return;
    const date=eastern.format(time);
    const delayed=session==='closed' ? now-time>4*86400000 :
      date!==eastern.format(now) || now-time>300000 || (session==='regular'?!!extended:extended!==session);
    choices.push({symbol,price,changePct,provider,market,date,asOf:new Date(time).toISOString(),
      session,extended,delayed,name:typeof e?.f14==='string'?e.f14:''});
  }
  const ext=n?.overMarketPriceInfo;
  if (ext && /^(PRE|AFTER)_MARKET$/.test(ext.tradingSessionType))
    add('NAVER',number(ext.overPrice),number(ext.fluctuationsRatio),Date.parse(ext.localTradedAt),
      ext.tradingSessionType==='PRE_MARKET'?'pre':'post');
  if (n) add('NAVER',number(n.closePriceRaw ?? n.closePrice),
    number(n.fluctuationsRatioRaw ?? n.fluctuationsRatio),Date.parse(n.localTradedAt));
  if (e) add('东方财富',e.f2,e.f3,e.f124*1000);
  return choices.sort((a,b)=>b.asOf.localeCompare(a.asOf))[0];
}

export function stockMarket(request=fetch) {
  const cache=new Map(), pending=new Map(), histories=new Map();
  async function json(url) {
    try { return await (await publicRequest(url,request)).json(); }
    catch { return null; }
  }
  async function fetchBatch(symbols) {
    const codes=symbols.flatMap(s=>[reuters(s)+'.O',reuters(s)]);
    const ids=symbols.flatMap(s=>markets.map(m=>m+'.'+eastCode(s)));
    const [n,e]=await Promise.all([
      json('https://polling.finance.naver.com/api/realtime/worldstock/stock/'+codes.join(',')),
      json(eastFeed(ids.join(',')))
    ]);
    const now=Date.now();
    for (const symbol of symbols) {
      const old=cache.get(symbol)?.quote;
      const fresh=snapshot(symbol,Array.isArray(n?.datas)?n.datas:[],
        Array.isArray(e?.data?.diff)?e.data.diff:[],now);
      const quote=fresh && (!old?.asOf || fresh.asOf>=old.asOf) ? fresh :
        {...old,symbol,session:stockSession(now),stale:true};
      cache.set(symbol,{at:now,quote});
    }
    for (const [key,item] of cache) if (now-item.at>3600000) cache.delete(key);
  }
  async function batch(symbols,force=false) {
    const now=Date.now(), session=stockSession(now);
    const needed=symbols.filter(s=>!pending.has(s) &&
      (force || !cache.has(s) || cache.get(s).quote.session!==session || now-cache.get(s).at>=10000));
    for (let i=0;i<needed.length;i+=25) {
      const group=needed.slice(i,i+25);
      const job=fetchBatch(group).finally(()=>group.forEach(s=>pending.delete(s)));
      for (const s of group) pending.set(s,job);
    }
    await Promise.all(symbols.map(s=>pending.get(s)));
    return {session,quotes:symbols.map(s=>cache.get(s).quote)};
  }

  async function naverHistory(symbol,market,intraday) {
    const code=reuters(symbol)+(market===105?'.O':'');
    const rows=[];
    if (intraday) {
      const data=await json('https://api.stock.naver.com/chart/foreign/item/'+code+'?periodType=day');
      if (data?.code!==code || !Array.isArray(data.priceInfos)) return rows;
      for (const p of data.priceInfos) {
        const match=/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})00$/.exec(p?.localDateTime);
        if (!match) continue;
        const [,year,month,day,hour,minute]=match;
        const start=easternMidnight(Date.UTC(+year,+month-1,+day));
        rows.push({time:start/1000+3600*+hour+60*+minute,value:p.currentPrice});
      }
    } else {
      const prices=await json('https://api.stock.naver.com/stock/'+code+'/price?pageSize=60&page=1');
      if (Array.isArray(prices)) for (const p of prices.reverse()) {
        const time=Date.parse(p?.localTradedAt);
        if (Number.isFinite(time)) rows.push({time:Date.parse(eastern.format(time))/1000,value:number(p.closePrice)});
      }
    }
    return rows;
  }
  async function history(symbol,market,intraday,force) {
    const key=symbol+':'+intraday;
    const old=histories.get(key);
    if (!force && old && Date.now()-old.at<(intraday?10000:1200000)) return old;
    const type=intraday?'trends2':'kline';
    const suffix=intraday?'&ndays=1':'&klt=101&fqt=1&lmt=252&end=20500101';
    const result=await json('https://push2his.eastmoney.com/api/qt/stock/'+type+'/get?secid='+
      market+'.'+eastCode(symbol)+'&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56'+suffix);
    const data=result?.data, values=[];
    if (data?.code===eastCode(symbol) && data.market===market) {
      const rows=intraday?data.trends:data.klines;
      for (const row of Array.isArray(rows)?rows:[]) {
        const [stamp,,close]=String(row).split(',');
        // Eastmoney minutes are Beijing wall time, daily bars use the US trading date.
        const time=Date.parse(intraday?stamp.replace(' ','T')+':00+08:00':stamp)/1000;
        if (Number.isFinite(time) && time<=Date.now()/1000 && time>(values.at(-1)?.time || 0)
            && Number.isFinite(+close) && +close>0) values.push({time,value:+close});
      }
    }
    const provider=values.length?'东方财富':'NAVER';
    if (!values.length) {
      for (const point of await naverHistory(symbol,market,intraday)) {
        if (point.time>(values.at(-1)?.time || 0) && point.time<=Date.now()/1000 &&
            Number.isFinite(point.value) && point.value>0) values.push(point);
      }
    }
    if (!values.length) return {values:old?.values || [],provider:old?.provider,stale:true};
    const entry={at:Date.now(),values,provider,stale:false};
    histories.set(key,entry);
    if (histories.size>200) histories.delete(histories.keys().next().value);
    return entry;
  }
  // The chart feeds cover regular hours. Keep actual extended-session observations between polls.
  const extendedTicks=new Map();
  async function live(symbol,force=false) {
    const {quotes:[quote]}=await batch([symbol],force);
    const [day,minutes]=await Promise.all([false,true].map(i=>history(symbol,quote.market || 105,i,force)));
    const daily=day.values.slice();
    let intraday=minutes.values.slice();
    function tick(data,time) {
      if (data.at(-1)?.time>time) return;
      if (data.at(-1)?.time===time) data.pop();
      data.push({time,value:quote.price});
    }
    if (quote.price) {
      tick(daily,Date.parse(quote.date)/1000);
      if (intraday.length && eastern.format(intraday.at(-1).time*1000)!==quote.date) intraday=[];
      const time=Math.floor(Date.parse(quote.asOf)/60000)*60;
      const existing=extendedTicks.get(symbol);
      const extra=existing?.date===quote.date?existing:{date:quote.date,pre:[],post:[]};
      if (quote.extended) {
        tick(extra[quote.extended],time);
        extendedTicks.set(symbol,extra);
        if (extendedTicks.size>200) extendedTicks.delete(extendedTicks.keys().next().value);
      } else tick(intraday,time);
      intraday=[...extra.pre.filter(p=>!intraday.length || p.time<intraday[0].time),...intraday,
        ...extra.post.filter(p=>!intraday.length || p.time>intraday.at(-1).time)];
    }
    return {quote,daily,intraday,historySources:{daily:day.provider,intraday:minutes.provider},historyStale:day.stale || minutes.stale};
  }
  return {batch,live};
}
