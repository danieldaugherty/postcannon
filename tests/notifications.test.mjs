import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertsFor, route } from '../notifications.mjs';
import { transition } from '../workers.mjs';

test('pending actions track authentication, uncertainty and manual review without repeating after polling or restart', async () => {
  const post = {id:'post',title:'Demo',due:new Date().toISOString(),targets:[
    {network:'bluesky',status:'failed',authentication:true},
    {network:'instagram',status:'verify'},
    {network:'reddit',status:'ready'},
    {network:'tiktok',status:'published'},
    {network:'x',status:'scheduled'},
  ]};
  const state = {posts:[post]};
  const alerts = alertsFor(state);
  assert.equal(alerts.length,3);
  assert.match(alerts.find(a=>a.network==='bluesky').text,/sign-in/);
  const ids = alerts.map(a=>a.id);
  const calls = [];
  const ctx = {state,readJson:async()=>({ids}),send:(_res,_code,data)=>calls.push(data.ids),save:()=>{}};
  const action = name=>route({method:'POST'}, {}, '/api/alerts/'+name, ctx);
  await Promise.all([action('claim'),action('claim')]);
  assert.deepEqual(calls,[ids,[]]);
  await action('read');
  ctx.state=JSON.parse(JSON.stringify(state));
  await action('claim');
  assert.deepEqual(calls.at(-1),[]);
  assert.ok(alertsFor(ctx.state).every(a=>a.claimed && a.read));
  const current=ctx.state.posts[0];
  transition(current,current.targets[2],'published');
  transition(current,current.targets[0],'scheduled');
  assert.equal(alertsFor(ctx.state).length,1);
  transition(current,current.targets[0],'failed');
  assert.equal(alertsFor(ctx.state).filter(a=>!a.read).length,1);
});
