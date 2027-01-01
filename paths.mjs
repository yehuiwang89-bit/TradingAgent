import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const appDir = import.meta.dirname;
const local = process.env.LOCALAPPDATA || join(homedir(), '.config');
export const isDesktop = process.env.TRADINGAGENTS_DESKTOP === '1';
export const dataDir = resolve(process.env.DATA_DIR || (!isDesktop && process.argv.includes('--project-data')
  ? appDir : join(local, isDesktop ? 'TradingAgents' : 'TradingAgents-Web')));
export const envFile = join(dataDir, '.env');

function inside(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

async function info(path) {
  try { return await lstat(path); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}

// Never follow junctions or replace an existing setting, even after an interrupted migration.
async function copyMissing(from, to) {
  const stat = await info(from);
  if (!stat || stat.isSymbolicLink() || inside(from,to)) return;
  const target = await info(to);
  if (target?.isSymbolicLink()) throw new Error('迁移目标不能是链接');
  if (stat.isDirectory()) {
    await mkdir(to, {recursive:true});
    for (const name of await readdir(from)) {
      if (!name.startsWith('.cli-')) await copyMissing(join(from,name),join(to,name));
    }
  } else if (stat.isFile() && !target) {
    await mkdir(resolve(to,'..'), {recursive:true});
    await copyFile(from,to,constants.COPYFILE_EXCL);
    await utimes(to,stat.atime,stat.mtime);
  }
}

export async function initializeData(root=dataDir, sources = isDesktop
  ? [join(local,'TradingAgent'),appDir,resolve(appDir,'..')] : [appDir]) {
  if (isDesktop) {
    await mkdir(root,{recursive:true});
    const install = await realpath(resolve(appDir,'..'));
    const location = await realpath(root);
    if (inside(install,location) || inside(location,install))
      throw new Error('桌面应用与用户数据目录必须分离');
  }
  for (const name of ['reports','data','logs']) await mkdir(join(root,name),{recursive:true,mode:0o700});
  const marker = join(root,'.migrated');
  if (!await info(marker)) {
    for (const src of sources) {
      for (const name of ['.env','deepseek.bin','light','red-up','sources','logs','reports'])
        await copyMissing(join(src,name),join(root,name));
      for (const name of ['watchlist.json','news_briefs']) {
        for (const folder of ['data','reports/data','reports', '']) {
          await copyMissing(join(src,folder,name),join(root,'data',name));
        }
      }
    }
    if (!isDesktop && !process.env.DATA_DIR) await copyMissing(join(local,'TradingAgent','sources'),join(root,'sources'));
    await writeFile(marker,new Date().toISOString()+'\n',{flag:'wx'});
  }
  return join(root,'reports');
}
