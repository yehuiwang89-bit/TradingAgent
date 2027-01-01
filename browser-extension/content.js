(() => {
  const embedded = window!==top;
  const ancestors = Array.from(location.ancestorOrigins);
  if (embedded ? ancestors.at(-1)!=='https://gemini.google.com' : location.origin!=='https://gemini.google.com') return;
  const ignore = 'nav,script,style,button,svg,textarea,[role=toolbar],[aria-hidden=true],[hidden],user-query,model-response-footer';
  const cards = 'sources-carousel,source-card,.sources,.source-card,[data-test-id*="sources"],[class*="citation-card"]';
  function external(value) {
    try {
      let u = new URL(value,location.href);
      if (/^(www\.)?google\.com$/.test(u.hostname) && u.pathname==='/url')
        u = new URL(u.searchParams.get('q')||u.searchParams.get('url'));
      if (!/^https?:$/.test(u.protocol) || u.username || u.password ||
          /(^|\.)(gemini|accounts|support|myaccount|policies)\.google\.com$/.test(u.hostname)) return;
      return u;
    } catch {}
  }
  function markdown(node,depth=0) {
    if (node.nodeType===Node.TEXT_NODE) return /^\s+$/.test(node.textContent) && /^(UL|OL)$/.test(node.parentElement.tagName) ? '' : node.textContent.replace(/\s+/g,' ');
    if (!(node instanceof Element) || node.matches(ignore+','+cards)) return '';
    const tag = node.tagName;
    if (tag==='BR') return '\n';
    if (tag==='PRE') return '\n\n```\n'+node.textContent.trim()+'\n```\n\n';
    const text = Array.from(node.childNodes,n=>markdown(n,depth+Number(tag==='LI'))).join('');
    const body = text.trim();
    if (!body) return text;
    if (/^H[1-6]$/.test(tag)) return '\n\n'+'#'.repeat(Number(tag[1]))+' '+body+'\n\n';
    if (tag==='STRONG'||tag==='B') return '**'+body+'**';
    if (tag==='A') {
      const link = external(node.getAttribute('href'));
      return link ? '['+body+']('+link.href+')' : '';
    }
    if (tag==='LI') {
      const ordered = node.parentElement.tagName==='OL';
      const prefix = ordered ? (Array.from(node.parentElement.children).indexOf(node)+1)+'. ':'- ';
      return '  '.repeat(depth)+prefix+body+'\n';
    }
    if (tag==='TR') return Array.from(node.children,c=>c.textContent.trim()).join(' | ')+'\n';
    if (/^(UL|OL|TABLE|P|DIV|BLOCKQUOTE|SECTION)$/.test(tag)) return '\n'+body+'\n';
    return text;
  }
  async function originalPdf(root) {
    const link = root.querySelector('a[download$=".pdf" i],a[type="application/pdf"],a[href^="data:application/pdf"]') ||
      Array.from(root.querySelectorAll('a[href]')).find(a=>
        /(?:下载|导出|查看|download|export).{0,18}pdf/i.test(a.innerText) &&
        (a.href.startsWith('blob:') || /\.pdf(?:[?#]|$)/i.test(a.href)));
    if (!link) return;
    const url = new URL(link.href);
    // Do not fetch third-party research links, or forward credentials across origins.
    if (!(url.protocol==='data:' && url.href.startsWith('data:application/pdf')) &&
        !(url.origin===location.origin && ['blob:','https:'].includes(url.protocol))) return;
    const response = await fetch(url.href,{redirect:'error',signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw new Error('无法取得 PDF，请确认下载链接仍有效。');
    const blob = await response.blob();
    if (blob.size>32*1024*1024) throw new Error('原版 PDF 超过 32 MB。');
    if (await blob.slice(0,5).text()!=='%PDF-') throw new Error('下载内容不是 PDF，请重新打开研报。');
    const content = await new Promise((resolve,reject)=>{
      const reader = new FileReader();
      reader.onload=()=>resolve(String(reader.result).split(',')[1]);
      reader.onerror=()=>reject(new Error('PDF 读取失败'));
      reader.readAsDataURL(blob);
    });
    return {kind:'original',content};
  }

  function canvasDocument() {
    const copy = document.documentElement.cloneNode(true);
    if (!(copy instanceof Element)) throw new Error('无法读取画布');
    for (const el of copy.querySelectorAll('script,noscript,iframe,object,embed,base,meta[http-equiv],link,form,input,button,textarea,video,audio')) el.remove();
    for (const el of copy.querySelectorAll('*')) {
      for (const attr of Array.from(el.attributes)) {
        if (/^on|^(srcset|ping|nonce|srcdoc|autofocus)$/i.test(attr.name)) el.removeAttribute(attr.name);
      }
      if (el.hasAttribute('href') && !el.getAttribute('href').startsWith('#')) {
        const u = external(el.getAttribute('href'));
        if (u && el.localName==='a') el.setAttribute('href',u.href);
        else el.removeAttribute('href');
      }
    }
    return '<!doctype html>'+copy.outerHTML;
  }

  async function collect(automatic) {
    const selection = window.getSelection();
    const selected = selection?.toString().trim()||'';
    const useSelection = !automatic && selected.length>30 && selection.rangeCount>0;
    let root, rawMarkdown;
    if (useSelection) {
      const range = selection.getRangeAt(0);
      root = document.createElement('div');
      root.append(range.cloneContents());
      const parent = range.startContainer.parentElement?.closest('a[href]');
      if (parent) root.append(parent.cloneNode(true));
      rawMarkdown=selected;
    } else if (embedded) {
      root = document.body;
      rawMarkdown = root.innerText.trim();
    } else {
      for (const selector of ['model-response','[data-message-author-role="assistant"]','[data-test-id="model-response"]',
        '.response-container','message-content','.markdown','main [role="article"]','main article']) {
        root = Array.from(document.querySelectorAll(selector)).reverse().find(el=>
          !el.closest('user-query,[data-message-author-role="user"],[hidden],[aria-hidden=true]') &&
          el.getClientRects().length && el.textContent.trim());
        if (root) break;
      }
      if (!root) throw new Error('未找到回复，请等待生成完成或选中研报正文。');
      const bodies = root.querySelectorAll('message-content');
      rawMarkdown = Array.from(bodies.length?bodies:[root],n=>markdown(n)).join('\n\n')
        .replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
      root = root.closest('model-response,.response-container,[data-message-author-role="assistant"]')||root;
    }
    if (!rawMarkdown) throw new Error('没有可同步的正文，请选中研报后重试。');
    const urls = new Map();
    function add(value,label) {
      const u = external(value);
      if (!u || urls.has(u.href)) return;
      urls.set(u.href,{url:u.href,title:label?.trim()||u.hostname,domain:u.hostname});
    }
    const scopes = [root];
    if (!useSelection && root.nextElementSibling?.matches(cards)) scopes.push(root.nextElementSibling);
    for (const scope of scopes) {
      for (const el of scope.querySelectorAll('a[href],[data-url],[data-href]')) {
        add(el.getAttribute('href')||el.getAttribute('data-url')||el.getAttribute('data-href'),
          el.getAttribute('title')||el.getAttribute('aria-label')||el.textContent);
      }
    }
    for (const link of rawMarkdown.match(/https?:\/\/[^\s<>"）)，。；、\]]+/gi)||[]) add(link.replace(/[.,;]+$/,''),'');
    const pdf = (!useSelection && await originalPdf(root)) ||
      (embedded && !useSelection ? {kind:'canvas',content:canvasDocument()} : {kind:'text'});
    const frames = !embedded && Array.from(document.querySelectorAll('iframe')).some(f=>
      /scf\.usercontent\.goog/.test(f.src) && f.getBoundingClientRect().height>100);
    const expectsCanvas = !useSelection && (frames || /(?:画布|右侧面板|Canvas).{0,15}(?:打开|导出|报告)/i.test(root.textContent));
    return {expectsCanvas,mode:useSelection?'已选中文本':embedded?'完整画布':'最新回复',
      data:{source:'gemini',pageUrl:embedded?'':location.href,pdf,
      capturedAt:new Date().toISOString(),rawMarkdown,citations:[...urls.values()]}};
  }
  chrome.runtime.onMessage.addListener((msg,sender,send)=>{
    if (sender.id!==chrome.runtime.id || msg.action!==(embedded?'captureCanvas':'capture')) return;
    if (embedded && (!/^(?:blob:|about:srcdoc)/.test(location.href) ||
        innerWidth<120 || document.body.innerText.trim().length<60)) return;
    if (msg.automatic && document.querySelector('[aria-busy="true"] model-response,model-response[aria-busy="true"],button[aria-label="停止回答"],button[aria-label="Stop response"]')) return;
    collect(msg.automatic).then(send,e=>send({error:e.message}));
    return true;
  });
})();
