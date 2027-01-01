if (desktop) {
  const gear = $('#rail [aria-controls=settings]');
  const badge = $('#updateBadge');
  const check = $('#checkUpdate');
  const apply = $('#applyUpdate');
  const feed = $('#feed');
  const status = text => { $('#updateStatus').textContent = text; };
  const post = (action,data={}) => api('/api/system/'+action,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)
  });
  let release, automatic;
  function busy(value) {
    check.disabled = apply.disabled = feed.disabled = $('#feedForm button').disabled = value;
  }
  function notice(text) {
    const toast = $('#updateToast');
    toast.textContent = text;
    toast.hidden = false;
    setTimeout(()=>{toast.hidden=true;},6000);
  }
  function display(result) {
    release = result?.hasUpdate ? result : null;
    gear.classList.toggle('has-update',!!release);
    badge.hidden = $('#releaseInfo').hidden = !release;
    if (!release) return;
    badge.textContent = '有新版本 v'+release.latestVersion;
    $('#updateNotes').replaceChildren(...release.notes.map(text=>{
      const li = document.createElement('li');
      li.textContent = text;
      return li;
    }));
    apply.hidden = release.requiresFullInstaller;
    $('#installer').hidden = !apply.hidden;
    if (apply.hidden) $('#installer').href = release.installerUrl;
    status(badge.textContent + (apply.hidden ? ' · 需升级桌面外壳，请下载完整安装包' : ''));
  }
  async function refresh(silent=false) {
    clearTimeout(automatic);
    if (check.disabled) return;
    busy(true);
    if (!silent) status('正在检查更新…');
    try {
      display(await api('/api/system/check-update'));
      if (!release) status('已是最新版本');
    } catch(e) {
      if (!silent) status(e.message);
    } finally { busy(false); }
  }
  badge.onclick = ()=>{
    showPage('settings');
    $('#updates').scrollIntoView({block:'center'});
    check.focus({preventScroll:true});
  };
  check.onclick = ()=>refresh();
  $('#copyPath').onclick = async ()=>{
    try { await navigator.clipboard.writeText($('#dataPath').textContent); notice('已复制用户数据目录'); }
    catch { notice('请选中路径手动复制'); }
  };
  $('#feedForm').onsubmit = async event=>{
    event.preventDefault();
    clearTimeout(automatic);
    busy(true);
    try {
      const saved = await post('update-source',{url:feed.value});
      feed.value = saved.updateFeedUrl;
      display(null);
      status('更新源已保存，请重新检查更新');
    } catch(e) { status(e.message); }
    finally { busy(false); }
  };
  apply.onclick = async ()=>{
    const version=release.latestVersion;
    busy(true);
    status('下载中…');
    const timer=setInterval(async ()=>{
      try {
        const {phase}=await api('/api/system/update-status');
        if (phase==='verifying') status('校验完整性并解压…');
      } catch {}
    },250);
    try {
      await post('apply-update',{version,sha256:release.sha256});
      status('正在重启应用…');
      // A native restart creates a fresh WebView. Also recover if this page survives.
      const retry=setInterval(async ()=>{
        try {
          const current=await api('/api/system/version');
          if (current.version===version) location.reload();
        } catch {}
      },1000);
      setTimeout(()=>{clearInterval(retry);status('重启等待超时，请查看 logs/updater.log。');},60000);
    } catch(e) { status(e.message); busy(false); }
    finally { clearInterval(timer); }
  };
  (async ()=>{
    const info = await api('/api/system/version');
    if (!info.isDesktop) return;
    $('#versionInfo').textContent = '当前 v'+info.version+'  ·  外壳 v'+info.shellVersion;
    $('#dataPath').textContent = info.dataDir;
    feed.value = info.updateFeedUrl;
    $('#updates').hidden = false;
    const ready=await post('update-ready');
    if (ready.updated) notice('已成功更新至 v'+info.version);
    if (ready.rollback) notice('更新失败，已恢复旧版本。请查看 logs/updater.log');
    automatic = setTimeout(()=>refresh(true),3000);
  })().catch(()=>notice('无法读取应用版本，请检查本地服务。'));
}
