import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { configuration, domain, launch, plist } from '../service.mjs';

async function freePort() {
  const net = createServer();
  await new Promise(resolve=>net.listen(0,'127.0.0.1',resolve));
  const port = net.address().port;
  await new Promise(resolve=>net.close(resolve));
  return port;
}

test('macOS login configuration keeps secrets and data out of the property list', {skip:process.platform!=='darwin'}, () => {
  const config = configuration();
  assert.equal(config.RunAtLoad,true);
  assert.equal(config.KeepAlive.SuccessfulExit,false);
  const xml = plist(config);
  assert.doesNotMatch(xml,/IG_TOKEN|BSKY_APP_PASSWORD/);
  assert.match(xml,/node-runtime/);
  assert.match(xml,/RunAtLoad/);
});

test('independent launchd job, kill and login reload recover one overdue review and one notification',
  {skip:process.platform!=='darwin' || process.env.POSTCANNON_TEST_SERVICE!=='1', timeout:65000}, async t=>{
  const logs = mkdtempSync(join(tmpdir(),'postcannon-login-'));
  const label = 'local.postcannon.test.'+randomUUID();
  const service = domain()+'/'+label;
  const file = join(logs,label+'.plist');
  const port = await freePort();
  const base = 'http://127.0.0.1:'+port;
  const config = configuration({label,logs,env:{PORT:String(port),POSTCANNON_DATA:logs}});
  config.ProgramArguments = config.ProgramArguments.filter(a=>!a.includes('env-file'));
  config.ThrottleInterval = 2;
  writeFileSync(file,plist(config),{mode:0o600});
  const post = {id:randomUUID(),title:'Fixture',due:new Date(Date.now()-5000).toISOString(),
    targets:[{network:'x',caption:'Review',status:'scheduled'}]};
  writeFileSync(join(logs,'posts.json'),JSON.stringify({posts:[post],drafts:[],assets:{}}));
  t.after(()=>{launch('bootout',service);rmSync(logs,{recursive:true,force:true});});
  function run(...args) {
    const r=launch(...args);
    assert.equal(r.status,0,r.stderr);
  }
  async function ready(previous) {
    for (let i=0;i<80;i++) {
      try {
        const response = await fetch(base+'/api/state',{signal:AbortSignal.timeout(1200)});
        const data = await response.json();
        const etag = response.headers.get('etag')?.split('-').slice(0,-1).join('-');
        if (etag && previous !== etag && data.alerts?.length === 1) return {data,etag};
      } catch { /* wait for launchd */ }
      await delay(160);
    }
    assert.fail('Server did not start. '+readFileSync(config.StandardErrorPath,'utf8').slice(-700));
  }
  run('bootstrap',domain(),file);
  let result = await ready();
  const {id} = result.data.alerts[0];
  const claim = async ()=>(await (await fetch(base+'/api/alerts/claim',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({ids:[id]})})).json()).ids;
  const claims = await Promise.all([claim(),claim()]);
  assert.deepEqual(claims.flat(),[id]);
  run('kickstart','-k',service);
  result = await ready(result.etag);
  assert.deepEqual(await claim(),[]);
  run('bootout',service);
  await delay(700);
  run('bootstrap',domain(),file);
  result = await ready(result.etag);
  assert.equal(result.data.posts.length,1);
  assert.equal(result.data.posts[0].targets[0].events.length,1);
  assert.equal(result.data.alerts[0].id,id);
  assert.deepEqual(await claim(),[]);
});
