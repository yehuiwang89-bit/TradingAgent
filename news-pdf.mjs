import { writeFile, rename, unlink } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html:false, breaks:true }).disable(['image']);
const limit = 32*1024*1024;
const documentUrl = 'https://report.invalid/';
const escape = value=>md.utils.escapeHtml(value);

// Print the report itself, never the model's summary. Do not load the user's browser profile.
function textDocument({reportDate,rawMarkdown,citations}) {
  const sources = citations.map(c=>`<li><a href="${escape(c.url)}">${escape(c.title)}</a></li>`).join('');
  return `<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><title>Gemini · ${reportDate}</title>
    <style>@page{size:A4;margin:17mm}body{color:#151821;font:14px/1.8 "Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
    h1,h2,h3{line-height:1.4;break-after:avoid}a{color:#245682}table{border-collapse:collapse;width:100%}
    td,th{border:1px solid #ccc;padding:4px}pre{white-space:pre-wrap}tr{break-inside:avoid}small{color:#666}</style>
    <small>Gemini · ${reportDate} · 同步正文打印版</small>${md.render(rawMarkdown)}
    ${sources?'<h2>来源</h2><ol>'+sources+'</ol>':''}</html>`;
}

async function printDocument(html) {
  let browser;
  for (const channel of ['chrome','msedge']) {
    try {
      browser = await chromium.launch({channel,chromiumSandbox:true,timeout:12000});
      break;
    } catch {}
  }
  if (!browser) throw new Error('Browser unavailable');
  try {
    const page = await browser.newPage({javaScriptEnabled:false,serviceWorkers:'block',acceptDownloads:false});
    const headers = {
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'",
      'Referrer-Policy':'no-referrer'
    };
    // Even navigations and nested frames cannot contact external or local services.
    let served = false;
    await page.route('**/*', route=>{
      if (!served && route.request().url()===documentUrl && route.request().isNavigationRequest()) {
        served = true;
        return route.fulfill({contentType:'text/html; charset=utf-8',headers,body:html});
      }
      return route.abort();
    });
    await page.emulateMedia({media:'print'});
    await page.goto(documentUrl,{timeout:15000});
    await page.evaluate(async ()=>{ await document.fonts.ready; });
    if (!(await page.locator('body').innerText()).trim()) throw new Error('Empty document');
    const timeout = setTimeout(()=>browser.close().catch(()=>{}),30000);
    try {
      return await page.pdf({format:'A4',printBackground:true,preferCSSPageSize:true});
    } finally { clearTimeout(timeout); }
  } finally { await browser.close(); }
}

export function validPdf(bytes) {
  return bytes.length<=limit && bytes.subarray(0,5).toString()==='%PDF-' && bytes.subarray(-1024).includes('%%EOF');
}

export async function archivePdf(path, source, report) {
  const {kind,content} = source;
  let bytes;
  if (kind==='original') {
    bytes = Buffer.from(content,'base64');
  } else {
    bytes = await printDocument(kind==='canvas'?content:textDocument(report));
  }
  if (!validPdf(bytes)) throw new Error('Invalid PDF');
  const temp = path+'.tmp';
  try {
    await writeFile(temp,bytes,{flag:'wx',mode:0o600});
    await rename(temp,path);
  } finally { await unlink(temp).catch(()=>{}); }
  return kind;
}
