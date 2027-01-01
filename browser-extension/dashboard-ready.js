// Notify the worker when the actual dashboard opens. Never read reports or form values.
if (location.pathname==='/' && document.querySelector('#headlines #newsRaw') &&
    document.querySelector('script[src="/news.js"]')) {
  chrome.runtime.sendMessage({action:'dashboardReady'}).catch(()=>{});
}
