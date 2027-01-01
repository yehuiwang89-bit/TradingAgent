import { Agent, get } from 'node:https';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// NYSE core session, https://www.nyse.com/trade/hours-calendars
const holidays = {
  2026:'01-01 01-19 02-16 04-03 05-25 06-19 07-03 09-07 11-26 12-25',
  2027:'01-01 01-18 02-15 03-26 05-31 06-18 07-05 09-06 11-25 12-24',
  2028:'01-17 02-21 04-14 05-29 06-19 07-04 09-04 11-23 12-25',
  2029:'01-01 01-15 02-19 03-30 05-28 06-19 07-04 09-03 11-22 12-25'
};
const early = new Set(['2026-11-27','2026-12-24','2027-11-26','2028-07-03','2028-11-24','2029-07-03','2029-11-23','2029-12-24']);
const ny = new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'});
const clock = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hourCycle:'h23',hour:'2-digit'});
// Resolve the New York UTC offset on the trading date, including DST changes.
export function easternMidnight(day) {
  return +day+(16-Number(clock.format(+day+16*3600000)))*3600000;
}
function tradingDays(now) {
  const start=Date.parse(ny.format(now));
  for (let i=0;i<10;i++) {
    const day=new Date(start+i*86400000);
    const date=day.toISOString().slice(0,10);
    const closed=holidays[day.getUTCFullYear()];
    if ([0,6].includes(day.getUTCDay()) || closed?.includes(date.slice(5))) continue;
    const midnight=easternMidnight(day);
    const open=midnight+9.5*3600000, end=midnight+(early.has(date)?13:16)*3600000;
    if (now<midnight+(early.has(date)?17:20)*3600000)
      return {date,pre:midnight+4*3600000,open,end,estimated:!closed};
  }
}
export function equitySession(now=Date.now()) {
  let session=tradingDays(now);
  if (now>=session.end) session=tradingDays(session.end+12*3600000);
  const open=now>=session.open;
  return {open,until:open?session.end:session.open,estimated:session.estimated};
}
export function stockSession(now=Date.now()) {
  const day=tradingDays(now);
  return now<day.pre?'closed':now<day.open?'pre':now<day.end?'regular':'post';
}

// Use the user's enabled loopback proxy for public BTC data only. Never change global fetch.
let route, checkAt=0;
async function btcRoute() {
  if (process.platform!=='win32' || Date.now()<checkAt) return route;
  checkAt=Date.now()+300000;
  try {
    const {stdout}=await promisify(execFile)('reg.exe',['query','HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      {windowsHide:true,timeout:1500});
    const match=stdout.match(/ProxyServer\s+REG_SZ\s+(?:http:\/\/)?(127\.0\.0\.1:\d{1,5})\s*$/m);
    if (match && /ProxyEnable\s+REG_DWORD\s+0x1\b/.test(stdout))
      return route=new Agent({proxyEnv:{HTTPS_PROXY:'http://'+match[1]}});
  } catch { /* Fall through to direct HTTPS. */ }
  route=undefined;
}
async function btcJson(url,request) {
  const agent=request===fetch?await btcRoute():null;
  const signal=AbortSignal.timeout(4200);
  if (!agent) {
    const res=await request(url,{signal,redirect:'error'});
    if (!res.ok) throw new Error('交易所暂不可用');
    return res.json();
  }
  return new Promise((resolve,reject)=>{
    get(url,{agent,signal},res=>{
      let body='';
      res.setEncoding('utf8');
      res.on('data',s=>{body+=s;});
      res.on('error',reject);
      res.on('end',()=>{
        try {
          if (res.statusCode!==200) throw new Error('交易所暂不可用');
          resolve(JSON.parse(body));
        } catch (error) { reject(error); }
      });
    }).on('error',reject);
  });
}

const coinbase='https://api.exchange.coinbase.com/products/BTC-USD/';
const bitstamp='https://www.bitstamp.net/api/v2/';
const utcDay=ms=>new Date(ms).toISOString().slice(0,10);
export async function bitcoin(request,old,force=false) {
  for (const provider of ['Coinbase','Bitstamp']) {
    try {
      const primary=provider==='Coinbase';
      const tick=await btcJson(primary?coinbase+'ticker':bitstamp+'ticker/btcusd/',request);
      const value=Number(primary?tick.price:tick.last);
      const time=primary?Date.parse(tick.time):Number(tick.timestamp)*1000;
      if (!Number.isFinite(value) || value<=0 || !Number.isFinite(time) || time>Date.now()+60000 ||
          Date.now()-time>300000 || time<Date.parse(old?.asOf)) continue;
      const date=utcDay(time);
      let history=old?.history,historyAt=old?.historyAt;
      if (force || old?.provider!==provider || old.date!==date || !history || history.length<60 ||
          Date.now()-Date.parse(historyAt)>1200000) {
        const data=await btcJson(primary?coinbase+'candles?granularity=86400':bitstamp+'ohlc/btcusd/?step=86400&limit=252',request);
        const rows=primary?data:data.data.ohlc;
        history=rows.map(row=>({date:utcDay(1000*Number(primary?row[0]:row.timestamp)),value:Number(primary?row[4]:row.close)}));
        historyAt=new Date().toISOString();
      }
      const past=history.filter(p=>p.date<date && Number.isFinite(p.value) && p.value>0)
        .sort((a,b)=>a.date.localeCompare(b.date)).slice(-251);
      const previous=past.at(-1);
      if (!previous || previous.date!==utcDay(time-86400000)) continue;
      return {id:'BTC',source:'BTC-USD',provider,historySource:provider,historyAt,
        date,asOf:new Date(time).toISOString(),value,delta:value-previous.value,
        changePct:100*(value/previous.value-1),history:[...past,{date,value}]};
    } catch { /* Use candles and trades from the same exchange on failover. */ }
  }
  throw new Error('BTC/USD 暂无有效报价');
}

export const eastFeed=codes=>'https://push2.eastmoney.com/api/qt/ulist.np/get?secids='+codes+'&fltt=2&fields=f2,f3,f12,f13,f14,f18,f124';

export async function publicRequest(url,request) {
  const res=await request(url,{signal:AbortSignal.timeout(5500)});
  if (!res.ok) throw new Error('行情请求失败');
  return res;
}
