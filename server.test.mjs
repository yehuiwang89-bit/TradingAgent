import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { dashboard } from './server.mjs';
import { publicData } from './public-data.mjs';

test('公开数据只保留截至当日的有效日线、已更新的美元季报和相关 HTTPS 新闻', async () => {
  const data = {symbol:'TEST',date:'2025-05-02'};
  const request = async url => {
    if (url.includes('/api/symbol/')) return Response.json({data:[
      {t:'2025-05-05',o:40,h:45,l:39,c:41,v:42},
      {t:'2025-05-02',o:10,h:12,l:9,c:11,v:55},
      {t:'2025-05-01',o:10,h:12,l:9,c:10,v:42},
      {t:'2025-04-30',o:10,h:12,l:9,c:20,v:42}
    ]});
    if (url.includes('financials')) return new Response(
      '{ticker:"TEST",titleName:"Acme",statement:"overview",period:"quarterly",data:{revenue:[2300000],netinccmn:[-4000]},overviewPeriods:{datekey:["2025-03-31"]},details:{currency:"USD"},lastUpdated:"2025-05-02"}');
    if (url.includes('feeds.')) return new Response(
      '<item><title>Acme R&amp;D</title><link>https://example.org/a</link><pubDate>Fri, 02 May 2025 17:30:00 GMT</pubDate></item>');
    return new Response('news:{data:[{url:"https://example.com/a",title:"TEST results",time:"May 2, 2025, 11:00 AM EDT"},{url:"javascript:alert(1)",title:"TEST bad",time:"May 2, 2025, 11:00 AM EDT"},{url:"https://other.example/",title:"Unrelated",time:"May 2, 2025, 10:00 AM EDT"}]}');
  };
  const d = await publicData(data,request);
  assert.equal(d.daily.length,2);
  assert.equal(d.quote.changePercent,10);
  assert.equal(d.quarter.netIncomeCommon,-4000);
  assert.deepEqual(d.sources.map(s=>s.id),['M1','F1','N1','N2']);
  assert.equal(d.sources.at(-1).label,'Acme R&D');
  const previous = await publicData({...data,date:'2025-05-01'},request);
  assert.equal(previous.quarter,undefined);
  assert.deepEqual(previous.sources.map(s=>s.id),['M1']);
});

test('历史、详情、文件边界和异步分析', async t => {
  const dir = await mkdtemp(join(tmpdir(),'tradingagents-test-'));
  const envFile = join(dir,'.env');
  const script = join(dir,'offline.mjs');
  const collect = async () => ({quote:{close:123.45},sources:[{id:'M1',source:'offline'}]});
  const server = dashboard(dir,{envFile,command:[process.execPath,script],collect}).listen(0,'127.0.0.1');
  t.after(async () => {
    server.close();
    await rm(dir, {recursive:true,force:true});
  });
  await once(server,'listening');
  const get = (path, options) => fetch('http://127.0.0.1:' + server.address().port + '/api/' + path,options);
  const list = async () => (await get('reports')).json();
  assert.deepEqual(await list(), []);
  const markdown = '# 研究\n\n**测试**\n\n<script>alert(1)</script>\n\n![图](https://example.com/x)';
  const name = '研报_2025-01-01.md';
  const state = {'2025-01-02': {company_of_interest:'TSLA', final_trade_decision:'观察'}};
  await writeFile(join(dir,name), markdown);
  await writeFile(join(dir,'state.json'), JSON.stringify(state));
  await writeFile(join(dir,'bad_2024-01-01.json'),'{');
  await writeFile(join(dir,'private.txt'),'hidden');
  const all = await list();
  assert.deepEqual(all.map(r => r.symbol), ['TSLA','研报','bad']);
  assert.equal(all[2].invalid,true);
  assert.equal(all[0].content,undefined);
  assert.deepEqual((await (await get('reports/state.json')).json()).content, state);
  const report = await (await get('reports/'+encodeURIComponent(name))).json();
  assert.equal(report.content,markdown);
  assert.match(report.html,/<strong>测试<\/strong>/);
  assert.doesNotMatch(report.html,/<script|<img/);
  for (const path of ['missing.md','private.txt','..%2Fpackage.json','..%5Cpackage.json','.env','%ZZ.md']) {
    assert.equal((await get('reports/'+path)).status,404);
  }
  const submit = (symbol,date) => get('tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol,date})});
  await writeFile(envFile,'DEEPSEEK_API_KEY=\nTAURIC_API_KEY=');
  assert.equal((await get('tasks',{method:'POST',headers:{origin:'https://example.org'}})).status,403);
  assert.equal((await get('tasks',{method:'POST',body:'{}'})).status,415);
  assert.equal((await submit('TSLA','2025-02-30')).status,400);
  assert.equal((await submit('A/B','2025-01-01')).status,400);
  assert.equal((await submit('NVDA','2025-01-01')).status,400);
  assert.deepEqual(await list(), all);
  await writeFile(envFile,'DEEPSEEK_API_KEY=offline-private-value');
  await writeFile(script, String.raw`
    const emit = event => console.log(JSON.stringify({event}));
    const key = process.env.DEEPSEEK_API_KEY;
    if (!key || process.argv.join().includes(key) || !process.argv.join().includes('123.45') || !process.argv.includes('--json') ||
      !process.argv.includes('deepseek/deepseek-flash') || process.env.TRADINGAGENTS_SYNC !== 'off') process.exit(1);
    emit({type:'model.reasoning.delta',text:key});
    emit({type:'tool.completed'});
    await new Promise(r => setTimeout(r,150));
    if (process.argv.join().includes('FAIL')) {
      console.error('401 ' + key);
      process.exit(1);
    }
    emit({type:'turn.completed',answer:'## 核心结论\n观察 [e1]\n## 看多观点\n- 示例多\n## 看空观点\n- 示例空\n## 基本面\n暂无',
      sources:[{id:'e1',source:'test'}]});
  `);
  async function waitForTask() {
    for (let i = 0; i < 100; i++) {
      const current = await (await get('tasks/current')).json();
      assert.ok(!JSON.stringify(current).includes('offline-private-value'));
      if (current.status !== 'running') return current;
      await new Promise(r => setTimeout(r,50));
    }
    assert.fail('任务未结束');
  }
  assert.equal((await submit('tsla','2025-01-02')).status,202);
  assert.equal((await submit('TSLA','2025-01-02')).status,409);
  const done = await waitForTask();
  assert.equal(done.status,'completed');
  assert.equal(done.tools,1);
  const saved = await (await get('reports/'+done.filename)).json();
  assert.equal(saved.content.summary,'观察 [e1]');
  assert.deepEqual(saved.content.bull,['示例多']);
  assert.equal(saved.content.fundamentals,'暂无');
  assert.deepEqual(saved.content.sources.map(s=>s.id),['M1','e1']);
  assert.ok(!saved.raw.includes('offline-private-value'));
  assert.equal((await submit('FAIL','2025-01-02')).status,202);
  const failed = await waitForTask();
  assert.equal(failed.status,'failed');
  assert.match(failed.error,/认证失败/);
  assert.equal((await list()).length,4);
});

test('删除仅限报告目录内的普通文件，拒绝跨站、越界路径及目录', async t => {
  const root = await mkdtemp(join(tmpdir(),'dashboard-delete-'));
  const dir = join(root,'reports');
  await mkdir(dir);
  await mkdir(join(dir,'folder.md'));
  const filename = '临时测试 #1.json';
  await writeFile(join(dir,filename),'{}');
  await writeFile(join(dir,'keep.txt'),'keep');
  await writeFile(join(root,'outside.json'),'outside');
  const server = dashboard(dir).listen(0,'127.0.0.1');
  t.after(async () => {
    server.close();
    await rm(root,{recursive:true,force:true});
  });
  await once(server,'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/reports';
  const del = (name,headers) => fetch(base+'/'+name,{method:'DELETE',headers});
  const name = encodeURIComponent(filename);
  assert.equal((await del(name,{origin:'https://example.org'})).status,403);
  for (const path of ['..%2Foutside.json','..%5Coutside.json','%2Foutside.json','C%3Aoutside.json',
    'folder.md','keep.txt','.env','bad%00.json','%ZZ.md','..%252Foutside.json']) {
    assert.equal((await del(path)).status,404);
  }
  assert.equal(await readFile(join(root,'outside.json'),'utf8'),'outside');
  assert.equal(await readFile(join(dir,'keep.txt'),'utf8'),'keep');
  assert.deepEqual(await (await del(name)).json(),{deleted:filename});
  assert.equal((await del(name)).status,404);
  assert.deepEqual(await (await fetch(base)).json(),[]);
});

test('桌面服务只接受窗口凭据，隔离项目配置并支持本机密钥', async t => {
  const dir = await mkdtemp(join(tmpdir(),'desktop-test-'));
  const cli = join(dir,'stub.mjs');
  const key = 'sk-local-test-value';
  await writeFile(cli,`if(process.env.DEEPSEEK_API_KEY !== '${key}' || process.env.TAURIC_API_KEY) process.exit(1);
    console.log(JSON.stringify({event:{type:'turn.completed',answer:'## 核心结论\\n本机测试'}}));`);
  const server = dashboard(dir,{
    guest:true, desktopToken:'test-window', command:[process.execPath,cli],
    collect:async()=>({sources:[],issues:[]})
  }).listen(0,'127.0.0.1');
  t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true});});
  await once(server,'listening');
  const url = 'http://127.0.0.1:'+server.address().port+'/api/';
  const headers = {'X-Desktop-Token':'test-window','Content-Type':'application/json'};
  const post = extra=>fetch(url+'tasks',{method:'POST',headers:{...headers,...extra},body:JSON.stringify({symbol:'TSLA',date:'2025-01-01'})});
  assert.equal((await fetch(url+'reports')).status,403);
  assert.equal((await post({})).status,400);
  assert.equal((await post({'X-Desktop-Key':key,origin:'https://example.org'})).status,403);
  assert.equal((await post({'X-Desktop-Key':key})).status,202);
  for (let n=0;n<100;n++) {
    const task = await (await fetch(url+'tasks/current',{headers})).json();
    if (task.status==='running') { await new Promise(r=>setTimeout(r,50)); continue; }
    assert.equal(task.status,'completed');
    const raw = await readFile(join(dir,task.filename),'utf8');
    assert.equal(JSON.parse(raw).summary,'本机测试');
    assert.ok(!raw.includes(key));
    return;
  }
  assert.fail('桌面分析超时');
});
