import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { readdir, readFile, lstat, unlink } from 'node:fs/promises';
import { join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import MarkdownIt from 'markdown-it';
import { ticker, ratingOf, watchlist } from './watchlist.mjs';
import { stockMarket } from './stocks.mjs';
import { newsService, recentNews, sharedBrief } from './news.mjs';
import { macroService } from './macro.mjs';
import { analysisTasks, AnalysisError } from './analysis.mjs';
import { appDir as root, dataDir, initializeData } from './paths.mjs';
import { systemUpdates } from './updater.mjs';

const assets = new Set(['index.html', 'app.js', 'updates.js', 'macro.js', 'news.js', 'style.css', 'tesla.svg', 'nvidia.svg', 'spacex.svg', 'spcx.png', 'bull.svg', 'bear.svg', 'logo.svg']);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png':'image/png' };
const md = new MarkdownIt({ html: false }).disable(['link', 'image', 'autolink']);
const validName = name => !/^[.]|[\\/:?\x00-\x1f]/.test(name) && /\.(md|markdown|json)$/i.test(name);
const day = /^\d{4}-\d{2}-\d{2}$/;
const validDate = d => typeof d === 'string' && day.test(d) && Number.isFinite(Date.parse(d))
  && new Date(d).toISOString().slice(0,10) === d;
const str = v => typeof v === 'string' ? v.trim() : '';

async function readReport(dir, filename, full = false) {
  if (!validName(filename)) return;
  const path = join(dir, filename);
  const stat = await lstat(path);
  if (!stat.isFile()) return;
  const json = /\.json$/i.test(filename);
  const raw = json || full ? (await readFile(path, 'utf8')).replace(/^\uFEFF/, '') : '';
  let data, invalid = false;
  if (json) {
    try { data = JSON.parse(raw); } catch { invalid = true; }
  }
  const stem = filename.slice(0, -extname(filename).length);
  const date = stem.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  // Some TradingAgents logs wrap a single graph state under its trading date.
  const keys = data && typeof data === 'object' ? Object.keys(data) : [];
  const wrappedDate = keys.length === 1 && validDate(keys[0]) ? keys[0] : undefined;
  const state = wrappedDate ? data[wrappedDate] : data;
  const info = {
    filename, format: json ? 'json' : 'md', invalid,
    symbol: str(state?.symbol) || str(state?.company_of_interest) || str(state?.ticker)
      || stem.replace(date || '', '').replace(/^[-_ ]+|[-_ ]+$/g, '') || stem,
    date: [wrappedDate, state?.date, state?.trade_date, date].find(validDate) || stat.mtime.toISOString().slice(0,10),
    name: str(state?.name), rating: str(state?.rating), demo: state?.demo === true,
    createdAt: str(state?.createdAt), ratingCode: '',
  };
  info.ratingCode = ratingOf(info,str(state?.summary) || str(state?.final_trade_decision) || str(state?.investment_plan));
  if (!full) return info;
  const markdown = json ? str(state?.answer) : raw;
  return { ...info, content: json && !invalid ? data : raw, raw, html: markdown ? md.render(markdown) : undefined };
}

async function listReports(dir) {
  const reports = [];
  const files=await readdir(dir,{withFileTypes:true}).catch(error=>{
    if (error.code==='ENOENT') return [];
    throw error;
  });
  for (const entry of files) {
    if (!entry.isFile() || !validName(entry.name)) continue;
    const info = await readReport(dir, entry.name).catch(e => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (info) reports.push(info);
  }
  const generated = r => Date.parse(r.createdAt) || Date.parse(r.date);
  return reports.sort((a,b) => generated(b)-generated(a) || a.filename.localeCompare(b.filename));
}

async function jsonBody(req,send,limit=2048) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
    return send(415, { error: '需要 application/json 请求' });
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) return send(413, { error: '请求过大' });
  }
  try { return JSON.parse(body) ?? {}; } catch { return send(400, { error: '需要 JSON 参数' }); }
}

async function newAnalysis(req, send, tasks, visitor, guests, savedKey) {
  const job = await jsonBody(req,send);
  if (job===undefined) return;
  if (!ticker(job?.symbol) ||
      !validDate(job?.date))
    return send(400, { error: '请填写有效的标的代码和分析日期' });
  if (guests && !guests.allow(visitor))
    return send(429,{error:'当前分析较多，请稍后再试。'});
  tasks.start(ticker(job.symbol), job.date, send, job.apiKey || savedKey);
}

export function dashboard(reportDir = join(dataDir, 'reports'), options = undefined) {
  const data = reportDir === join(dataDir,'reports') ? join(dataDir,'data') : undefined;
  const newsRoot = data ?? reportDir;
  const system = systemUpdates(options);
  const guests = options?.guests;
  const localWatch = guests ? null : watchlist(reportDir,listReports,data);
  const market = stockMarket(options?.macroFetch);
  const macro = guests ? null : macroService(reportDir, options, localWatch.update);
  const news = guests ? null : newsService(newsRoot, options, localWatch.update, validDate);
  const localTasks = guests ? null : analysisTasks(reportDir, options);
  return createServer(async (req, res) => {
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    function send(status, body, type = 'application/json') {
      if (type==='application/pdf') {
        res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
        res.setHeader('Content-Disposition','inline; filename="Gemini-report.pdf"');
        res.setHeader('Cross-Origin-Resource-Policy','same-origin');
      }
      res.writeHead(status, { 'Content-Type': type==='application/pdf' ? type : type + '; charset=utf-8' });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    }
    const missing = () => send(404, { error: '文件不存在或不可访问' });
    try {
      const path = req.url.split('?')[0];
      const host = req.headers.host;
      if (path.startsWith('/api/news/')) {
        if (!news || !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host))
          return send(403,{error:'研报同步仅限本机使用'});
        const origin = req.headers.origin;
        if (origin) {
          if (!/^(?:chrome-extension:\/\/[a-p]{32}|https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?)$/i.test(origin))
            return send(403,{error:'不支持此来源'});
          res.setHeader('Vary','Origin');
          res.setHeader('Access-Control-Allow-Origin',origin);
          res.setHeader('Access-Control-Allow-Methods','GET, POST, DELETE, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers','Content-Type');
        }
        if (req.method==='OPTIONS') return send(204,null);
        if (options?.desktopToken && req.headers['x-desktop-token']!==options.desktopToken &&
            !['/api/news/import','/api/news/health','/api/news/status'].includes(path))
          return send(403,{error:'请从桌面打开 TradingAgent。'});
        return await news(req,send,()=>jsonBody(req,send,path==='/api/news/import'?45*1024*1024:512*1024));
      }
      if (options?.desktopToken && req.headers['x-desktop-token'] !== options.desktopToken)
        return send(403, {error:'请从桌面打开 TradingAgent。'});
      let dir = reportDir, tasks = localTasks, visitor;
      if (guests) {
        if (!guests.accept(req)) return send(403,{error:'仅允许分享链接的 HTTPS 同源请求'});
        if (path.startsWith('/api/')) {
          if (path === '/api/enter' && req.method === 'POST') return guests.enter(req,res,send);
          visitor = guests.session(req);
          if (!visitor) return send(401,{error:'请重新打开朋友发来的完整分享链接。'});
          dir = visitor.dir;
          tasks = visitor.tasks;
        }
      } else if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host) ||
          (req.headers.origin && req.headers.origin !== 'http://' + host))
        return send(403, {error:'仅支持本机同源请求'});
      if (path.startsWith('/api/system/')) {
        if (guests) return send(403,{error:'仅限本机使用'});
        if (path==='/api/system/apply-update' && localTasks?.get()?.status==='running')
          return send(409,{error:'请等待当前研报完成后再更新。'});
        return await system(path,req.method,send,()=>jsonBody(req,send,4096));
      }
      if (options?.desktopToken && options.cloud && path==='/api/public-brief' && req.method==='GET') {
        const cloud = options.cloud;
        return send(200,cloud.publisher ? {publisher:true,state:cloud.status()} : await cloud.read());
      }
      if (visitor && path==='/api/shared-brief' && options.sharedNewsDir) {
        if (req.method!=='GET' || req.url!==path) return missing();
        try { return send(200,await sharedBrief(options.sharedNewsDir)); }
        catch { return send(503,{error:'晨报暂时无法读取，请稍后刷新。'}); }
      }
      const watch = visitor ? (visitor.watch ??= watchlist(dir,listReports)) : localWatch;
      const invalid = () => send(400,{error:'请输入有效的股票代码'});
      if (path==='/api/watchlist') {
        if (req.method==='GET') return send(200,await watch.entries());
        if (req.method==='POST') {
          const body=await jsonBody(req,send);
          if (body===undefined) return;
          const symbol=ticker(body.symbol);
          if (!symbol) return invalid();
          await watch.update(symbol);
          return send(200,{symbol});
        }
        return send(405,{error:'不支持该请求方法'});
      }
      if (req.method==='DELETE' && path.startsWith('/api/watchlist/')) {
        const symbol=ticker(decodeURIComponent(path.slice('/api/watchlist/'.length)));
        if (!symbol) return invalid();
        await watch.update('',symbol);
        return send(200,{removed:symbol});
      }
      const savedKey = options?.desktopToken ? req.headers['x-desktop-key'] : undefined;
      if (path==='/api/macro' || path.startsWith('/api/macro/')) {
        if (!macro) return send(403,{error:'宏观看板仅限本地使用。'});
        if (req.method!=='POST') return send(405,{error:'需要 POST 请求'});
        const body=await jsonBody(req,send);
        if (body===undefined) return;
        try { return send(200,await macro(path,body,savedKey)); }
        catch (error) {
          return send(503,{error:error instanceof AnalysisError ? error.message : '宏观服务暂不可用，请检查本地缓存权限或网络。'});
        }
      }
      if (req.method === 'POST' && path === '/api/tasks')
        return await newAnalysis(req, send, tasks, visitor, guests, savedKey);
      if (req.method === 'DELETE' && path.startsWith('/api/reports/')) {
        const filename = decodeURIComponent(path.slice('/api/reports/'.length));
        if (!validName(filename) || !(await lstat(dir)).isDirectory()) return missing();
        // Require an exact, regular entry so Windows path aliases cannot select another report.
        const files = await readdir(dir, {withFileTypes:true});
        if (!files.some(entry => entry.name === filename && entry.isFile())) return missing();
        await unlink(join(dir, filename));
        return send(200, {deleted:filename});
      }
      if (req.method !== 'GET') return send(405, { error: '不支持该请求方法' });
      if (path === '/api/tasks/current') return send(200, tasks.get());
      const params = new URL(req.url,'http://localhost').searchParams;
      if (path==='/api/quotes/batch') {
        const symbols=[...new Set((params.get('symbols') || '').split(',').map(ticker))];
        if (symbols.some(s=>!s) || symbols.length>100) return invalid();
        return send(200,await market.batch(symbols,params.has('force')));
      }
      const live=path.match(/^\/api\/stocks\/([^/]+)\/live$/);
      if (live) {
        const symbol=ticker(decodeURIComponent(live[1]));
        if (!symbol) return invalid();
        const [data,news]=await Promise.all([market.live(symbol,params.has('force')),
          guests ? [] : recentNews(newsRoot,symbol).catch(()=>[])]);
        return send(200,{...data,news});
      }
      if (path.startsWith('/api/reports/by-symbol/')) {
        const symbol=ticker(decodeURIComponent(path.slice('/api/reports/by-symbol/'.length)));
        if (!symbol) return invalid();
        return send(200,(await listReports(dir)).filter(r=>ticker(r.symbol)===symbol));
      }
      if (path === '/api/reports') {
        return send(200, await listReports(dir));
      }
      if (path.startsWith('/api/reports/')) {
        const report = await readReport(dir, decodeURIComponent(path.slice('/api/reports/'.length)), true);
        return report ? send(200, report) : missing();
      }
      const charts = guests && path === '/charts.js';
      const asset = charts ? 'app.js' : path === '/' ? 'index.html' : path.slice(1);
      if (!assets.has(asset)) return missing();
      let file = await readFile(join(root, 'public', asset));
      if (guests) {
        if (asset === 'index.html')
          file = Buffer.from(file.toString().replace('<html lang="zh-CN">','<html lang="zh-CN" data-guest>'));
        if (asset === 'app.js') {
          const split = file.indexOf('/* Bundled dependency: lightweight-charts@');
          if (split > 0) file = charts ? file.subarray(split) : file.subarray(0,split);
        }
        res.setHeader('Vary','Accept-Encoding');
        if (file.length>1024 && /\bgzip\b/.test(req.headers['accept-encoding'])) {
          file = gzipSync(file);
          res.setHeader('Content-Encoding','gzip');
        }
        if (asset !== 'index.html') res.setHeader('Cache-Control','private, max-age=3600');
      }
      send(200, file, mime[extname(asset)]);
    } catch (e) {
      if (e.code === 'ENOENT' || e instanceof URIError) return missing();
      send(500, { error: req.method === 'DELETE' ? '删除失败，请检查文件权限或占用情况' : '读取失败，请检查 reports 目录和文件权限' });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8767);
  await initializeData();
  dashboard().listen(port, '127.0.0.1', () => console.log('TradingAgents  http://127.0.0.1:' + port));
}
