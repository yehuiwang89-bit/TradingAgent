// Published US schedules, Eastern dates. Do not extrapolate monthly patterns.
// https://www.bls.gov/schedule/2027/home.htm
// https://www.bea.gov/news/schedule/next-year
// https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
const bea = '0128 0225 0331 0429 0527 0625 0729 0825 0930 1028 1124 1222';
const releases = [
  ['CPI 消费者价格指数','Consumer Price Index','0113 0211 0310 0413 0512 0610 0714 0811 0914 1014 1110 1210'],
  ['非农就业报告','Employment Situation','0108 0205 0305 0402 0507 0604 0702 0806 0903 1008 1105 1203'],
  ['JOLTS 职位空缺','Job Openings and Labor Turnover Survey','0105 0202 0309 0330 0504 0602 0629 0803 0831 1005 1102 1201','10:00'],
  ['GDP 国内生产总值','Gross Domestic Product',bea],
  ['PCE 物价指数与个人收支','Personal Income and Outlays',bea],
  ['FOMC 议息会议 · 结束日','','0127 0317 0428 0609 0728 0915 1117','时间待定'],
  ['美联储货币政策战略会议 · 结束日','','1027','时间待定'],
  ['PPI 生产者价格指数','Producer Price Index','0114 0212 0312 0414 0513 0611 0715 0810 0910 1015 1112 1215'],
  ['零售销售','Advance Monthly Sales for Retail and Food Services','']
];

const plusDays = (date,n)=>new Date(Date.parse(date)+86400000*n).toISOString().slice(0,10);

async function schedule(today,key,request) {
  const until = plusDays(today,14);
  let official = [], api=false;
  if (key) {
    try {
      const params = new URLSearchParams({api_key:key,file_type:'json',realtime_start:today,
        realtime_end:until,include_release_dates_with_no_data:'true',limit:'1000'});
      const res = await request('https://api.stlouisfed.org/fred/releases/dates?'+params,
        {signal:AbortSignal.timeout(10000),redirect:'error'});
      const rows = res.ok && (await res.json()).release_dates;
      if (Array.isArray(rows)) { official=rows; api=true; }
    } catch { /* public schedule remains available */ }
  }
  const events = [];
  for (const [title,name,dates,time='08:30'] of releases) {
    const live = official.filter(r=>name && r.release_name===name && /^\d{4}-\d\d-\d\d$/.test(r.date)).map(r=>r.date);
    const published = dates ? dates.split(' ').map(d=>'2027-'+d.slice(0,2)+'-'+d.slice(2)) : [];
    if (title.startsWith('FOMC')) published.push('2028-01-26');
    for (const date of new Set(live.length?live:published)) {
      if (date>=today && date<until) events.push({date,time,title,type:'macro',source:live.length?'FRED':
        name ? dates===bea?'BEA':'BLS':'Fed'});
    }
  }
  return {events,api};
}

export function parseEarnings(html,symbol,today) {
  const hit = html.match(/(?:next |upcoming )(estimated |confirmed )?earnings date is (?:[A-Za-z]+, )?([A-Z][a-z]+ \d{1,2}, \d{4})([^.<]*)/i);
  if (!hit) return;
  const ts = Date.parse(hit[2]+' UTC');
  if (!Number.isFinite(ts)) return;
  const date = new Date(ts).toISOString().slice(0,10);
  if (date<today) return;
  const time = /after (?:the )?market close/i.test(hit[3])?'盘后':/before (?:the )?market open/i.test(hit[3])?'盘前':'时段待定';
  return {date,time,type:'earnings',symbol,estimated:/estimated/i.test(hit[1]),source:'Stock Analysis'};
}

export function watchSymbols(reports) {
  return [...new Set(reports.filter(r=>!r.invalid && !r.demo).map(r=>r.symbol.toUpperCase())
    .filter(s=>/^[A-Z]{1,5}(?:[.-][AB])?$/.test(s)))].sort();
}

export async function loadCalendar(today,symbols,key,request) {
  const releases = schedule(today,key,request);
  const earnings = [], unknown = [], failed = [];
  const queue = [...symbols];
  async function check() {
    while (queue.length) {
      const symbol=queue.shift();
      try {
        const slug = symbol.toLowerCase().replace('.','-');
        const res=await request('https://stockanalysis.com/stocks/'+slug+'/statistics/',{signal:AbortSignal.timeout(9000)});
        if (res.status===404) continue;
        if (!res.ok) throw new Error();
        const html=await res.text();
        const event=parseEarnings(html,symbol,today);
        if (event) earnings.push(event);
        else if (/earnings date/i.test(html)) unknown.push(symbol);
        else failed.push(symbol);
      } catch { failed.push(symbol); }
    }
  }
  await Promise.all(Array.from({length:Math.min(5,queue.length)},check));
  return {...await releases,earnings,unknown,failed,symbols,today,updatedAt:new Date().toISOString()};
}

export function calendarWindow(data,today) {
  const days=Array.from({length:14},(_,i)=>plusDays(today,i));
  const order = event=>event.time==='盘前'?'07:00':event.time==='盘后'?'16:00':event.time.includes(':')?event.time:'23:59';
  const events=[...data.events,...data.earnings].filter(e=>days.includes(e.date))
    .sort((a,b)=>a.date.localeCompare(b.date)||order(a).localeCompare(order(b)));
  const next=data.earnings.filter(e=>e.date>=today).sort((a,b)=>a.date.localeCompare(b.date))[0];
  const nearest=next && !days.includes(next.date) ? {...next,days:(Date.parse(next.date)-Date.parse(today))/86400000} : null;
  return {days,events,nearest,failed:data.failed,unknown:data.unknown,api:data.api,count:data.symbols.length,
    coverage:days.at(-1)<='2027-12-31' && days.at(-1)>='2027-01-01'};
}
