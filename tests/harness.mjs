import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

export async function openLocalApp(t, env = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'postcannon-suite-'));
  const net = createServer();
  await new Promise(ready=>net.listen(0,'127.0.0.1',ready));
  const port = net.address().port;
  await new Promise(done=>net.close(done));
  const base = 'http://127.0.0.1:' + port;
  let child;
  let output = '';
  async function stop() {
    if (child && child.exitCode == null && !child.signalCode) {
      const done = once(child, 'exit');
      child.kill('SIGTERM');
      await done;
    }
  }
  async function start() {
    await stop();
    child = spawn(process.execPath, [resolve('server.mjs')], { env:{
      PATH:process.env.PATH, HOME:directory, TMPDIR:tmpdir(), TZ:'America/Chicago',
      POSTCANNON_CODEX:join(directory,'no-model'), DIA_PATH:join(directory,'no-browser.app'),
      ...env, PORT:String(port), POSTCANNON_DATA:directory,
    }, stdio:['ignore','pipe','pipe'] });
    child.stdout.on('data',data=>output+=data);
    child.stderr.on('data',data=>output+=data);
    for (let i=0;i<120;i++) {
      if (child.exitCode !== null) break;
      try {
        const response = await fetch(base+'/api/state',{signal:AbortSignal.timeout(1200)});
        if (response.ok) return;
      } catch { /* Server is starting. */ }
      await delay(80);
    }
    throw Error('Fixture server failed to start. '+output.slice(-1200));
  }
  t.after(async ()=>{await stop();rmSync(directory,{recursive:true,force:true});});
  await start();
  async function api(path,body,status=200) {
    const response = await fetch(base+path, body===undefined ? undefined : {
      method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json',Origin:base},
    });
    const data=await response.json();
    if (response.status!==status) throw Error(path+' returned '+response.status+' '+data.error);
    return data;
  }
  return {base,directory,api,start,stop};
}
