from pathlib import Path
from playwright.sync_api import sync_playwright
import struct
root=Path(__file__).resolve().parent
out=root.parent/'dist'
out.mkdir(exist_ok=True)
svg=(root/'logo.svg').read_text(encoding='utf8')
sizes=[16,20,24,32,40,48,64,96,128,256]
with sync_playwright() as p:
    browser=p.chromium.launch(channel='chrome')
    page=browser.new_page(viewport={'width':640,'height':324})
    page.set_content('<style>body{margin:0}svg{display:block}</style>'+svg)
    images=[]
    for size in sizes:
        page.locator('svg').evaluate('(e,n)=>e.style.width=n+"px"',size)
        images.append(page.locator('svg').screenshot(omit_background=True))
    with (out/'TradingAgent.ico').open('wb') as f:
        f.write(struct.pack('<HHH',0,1,len(sizes)))
        offset=6+16*len(sizes)
        for n,b in zip(sizes,images):
            f.write(struct.pack('<BBBBHHII',n%256,n%256,0,0,1,32,len(b),offset))
            offset+=len(b)
        f.write(b''.join(images))
    page.set_content('''<style>
        body{background:#101115;margin:0;display:flex;align-items:center;height:100vh;color:#f7f8fc;font:22px 'Segoe UI',sans-serif}
        main{width:316px;display:grid;justify-items:center;gap:14px} main svg{width:200px}
        section{flex:1}div{height:162px;display:flex;justify-content:center;gap:34px;align-items:center}div+div{background:#ecf0f6}
        div svg:nth-child(1){width:64px}div svg:nth-child(2){width:40px}div svg:nth-child(3){width:24px}div svg:last-child{width:16px}
        </style><main>'''+svg+'<b>TradingAgent</b></main><section>'+('<div>'+svg*4+'</div>')*2+'</section>')
    page.screenshot(path=str(out/'TradingAgent-preview.png'))
    browser.close()
