import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountRoute, checkAccount, instagramAccounts, publicAccounts } from '../accounts.mjs';
import { applyAccounts } from '../publishers.mjs';

test('account checks identify the correct account and fail before any submission', async t => {
  applyAccounts({
    instagram: { IG_ACCOUNT_ID: '123', IG_API_VERSION: 'v26.0', IG_TOKEN: 'sample-secret' },
    bluesky: { BSKY_HANDLE: 'demo.bsky.social', BSKY_APP_PASSWORD: 'sample-secret' },
  });
  assert.doesNotMatch(JSON.stringify(publicAccounts()), /sample-secret/);
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'expired' }, { status: 401 }));
  assert.match((await checkAccount('instagram')).message, /token/);
  assert.match((await checkAccount('bluesky')).message, /password/);
  request.mock.mockImplementation(async url => {
    if (url.endsWith('createSession')) return Response.json({ handle: 'demo', did: 'did:plc:demo', accessJwt: 'token' });
    assert.ok(!url.includes('sample-secret'));
    if (url.includes('content_publishing_limit')) return Response.json({ data: [{ quota_usage: 2 }] });
    return Response.json({ id: '123', username: 'studio' });
  });
  const bsky = await checkAccount('bluesky');
  assert.equal(bsky.handle, 'demo');
  assert.match(bsky.message, /email/);
  const instagram = await checkAccount('instagram', {}, { staging: async () => {} });
  assert.equal(instagram.handle, 'studio');
  assert.equal(instagram.status, 'ready');
  const failed = await checkAccount('instagram', {}, { staging: async () => { throw Error('denied'); } });
  assert.match(failed.message, /staging/);
  assert.equal(request.mock.calls.some(({ arguments: [url] }) => /media_publish|createRecord/.test(url)), false);
  for (const network of ['tiktok', 'x', 'reddit']) {
    const result = await checkAccount(network, { directory: '/tmp' }, {
      browser: async name => ({ message: 'Sign in to ' + name, status: 'review' }),
    });
    assert.match(result.message, new RegExp(network));
    assert.equal(result.status, 'review');
  }
});

test('Unified Login lookup returns only assigned Instagram accounts without writing settings or following foreign links', async t => {
  const credentials = { network:'instagram', IG_LOGIN:'unified', IG_TOKEN:'token-test', IG_API_VERSION:'v27.0' };
  const requested = [];
  const request = t.mock.method(globalThis,'fetch',async (url,options) => {
    const parsed = new URL(url);
    assert.equal(parsed.origin,'https://graph.facebook.com');
    assert.equal(parsed.pathname,'/v27.0/me/assigned_instagram_accounts');
    assert.equal(options.headers.Authorization,'Bearer token-test');
    assert.equal(options.redirect,'error');
    assert.equal(parsed.searchParams.has('access_token'),false);
    requested.push(parsed.searchParams.get('after'));
    if (requested.length === 1) return Response.json({
      data:[{id:'123',username:'first',token:'token-test'}],
      paging:{next:'https://unrelated.invalid/?access_token=token-test',cursors:{after:'p+/2'}},
    });
    return Response.json({data:[{id:'456',username:'next'},{id:'../other',username:'broken'}]});
  });
  let result;
  const ctx={state:{},readJson:async()=>credentials,fail(status,message){throw Object.assign(Error(message),{status});},
    send(_res,status,data){assert.equal(status,200); result=data;},save(){assert.fail();},writeAccount(){assert.fail();}};
  const req={method:'POST',headers:{host:'localhost:4376',origin:'http://localhost:4376','content-type':'application/json'}};
  const run=()=>accountRoute(req,{},'/api/accounts/instagram/lookup',ctx);
  assert.ok(await run());
  assert.deepEqual(result.accounts,[{id:'123',handle:'first'},{id:'456',handle:'next'}]);
  assert.deepEqual(requested,[null,'p+/2']);
  credentials.IG_LOGIN='other';
  await assert.rejects(run(),{status:400});
  credentials.IG_LOGIN='unified';
  req.headers.origin='https://unrelated.invalid';
  await assert.rejects(run(),{status:403});
  assert.equal(request.mock.calls.length,2);
  req.headers.origin='http://localhost:4376';
  request.mock.mockImplementation(async()=>Response.json({error:'token-test'},{status:401}));
  await assert.rejects(run(),e=>e.status===400 && !e.message.includes('token-test'));
  request.mock.mockImplementation(async()=>Response.json({data:[]}));
  await assert.rejects(run(),/tester invite/);
});

test('legacy Instagram Login offers the professional ID and recognizes the existing app-scoped ID', async t=>{
  const instagram={IG_TOKEN:'legacy-token',IG_API_VERSION:'v26.0',IG_ACCOUNT_ID:'777'};
  applyAccounts({instagram});
  assert.equal(publicAccounts().instagram.login,'instagram');
  const request = t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(new URL(url).hostname,'graph.instagram.com');
    assert.equal(options.headers.Authorization,'Bearer legacy-token');
    if (url.includes('content_publishing_limit')) return Response.json({data:[{quota_usage:2}]});
    return Response.json({data:[{id:'777',user_id:'888',username:'company'}]});
  });
  const results=await instagramAccounts(instagram);
  assert.deepEqual(results,[{id:'888',scopedId:'777',handle:'company'}]);
  assert.equal((await checkAccount('instagram',{}, {staging:async()=>{}})).status,'ready');
  assert.equal(request.mock.calls.length,3);
});
