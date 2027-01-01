import { randomBytes } from 'node:crypto';
import { dataDir, initializeData } from './paths.mjs';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { dashboard } from './server.mjs';
import { cloudNews } from './cloud-news.mjs';

const reports = await initializeData();
const desktopToken = randomBytes(32).toString('hex');
const command = [process.execPath, fileURLToPath(new URL('./cli/dist/cli/main.js', import.meta.url))];
// Reuse per-run CLI isolation. Reports persist outside the installation directory.
// Only the native parent can supply the saved key through this private pipe.
let savedKey = '';
createInterface({input:process.stdin}).on('line', line=>{ savedKey = line.trim(); });
const server = dashboard(reports, {guest:true, command, desktopToken, cloud:cloudNews(), newsKey:()=>savedKey, restart(){
  process.stdout.write('restarting\n');
  server.close();
  server.closeIdleConnections();
}});
server.once('error', error=>{
  if (!('code' in error) || error.code!=='EADDRINUSE') throw error;
  server.listen(0, '127.0.0.1');
});
server.listen(Number(process.env.TRADINGAGENT_PORT || 8767), '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address==='string') throw new Error('未取得本机服务端口');
  process.stdout.write(address.port + ' ' + desktopToken + ' ' + Buffer.from(dataDir).toString('base64') + '\n');
});
// Closing the window stops new requests. An accepted job can finish writing its report.
process.stdin.resume();
process.stdin.once('end', () => server.close());
