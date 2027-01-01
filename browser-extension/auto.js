const autoAlarm = 'tradingagents.daily';
let running;

// IndexedDB survives worker suspension. Keep a local copy only until the server confirms storage.
async function queueStore(mode, operation) {
  const opening=indexedDB.open('daily-briefs',1);
  opening.onupgradeneeded=()=>opening.result.createObjectStore('pending');
  return new Promise((resolve,reject)=>{
    opening.onerror=()=>reject(opening.error);
    opening.onsuccess=()=>{
      const db=opening.result;
      const tx=db.transaction('pending',mode);
      const result=operation(tx.objectStore('pending'));
      tx.oncomplete=()=>{db.close();resolve(result.result);};
      tx.onabort=()=>{db.close();reject(tx.error);};
    };
  });
}
const pendingDays=()=>queueStore('readonly',s=>s.getAllKeys());
const waitMs=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function config() {
  const {schedule}=await chrome.storage.local.get('schedule');
  return /** @type {{url:string,enabled:boolean,start:string}|undefined} */ (schedule);
}
async function stillEnabled(url) {
  const state=await config();
  return state?.enabled && state.url===url;
}
async function saveStatus(message) {
  await chrome.storage.local.set({dailyStatus:{message,time:Date.now()}});
}
async function autoInfo() {
  const {dailyStatus}=await chrome.storage.local.get('dailyStatus');
  const alarm=await chrome.alarms.get(autoAlarm);
  return {schedule:await config(),pending:(await pendingDays()).length,
    dailyStatus,next:alarm?.scheduledTime,busy:!!running};
}
async function setDaily(message) {
  const previous=await config();
  const url=message.enabled ? conversationUrl(message.url) : previous?.url;
  if (!url) throw new Error('请先打开需要同步的 Gemini 研报对话。');
  if (url!==previous?.url && (await pendingDays()).length)
    throw new Error('还有研报待补传，请先恢复原会话并打开看板。');
  if (url!==previous?.url) await chrome.storage.local.remove(['capturedDay','attemptDay']);
  await chrome.storage.local.set({schedule:{url,enabled:!!message.enabled,start:localDay(new Date())}});
  await saveStatus(message.enabled?'已绑定当前对话':'已暂停，待补传文件保留在本机');
  await scheduleNext();
  if (message.enabled) void runDaily('resume');
  return autoInfo();
}
async function planFor(state) {
  const {capturedDay,attemptDay}=await chrome.storage.local.get(['capturedDay','attemptDay']);
  return dailyPlan(new Date(),state.start,capturedDay,attemptDay,(await pendingDays()).length>0);
}
async function scheduleNext() {
  const state=await config();
  if (!state?.enabled) {
    await chrome.alarms.clear(autoAlarm);
    return;
  }
  const {next}=await planFor(state);
  await chrome.alarms.create(autoAlarm,{when:next});
}
async function readDaily(url,day,allowPrevious) {
  const tab=await chrome.tabs.create({url,active:false});
  let adopted=false;
  const note=info=>{ if (info.tabId===tab.id) adopted=true; };
  chrome.tabs.onActivated.addListener(note);
  let previous='',problem='等待 Gemini 加载，请确认已登录';
  try {
    const deadline=Date.now()+90000;
    while (Date.now()<deadline) {
      await waitMs(2500);
      if (!await stillEnabled(url)) return;
      const current=await chrome.tabs.get(tab.id);
      if (current.status!=='complete') continue;
      let data;
      try {
        ({data}=await captureReport(tab.id,true));
      } catch {
        previous='';
        problem='未读到完整研报，请确认登录或画布状态';
        continue;
      }
      if (conversationUrl(data.pageUrl)!==url) throw new Error('对话地址不匹配，已跳过');
      const date=reportDateFrom(data.rawMarkdown)||data.dateHint;
      const key=(date||'')+'|'+data.pdf.kind+'|'+data.rawMarkdown+'|'+data.citations.length;
      if (key!==previous) { previous=key; continue; }
      if (!date) throw new Error('未能识别研报日期，已跳过');
      const previousDay=new Date(day+'T12:00:00');
      previousDay.setDate(previousDay.getDate()-1);
      if (date!==day && !(allowPrevious && date===localDay(previousDay)))
        throw new Error('最新研报为 '+date+'，未找到 '+day+' 的研报');
      if (data.rawMarkdown.length<100 && data.pdf.kind!=='original') throw new Error('研报正文过短，稍后再试');
      return {...data,pageUrl:url,reportDate:date,automatic:true};
    }
    throw new Error(problem);
  } finally {
    chrome.tabs.onActivated.removeListener(note);
    const current=await chrome.tabs.get(tab.id).catch(()=>null);
    if (!adopted && current && !current.active) await chrome.tabs.remove(tab.id).catch(()=>{});
  }
}

async function flushDaily(url) {
  const days=await pendingDays();
  if (!days.length) return;
  const {baseUrl}=await chrome.storage.local.get({baseUrl:defaultAddress});
  const call=localApi(localAddress(baseUrl));
  const health=await call('health').catch(()=>null);
  if (!health?.autoSync) {
    await saveStatus('已暂存，等待打开新版看板后补传');
    return;
  }
  for (const day of days) {
    if (!await stillEnabled(url)) return;
    const data=await queueStore('readonly',s=>s.get(day));
    if (!data || data.pageUrl!==url) continue;
    const reply=await call('import?async=1',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    if (!reply.id) throw new Error('看板未确认保存');
    await queueStore('readwrite',s=>s.delete(day));
    await saveStatus(day+(reply.duplicate?' 已存在，未重复导入':' 已归档，正在处理 PDF 和情报'));
    for (let i=0;i<40;i++) {
      if (!await stillEnabled(url)) return;
      const result=await call('status?id='+encodeURIComponent(reply.id)).catch(()=>null);
      if (!result) break;
      if (result.status!=='pending') {
        const note=result.warning || result.pdfWarning || (reply.duplicate?'已存在，未重复导入':'已同步 · '+result.feedCount+' 条情报');
        await saveStatus(day+' '+note);
        break;
      }
      await waitMs(3000);
    }
  }
}
async function performDaily(reason) {
  const state=await config();
  if (!state?.enabled) return;
  const {url}=state;
  const plan=await planFor(state);
  const today=localDay(new Date());
  const {capturedDay}=await chrome.storage.local.get('capturedDay');
  const day=reason==='dashboard'?'':reason==='check' ? (capturedDay===today?'':today) : plan.target;
  if (!day && !(await pendingDays()).length) {
    if (reason==='check') await saveStatus('今天的研报已处理');
    return;
  }
  // Schedule a recovery wake before network calls in case Chrome suspends the worker.
  await chrome.alarms.create(autoAlarm,{when:Date.now()+retryMs});
  if (day) {
    await saveStatus('正在检查 '+day+' 的研报');
    try {
      // A user checking before tonight's publication may want last night's edition.
      const data=await readDaily(url,day,reason==='check' && !plan.target);
      if (!data || !await stillEnabled(url)) return;
      if (data.reportDate===capturedDay) {
        await saveStatus(data.reportDate+' 已采集，等待今天的新研报');
      } else {
        await queueStore('readwrite',s=>s.put(data,data.reportDate));
        await chrome.storage.local.set({capturedDay:data.reportDate});
      }
    } catch (e) {
      if (await stillEnabled(url)) await saveStatus(e.message);
    }
    if (reason!=='check') await chrome.storage.local.set({attemptDay:day});
  }
  await flushDaily(url);
}
function runDaily(reason) {
  if (!running) {
    running=performDaily(reason).catch(async ()=>{
      if ((await config())?.enabled) await saveStatus('后台检查未完成，请检查服务和本机存储');
    }).finally(async ()=>{
      running=null;
      await scheduleNext();
    });
  }
  return running;
}
chrome.alarms.onAlarm.addListener(alarm=>{if (alarm.name===autoAlarm) void runDaily('alarm');});
chrome.runtime.onStartup.addListener(()=>void runDaily('startup'));
chrome.runtime.onInstalled.addListener(()=>void runDaily('installed'));
