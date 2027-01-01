import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, readFileSync } from 'node:fs';
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import semver from 'semver';
import { appDir, dataDir, isDesktop } from './paths.mjs';

const pkg = JSON.parse(readFileSync(join(appDir,'package.json'),'utf8'));
const config = JSON.parse(readFileSync(join(appDir,'update-config.json'),'utf8'));
const shellVersion = isDesktop ? process.env.TRADINGAGENTS_SHELL_VERSION : pkg.shellVersion;
const override = join(dataDir,'update-source.local');
const logFile = join(dataDir,'logs','updater.log');
const staging = join(dataDir,'updates','staging');
const shellPid = Number(process.env.TRADINGAGENTS_SHELL_PID);

class UpdateError extends Error {}
function requireValue(condition,message) {
  if (!condition) throw new UpdateError(message);
}
function address(value, allowLocal=false) {
  let url;
  try { url = new URL(value); } catch {}
  requireValue(typeof value==='string' && value.length<2048 && url && !url.username && !url.password &&
    !url.hash && !url.search && (url.protocol==='https:' ||
    (allowLocal && url.protocol==='http:' && url.hostname==='127.0.0.1')),
    '请使用不含凭据和查询参数的公开 HTTPS 地址。');
  return url.href;
}

async function feed() {
  try { return (await readFile(override,'utf8')).trim(); }
  catch (e) { if (e.code!=='ENOENT') throw e; }
  return config.updateFeedUrl;
}

export function validateManifest(m, local=false) {
  const valid = value=>typeof value==='string' && !!semver.valid(value) && !value.startsWith('v') && value.trim()===value;
  requireValue(m && valid(m.version) && valid(m.minShellVersion) && valid(shellVersion) &&
    typeof m.sha256==='string' && /^[a-f0-9]{64}$/i.test(m.sha256) &&
    Array.isArray(m.notes) && m.notes.every(n=>typeof n==='string') &&
    typeof m.publishedAt==='string' && Number.isFinite(Date.parse(m.publishedAt)) &&
    Array.isArray(m.downloadUrls) && m.downloadUrls.length>0 && m.downloadUrls.length<=8,
    '更新清单格式无效。');
  const requiresFullInstaller = semver.gt(m.minShellVersion,shellVersion);
  const installerUrl = m.installerUrl ? address(m.installerUrl,local) : undefined;
  requireValue(!requiresFullInstaller || installerUrl,'更新清单缺少完整安装包地址。');
  return {hasUpdate:semver.gt(m.version,pkg.version), currentVersion:pkg.version, latestVersion:m.version,
    publishedAt:m.publishedAt, notes:m.notes, requiresFullInstaller, installerUrl,
    downloadUrls:m.downloadUrls.map(url=>address(url,local)), sha256:m.sha256.toLowerCase()};
}

// GitHub redirects release assets to signed HTTPS URLs. Never forward local headers.
async function request(url, timeout) {
  const signal = AbortSignal.timeout(timeout);
  for (let i=0;i<6;i++) {
    const response = await fetch(url,{signal,redirect:'manual',cache:'no-store'});
    if (response.status===200 && response.body) return response.body;
    await response.body?.cancel();
    const next = response.headers.get('location');
    if (!next || response.status<300 || response.status>=400) break;
    const target = new URL(next,url);
    if (target.protocol!=='https:' || target.username || target.password) break;
    url = target.href;
  }
  throw new UpdateError('更新源请求失败。');
}

export async function checkUpdate(primary, fallbackUrls=config.fallbackUrls) {
  let error;
  for (const raw of new Set([primary,...(fallbackUrls || [])])) {
    if (typeof raw!=='string' || raw.includes('/OWNER/RELEASES_REPO/')) continue;
    try {
      const url = address(raw,true);
      const chunks = [];
      let size=0;
      for await (const chunk of await request(url,10000)) {
        requireValue((size+=chunk.length)<=128*1024,'更新清单过大。');
        chunks.push(chunk);
      }
      return validateManifest(JSON.parse(Buffer.concat(chunks).toString().replace(/^\uFEFF/,'')),url.startsWith('http:'));
    } catch (e) { error = e; }
  }
  if (!error) throw new UpdateError('请先在高级设置中填写更新源，或配置发布仓库。');
  throw error instanceof UpdateError ? error : new UpdateError('无法获取更新清单，请检查网络或更新源。');
}

async function download(urls,file) {
  for (const url of urls) {
    try {
      const body = await request(url,120000);
      const hash = createHash('sha256');
      let size=0;
      await pipeline(body,async function* (stream) {
        for await (const chunk of stream) {
          requireValue((size+=chunk.length)<=256*1024*1024,'更新包过大。');
          hash.update(chunk);
          yield chunk;
        }
      },createWriteStream(file,{flags:'wx'}));
      return hash.digest('hex');
    } catch { await rm(file,{force:true}); }
  }
  throw new UpdateError('更新包下载失败，请重试。');
}

async function stage(update, progress) {
  await mkdir(staging,{recursive:true});
  const dir = await mkdtemp(join(staging,'app-'));
  const script = join(dir,'apply-update.ps1');
  try {
    const digest = await download(update.downloadUrls,join(dir,'app.zip'));
    progress('verifying');
    requireValue(digest===update.sha256,'SHA-256 校验失败，已拒绝更新。');
    await copyFile(join(appDir,'apply-update.ps1'),script);
    // The native shell owns the worker. Windows tears down Node's child job on exit.
    process.stdout.write(['stage',basename(dir),update.latestVersion,digest].join(' ')+'\n');
    for (let i=0;i<600;i++) {
      if (await readFile(join(dir,'failed'),'utf8').catch(()=>null)) break;
      if (await readFile(join(dir,'ready'),'utf8').catch(()=>null)) {
        await writeFile(join(dir,'commit'),'1',{flag:'wx'});
        return;
      }
      await sleep(100);
    }
    throw new UpdateError('更新包解压或入口验证失败，请查看 logs/updater.log。');
  } catch (e) {
    await rm(dir,{recursive:true,force:true,maxRetries:5});
    throw e;
  }
}

export function systemUpdates(options) {
  const desktop = !!(isDesktop && options?.desktopToken && options.restart);
  let phase='idle';
  return async (path,method,send,body)=>{
    try {
      const updateFeedUrl = await feed();
      if (method==='GET' && path==='/api/system/version')
        return send(200,{version:pkg.version,shellVersion,isDesktop:desktop,dataDir,updateFeedUrl});
      if (method==='GET' && path==='/api/system/check-update')
        return send(200,await checkUpdate(updateFeedUrl));
      if (!desktop) return send(403,{error:'仅支持桌面版更新。'});
      if (method==='GET' && path==='/api/system/update-status') return send(200,{phase});
      if (method!=='POST') return send(405,{error:'需要 POST 请求。'});
      if (path==='/api/system/update-ready') {
        const job = process.env.TRADINGAGENTS_UPDATED;
        if (job && /^app-[a-z0-9]{6}$/i.test(job))
          await writeFile(join(staging,job,'started'),pkg.version);
        delete process.env.TRADINGAGENTS_UPDATED;
        return send(200,{updated:!!job && job!=='rollback',rollback:job==='rollback'});
      }
      if (phase!=='idle') return send(409,{error:'更新正在进行中。'});
      if (path==='/api/system/update-source') {
        const input = await body();
        if (input===undefined) return;
        requireValue(typeof input.url==='string','无效的更新源。');
        const value = input.url.trim();
        if (value) {
          const tmp=override+'.'+randomUUID();
          await writeFile(tmp,address(value,true),{flag:'wx',mode:0o600});
          await rename(tmp,override);
        } else await rm(override,{force:true});
        return send(200,{updateFeedUrl:await feed()});
      }
      if (path!=='/api/system/apply-update') return send(404,{error:'未知操作。'});
      requireValue(process.platform==='win32' && resolve(process.env.TRADINGAGENTS_APP_DIR||'.')===appDir &&
        shellPid===process.ppid,'请从 Windows 桌面启动器更新。');
      phase='downloading';
      try {
        const expected=await body();
        if (expected===undefined) { phase='idle'; return; }
        const next=await checkUpdate(updateFeedUrl);
        requireValue(next.hasUpdate && !next.requiresFullInstaller,'当前版本无需更新或需要下载完整安装包。');
        requireValue(expected.version===next.latestVersion && expected.sha256===next.sha256,'清单已更改，请重新检查更新。');
        await stage(next,value=>{phase=value;});
        phase='restarting';
        setTimeout(options.restart,800);
        return send(200,{status:phase});
      } catch(e) {
        phase='idle';
        await appendFile(logFile,new Date().toISOString()+' '+(e instanceof UpdateError ? e.message : '更新准备失败')+'\n').catch(()=>{});
        throw e;
      }
    } catch (e) {
      return send(400,{error:e instanceof UpdateError ? e.message : '更新操作失败，请检查网络、磁盘和目录权限。'});
    }
  };
}
