import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function ticker(value) {
  if (typeof value==='string' && /^[A-Z0-9][A-Z0-9.-]{0,14}$/i.test(value.trim()))
    return value.trim().toUpperCase();
}

const ratings = {bullish:true, neutral:true, bearish:true, pending:true};
export function ratingOf(r, summary = '') {
  const explicit = r.rating.toLowerCase();
  if (Object.hasOwn(ratings, explicit)) return explicit;
  if (/^(强烈)?(买入|增持|看多|偏多|buy|strong_buy)$/.test(explicit)) return 'bullish';
  if (/^(强烈)?(卖出|减持|看空|偏空|sell|strong_sell)$/.test(explicit)) return 'bearish';
  if (/^(偏?中性|持有|观望|hold)$/.test(explicit)) return 'neutral';
  if (explicit && !/^(暂无|无|n\/a|unknown|未评级)$/.test(explicit)) return 'pending';
  // Ignore trailing source notes and never infer a verdict from debate or news.
  const last = summary.replace(/\[[^\]]{1,40}\]/g,'').replace(/（(?:依据|来源|注)[^）]*）\s*$/,'')
    .split(/[。！？!?\n]+/).map(s=>s.trim()).filter(Boolean).at(-1) || '';
  const matches = last.match(/偏多|看多|偏?中性|偏空|看空|持有/g) || [];
  if (matches.length !== 1 || /(?:不|未|难以|无法|并非|没有|不能)(?:再|明确)?(?:偏多|看多|偏?中性|偏空|看空|持有)/.test(last)) return 'pending';
  if (matches[0]==='持有' && !/(?:暂给|评级|建议|维持|结论)[：为“”\s]*持有/.test(last)) return 'pending';
  return matches[0].endsWith('多') ? 'bullish' : matches[0].endsWith('空') ? 'bearish' : 'neutral';
}

// Store inside the owner's (or guest's) report root but outside the report file index.
export function watchlist(dir, readReports) {
  const folder = join(dir,'data');
  const path = join(folder,'watchlist.json');
  let queue = Promise.resolve();
  async function change(add, remove) {
    let symbols, initial = false;
    try {
      symbols = JSON.parse(await readFile(path,'utf8'));
      if (!Array.isArray(symbols) || symbols.some(s=>!ticker(s))) throw new Error('无效自选列表');
      symbols = [...new Set(symbols.map(ticker))];
    } catch (error) {
      if (error.code!=='ENOENT') throw error;
      initial = true;
      symbols = [...new Set((await readReports(dir)).filter(r=>!r.invalid && !r.demo)
        .map(r=>ticker(r.symbol)).filter(Boolean))];
    }
    const set = new Set(symbols);
    if (add) set.add(add);
    if (remove) set.delete(remove);
    if (initial || set.size!==symbols.length) {
      await mkdir(folder,{recursive:true});
      const tmp = path+'.'+randomUUID()+'.tmp';
      try {
        await writeFile(tmp,JSON.stringify([...set],null,2)+'\n',{flag:'wx',mode:0o600});
        await rename(tmp,path);
      } finally { await unlink(tmp).catch(()=>{}); }
    }
    return [...set];
  }
  function update(add='', remove='') {
    const job = queue.then(()=>change(add,remove));
    queue = job.then(()=>{},()=>{});
    return job;
  }
  async function entries() {
    const symbols = await update();
    const groups = new Map(symbols.map(s=>[s,[]]));
    for (const item of await readReports(dir)) groups.get(ticker(item.symbol))?.push(item);
    return symbols.map(symbol=>{
      const reports = groups.get(symbol);
      const latest = reports[0];
      return {symbol,name:latest?.name || '',reportCount:reports.length,
        rating:latest?.ratingCode ?? null,latestAt:latest?.createdAt || latest?.date || null};
    });
  }
  return {update,entries};
}
