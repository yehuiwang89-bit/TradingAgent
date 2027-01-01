import {spawn} from 'node:child_process';
import {existsSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {dashboard} from './server.mjs';
import {guestSessions} from './guests.mjs';
import {join} from 'node:path';
import {dataDir} from './paths.mjs';

const output = fileURLToPath(new URL('分享链接.txt',import.meta.url));
if (process.argv.includes('--stop')) {
  if (existsSync(output)) unlinkSync(output);
  console.log('已请求关闭分享。');
  process.exit(0);
}
if (existsSync(output)) {
  console.error('已有分享链接。请先运行 npm run unshare，再启动新分享。');
  process.exit(1);
}
const guests = guestSessions();
const sharedNewsDir = join(process.env.DATA_DIR || !process.env.LOCALAPPDATA
  ? dataDir : join(process.env.LOCALAPPDATA,'TradingAgents'), 'data','news_briefs');
const server = dashboard(null,{guests,sharedNewsDir});
let tunnel, link, stopped = false;
function ownsLink() {
  return link && existsSync(output) && readFileSync(output,'utf8').trim()===link;
}
function stop(failure) {
  if (stopped) return;
  stopped = true;
  if (failure) console.error(failure);
  if (ownsLink()) unlinkSync(output);
  tunnel?.kill();
  server.close();
  server.closeAllConnections();
  guests.close();
  process.exitCode = failure ? 1 : 0;
}
process.on('SIGINT',()=>stop());
process.on('SIGTERM',()=>stop());
const startup = setTimeout(()=>stop('未能建立隧道，请稍后重试。'),65000).unref();
server.listen(0,'127.0.0.1',()=>{
  const address = server.address();
  if (!address || typeof address==='string') return stop('未取得本地服务端口');
  const port = address.port;
  const cloudflare = process.argv.includes('--cloudflare');
  const program = cloudflare ? 'cloudflared' : 'ssh';
  const args = cloudflare ? ['tunnel','--no-autoupdate','--protocol','http2','--url','http://127.0.0.1:'+port] :
    ['-F','none','-T','-o','BatchMode=yes','-o','IdentityFile=none','-o','IdentityAgent=none',
      '-o','PreferredAuthentications=none','-o','StrictHostKeyChecking=yes','-o','HostKeyAlgorithms=ssh-ed25519',
      '-o','UserKnownHostsFile=localhost-run.known_hosts','-o','ExitOnForwardFailure=yes',
      '-o','ServerAliveInterval=20','-o','ServerAliveCountMax=3','-o','ConnectTimeout=15',
      '-R','80:127.0.0.1:'+port,'nokey@localhost.run','--','--inject-http-proxy-headers'];
  tunnel = spawn(program,args,{cwd:fileURLToPath(new URL('.',import.meta.url)),windowsHide:true,stdio:['ignore','pipe','pipe']});
  tunnel.on('error',()=>stop('无法启动 '+program+'，请确认已安装。'));
  tunnel.on('close',()=>stop('隧道已断开，分享已关闭。'));
  let origin;
  function onMessage(message) {
    if (stopped) return;
    if (/429 Too Many Requests|error code: 1015/i.test(message)) return stop('Cloudflare 暂时限流，请稍后重试。');
    if (cloudflare) {
      origin ??= message.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
      if (!origin || link || !message.includes('Registered tunnel connection')) return;
    } else {
      if (message.includes('Welcome to localhost.run')) console.log('已连接到临时隧道服务。');
      const next = message.match(/https:\/\/[a-z0-9-]+\.(?:app\.)?lhr\.life\b/i)?.[0];
      if (!next || next === origin) return;
      if (link && !ownsLink()) return stop();
      origin = next;
    }
    clearTimeout(startup);
    const rotated = !!link;
    link = guests.publish(origin);
    if (!rotated) console.log('持有完整链接的访客可只读查看最新一期晨报和情报流，后续更新也会公开给他们。');
    writeFileSync(output,link+'\n',{flag:rotated?'w':'wx',mode:0o600});
    if (rotated) return console.log('临时域名已变更，请重新复制“分享链接.txt”。');
    console.log('访客服务已启动，请复制“分享链接.txt”中的完整链接给朋友。按 Ctrl+C 或运行 npm run unshare 停止。');
    setInterval(()=>{ if (!ownsLink()) stop(); },1000).unref();
  }
  for (const input of [tunnel.stderr,tunnel.stdout])
    createInterface({input,crlfDelay:Infinity}).on('line',onMessage);
});
