importScripts('report-date.js','capture.js','schedule.js','auto.js');
const defaultAddress = 'http://127.0.0.1:8767';
function localAddress(value) {
  const address = String(value).trim();
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost)(?::[1-9]\d{0,4})?\/?$/i.test(address))
    throw new Error('仅支持 http://127.0.0.1 或 localhost 本机地址');
  return new URL(address).origin;
}
function localApi(base) {
  return async function call(path,options={}) {
    const res = await fetch(base+'/api/news/'+path,{...options,credentials:'omit',redirect:'error',signal:AbortSignal.timeout(25000)});
    const data = await res.json();
    if (!res.ok) throw new Error(data.error||'同步失败');
    return data;
  }
}
async function handle(message) {
  if (message.action==='autoInfo') return autoInfo();
  if (message.action==='setDaily') return setDaily(message);
  if (message.action==='checkDaily') {
    void runDaily('check');
    return autoInfo();
  }
  const {action} = message;
  if (action==='save') {
    await chrome.storage.local.set({baseUrl:localAddress(message.value)});
    await chrome.storage.local.remove('job');
  }
  const {baseUrl,job} = await chrome.storage.local.get({baseUrl:defaultAddress,job:''});
  const base = localAddress(baseUrl);
  const call=localApi(base);
  if (action==='health'||action==='save') {
    const ok = await call('health').then(data=>data.ok===true && !!data.version).catch(()=>false);
    return {ok,base,job};
  }
  if (action==='import') {
    const health = await call('health');
    if (!health.autoPdf) throw new Error('请先升级并重启本地看板，以支持自动 PDF。');
    const reply = await call('import?async=1',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(message.data)});
    await chrome.storage.local.set({job:reply.id});
    return reply;
  }
  if (action==='status' && typeof job==='string' && job) {
    const reply = await call('status?id='+encodeURIComponent(job)).catch(async error=>{
      await chrome.storage.local.remove('job');
      throw error;
    });
    if (reply.status!=='pending') await chrome.storage.local.remove('job');
    return reply;
  }
  throw new Error('请重新打开扩展。');
}
chrome.runtime.onMessage.addListener((message,sender,send)=>{
  if (sender.id!==chrome.runtime.id) return;
  if (message.action==='dashboardReady' && sender.frameId===0) {
    chrome.storage.local.get({baseUrl:defaultAddress}).then(({baseUrl})=>{
      if (sender.origin===baseUrl) pendingDays().then(days=>{if (days.length) void runDaily('dashboard');});
    });
    send({ok:true});
    return;
  }
  if (sender.url!==chrome.runtime.getURL('popup.html')) return;
  handle(message).then(send).catch(e=>send({error:e.message==='Failed to fetch'?'请检查本地服务地址。':e.message}));
  return true;
});
