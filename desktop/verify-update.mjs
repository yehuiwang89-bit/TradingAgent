import {createServer} from 'node:http';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {readFile,writeFile,mkdir,readdir,cp,mkdtemp,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import semver from 'semver';
import {chromium} from 'playwright-core';
// Run after npm run desktop. Never start the installed copy or use its profile.
const project=resolve(import.meta.dirname,'..');
const ps=(command,extra={})=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
  {windowsHide:true,env:{...process.env,...extra}});
if (ps('if (Get-Process TradingAgent -ErrorAction SilentlyContinue) { "running" }').length)
  throw new Error('请先关闭正在使用的 TradingAgent，避免单实例冲突。');
const base=await mkdtemp(join(project,'dist','update-check-'));
const install=join(base,'install'), app=join(install,'app'), data=join(base,'用户 数据');
const source=join(base,'source');
await cp(join(project,'dist','win-x64'),install,{recursive:true,filter:path=>!/[\\/](?:\.env.*|data|logs|reports|sources|deepseek\.bin)$/.test(path)});
await mkdir(source);
for (const file of await readdir(project)) {
  if (file.endsWith('.mjs') && !file.endsWith('.test.mjs') ||
    ['package.json','package-lock.json','update-config.json','desktop','public','node_modules'].includes(file))
    await cp(join(project,file),join(source,file),{recursive:true});
}
const pkg=JSON.parse(await readFile(join(app,'package.json'),'utf8'));
const version=semver.inc(pkg.version,'patch');
execFileSync('pwsh',['-NoProfile','-File',join(source,'desktop','release.ps1'),'-Version',version,
  '-Repo','Example/TradingAgents-Releases','-Notes','本地更新验证'],{windowsHide:true});

const logs=join(data,'logs/updater.log');
const read=path=>readFile(path,'utf8');
const root=join(base,'source/dist/releases');
const zip=await readFile(join(root,'tradingagents-app-v'+version+'.zip'));
const latest=JSON.parse(await read(join(root,'latest.json')));
const server=createServer((req,res)=>{
  if(req.url==='/latest.json') res.end(JSON.stringify(latest));
  else if(req.url==='/app.zip') res.end(zip);
  else res.writeHead(404).end();
}).listen(0,'127.0.0.1');
await once(server,'listening');
const url='http://127.0.0.1:'+server.address().port;
latest.downloadUrls=[url+'/failed',url+'/app.zip'];
const digest=latest.sha256;
latest.sha256='f'.repeat(64);
const fixture={'.env':'# test only','reports/TSLA_2027-01-01.md':'# historical','reports/data/watchlist.json':'["TSLA"]','reports/news_briefs/news.pdf':'test file','logs/previous.log':'old'};
for(const [name,v] of Object.entries(fixture)){
  await mkdir(join(app,name,'..'),{recursive:true});
  await writeFile(join(app,name),v);
}
await mkdir(data,{recursive:true});
console.log(data);
await writeFile(join(data,'update-source.local'),url+'/latest.json');
const port=23000+Math.floor(Math.random()*15000);
const exe=join(install,'TradingAgent.exe');
const env={...process.env,TRADINGAGENT_PORT:'0',DATA_DIR:data,LOCALAPPDATA:join(data,'MockProfile'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port};
const start=spawn(exe,[],{cwd:install,env,stdio:'ignore'});
start.unref();
let lock, browser, passed=false;
async function until(fn,n=200) {
  for(let i=0;i<n;i++){const val=await fn().catch(()=>null); if(val)return val;await sleep(200)}
  throw Error('Timed out '+String(fn).slice(0,140));
}
async function attach(){
  const remote='http://127.0.0.1:'+port;
  await until(async()=> (await fetch(remote+'/json/list')).ok);
  browser=await chromium.connectOverCDP(remote);
  const page=await until(async()=> browser.contexts()[0].pages().find(p=>p.url().startsWith('http://127.0.0.1:')));
  page.on('pageerror',e=>console.error('page',e.message));
  await page.waitForSelector('#updates:not([hidden])',{state:'attached',timeout:12000});
  return page;
}
async function verify(){
  for(const [name,v] of Object.entries(fixture)){
    assert.equal(await read(join(app,name)),v);
    assert.equal(await read(join(data,name.replace('reports/data/','data/').replace('reports/news_briefs/','data/news_briefs/'))),v);
  }
  assert.ok(await read(join(data,'.migrated')));
}
try{
  let page=await attach();
  await verify();
  console.log('migrated, desktop',await page.textContent('#versionInfo'));
  await page.waitForSelector('#updateBadge',{timeout:10000});
  assert.ok(await page.locator('#rail button.has-update').count());
  await page.click('#updateBadge');
  await page.screenshot({path:join(base,'settings.png')});
  await page.click('#applyUpdate');
  await page.waitForFunction(()=>document.querySelector('#updateStatus').textContent.includes('SHA-256'),null,{timeout:12000});
  console.log('checksum refused',await page.textContent('#updateStatus'));
  assert.deepEqual(await readdir(join(data,'updates/staging')),[]);
  assert.equal(JSON.parse(await read(join(app,'package.json'))).version,pkg.version);
  latest.sha256=digest;
  latest.minShellVersion=semver.inc(pkg.shellVersion,'major');
  await page.click('#checkUpdate');
  await page.waitForSelector('#installer',{timeout:3000});
  assert.ok(await page.isHidden('#applyUpdate'));
  console.log('installer OK');
  latest.minShellVersion=pkg.shellVersion;
  await page.click('#updates summary');
  await page.fill('#feed',url+'/latest.json');
  await page.click('#feedForm button');
  await page.waitForFunction(()=>document.querySelector('#updateStatus').textContent.includes('已保存'));
  assert.equal(await read(join(data,'update-source.local')),url+'/latest.json');
  await page.fill('#modelKey','sk-'+crypto.randomUUID());
  await page.click('#modelKeyForm button');
  await until(async()=> (await readFile(join(data,'deepseek.bin'))).length>0);
  const encrypted=await readFile(join(data,'deepseek.bin'));
  lock=spawn('powershell.exe',['-NoProfile','-Command',"$f=[IO.File]::Open('server.mjs','Open','Read','Read'); Write-Output 'locked'; [Console]::ReadLine(); $f.Dispose()"],{cwd:app,windowsHide:true});
  await once(lock.stdout,'data');
  await page.click('#checkUpdate');
  await page.click('#applyUpdate');
  await until(async()=> {
    const log=await read(logs);
    return log.includes('Rollback complete') || log.includes('入口验证失败');
  });
  assert.ok((await read(logs)).includes('Rollback complete'));
  lock.stdin.end('\n');
  await sleep(450);
  page=await attach();
  console.log('rollback UI',await page.textContent('#versionInfo'),await page.textContent('#updateToast'));
  await verify();
  await page.click('#updateBadge');
  await page.click('#applyUpdate');
  await until(async()=> (await read(logs)).includes('Application replaced'));
  await sleep(400);
  page=await attach();
  await page.waitForSelector('#updateToast',{timeout:7000});
  console.log('new UI',await page.textContent('#versionInfo'),await page.textContent('#updateToast'));
  assert.equal(await page.textContent('#updateToast'),'已成功更新至 v'+version);
  await page.screenshot({path:join(base,'success.png')});
  await until(async()=> (await read(logs)).split('Cleanup finished').length>=3);
  await verify();
  assert.equal(JSON.parse(await read(join(app,'package.json'))).version,version);
  assert.deepEqual(await readFile(join(data,'deepseek.bin')),encrypted);
  assert.ok(!(await readdir(app)).includes('deepseek.bin'));
  assert.deepEqual(await readdir(join(data,'updates/staging')),[]);
  assert.ok(!(await readdir(app)).includes('.backup'));
  passed=true;
  console.log('ALL OK');
}finally{
  console.log(await read(logs).catch(()=>'-'));
  lock?.stdin.end('\n');
  await browser?.close().catch(()=>{});
  ps("Get-Process TradingAgent -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:TEST_EXE } | ForEach-Object { $null=$_.CloseMainWindow(); $null=$_.WaitForExit(5000) }; exit 0",{TEST_EXE:exe});
  server.close();
  if (passed && resolve(base,'..')===join(project,'dist')) {
    for (const path of [install,source]) await rm(path,{recursive:true,force:true,maxRetries:6});
  }
}
