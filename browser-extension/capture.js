function conversationUrl(value) {
  if (typeof value!=='string') return '';
  const url = value.split(/[?#]/)[0].replace(/\/$/,'');
  return /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/[a-zA-Z0-9_-]+$/.test(url) ? url : '';
}

async function captureReport(tabId,automatic=false) {
  const response = await chrome.tabs.sendMessage(tabId,{action:'capture',automatic},{frameId:0})
    .catch(()=>{throw new Error('请刷新 Gemini 页面后重试。');});
  if (!response?.data) throw new Error(response?.error || '等待 Gemini 加载研报。');
  let chosen = response;
  if (response.mode==='最新回复' && response.data.pdf.kind!=='original') {
    const canvas = await chrome.tabs.sendMessage(tabId,{action:'captureCanvas',automatic}).catch(()=>null);
    if (canvas?.error) throw new Error(canvas.error);
    if (canvas?.data) {
      const date = reportDateFrom(response.data.rawMarkdown);
      const canvasDate = reportDateFrom(canvas.data.rawMarkdown);
      if (date && canvasDate && date!==canvasDate) throw new Error('画布日期与最新回复不一致，请打开最新研报画布。');
      chosen=canvas;
      chosen.data.pageUrl=response.data.pageUrl;
      if (!canvasDate && date) chosen.data.dateHint=date;
    } else if (response.expectsCanvas) {
      throw new Error('未读到完整画布，请展开最新研报并等待加载完成，再打开助手。');
    }
  }
  return chosen;
}
