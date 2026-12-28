import { revision } from '../public/policy.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { openStore } from '../storage.mjs';
import { createWorkers, transition } from '../workers.mjs';

function fixture(t, ...networks) {
  const directory = mkdtempSync(join(tmpdir(), 'postcannon-workers-'));
  t.after(() => rmSync(directory, {recursive:true,force:true}));
  const db = openStore(directory);
  const post = { id:randomUUID(), due:new Date(0).toISOString(), targets:networks.map(network=>({network,status:'scheduled',policy:{revision,promotion:'none',ai:'none',reviewed:true}})) };
  db.state.posts.push(post);
  db.save();
  return { db, directory, post, options:{ configured:{instagram:true,bluesky:true}, identity:()=> 'demo' }};
}
test('Instagram review stays manual after restart with direct credentials, while Bluesky sends independently', async t=>{
  const { db, directory, post, options } = fixture(t, 'instagram','bluesky');
  post.targets[0].delivery='dia';
  db.state.instagramDelivery='direct';
  db.save();
  db.close();
  const app=openStore(directory);
  const calls=[];
  const workers=createWorkers(app,{...options, stage:()=>calls.push('staged'), publishers:{
    async instagram(){ calls.push('instagram'); },
    async bluesky({submit}){ calls.push('bluesky'); submit(); return {remoteId:'done'}; },
  }});
  workers.recover();
  await Promise.all(workers.tick());
  await Promise.all(workers.tick());
  assert.deepEqual(calls,['bluesky']);
  assert.deepEqual(app.state.posts[0].targets.map(t=>t.status),['ready','published']);
  app.close();
});

test('a stalled Instagram delivery allows Bluesky and browser tasks through and cannot be double claimed', async t=>{
  const { db, post, options } = fixture(t, 'instagram','bluesky','x');
  const [ig, bs, x] = post.targets;
  const blocked = Promise.withResolvers();
  const called = [];
  const workers = createWorkers(db, { ...options, publishers: {
    async instagram({submit}) { called.push('instagram'); await blocked.promise; submit(); return {remoteId:'ig'}; },
    async bluesky({submit}) { called.push('bluesky'); submit(); return {remoteId:'bs'}; },
  }});
  const tasks = workers.tick();
  workers.tick();
  assert.equal(x.status,'ready');
  await tasks[1];
  assert.equal(bs.status,'published');
  assert.equal(ig.status,'uploading');
  blocked.resolve();
  await Promise.all(tasks);
  assert.equal(ig.status,'published');
  await Promise.all(workers.tick());
  assert.deepEqual(called,['instagram','bluesky']);
  db.close();
});
test('unknown submissions survive restart and require verification, explicit retry leaves successes alone',async t=>{
  const {db, directory, post, options} = fixture(t,'instagram','bluesky','reddit');
  const [ig,bs,x] = post.targets;
  transition(post, ig, 'submitting');
  transition(post, bs, 'published');
  bs.remoteId = 'already-sent';
  transition(post, x, 'uploading');
  db.save();
  db.close();
  const app = openStore(directory);
  let submissions = 0;
  const workers = createWorkers(app, { ...options, publishers:{
    async instagram({submit}) { submissions++; submit(); throw Error('timeout'); },
    async bluesky() { assert.fail('published twice'); },
  }});
  workers.recover();
  await Promise.all(workers.tick());
  const saved = app.state.posts[0];
  assert.deepEqual(saved.targets.map(t=>t.status), ['verify','published','ready']);
  assert.equal(submissions,0);
  transition(saved, saved.targets[0], 'scheduled');
  await Promise.all(workers.tick());
  await Promise.all(workers.tick());
  assert.equal(submissions,1);
  assert.equal(saved.targets[0].status,'verify');
  assert.equal(saved.targets[1].remoteId,'already-sent');
  app.close();
});
test('staging cleanup survives a failed upload and restart with no re-publish',async t=>{
  const {db, directory, post, options} = fixture(t,'instagram');
  const [ig] = post.targets;
  const workers = createWorkers(db,{...options, stage:async()=>{throw Error('upload interrupted');},
    remove:async()=>{throw Error('offline');}, publishers:{ async instagram({stage}) {await stage({type:'image/jpeg'});} }});
  await Promise.all(workers.tick());
  assert.equal(ig.status,'failed');
  assert.equal(db.state.pendingRemoval.length,1);
  const id = ig.cleanupPending;
  db.close();
  const app = openStore(directory);
  const removed = [];
  const restarted = createWorkers(app,{...options,remove:async id=>removed.push(id)});
  restarted.recover();
  await Promise.all(restarted.tick());
  assert.deepEqual(removed,[id]);
  assert.deepEqual(app.state.pendingRemoval,[]);
  assert.equal(app.state.posts[0].targets[0].status,'failed');
  app.close();
});
test('account change fails closed and a rejection can be retried without resending another target',async t=>{
  const {db,post,options} = fixture(t,'instagram','bluesky');
  post.targets[0].accountId = 'other';
  let sends=0;
  const workers = createWorkers(db,{...options,publishers:{
    async instagram({submit}) { submit(); return {remoteId:'ig'}; },
    async bluesky({submit}) { submit(); sends++; return {remoteId:'bs'}; },
  }});
  await Promise.all(workers.tick());
  assert.equal(post.targets[0].status,'failed');
  assert.ok(post.targets[0].authentication);
  post.targets[0].accountId='demo';
  transition(post,post.targets[0],'scheduled');
  await Promise.all(workers.tick());
  assert.equal(sends,1);
  assert.equal(post.targets[0].status,'published');
  db.close();
});
