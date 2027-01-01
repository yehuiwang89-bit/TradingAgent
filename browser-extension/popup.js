const el = id=>document.getElementById(id);
const sendButton = /** @type {HTMLButtonElement} */ (el('send'));
const dayInput = /** @type {HTMLInputElement} */ (el('day'));
const address = /** @type {HTMLInputElement} */ (el('address'));
const pdfNames = {original:'原版 PDF',canvas:'原画布打印 PDF',text:'正文打印版'};
let capture, geminiUrl, connected=false, busy=false;
function update() {
  sendButton.disabled = !connected || !capture || busy || !dayInput.value;
  sendButton.textContent = busy?'正在同步并拆解…':'一键同步到 TradingAgents';
  dayInput.disabled=address.disabled=busy;
  document.querySelector('form button').toggleAttribute('disabled',busy);
}
async function request(action,extra={}) {
  const reply = await chrome.runtime.sendMessage({action,...extra});
  if (reply.error) throw new Error(reply.error);
  return reply;
}
async function monitor() {
  busy=true;
  update();
  try {
    let status;
    do {
      await new Promise(resolve=>setTimeout(resolve,1200));
      status = await request('status');
    } while (status.status==='pending');
    const saved = status.pdfKind ? ' · '+pdfNames[status.pdfKind]+' 已保存' : '';
    el('result').textContent = [status.reportDate+saved,status.warning ||
      '已同步 '+status.bulletCount+' 条晨报要点、'+status.feedCount+' 条情报、'+status.citationCount+' 个来源',status.pdfWarning].filter(Boolean).join('。');
  } catch(e) { el('result').textContent=e.message; }
  finally { busy=false; update(); }
}
async function connect(save=false) {
  try {
    const {ok,base,job} = await request(save?'save':'health',{value:address.value});
    connected=ok;
    address.value=base;
    el('connection').classList.toggle('ok',ok);
    el('connection').textContent=ok?'本地服务已连接':'未检测到本地服务';
    if (save) el('result').textContent='已保存服务地址';
    if (ok && job) monitor();
  } catch(e) { el('result').textContent=e.message; }
  update();
}
async function preview() {
  try {
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    if (!tab?.id || (tab.url && !tab.url.startsWith('https://gemini.google.com/'))) throw new Error('请在 Gemini 网页中打开此助手。');
    geminiUrl = tab.url;
    const chosen = await captureReport(tab.id);
    geminiUrl=chosen.data.pageUrl;
    if (!capture) displayCapture(chosen.mode,chosen.data);
  } catch(e) {
    if (!capture) { el('dateHint').textContent='如需改用正文打印版，也可以在这里按 Ctrl+V。'; el('mode').textContent='待采集'; el('result').textContent=e.message; }
  }
  update();
}
function displayCapture(mode,data) {
  capture=data;
  dayInput.value=reportDateFrom(data.rawMarkdown)||data.dateHint||'';
  el('dateHint').textContent=dayInput.value?'已从原文识别研报日期，可修改。':'未能唯一识别研报日期，请选择正确日期。';
  el('pdfType').textContent=pdfNames[data.pdf.kind];
  el('mode').textContent=mode;
  el('length').textContent=Array.from(data.rawMarkdown).length.toLocaleString()+' 字';
  el('links').textContent=data.citations.length+' 个';
  update();
}
// Gemini can render the full report in an isolated frame. Read only an explicit paste,
// no clipboard permission is required.
document.addEventListener('paste',event=>{
  if (busy || !geminiUrl || event.target instanceof HTMLInputElement) return;
  event.preventDefault();
  const rawMarkdown=event.clipboardData.getData('text/plain').trim();
  if (rawMarkdown.length<=30) {
    el('result').textContent='粘贴内容过短，仍保留原采集范围。';
    return;
  }
  const fragment=document.createElement('template');
  fragment.innerHTML=event.clipboardData.getData('text/html');
  const links=new Map();
  function add(value,title='') {
    try {
      const u=new URL(value);
      if (!/^https?:$/.test(u.protocol) || u.username || u.password ||
        /(^|\.)(gemini|accounts|support|myaccount|policies)\.google\.com$/.test(u.hostname) || links.has(u.href)) return;
      links.set(u.href,{url:u.href,title:title.trim()||u.hostname,domain:u.hostname});
    } catch {}
  }
  for (const a of fragment.content.querySelectorAll('a[href]')) add(a.getAttribute('href'),a.textContent);
  for (const link of rawMarkdown.match(/https?:\/\/[^\s<>"）)，。；、\]]+/gi)||[]) add(link.replace(/[.,;]+$/,''));
  displayCapture('粘贴正文',{source:'gemini',pdf:{kind:'text'},pageUrl:geminiUrl,capturedAt:new Date().toISOString(),
    rawMarkdown,citations:[...links.values()]});
  el('result').textContent='已替换采集内容，请核对字数、来源与归档日期。';
});
dayInput.onchange=update;
sendButton.onclick=async ()=>{
  busy=true; update();
  el('result').textContent='';
  try {
    await request('import',{data:{...capture,reportDate:dayInput.value}});
    el('result').textContent='原文已保存，正在处理 PDF 和情报，可关闭弹窗。';
    await monitor();
  } catch(e) { busy=false; update(); el('result').textContent=e.message; }
};
document.querySelector('form').onsubmit=e=>{e.preventDefault(); connect(true);};
connect();
preview();

const autoToggle=/** @type {HTMLInputElement} */ (el('enableDaily'));
const checkButton=/** @type {HTMLButtonElement} */ (el('checkDaily'));
function showSchedule(info) {
  const {schedule,next,dailyStatus,pending,busy:checking}=info;
  const enabled=!!schedule?.enabled;
  autoToggle.checked=enabled;
  el('dailyActions').hidden=!enabled;
  checkButton.disabled=checking;
  checkButton.textContent=checking?'正在检查…':'立即检查';
  el('pending').textContent=pending?'待补传 '+pending+' 份':'无待补传';
  const clock=t=>new Date(t).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
  const note=dailyStatus ? clock(dailyStatus.time)+' '+dailyStatus.message : '';
  const scope=conversationUrl(geminiUrl)===schedule?.url?'当前对话':'已绑定的研报对话';
  el('dailyInfo').textContent=enabled ? [scope+(next?' · 下次 '+clock(next):''),note].filter(Boolean).join(' · ') :
    (schedule?'已暂停 · 待补传 '+pending+' 份':'打开研报对话后开启，未发布时每 10 分钟重试。');
}
async function dailyControl(action,details={}) {
  autoToggle.disabled=true;
  try {showSchedule(await request(action,details));}
  catch(e) {
    if (action==='setDaily') autoToggle.checked=!autoToggle.checked;
    el('dailyInfo').textContent=e.message;
  } finally {autoToggle.disabled=false;}
}
autoToggle.onchange=()=>dailyControl('setDaily',{enabled:autoToggle.checked,url:geminiUrl});
checkButton.onclick=()=>dailyControl('checkDaily');
dailyControl('autoInfo');
setInterval(()=>{if (autoToggle.checked && !autoToggle.disabled) dailyControl('autoInfo');},3000);
