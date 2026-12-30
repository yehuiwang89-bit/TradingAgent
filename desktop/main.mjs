import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dashboard } from './server.mjs';

const reports = join(process.env.LOCALAPPDATA, 'TradingAgent', 'reports');
await mkdir(reports, {recursive:true});
const desktopToken = randomBytes(32).toString('hex');
const command = [process.execPath, fileURLToPath(new URL('./cli/dist/cli/main.js', import.meta.url))];
// Reuse per-run CLI isolation. Reports persist outside the installation directory.
const server = dashboard(reports, {guest:true, command, desktopToken});
server.listen(0, '127.0.0.1', () => {
  process.stdout.write(server.address().port + ' ' + desktopToken + '\n');
});
// Closing the window stops new requests. An accepted job can finish writing its report.
process.stdin.resume();
process.stdin.once('end', () => server.close());
