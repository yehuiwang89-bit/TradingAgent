const loadNews = (() => {
  const date = $('#newsDate'), brief = $('#newsBrief'), feed = $('#newsFeed'), mood = $('#newsMood');
  let remote = Boolean(desktop), fetching = false;
  const sourceButton = $('#newsSource');
  function displaySource() {
    $('.news-actions').hidden = guest || remote;
    $('.watch-toggle').hidden = guest || remote;
    sourceButton.textContent = remote ? '本机研报' : '公开晨报';
  }
  displaySource();
  if (guest) {
    $('#syncSettings').hidden = true;
  }
  const categories = {all:'全部',bullish:'利好',bearish:'利空',filing:'公告'};
  const moods = {bullish:'偏多',neutral:'中性',bearish:'偏空',cautious:'谨慎'};
  let current, filter='all', snapshot, request=0, timer;
  function toast(message) {
    const el = $('#newsToast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(()=>el.hidden=true,4000);
  }
  $('#newsOrigin').textContent = location.origin;
  $('#copyOrigin').onclick = async ()=>{
    try { await navigator.clipboard.writeText(location.origin); toast('已复制本地同步服务地址'); }
    catch { toast('请选中地址手动复制'); }
  };

  function annotated(text, ids=[]) {
    const line = document.createElement('span');
    line.className = 'news-text';
    line.innerHTML = text.split(/([+−-]?\d+(?:,\d{3})*(?:\.\d+)?(?:\s*(?:万亿|亿|万)?(?:美元|基点|个百分点|%|％|倍|元|日|点))?)/g)
      .map((part,i)=>i%2?'<span class="amount">'+escape(part)+'</span>':escape(part)).join('');
    for (const id of ids) {
      const source = current.citations.find(c=>c.id===id);
      if (source) line.append(CitationBadge({...source,newsUrl:source.url},text,{},null));
    }
    return line;
  }
  function renderFeed() {
    const watch = new Map(guest || remote ? [] : list.map(r=>[r.symbol,r]));
    const rows = (current?.feedItems || []).filter(i=>guest || remote || !$('#onlyWatched').checked || watch.has(i.ticker));
    for (const [key,label] of Object.entries(categories)) {
      const button = $('.news-filters [data-filter="'+key+'"]');
      button.ariaPressed = String(key===filter);
      button.innerHTML = label+' <small>'+rows.filter(i=>key==='all'||i.category===key).length+'</small>';
    }
    feed.replaceChildren();
    for (const item of rows) {
      if (filter!=='all' && filter!==item.category) continue;
      const {category,ticker,companyName,title,summary,citationIds} = item;
      const article = document.createElement('article');
      const r = watch.get(ticker);
      const tag = r?'button':'span';
      article.innerHTML = `<div class="news-tags"><span class="badge ${category}">${categories[category]||'中性'}</span>
        <${tag} class="news-ticker" title="${escape(companyName)}">${escape(ticker)}${r?' ↗':''}</${tag}></div>
        <div><h3>${escape(title)}</h3></div>`;
      article.lastElementChild.append(annotated(summary,citationIds));
      if (r) article.querySelector('button').onclick = ()=>goToStock(ticker);
      feed.append(article);
    }
    if (!feed.childElementCount) feed.innerHTML = '<p class="quiet">'+(current?.feedItems.length?'当前筛选下没有情报':'暂无结构化情报')+'</p>';
  }
  for (const key of Object.keys(categories)) {
    const button = document.createElement('button');
    button.dataset.filter = key;
    button.onclick = ()=>{filter=key;renderFeed();};
    $('.news-filters').append(button);
  }
  $('#onlyWatched').onchange = renderFeed;
  function render() {
    hideCitation();
    renderFeed();
    brief.replaceChildren();
    $('#newsRaw').disabled = !current || (current.status==='pending' && !current.hasPdf);
    $('#newsRaw').title = current?.hasPdf ? '打开已归档 PDF' : current?.status==='pending' ? '正在处理研报' : '查看原文';
    $('#newsRemove').disabled = !current || current.status==='pending';
    mood.hidden = current?.status!=='ready';
    if (guest || remote) $('#newsTime').textContent = current ? current.reportDate+' · 只读' : '';
    else $('#newsTime').textContent = current ? (current.source==='manual'?'手动导入':'Gemini')+' · '+
      new Date(current.importedAt).toLocaleString('zh-CN',{hour12:false})+' 同步' : '';
    if (!current) {
      if (guest || remote) {
        brief.textContent = '暂无可展示的晨报，请稍后刷新。';
        return;
      }
      brief.innerHTML = '<p>在 Gemini 最新回复中打开研报同步助手，或 <button class="inline-import">手动导入研报</button>。</p>';
      $('.inline-import').onclick = paste;
      return;
    }
    if (current.pdfWarning && !current.hasPdf) $('#newsTime').textContent+=' · '+current.pdfWarning;
    if (current.status!=='ready') {
      brief.innerHTML = '<p>'+escape(current.warning)+'</p><pre>'+escape(current.rawMarkdown)+'</pre>';
      return;
    }
    const b = current.morningBrief;
    mood.className = 'badge '+b.regime;
    mood.textContent = moods[b.regime];
    brief.innerHTML = `<h3>${escape(b.headline)}</h3><ul class="points"></ul><div class="news-watch"><strong>今日重点关注</strong></div>`;
    for (const item of b.summaryBullets) {
      const li = document.createElement('li');
      const point = annotated(item.text,item.citationIds);
      if (item.text.length<=40 && item.citationIds.length<=3) point.classList.add('short');
      li.append(point);
      brief.querySelector('ul').append(li);
    }
    for (const focus of b.keyWatch) $('.news-watch').append(annotated(focus));
  }

  async function sync(selectedDate='', force=false) {
    if (remote && fetching) return;
    const token = ++request;
    try {
      if (desktop && remote) {
        fetching = true;
        sourceButton.hidden = false;
        if (!current) $('#newsTime').textContent = '正在读取晨报…';
        const result = await api('/api/public-brief').finally(()=>{fetching=false;});
        if (token!==request) return;
        if (result.publisher) {
          remote = false;
          sourceButton.hidden = true;
          displaySource();
        } else {
          if (current?.importedAt!==result.brief?.importedAt) filter='all';
          current = result.brief;
          render();
          $('#newsTime').textContent = (current?.reportDate || '')+
            (result.offline ? (current ? ' · 离线缓存' : '暂时无法连接，请稍后刷新') : ' · 公开晨报');
          return;
        }
      }
      const meta = await api('/api/news/dates?sync=1');
      if (token!==request) return;
      const arrived = snapshot && meta.importedAt>snapshot.importedAt;
      const done = snapshot?.pending && !meta.pending && snapshot.importedAt===meta.importedAt;
      if (!force && !arrived && !done && !snapshot?.pending && snapshot?.publication===meta.publication && snapshot?.importedAt===meta.importedAt &&
          snapshot.dates.join()===meta.dates.join() && current?.status!=='pending') return;
      const target = selectedDate || ((arrived||done) ? meta.reportDate : current?.reportDate);
      const day = meta.dates.includes(target)?target:meta.dates[0];
      const data = day ? await api('/api/news/by-date?date='+day) : null;
      if (token!==request) return;
      date.replaceChildren(...meta.dates.map(d=>new Option(d,d)));
      date.hidden = !day;
      if (day) date.value = day;
      if (current?.importedAt!==data?.importedAt) filter='all';
      current = data;
      snapshot = meta;
      render();
      if (meta.publication) $('#newsTime').textContent += (current ? ' · ' : '')+meta.publication;
      if ((arrived||done) && data && data.status!=='pending' && data.reportDate===meta.reportDate)
        toast(data.source==='gemini'?'已同步最新 Gemini 每日研报':'研报已导入');
    } catch (e) {
      if (token===request) { snapshot=undefined; $('#newsTime').textContent = '同步暂不可用，稍后自动重试'; }
    }
  }
  date.onchange = ()=>sync(date.value,true);
  function showOriginal(report, pdf=report.hasPdf) {
    const url = '/api/news/pdf?id='+encodeURIComponent(report.versionId);
    // A4 spans about 794 CSS pixels at 100%. Keep the first view inside the drawer.
    const zoom = Math.min(100,Math.floor((innerWidth*.94-20)/8));
    const content = pdf ? '<iframe title="研报 PDF" src="'+url+'#navpanes=0&zoom='+zoom+'"></iframe>' :
      '<div class="news-original"><pre>'+escape(report.rawMarkdown)+'</pre></div>';
    const kind={canvas:'画布 PDF',original:'原版 PDF',text:'正文打印版'}[report.pdfKind];
    modal(report.reportDate+' · '+(pdf && kind || '研报原文'),`<div class="brief-reader">
      <div class="reader-tools">
        ${report.hasPdf ? '<button class="outline" id="switchOriginal">'+(pdf?'查看文字':'查看 PDF')+'</button>' :
          '<button class="outline" id="chooseBrief">关联 PDF</button><input type="file" accept="application/pdf,.pdf" id="attachBrief" hidden>'}
        <output role="status"></output>
        ${report.hasPdf ? '<a href="'+url+'" download="Gemini-'+report.reportDate+'.pdf">下载 PDF</a>' : ''}
      </div>${content}</div>`);
    const reader = $('.brief-reader');
    if (report.hasPdf) $('#switchOriginal').onclick=()=>showOriginal(report,!pdf);
    else {
      const picker = $('#attachBrief');
      $('#chooseBrief').onclick=()=>picker.click();
      picker.onchange=async ()=>{
        const file = picker.files[0];
        if (!file) return;
        picker.disabled=true;
        try {
          await api(url,{method:'POST',headers:{'Content-Type':'application/pdf'},body:file});
          report.hasPdf=true;
          if (current?.versionId===report.versionId) current.hasPdf=true;
          if (reader.isConnected && $('#modal').open) showOriginal(report);
        } catch(e) {
          reader.querySelector('output').textContent=e.message;
          picker.disabled=false;
          picker.value='';
        }
      };
    }
    if (!pdf) for (const c of report.citations) {
      const link = document.createElement('a');
      link.href=c.url; link.target='_blank'; link.rel='noopener noreferrer';
      link.textContent = c.id+' · '+c.title+' ↗';
      $('.news-original').append(link);
    }
  }
  $('#newsRaw').onclick = ()=>showOriginal(current);
  $('#newsRemove').onclick = ()=>{
    const day = current.reportDate;
    modal('删除研报',`<p>确认删除 ${day} 的全部研报版本和关联 PDF？此操作无法撤销。</p>
      <div class="preferences"><button class="outline" id="cancelBrief">取消</button><button class="outline" id="deleteBrief">确认删除</button></div><output></output>`);
    $('#cancelBrief').onclick = ()=>$('#modal').close();
    $('#deleteBrief').onclick = async ()=>{
      try {
        await api('/api/news/by-date?date='+day,{method:'DELETE'});
        $('#modal').close();
        await sync('',true);
        toast('已删除 '+day+' 的研报');
      } catch(e) { $('#body output').textContent=e.message; }
    };
  };
  function paste() {
    const now = new Date();
    const today = new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
    modal('手动导入研报',`<form id="pasteBrief"><label>研报日期<input type="date" value="${today}" required></label>
      <label>研报原文<textarea required rows="10" spellcheck="false" placeholder="粘贴 Markdown 或纯文本，保留来源链接"></textarea></label>
      <small>正文与来源将发送至已配置的 DeepSeek。同日导入会保留历史版本。</small><output></output>
      <button class="primary">导入并拆解</button></form>`);
    const form = $('#pasteBrief');
    form.onsubmit = async e=>{
      e.preventDefault();
      const rawMarkdown = form.querySelector('textarea').value;
      const reportDate = form.querySelector('input').value;
      const citations = Array.from(rawMarkdown.matchAll(/(?:\[([^\]\n]+)\]\()?((?:https?):\/\/[^\s<>"）)，。；、\]]+)/gi),
        ([,title,url])=>({title,url:url.replace(/[.,;]+$/,'')}));
      const button = form.querySelector('button');
      button.disabled=true;
      button.textContent='正在保存…';
      try {
        await api('/api/news/import?async=1',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({source:'manual',pageUrl:'',capturedAt:new Date().toISOString(),reportDate,rawMarkdown,citations})});
        if (form.isConnected) $('#modal').close();
        await sync(reportDate,true);
      } catch(error) {
        form.querySelector('output').textContent=error.message;
        button.disabled=false;
        button.textContent='重新导入';
      }
    };
  }
  if (guest) return async ()=>{
    const token = ++request;
    try {
      const latest = await api('/api/shared-brief');
      if (token!==request) return;
      current = latest;
      render();
    } catch (error) {
      if (token!==request) return;
      current = null;
      render();
      brief.textContent = error.message;
    }
  };
  sourceButton.onclick = ()=>{
    remote = !remote;
    current = null;
    filter = 'all';
    displaySource();
    render();
    sync('',true);
  };
  $('#newsPaste').onclick = paste;
  const check = ()=>{if (!document.hidden && (!remote || !$('#headlines').hidden)) sync();};
  window.addEventListener('focus',check);
  document.addEventListener('visibilitychange',check);
  setInterval(()=>{if (!$('#headlines').hidden || snapshot?.pending) check();},8000);
  api('/api/news/dates?sync=1').then(meta=>{if (!request) snapshot=meta;}).catch(()=>{});
  return ()=>sync('',true);
})();
