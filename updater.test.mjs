import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeData } from './paths.mjs';
import { checkUpdate, systemUpdates, validateManifest } from './updater.mjs';

test('旧版嵌套自选和新闻只复制一次，保留已有配置和历史原件',async t=>{
  const base=await mkdtemp(join(tmpdir(),'ta-migration-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const old=join(base,'old'), root=join(base,'new');
  const files = {'.env':'fixture','reports/old.md':'report','reports/data/watchlist.json':'["AAPL"]',
    'reports/news_briefs/news.pdf':'pdf','logs/app.log':'log','sources/fred.local':'existing','deepseek.bin':'encrypted'};
  for (const [name,text] of Object.entries(files)) {
    await mkdir(join(old,name,'..'),{recursive:true});
    await writeFile(join(old,name),text);
  }
  await mkdir(join(root,'sources'),{recursive:true});
  await writeFile(join(root,'sources/fred.local'),'keep');
  await initializeData(root,[old]);
  for (const [name,text] of Object.entries(files)) {
    const dest=name.replace('reports/data/','data/').replace('reports/news_briefs/','data/news_briefs/');
    assert.equal(await readFile(join(root,dest),'utf8'),name==='sources/fred.local'?'keep':text);
    assert.equal(await readFile(join(old,name),'utf8'),text);
  }
  await rm(join(root,'.env'));
  await initializeData(root,[old]);
  await assert.rejects(readFile(join(root,'.env')),{code:'ENOENT'});
});

const manifest={version:'2.10.0',minShellVersion:'2.1.0',notes:['更新'],publishedAt:new Date().toISOString(),
  downloadUrls:['https://example.org/update.zip'],sha256:'0'.repeat(64),installerUrl:'https://example.org/setup'};

test('SemVer 排序、外壳门槛、畸形清单与非 HTTPS 下载地址',()=>{
  const {currentVersion}=validateManifest(manifest);
  assert.equal(validateManifest({...manifest,version:currentVersion+'-rc.1'}).hasUpdate,false);
  assert.equal(validateManifest({...manifest,version:currentVersion+'+build'}).hasUpdate,false);
  assert.equal(validateManifest({...manifest,minShellVersion:'999.0.0'}).requiresFullInstaller,true);
  for (const change of [{sha256:'bad'},{notes:[{}]},{version:'broken'},{downloadUrls:['http://example.org/u']},
    {installerUrl:'javascript:void(0)'},{downloadUrls:['https://user:pass@example.org/']}])
    assert.throws(()=>validateManifest({...manifest,...change}));
});

test('本机 HTTP 清单与非桌面写入限制',async t=>{
  const server=createServer((req,res)=>res.end(JSON.stringify(manifest))).listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const result=await checkUpdate('http://127.0.0.1:1/missing',['http://127.0.0.1:'+server.address().port+'/latest.json']);
  assert.equal(result.latestVersion,manifest.version);
  const handler=systemUpdates({});
  for (const action of ['update-source','apply-update']) {
    assert.equal(await handler('/api/system/'+action,'POST',code=>code,()=>({})),403);
  }
});
