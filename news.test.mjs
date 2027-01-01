import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { dashboard } from './server.mjs';
import {cloudNews} from './cloud-news.mjs';
import { guestSessions } from './guests.mjs';

test('新分享只允许已登录访客读取最新结构化晨报',async t=>{
  const folder = await mkdtemp(join(tmpdir(),'shared-news-'));
  const guests = guestSessions();
  const server = dashboard(null,{guests,sharedNewsDir:folder}).listen(0,'127.0.0.1');
  t.after(async ()=>{
    server.close();
    guests.close();
    await rm(folder,{recursive:true,force:true});
  });
  await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port;
  const origin = 'https://127.0.0.1:'+server.address().port;
  const headers = {origin,'x-forwarded-proto':'https'};
  const get = (path='/api/shared-brief',method='GET')=>fetch(base+path,{headers,method});
  const enter = invite=>fetch(base+'/api/enter',{method:'POST',headers:{...headers,'x-invite':invite}});
  const previous = guestSessions();
  const old = new URL(previous.publish(origin)).hash.slice(1);
  previous.close();
  const invite = new URL(guests.publish(origin)).hash.slice(1);
  assert.equal((await enter(old)).status,403);
  assert.equal((await get()).status,401);
  headers.cookie = (await enter(invite)).headers.get('set-cookie').split(';')[0];
  assert.equal(await (await get()).json(),null);
  const save = (date,status,headline)=>writeFile(join(folder,date+'_1798750800000_'+randomUUID()+'.json'),
    JSON.stringify({status,rawMarkdown:'private',citations:['private'],
      morningBrief:{headline,summaryBullets:[{text:'要点',citationIds:['private']}],keyWatch:[],regime:'neutral'},
      feedItems:[{ticker:'ABC',title:'消息',citationIds:['private'],extra:'private'}]}));
  await save('2026-12-30','ready','历史');
  await save('2026-12-31','ready','今日');
  const result = await (await get()).json();
  assert.equal(result.morningBrief.headline,'今日');
  assert.equal(result.feedItems[0].ticker,'ABC');
  assert.doesNotMatch(JSON.stringify(result),/private|历史/);
  for (const path of ['/api/news/dates','/api/news/pdf','/api/news/by-date?date=2026-12-30'])
    assert.equal((await get(path)).status,403);
  assert.equal((await get('/api/shared-brief?date=2026-12-30')).status,404);
  assert.equal((await get('/api/shared-brief','DELETE')).status,404);
  await save('2027-01-01','fallback','private');
  assert.equal(await (await get()).json(),null);
});

const origin = 'chrome-extension://'+'a'.repeat(32);
const entry = {
  source:'gemini',reportDate:'2026-05-01',rawMarkdown:'英伟达涨 2.5%，宏观偏中性，关注订单。',
  citations:[{title:'来源',url:'https://example.org/n'}, {url:'https://example.org/n'},
    {url:'javascript:alert(1)'},{url:'https://accounts.google.com/'}]
};
const valid = {
  morningBrief:{regime:'neutral',headline:'盘前动态',keyWatch:['订单'],
    summaryBullets:['英伟达涨 2.5%','宏观偏中性','关注订单'].map(text=>({text,citationIds:['N1']}))},
  feedItems:[{ticker:'NVDA',companyName:'英伟达',category:'bullish',title:'英伟达涨 2.5%',summary:'关注订单',citationIds:['N1']}],
  citations:[{url:'https://invented.example/'}]
};
async function setup(t, model, config={}) {
  const dir = await mkdtemp(join(tmpdir(),'brief-'));
  await writeFile(join(dir,'NVDA.json'),'{"symbol":"NVDA"}');
  const server = dashboard(dir,{guest:true,newsKey:()=>'sk-'+randomUUID(),...config});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async ()=>{
    server.close();
    await rm(dir,{recursive:true,force:true});
  });
  const local = fetch;
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(url,'https://api.deepseek.com/chat/completions');
    const body = JSON.parse(opts.body);
    assert.equal(body.model,'deepseek-flash');
    const input = JSON.parse(body.messages[1].content);
    assert.deepEqual(input.symbols,['NVDA']);
    const content = await model(input);
    return Response.json({choices:[{message:{content}}]});
  });
  const address = server.address();
  assert.ok(address && typeof address!=='string');
  const request = (path,options={})=>local('http://127.0.0.1:'+address.port+'/api/'+path,options);
  const post = (body,async=false)=>request('news/import'+(async?'?async=1':''),{
    method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)
  });
  return {dir,request,post};
}

test('发布端仅上传最新结构化数据，断网后重试，读者导入留在本机',async t=>{
  const imported=[];
  const {post,dir}=await setup(t,()=>JSON.stringify(valid),{
    cloud:{publisher:true,imported:async data=>{imported.push(data);}}
  });
  const sent=[];
  const publish=async brief=>{
    sent.push(brief);
    if (sent.length===1) throw new Error('offline');
  };
  const root=join(dir,'owner');
  const archive=join(root,'data','news_briefs');
  await mkdir(archive,{recursive:true});
  await writeFile(join(root,'publish-brief.enabled'),'');
  const cloud=cloudNews(root,publish);
  await post(entry);
  assert.equal(imported.length,1);
  const [data]=imported;
  const name=data.reportDate+'_'+Date.parse(data.importedAt)+'_'+randomUUID()+'.json';
  await writeFile(join(archive,name),JSON.stringify(data));
  await cloud.imported(data);
  assert.match(cloud.status(),/失败/);
  await cloud.retry();
  assert.equal(sent.length,2);
  assert.equal(sent[1].morningBrief.headline,valid.morningBrief.headline);
  assert.doesNotMatch(JSON.stringify(sent),/rawMarkdown|example.org|pageUrl|citations|N1/);
  await cloudNews(dir,publish).imported(data);
  assert.equal(sent.length,2);
});

test('公开晨报免登录读取，清除上传内容外的字段并支持离线重启',async t=>{
  const root=await mkdtemp(join(tmpdir(),'reader-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const asset={id:1,state:'uploaded',size:2048,name:'brief-2026-05-01-1777593600000.json'};
  let calls=0;
  t.mock.method(globalThis,'fetch',async (_url,options)=>{
    assert.equal(options.headers?.Authorization,undefined);
    if (++calls>2) throw new Error('offline');
    if (calls===1) return Response.json({assets:[asset]});
    const data=JSON.parse(JSON.stringify(valid));
    for (const row of [...data.morningBrief.summaryBullets,...data.feedItems]) row.citationIds=[];
    return Response.json({...data,status:'ready',reportDate:entry.reportDate,
      importedAt:new Date(1777593600000).toISOString(),rawMarkdown:'private'});
  });
  const reader=cloudNews(root);
  const latest=await reader.read();
  assert.equal(latest.brief.feedItems.length,1);
  assert.doesNotMatch(JSON.stringify(latest),/private|invented/);
  await reader.read();
  assert.equal(calls,2);
  assert.deepEqual(await cloudNews(root).read(),{...latest,offline:true});
});

test('自动补传按日期和正文去重，不重复拆解，手动更新仍保留版本',async t=>{
  let calls=0;
  const {request,post,dir}=await setup(t,()=>{calls++;return JSON.stringify(valid);});
  const body={...entry,automatic:true,pageUrl:'https://gemini.google.com/app/daily',
    pdf:{kind:'original',content:Buffer.from('%PDF-1.7\n% sample\n%%EOF\n').toString('base64')}};
  assert.equal((await (await request('news/health')).json()).autoSync,true);
  assert.equal((await post({...body,pageUrl:'https://example.org/app/daily'})).status,400);
  assert.equal((await post(body)).status,200);
  const retry=await (await post({...body,rawMarkdown:'\n'+entry.rawMarkdown+'  '},true)).json();
  assert.equal(retry.duplicate,true);
  assert.equal(calls,1);
  assert.deepEqual((await readdir(join(dir,'news_briefs'))).filter(f=>f.endsWith('.json')),[retry.id]);
  assert.equal((await post({...body,reportDate:'2026-05-02'})).status,200);
  assert.equal((await post({...body,automatic:false})).status,200);
  assert.equal(calls,3);
});

test('本地时间 22:20 检查，延迟发布或离线时重试，跨年恢复只补查一次',async ()=>{
  const plan=runInNewContext(await readFile('browser-extension/schedule.js','utf8')+'\ndailyPlan');
  const day='2026-12-31';
  const before=new Date(2026,11,31,22,19);
  const start=new Date(2026,11,31,22,20);
  const tomorrow=new Date(2027,0,1,22,20);
  assert.equal(plan(before,day).target,'');
  assert.equal(plan(before,day).next,+start);
  assert.equal(plan(start,day).target,day);
  assert.equal(plan(start,day,'',day).next,+start+600000);
  assert.equal(plan(start,day,day,day,true).next,+start+600000);
  assert.equal(plan(start,day,day,day,false).next,+tomorrow);
  const morning=new Date(2027,0,1,8);
  assert.equal(plan(morning,day).target,day);
  assert.equal(plan(morning,day,'',day).target,'');
  assert.equal(plan(morning,'2027-01-01').target,'');
});

test('新闻同步仅开放回环与扩展来源，桌面归档仍需凭据',async t=>{
  const {request,post} = await setup(t,()=>JSON.stringify(valid),{desktopToken:'local-token'});
  for (const allowed of [origin,'http://localhost:5173','http://127.0.0.1:8767']) {
    const res = await request('news/import',{method:'OPTIONS',headers:{origin:allowed}});
    assert.equal(res.status,204);
    assert.equal(res.headers.get('access-control-allow-origin'),allowed);
  }
  for (const bad of ['https://example.org','http://localhost.example.org','null'])
    assert.equal((await request('news/health',{headers:{origin:bad}})).status,403);
  assert.equal((await request('reports',{headers:{origin}})).status,403);
  assert.equal((await request('news/health')).status,200);
  assert.equal((await post(entry)).status,200);
  assert.equal((await request('news/latest')).status,403);
  assert.equal((await request('news/latest',{headers:{'x-desktop-token':'local-token'}})).status,200);
});

test('按日期归档，重复导入保留版本，引用只来自请求，删除仅限选定日期',async t=>{
  const {request,post,dir} = await setup(t,()=>JSON.stringify(valid));
  const first = await (await post(entry)).json();
  assert.equal(first.status,'ready');
  assert.deepEqual(first.citations,[{id:'N1',title:'来源',url:'https://example.org/n',domain:'example.org'}]);
  const second = await (await post({...entry,rawMarkdown:entry.rawMarkdown+'第二版'})).json();
  await post({...entry,reportDate:'2026-04-30'});
  assert.equal((await readdir(join(dir,'news_briefs'))).length,3);
  assert.deepEqual(await (await request('news/dates')).json(),['2026-05-01','2026-04-30']);
  assert.equal((await (await request('news/latest')).json()).importedAt,second.importedAt);
  assert.equal((await (await request('news/dates?sync=1')).json()).reportDate,'2026-04-30');
  assert.equal((await post({...entry,reportDate:'2026-02-30'})).status,400);
  for (const date of ['../NVDA','2026-02-30','%2f'])
    assert.equal((await request('news/by-date?date='+date,{method:'DELETE'})).status,400);
  assert.equal((await (await request('news/by-date?date=2026-05-01',{method:'DELETE'})).json()).versions,2);
  assert.equal((await request('news/by-date?date=2026-05-01')).status,404);
  assert.equal((await request('news/by-date?date=2026-04-30')).status,200);
  assert.equal((await request('reports/NVDA.json')).status,200);
});

test('无效 JSON、虚构数字、网址、编号、错误结构、断网均原样保存',async t=>{
  const values = ['bad json',...['涨 99%','https://invented.example/'].map(headline=>
    JSON.stringify({...valid,morningBrief:{...valid.morningBrief,headline}})),
    JSON.stringify(valid).replace('N1','N9'),JSON.stringify({})];
  const {post} = await setup(t,()=>{
    if (!values.length) throw new Error('sensitive upstream failure');
    return values.shift();
  });
  for (let i=0;i<6;i++) {
    const data = await (await post(entry)).json();
    assert.equal(data.status,'fallback');
    assert.equal(data.rawMarkdown,entry.rawMarkdown);
    assert.ok(data.warning && !JSON.stringify(data).includes('sensitive'));
  }
});

test('异步导入先存原文，较早请求晚完成也不覆盖新版',async t=>{
  /** @type {(s:string)=>void} */
  let finish;
  const waiting = new Promise(resolve=>{ finish=resolve; });
  const {request,post} = await setup(t,input=>input.rawMarkdown===entry.rawMarkdown?waiting:JSON.stringify(valid));
  const {id} = await (await post(entry,true)).json();
  const poll = async ()=>(await request('news/status?id='+id)).json();
  assert.equal((await poll()).status,'pending');
  assert.equal((await (await request('news/latest')).json()).rawMarkdown,entry.rawMarkdown);
  assert.equal((await request('news/by-date?date='+entry.reportDate,{method:'DELETE'})).status,409);
  const newer = await (await post({...entry,rawMarkdown:entry.rawMarkdown+'更新'})).json();
  finish(JSON.stringify(valid));
  for (let i=0;i<25 && (await poll()).status==='pending';i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal((await poll()).bulletCount,3);
  assert.equal((await (await request('news/latest')).json()).importedAt,newer.importedAt);
});

test('原文 PDF 绑定到单个版本，不串用同日附件，按日删除时一并清理',async t=>{
  const {request,post,dir}=await setup(t,()=>JSON.stringify(valid));
  await post(entry);
  const latest=async ()=>(await request('news/latest')).json();
  const first=await latest();
  assert.equal(first.hasPdf,false);
  const path='news/pdf?id='+first.versionId;
  const body=Buffer.from('%PDF-1.7\n%binary\x00\xfe\n%%EOF\n','latin1');
  const options={method:'POST',headers:{'content-type':'application/pdf'},body};
  assert.equal((await request(path)).status,404);
  assert.equal((await request('news/pdf?id=..%2FNVDA.json',options)).status,404);
  assert.equal((await request(path,{...options,body:'not a pdf'})).status,400);
  assert.equal((await request(path,options)).status,201);
  assert.equal((await request(path,options)).status,409);
  assert.equal((await latest()).hasPdf,true);
  const pdf=await request(path);
  assert.equal(pdf.headers.get('content-type'),'application/pdf');
  assert.match(pdf.headers.get('content-disposition'),/^inline/);
  assert.deepEqual(Buffer.from(await pdf.arrayBuffer()),body);
  await post(entry);
  assert.equal((await latest()).hasPdf,false);
  assert.equal((await request(path)).status,200);
  assert.equal((await request('news/by-date?date='+entry.reportDate,{method:'DELETE'})).status,200);
  assert.deepEqual(await readdir(join(dir,'news_briefs')),[]);
});

test('自动归档保留原版 PDF 字节，模型失败不影响原件，PDF 错误不漏掉正文',async t=>{
  const {post,request}=await setup(t,()=>{throw new Error('offline');});
  const pdf=Buffer.from('%PDF-1.7\n%original\x00\xfe\n%%EOF\n','latin1');
  const payload={...entry,pdf:{kind:'original',content:pdf.toString('base64')}};
  const result=await (await post(payload)).json();
  assert.equal(result.status,'fallback');
  assert.equal(result.pdfKind,'original');
  assert.equal(result.hasPdf,true);
  const data=await (await request('news/latest')).json();
  assert.equal(data.pdf,undefined);
  const file=await request('news/pdf?id='+data.versionId);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),pdf);
  const broken=await (await post({...entry,pdf:{kind:'original',content:'broken'}})).json();
  assert.ok(broken.pdfWarning);
  assert.equal(broken.rawMarkdown,entry.rawMarkdown);
  assert.equal((await (await request('news/latest')).json()).hasPdf,false);
  assert.equal((await post({...entry,pdf:{kind:'url',content:'http://example.com'}})).status,400);
});

test('扩展优先取研报日期，忽略引用时间、歧义和非法日期',async ()=>{
  const code=await readFile(new URL('./browser-extension/report-date.js',import.meta.url),'utf8');
  const date=runInNewContext(code+'\nreportDateFrom');
  assert.equal(date('美股盘前\n2026 年 12 月 30 日（周三）盘前观察：自 2025 年 4 月 1 日以来'),'2026-12-30');
  assert.equal(date('昨日 2026-12-29\n报告日期：2026/12/30\n来源：2026/12/28'),'2026-12-30');
  assert.equal(date('2024-2-29 · 盘前日报'),'2024-02-29');
  for (const s of ['无日期','研报日期：2026-02-29','来源：2026-05-01','研报日期：2026-03-01\n研报日期：2026-03-02'])
    assert.equal(date(s),'');
});
