import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {dataDir} from './paths.mjs';
import {sharedBrief,publicBrief} from './news.mjs';

const repo = 'yehuiwang89-bit/TradingAgents-Releases';
const api = 'https://api.github.com/repos/'+repo+'/releases';
const tag = 'daily-brief';
const assetPattern = /^brief-\d{4}-\d{2}-\d{2}-\d{13}\.json$/;

async function github(url, options={}) {
  const response = await fetch(url,{signal:AbortSignal.timeout(18000),...options});
  if (!response.ok) throw new Error('GitHub '+response.status);
  return response.status===204 ? null : response.json();
}

async function latest() {
  const release = await github(api+'/tags/'+tag);
  const assets = release.assets.filter(a=>a.state==='uploaded' && assetPattern.test(a.name)).sort((a,b)=>b.name.localeCompare(a.name));
  if (!assets.length) throw new Error('Empty release');
  return assets[0];
}

export async function upload(brief) {
  const stdout = await new Promise((resolve,reject)=>{
    const git = execFile('git',['credential','fill'],{
      windowsHide:true,timeout:10000,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}
    },(error,output)=>error ? reject(new Error('Publisher login unavailable')) : resolve(output));
    git.stdin.end('protocol=https\nhost=github.com\n\n');
  });
  const password = stdout.match(/^password=(.+)$/m)?.[1];
  if (!password) throw new Error('Missing publisher login');
  const headers = {Authorization:'Bearer '+password};
  const release = await github(api+'/tags/'+tag,{headers});
  const name = 'brief-'+brief.reportDate+'-'+Date.parse(brief.importedAt)+'.json';
  const assets = release.assets.filter(a=>assetPattern.test(a.name));
  if (assets.some(a=>a.name>name)) throw new Error('Newer brief exists');
  if (!assets.some(a=>a.name===name && a.state==='uploaded')) {
    const target = 'https://uploads.github.com/repos/'+repo+'/releases/'+release.id+'/assets?name='+name;
    await github(target,{method:'POST',headers:{...headers,'Content-Type':'application/json'},
      body:JSON.stringify(brief),redirect:'error'});
  }
  for (const old of assets.filter(a=>a.name<name))
    await github(api+'/assets/'+old.id,{method:'DELETE',headers});
}

export function cloudNews(root=dataDir, publish=upload) {
  const publisher = existsSync(join(root,'publish-brief.enabled'));
  const cache = join(root,'public-brief.json');
  const pending = join(root,'pending-brief.json');
  let state = publisher ? '已开启自动发布' : '';
  let until = 0, loading, running, cached;
  async function refresh() {
    const asset = await latest();
    if (asset.size>1024*1024) throw new Error('Invalid size');
    const data = await github(api+'/assets/'+asset.id,{headers:{Accept:'application/octet-stream'}});
    if (data.status!=='ready' || !Array.isArray(data.feedItems) || !data.morningBrief?.summaryBullets ||
        asset.name!=='brief-'+data.reportDate+'-'+Date.parse(data.importedAt)+'.json') throw new Error('Invalid brief');
    const brief = publicBrief(data);
    await writeFile(cache+'.tmp',JSON.stringify(brief));
    await rename(cache+'.tmp',cache);
    until = Date.now()+300000;
    return {brief};
  }
  async function read() {
    if (until>Date.now()) return cached;
    if (!loading) loading = refresh().catch(async ()=>{
      until = Date.now()+60000;
      const brief = await readFile(cache,'utf8').then(JSON.parse).then(publicBrief).catch(()=>null);
      return {brief,offline:true};
    }).then(result=>cached=result).finally(()=>{loading=undefined;});
    return loading;
  }
  async function retry() {
    if (running) return running;
    running = (async ()=>{
      if (!existsSync(pending)) return;
      state = '正在发布';
      const brief = await sharedBrief(join(root,'data','news_briefs'));
      if (!brief || brief.importedAt!==await readFile(pending,'utf8')) {
        state='等待最新晨报处理完成';
        return;
      }
      await publish(publicBrief(brief));
      if (brief.importedAt!==await readFile(pending,'utf8')) return;
      await unlink(pending);
      state = brief.reportDate+' · 已发布';
      until = 0;
    })().catch(()=>{state='发布失败，稍后自动重试';}).finally(()=>{running=undefined;});
    return running;
  }
  if (publisher) {
    retry();
    setInterval(retry,60000).unref();
  }
  return {publisher,read,retry,status:()=>state,async imported(data) {
    if (!publisher || data.status!=='ready') return;
    try {
      const brief = await sharedBrief(join(root,'data','news_briefs'));
      if (brief?.importedAt!==data.importedAt) return;
      await writeFile(pending,data.importedAt);
      await retry();
    } catch { state='本机已保存，发布排队失败，请重新导入'; }
  }};
}
