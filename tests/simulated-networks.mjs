// Loaded into the disposable test server only. Never fall back to external I/O.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const root = process.env.POSTCANNON_FAKE_SERVICES;
assert.ok(root && process.env.POSTCANNON_DATA !== 'data');
const events = join(root, 'events');
const note = name => appendFileSync(events, name + '\n');
const staged = new Map();
const did = 'did:plc:demo';
let seq = 0;

globalThis.fetch = async (url, { headers = {}, body } = {}) => {
  const parsed = new URL(url);
  const op = parsed.pathname.split('/').at(-1);
  const json = data => Response.json(data);
  if (parsed.hostname === 'storage.googleapis.com') {
    note('download-check');
    return new Response(readFileSync(join(root, basename(parsed.pathname))));
  }
  if (['graph.instagram.com','graph.facebook.com'].includes(parsed.hostname)) {
    const unified = parsed.hostname === 'graph.facebook.com';
    assert.equal(headers.Authorization, unified ? 'Bearer demo-unified-private' : 'Bearer demo-ig-private');
    assert.equal(parsed.searchParams.has('access_token'), false);
    if (unified && op === 'assigned_instagram_accounts') {
      assert.equal(parsed.pathname, '/v27.0/me/assigned_instagram_accounts');
      return json({ data: [{id:'45678',username:'other'}, {id:'123456',username:'notebook'}] });
    }
    if (unified && ['content_publishing_limit','media','media_publish'].includes(op)) {
      assert.equal(parsed.pathname, '/v27.0/123456/' + op);
    }
    if (unified && op === 'me') throw Error('System user is not an Instagram account');
    if (op === 'me') return json({ id: '123456', username: 'notebook' });
    if (op === 'content_publishing_limit') return json({ data: [{ quota_usage: 0, config: { quota_total: 20 } }] });
    if (op === 'media') {
      const video = body.get('media_type') === 'REELS';
      const file = basename(new URL(body.get(video ? 'video_url' : 'image_url')).pathname);
      const bytes = readFileSync(join(root, file));
      if (video) assert.equal(bytes.toString('ascii', 4, 8), 'ftyp');
      else assert.equal(bytes.readUInt16BE(0), 0xffd8);
      assert.ok(body.get('caption'));
      const id = 'container-' + file;
      staged.set(id, file);
      note('ingest-' + (video ? 'mp4' : 'jpeg'));
      return json({ id });
    }
    if (staged.has(op)) {
      assert.ok(existsSync(join(root, staged.get(op))));
      note('finished');
      return json({ status_code: 'FINISHED' });
    }
    if (op === 'media_publish') {
      const id = body.get('creation_id');
      assert.ok(staged.has(id));
      assert.equal(existsSync(join(root, staged.get(id))), false);
      staged.delete(id);
      note('submit-instagram');
      return json({ id: '999' + ++seq });
    }
    if (parsed.searchParams.get('fields') === 'permalink') {
      return json({ permalink: 'https://www.instagram.com/p/example' + op + '/' });
    }
  }
  if (parsed.hostname === 'bsky.social' && op.endsWith('.createSession')) {
    const { identifier, password } = JSON.parse(body);
    assert.equal(identifier, 'notebook.bsky.social');
    assert.equal(password, 'demo-bsky-private');
    return json({ did, handle: identifier, accessJwt: 'session-private', emailConfirmed: true,
      didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://pds.invalid' }] } });
  }
  if (parsed.hostname === 'video.bsky.app') {
    if (op.endsWith('.uploadVideo')) {
      assert.equal(headers.Authorization, 'Bearer video-private');
      assert.equal(Buffer.from(await body.arrayBuffer()).toString('ascii', 4, 8), 'ftyp');
      note('video-accepted');
      return json({ jobStatus: { jobId: 'abc', did } });
    }
    if (op.endsWith('.getJobStatus')) {
      note('video-ready');
      return json({ jobStatus: { state: 'JOB_STATE_COMPLETED', blob: { ref: 'video' }, did } });
    }
  }
  if (parsed.hostname === 'pds.invalid') {
    assert.equal(headers.Authorization, 'Bearer session-private');
    if (op.endsWith('.getServiceAuth')) return json({ token: 'video-private' });
    if (op.endsWith('.uploadBlob')) {
      assert.equal(Buffer.from(await body.arrayBuffer()).readUInt16BE(0), 0xffd8);
      return json({ blob: { ref: 'image' } });
    }
    if (op.endsWith('.createRecord')) {
      const { record } = JSON.parse(body);
      assert.ok(record.text);
      note('submit-bluesky-' + (record.embed?.video?.ref || record.embed?.images?.[0]?.image?.ref || 'text'));
      return json({ uri: 'at://' + did + '/app.bsky.feed.post/test' + ++seq });
    }
  }
  note('unexpected-request');
  throw Error('Test server refused an unrecognized request.');
};
