import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishers, applyAccounts } from '../publishers.mjs';

applyAccounts({
  instagram: { IG_ACCOUNT_ID:'123', IG_TOKEN:'ig-credential', IG_API_VERSION:'v26.0' },
  bluesky: { BSKY_HANDLE:'demo.bsky.social', BSKY_APP_PASSWORD:'bsky-credential' },
});
const target = { caption:'A new draft', alt:'A city skyline', coverMs: 1400 };
for (const type of ['image/jpeg','video/mp4']) {
  test('Instagram ' + type + ' waits for ingest, deletes staging, submits once and saves the ID before link lookup', async t => {
    const events = [];
    t.mock.method(globalThis, 'fetch', async (href, options) => {
      const url = new URL(href);
      assert.equal(options.headers.Authorization, 'Bearer ig-credential');
      assert.equal(url.hostname, 'graph.instagram.com');
      events.push(url.pathname.split('/').at(-1));
      if (url.pathname.endsWith('/media')) {
        assert.equal(options.body.get(type === 'video/mp4' ? 'video_url' : 'image_url'), 'https://test.invalid/staged');
        assert.equal(options.body.get('thumb_offset'), type === 'video/mp4' ? '1400' : null);
        return Response.json({id:'ingest'});
      }
      if (url.pathname.endsWith('/ingest')) return Response.json({status_code:'FINISHED'});
      if (url.pathname.endsWith('/media_publish')) {
        assert.equal(options.body.get('creation_id'), 'ingest');
        return Response.json({id:'published-id'});
      }
      return Response.json({permalink:'https://www.instagram.com/p/example/'});
    });
    const result = await publishers.instagram({target, asset:{type},
      async stage() { events.push('stage'); return 'https://test.invalid/staged'; },
      async cleanup(){events.push('cleanup');}, submit(){events.push('submit');},
      published(info){events.push('saved-' + info.remoteId);},
    });
    assert.deepEqual(events, ['stage','media','ingest','cleanup','submit','media_publish','saved-published-id','published-id']);
    assert.deepEqual(result, {remoteId:'published-id',url:'https://www.instagram.com/p/example/'});
  });
}
test('Instagram rejected credentials are actionable and never echo secrets', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({error:{code:190,message:'ig-credential'}},{status:400}));
  await assert.rejects(publishers.instagram({target,asset:{type:'image/jpeg'},stage:()=>'test',submit:()=>assert.fail()}),
    error => error.authentication && error.rejected && !error.message.includes('credential'));
});

const did = 'did:plc:demo';
const session = { did, accessJwt:'jwt', emailConfirmed:true,
  didDoc: { service: [{id:'#atproto_pds',serviceEndpoint:'https://pds.invalid'}] } };
for (const mode of ['text','image','video','processed','failed']) {
  test('Bluesky ' + mode + ' processing, record and link', async t => {
    const dir = mkdtempSync(join(tmpdir(),'postcannon-adapter-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const path = join(dir, 'fixture');
    writeFileSync(path, 'media');
    const asset = mode === 'text' ? undefined : { path, type:mode==='image'?'image/jpeg':'video/mp4' };
    const events = [];
    const blob = {ref:'fixture'};
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      const op = new URL(url).pathname.split('.').at(-1);
      events.push(op);
      if (op === 'createSession') return Response.json(session);
      if (op === 'getServiceAuth') {
        assert.equal(new URL(url).searchParams.get('aud'), 'did:web:pds.invalid');
        return Response.json({token:'video-auth'});
      }
      if (op === 'uploadBlob' || op === 'uploadVideo') {
        assert.equal(await options.body.text(), 'media');
        if (op === 'uploadBlob') return Response.json({blob});
        assert.equal(options.headers.Authorization, 'Bearer video-auth');
        if (mode === 'processed') return Response.json({error:'already_exists',jobId:'j1',did},{status:409});
        return Response.json({jobStatus:{jobId:'j1',state:'JOB_STATE_CREATED'}});
      }
      if (op === 'getJobStatus') return Response.json({jobStatus:mode==='failed' ?
        {state:'JOB_STATE_FAILED',message:'processing failed'} : {state:'JOB_STATE_COMPLETED',blob}});
      assert.equal(op,'createRecord');
      const {record} = JSON.parse(options.body);
      assert.equal(record.text,target.caption);
      if (mode === 'text') assert.equal(record.embed, undefined);
      else if (mode === 'image') assert.deepEqual(record.embed.images[0],{image:blob,alt:target.alt});
      else assert.deepEqual(record.embed.video,blob);
      return Response.json({uri:'at://' + did + '/app.bsky.feed.post/abc'});
    });
    const publish = publishers.bluesky({target,asset,submit:()=>events.push('submit')});
    if (mode === 'failed') {
      await assert.rejects(publish,/processing failed/);
      assert.ok(!events.includes('submit'));
    } else {
      const result = await publish;
      assert.equal(result.url, 'https://bsky.app/profile/' + did + '/post/abc');
      assert.match(result.remoteId,/\/abc$/);
      assert.deepEqual(events.slice(-2),['submit','createRecord']);
      assert.equal(events.filter(e=>e==='createRecord').length,1);
    }
  });
}
