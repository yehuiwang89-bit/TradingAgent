import {randomBytes} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {analysisTasks} from './analysis.mjs';

const token = () => randomBytes(32).toString('hex');
const lifetime = 24*60*60*1000;

// This service never serves the owner's reports or uses the owner's credentials.
export function guestSessions(options = {}) {
  const root = mkdtempSync(join(tmpdir(),'ta-visitors-'));
  const invite = token();
  const sessions = new Map();
  let origin;
  function session(req) {
    const id = req.headers.cookie?.match(/(?:^|;\s*)__Host-ta=([a-f0-9]{64})(?:;|$)/)?.[1];
    const user = sessions.get(id);
    if (user && Date.now() < user.expires) return user;
  }
  const cleanup = setInterval(()=>{
    for (const [id,user] of sessions) {
      if (Date.now() < user.expires || user.tasks.get()?.status === 'running') continue;
      try {
        rmSync(user.dir,{recursive:true,force:true});
        sessions.delete(id);
      } catch { /* Retry after a file lock is released. */ }
    }
  },60000).unref();
  return {
    session,
    publish(url) {
      const target = new URL(url);
      if (target.protocol !== 'https:') throw new Error('分享入口需要 HTTPS');
      origin = target.origin;
      return origin+'/#'+invite;
    },
    accept(req) {
      if (!origin || 'https://'+req.headers.host !== origin) return false;
      if (req.headers['x-forwarded-proto'] !== 'https') return false;
      return req.method==='GET' && !req.headers.origin || req.headers.origin === origin;
    },
    enter(req,res,send) {
      if (session(req)) return send(200,{ok:true});
      if (req.headers['x-invite']!==invite)
        return send(403,{error:'需要完整的访客链接，请向分享者索取。'});
      if (sessions.size>=32) return send(429,{error:'临时访客人数已满，请稍后重试。'});
      const id = token();
      const dir = mkdtempSync(join(root,'guest-'));
      const tasks = analysisTasks(dir,{...options,guest:true});
      sessions.set(id,{dir,tasks,expires:Date.now()+lifetime,requests:[]});
      res.setHeader('Set-Cookie','__Host-ta='+id+'; Path=/; HttpOnly; Secure; SameSite=Strict');
      return send(200,{ok:true});
    },
    allow(visitor) {
      const now = Date.now();
      if (now >= visitor.expires) return false;
      if ([...sessions.values()].filter(s=>s.tasks.get()?.status==='running').length>=3) return false;
      visitor.requests = visitor.requests.filter(t=>now-t<60000);
      if (visitor.requests.length>=5) return false;
      visitor.requests.push(now);
      return true;
    },
    close() {
      clearInterval(cleanup);
      sessions.clear();
      rmSync(root,{recursive:true,force:true,maxRetries:3});
    }
  };
}
