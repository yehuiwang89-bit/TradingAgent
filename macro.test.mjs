import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { macroService, calculate, observations, parseTone, marketMetric, vixMood, evidence } from './macro.mjs';
import { calendarWindow, loadCalendar, watchSymbols, parseEarnings } from './calendar.mjs';
import { bitcoin, equitySession } from './market-live.mjs';

const months = Array.from({length:36},(_,i)=>({
  date:new Date(Date.UTC(2023,i,1)).toISOString().slice(0,10),value:100+i
}));
const report = {regime:'neutral',bullets:['通胀与利率保持平稳','就业稳定，周期平稳','风险偏好与成长股估值仍受约束']};

test('美股常规时段倒计时正确处理元旦、夏令时切换和感恩节提前收盘',()=>{
  function verify(now,open,target) {
    assert.deepEqual(equitySession(Date.parse(now)),{open,until:Date.parse(target),estimated:false});
  }
  verify('2027-01-01T01:39Z',false,'2027-01-04T14:30Z');
  verify('2027-01-04T14:30Z',true,'2027-01-04T21:00Z');
  verify('2027-03-12T21:00Z',false,'2027-03-15T13:30Z');
  verify('2027-11-05T20:00Z',false,'2027-11-08T14:30Z');
  verify('2027-11-26T17:59Z',true,'2027-11-26T18:00Z');
  verify('2027-11-26T18:00Z',false,'2027-11-29T14:30Z');
});

test('BTC 过期报价自动切换交易所，使用同一交易所 UTC 前收并复用日线',async()=>{
  const time=Math.floor(Date.now()/1000);
  const today=Math.floor(time/86400)*86400;
  let candles=0;
  const request=async url=>{
    if (url.includes('coinbase')) return Response.json({time:new Date((time-400)*1000),price:'200'});
    if (url.includes('ticker')) return Response.json({timestamp:String(time),last:'101'});
    candles++;
    return Response.json({data:{ohlc:Array.from({length:90},(_,i)=>({
      timestamp:today-i*86400,close:i===1?'100':'120'
    }))}});
  };
  const level=await bitcoin(request,null);
  assert.equal(level.provider,'Bitstamp');
  assert.equal(level.history.length,90);
  assert.equal(level.history.at(-1).value,101);
  assert.ok(Math.abs(level.changePct-1)<1e-8);
  await bitcoin(request,level);
  assert.equal(candles,1);
  await assert.rejects(bitcoin(request,{...level,asOf:new Date((time+10)*1000).toISOString()}));
});

test('五项跨市场行情独立读取，前结算与前收分开，断网保留各自行情和时间',async t=>{
  const dir=await workspace(t);
  const seconds=Math.floor(Date.now()/1000);
  const day=Math.floor(seconds/86400)*86400;
  const symbols=[[103,'ES00Y','小型标普当月连续'],[103,'NQ00Y','小型纳指当月连续'],
    [101,'GC00Y','COMEX黄金'],[102,'CL00Y','NYMEX原油']];
  let offline=false,requests=0;
  const service=macroService(dir,{macroFetch:async url=>{
    requests++;
    if (offline) throw Error('offline');
    if (url.endsWith('/ticker')) return Response.json({time:new Date(seconds*1000),price:'101'});
    const history=Array.from({length:90},(_,i)=>day-i*86400);
    if (url.includes('/candles')) return Response.json(history.map(time=>[time,80,110,92,100,1]));
    if (url.includes('ulist')) return Response.json({data:{diff:symbols.map(([f13,f12,f14],i)=>({
      f13,f12,f14,f2:110+i,f18:100,f124:seconds
    }))}});
    const secid=new URL(url).searchParams.get('secid');
    const [market,code,name]=symbols.find(([n,c])=>n+'.'+c===secid);
    return Response.json({data:{market,code,name,klines:history.slice(1).map(time=>
      new Date(time*1000).toISOString().slice(0,10)+',95,96')}});
  }},async()=>{throw Error('不应读取报告或调用模型')});
  const fetchLevels=async(force=false)=>(await service('/api/macro/assets',{force},null)).levels;
  const [levels]=await Promise.all([fetchLevels(),fetchLevels()]);
  assert.deepEqual(levels.map(m=>m.id),['ES','NQ','GC','CL','BTC']);
  assert.deepEqual(levels.map(m=>m.delta),[10,11,12,13,1]);
  assert.equal(requests,7);
  assert.ok(levels.every(m=>m.history.length>=60 && m.asOf));
  offline=true;
  const stale=await fetchLevels(true);
  assert.ok(stale.every((m,i)=>m.stale && m.asOf===levels[i].asOf && m.value===levels[i].value));
});

test('按自然月计算 CPI，不把空观测当零或以相邻月份补位',()=>{
  const data={CPIAUCSL:months,PCEPILFE:months,DGS10:months,UNRATE:months,T10Y2Y:months,EFFR:months};
  const [cpi,pce,rate]=calculate(data);
  assert.equal(pce.value,cpi.value);
  assert.equal(cpi.value,9.7561);
  assert.ok('mom' in cpi);
  assert.equal(cpi.mom,.7463);
  assert.equal(cpi.delta,-.08);
  assert.ok('changeDate' in rate);
  assert.equal(rate.changeDate,months.at(-1).date);
  const [gap]=calculate({...data,CPIAUCSL:months.filter((_,i)=>i!==22)});
  assert.equal(gap.value,cpi.value);
  assert.ok('comparisonDate' in gap);
  assert.equal(gap.comparisonDate,months.at(-3).date);
  assert.equal(gap.delta,+((135/123-133/121)*100).toFixed(4));
  assert.ok(gap.history.every(p=>Number.isFinite(p.value)));
  const [skip]=calculate({...data,CPIAUCSL:months.filter((_,i)=>i!==33)});
  assert.ok('momComparisonDate' in skip);
  assert.equal(skip.momComparisonDate,months.at(-4).date);
  assert.ok('mom' in skip);
  assert.equal(skip.mom,.7463);
  assert.deepEqual(observations(['','.','0','-0.34'].map(value=>({value,date:'2026-12-01'})),'2026-12-31').map(p=>p.value),[0,-.34]);
});

test('E3 标明最近一次目标利率调整方向，不将 EFFR 波动解读为政策调整',()=>{
  const base={CPIAUCSL:months,PCEPILFE:months,UNRATE:months,T10Y2Y:months};
  const rows=values=>values.map((value,i)=>({date:months[i].date,value}));
  const e3=values=>JSON.parse(evidence(calculate({...base,
    DFEDTARL:rows(values),DFEDTARU:rows(values.map(v=>v+.25))}))).E3;
  const up=e3([3.75,4,4]);
  assert.equal(up.changeDate,months[1].date);
  assert.equal(up.lastMovePP,.25);
  assert.equal(up.lastAdjustment,'最近一次调整为上调 +0.25 个百分点');
  assert.equal(e3([4,3.75,3.75]).lastAdjustment,'最近一次调整为下调 -0.25 个百分点');
  assert.equal(e3([4,4]).lastAdjustment,null);
  assert.equal(JSON.parse(evidence(calculate({...base,EFFR:rows([4.1,4.12])}))).E3.lastAdjustment,null);
});

test('日历仅取美东 14 天，去重、排序、识别预计时段并计算最近财报',async()=>{
  const symbols=watchSymbols(['TSLA','tsla','0700.HK','BTC-USD','^IXIC','000001.SS'].map(symbol=>({symbol})));
  assert.deepEqual(symbols,['TSLA']);
  const text='The next estimated earnings date is Wednesday, January 27, 2027, after market close.';
  const event=parseEarnings(text,'TSLA','2027-01-01');
  assert.equal(event.time,'盘后');
  assert.equal(event.estimated,true);
  assert.equal(parseEarnings(text,'TSLA','2027-02-01'),undefined);
  const data=await loadCalendar('2027-01-01',symbols,'',async()=>new Response(text));
  const c=calendarWindow(data,'2027-01-01');
  assert.equal(c.days.length,14);
  assert.deepEqual(c.events.map(e=>e.date),['2027-01-05','2027-01-08','2027-01-13','2027-01-14']);
  assert.equal(c.nearest.days,26);
  const later=calendarWindow(data,'2027-01-14');
  assert.equal(later.events.at(-1).symbol,'TSLA');
  assert.equal(later.nearest,null);
});

test('模型数字、与数据不符的转正、错误枚举或长句一律拒绝',()=>{
  const data=calculate({CPIAUCSL:months,PCEPILFE:months,DGS10:[{date:'2025-11-29',value:5.07}],
    UNRATE:months,T10Y2Y:[{date:'2025-11-30',value:.23}],EFFR:months});
  data.push(...['E6','E7','E8','E9'].map(id=>({...data[0],id,source:'test',low60:1,high60:10,mood:'正常'})));
  const facts=JSON.parse(evidence(data));
  assert.equal(Object.keys(facts).length,9);
  assert.equal(facts.E5.treasury10yYieldPct,5.07);
  assert.equal(facts.E5.yieldDate,'2025-11-29');
  assert.equal(facts.E5.spreadDate,'2025-11-30');
  assert.equal(facts.E5.spread10y2yPP,.23);
  const tone=parseTone(JSON.stringify(report),data);
  assert.ok(tone.bullets.every(line=>line.replace(/\[E\d\]/g,'').length<=42 && /\[E\d\]$/.test(line)));
  assert.equal(tone.bullets.join('').match(/\[E\d\]/g).join(''),'[E1][E2][E3][E4][E5][E6][E7][E8][E9]');
  for (const text of ['就业稳定，利差偏高','就业稳定，利差转正','就业稳定，利差为5%','就业稳定，利差为三成','就业和利差'+ '长'.repeat(50)]) {
    assert.throws(()=>parseTone(JSON.stringify({...report,bullets:[report.bullets[0],text,report.bullets[2]]}),data));
  }
  assert.throws(()=>parseTone(JSON.stringify({...report,regime:'other'}),data));
});

async function workspace(t) {
  const dir=await mkdtemp(join(tmpdir(),'macro-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
const days=Array.from({length:90},(_,i)=>new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10));
const csv=()=>new Response('observation_date,value\n'+[...months.map(p=>p.date+','+p.value),
  ...days.map((d,i)=>d+','+(i+1))].join('\n'));

test('DXY 价格与前收盘来自同一报价，禁止与广义美元指数拼接',async()=>{
  const spec={id:'E9',east:'UDI',name:'美元指数',fallback:'DTWEXBGS'};
  const primary=async()=>Response.json({data:{code:'UDI',market:100,name:'美元指数',
    klines:days.map((d,i)=>d+',0,'+(100+i))}});
  const quote={time:Date.parse(days.at(-1)+'T16:00Z'),value:190,previous:187,source:'UDI',provider:'东方财富'};
  const m=await marketMetric(spec,days.at(-1),primary,quote,undefined);
  assert.equal(m.source,'UDI');
  assert.equal(m.history.length,90);
  assert.equal(m.value,190);
  assert.equal(m.delta,3);
  assert.equal(m.low60,130);
  assert.equal(m.high60,190);
  assert.equal(m.changePct,100*(190/187-1));
  const failed=async url=>url.includes('eastmoney')?new Response('',{status:403}):csv();
  const spotOnly=await marketMetric(spec,days.at(-1),failed,quote,null);
  assert.equal(spotOnly.source,'UDI');
  assert.equal(spotOnly.value,190);
  assert.equal(spotOnly.history.length,1);
  assert.equal(spotOnly.low60,null);
  const broad=await marketMetric(spec,days.at(-1),failed,null,null);
  assert.equal(broad.source,'DTWEXBGS');
  assert.equal(broad.value,90);
  const restored=await marketMetric(spec,days.at(-1),primary,quote,broad);
  assert.equal(restored.history[0].value,100);
  assert.equal(restored.source,'UDI');
  await assert.rejects(marketMetric(spec,days.at(-1),primary,{...quote,time:quote.time-2000},restored));
  assert.deepEqual([14.99,15,19.99,20,30,30.1].map(vixMood),['平静','正常','正常','警惕','警惕','恐慌']);
});

test('四项行情批量轮询不读取报告，校验名称和报价时间，优先更新的指数报价',async t=>{
  const dir=await workspace(t);
  const now=Math.floor(Date.now()/1000);
  const stamp=new Date((now-120)*1000).toISOString();
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'}).format(new Date());
  const recent=Array.from({length:90},(_,i)=>new Date(Date.parse(today)-(89-i)*86400000).toISOString().slice(0,10));
  let calls=0;
  const service=macroService(dir,{macroFetch:async url=>{
    calls++;
    if (url.includes('naver.com')) return Response.json({datas:['.INX','.IXIC','.VIX'].map((reutersCode,i)=>({
      reutersCode,marketStatus:'CLOSE',localTradedAt:stamp,closePriceRaw:String(40+i),compareToPreviousClosePriceRaw:'1.2',
      stockExchangeType:{delayTime:i===2?15:0}
    }))});
    if (url.includes('ulist')) return Response.json({data:{diff:[
      {f12:'SPX',f14:'标普500',f2:55,f18:50,f124:now},
      {f12:'NDX',f14:'纳斯达克100',f2:66,f18:50,f124:now},
      {f12:'UDI',f14:'美元指数',f2:107,f18:106,f124:now}
    ]}});
    if (url.includes('cboe.com')) return new Response(recent.map(d=>{
      const [y,m,day]=d.split('-');
      return m+'/'+day+'/'+y+',0,0,0,3';
    }).join('\n'));
    const code=new URL(url).searchParams.get('secid').split('.')[1];
    return Response.json({data:{market:100,code,name:{UDI:'美元指数',SPX:'标普500',NDX:'纳斯达克'}[code],
      klines:recent.map(d=>d+',0,1')}});
  }},async()=>{throw new Error('不应读取历史报告')});
  const read=()=>service('/api/macro/markets',{},undefined);
  const results=await Promise.all([read(),read()]);
  const {levels}=results[0];
  assert.equal(calls,6);
  assert.equal(levels[0].value,55);
  assert.equal(levels[1].value,41);
  assert.equal(levels[2].delay,15);
  assert.equal(levels[2].historySource,'Cboe');
  assert.equal(levels[3].source,'UDI');
  await read();
  assert.equal(calls,6);
});

test('免密 CSV、目标区间异常切换 EFFR、强制刷新、断网缓存及并发 AI 复用',async t=>{
  const dir=await workspace(t);
  const command=join(dir,'model.mjs');
  const marker=join(dir,'calls.txt');
  await writeFile(command,`import {appendFileSync} from "node:fs";
    appendFileSync(${JSON.stringify(marker)},"x");
    console.log(JSON.stringify({event:{type:"turn.completed",answer:${JSON.stringify(JSON.stringify(report))}}}));`);
  let calls=0,offline=false;
  const options={macroConfig:dir,guest:true,command:[process.execPath,command],macroFetch:async url=>{
    if (!url.includes('fred.stlouisfed.org')) return new Response('',{status:403});
    calls++;
    assert.equal(new URL(url).hostname,'fred.stlouisfed.org');
    if (offline || url.endsWith('DFEDTARU')) throw new Error();
    return csv();
  }};
  const service=macroService(dir,options,async()=>[]);
  const load=force=>service('/api/macro',{force},undefined);
  const data=await load(false);
  assert.equal(data.source,'CSV');
  assert.equal(data.indicators[2].upper,undefined);
  assert.equal(data.complete,true);
  assert.deepEqual(data.indicators.slice(5).map(m=>m.source),['SP500','NASDAQCOM','VIXCLS','DTWEXBGS']);
  assert.equal(calls,12);
  await load(false);
  assert.equal(calls,12);
  await load(true);
  assert.equal(calls,24);
  // Expiring one market must not refetch the six-hour data or the other markets.
  const path=join(dir,'.cache','macro','market-E9.json');
  const stale=JSON.parse(await readFile(path,'utf8'));
  stale.historyAt=new Date(Date.now()-21*60000).toISOString();
  await writeFile(path,JSON.stringify(stale));
  const renewed=await macroService(dir,options,async()=>[])('/api/macro',{},undefined);
  assert.notEqual(renewed.indicators[8].historyAt,stale.historyAt);
  assert.equal(calls,25);
  const run=force=>service('/api/macro/analysis',{force},'sk-'+randomBytes(16).toString('hex'));
  await Promise.all([run(false),run(false)]);
  await run(false);
  assert.equal(await readFile(marker,'utf8'),'x');
  await run(true);
  assert.equal(await readFile(marker,'utf8'),'xx');
  offline=true;
  const cached=await load(true);
  assert.ok(cached.stale);
  assert.equal(cached.indicators[8].value,renewed.indicators[8].value);
  assert.ok(cached.indicators[8].stale);
});

test('官方 JSON 优先，校验失败不覆盖配置，日历合并且密钥不回显',async t=>{
  const dir=await workspace(t);
  const key=randomBytes(16).toString('hex');
  let broken=false;
  const service=macroService(dir,{macroConfig:dir,macroFetch:async url=>{
    const u=new URL(url);
    if (u.hostname==='fred.stlouisfed.org') return csv();
    if (broken || u.searchParams.get('api_key')!==key) return new Response('',{status:403});
    if (u.pathname.endsWith('/releases/dates')) return Response.json({release_dates:[
      {date:u.searchParams.get('realtime_start'),release_name:'Consumer Price Index'}]});
    return Response.json({observations:months.map(p=>({...p,value:String(p.value)}))});
  }},async()=>[]);
  const request=(path,body={})=>service('/api/macro'+path,body,undefined);
  assert.deepEqual(await request('/save',{key}),{configured:true});
  await assert.rejects(request('/save',{key:randomBytes(16).toString('hex')}));
  const d=await request('');
  assert.equal(d.source,'API');
  assert.ok(d.calendar.events.some(e=>e.source==='FRED'));
  assert.ok(!JSON.stringify(d).includes(key));
  broken=true;
  await assert.rejects(request('/test'));
  assert.equal((await request('',{force:true})).source,'CSV');
  assert.deepEqual(await request('/save',{key:''}),{configured:false});
});
