import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTranscript, route } from '../transcript.mjs';

test('TXT, WebVTT and SubRip become plain editable speech, including Unicode', () => {
  assert.equal(parseTranscript('\uFEFFHello\r\nWorld  ', 'notes.TXT'), 'Hello\nWorld');
  assert.equal(parseTranscript(`WEBVTT

NOTE a note
00:00.000 --> 00:01.000
Ignore this

cue-a
00:00.000 --> 00:03.500 align:start
<v Narrator>One &amp; two.</v>
<c.red>Three.</c>

00:00:03.500 --> 00:00:07.000
¡Gracias!`, 'ad.VTT'), 'One & two.\nThree.\n¡Gracias!');
  assert.equal(parseTranscript('1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>Testing</i>\r\n\r\n2\r\n00:00:02,500 --> 00:00:04,000\r\n42', 'part.srt'), 'Testing\n42');
  for (const entry of [['  ', 'blank.txt'], ['bad', 'invalid.vtt'], ['x', 'sound.mp3'], ['a\0b', 'bad.txt']]) {
    assert.throws(() => parseTranscript(...entry), { status: 400 });
  }
  assert.throws(() => parseTranscript('x'.repeat(100001), 'large.txt'), { status: 413 });
});

function setup() {
  const brief = { id: 'campaign', name: 'Launch', voice: 'Warm and spare', updatedAt: 'one', private: 'unrelated' };
  const asset = { type: 'video/mp4', id: 'clip', tags: ['demo'], briefId: brief.id, libraryRevision: 5 };
  const state = { assets: { clip: asset }, creative: { briefs: [brief] } };
  const calls = [];
  const ctx = {
    state, saves: 0, save() { ctx.saves++; },
    generate: async data => {
      calls.push(data);
      return { captions: { x: 'A short caption.', bluesky: 'A conversation starter.', tiktok: 'Watch this.' } };
    },
  };
  async function post(action, request) {
    let response;
    ctx.readJson = async () => request;
    ctx.send = (_, status, body) => { assert.equal(status, 200); response = body; };
    assert.ok(await route({ method: 'POST' }, {}, '/api/transcripts/' + action, ctx));
    return response;
  }
  return { ctx, state, post, calls, brief, asset };
}

const save = { assetId: 'clip', revision: 5, text: 'Corrected words.' };
const request = { assetId: 'clip', revision: 6, briefId: 'campaign', briefUpdatedAt: 'one', networks: ['x'] };

test('import is separate from saving and generation, corrections increment the Library revision', async () => {
  const { post, calls, state, ctx } = setup();
  const parsed = await post('parse', { text: ' Words ', filename: 'ad.txt' });
  assert.deepEqual(parsed, { text: 'Words' });
  assert.equal(ctx.saves, 0);
  await assert.rejects(post('captions', { ...request, revision: 5 }), /paste a transcript/);
  await assert.rejects(post('save', { ...save, text: '' }), { status: 400 });
  const saved = await post('save', save);
  assert.equal(saved.revision, 6);
  assert.equal(saved.transcript.text, save.text);
  assert.ok(Number.isFinite(Date.parse(saved.transcript.updatedAt)));
  assert.equal(state.assets.clip.libraryRevision, 6);
  assert.deepEqual(state.assets.clip.tags, ['demo']);
  await assert.rejects(post('save', save), { status: 409 });
  assert.equal(calls.length, 0);
  const result = await post('captions', request);
  assert.deepEqual(result.captions, { x: 'A short caption.' });
  assert.equal(calls[0].input.campaign.voice, 'Warm and spare');
  assert.equal(calls[0].input.campaign.private, undefined);
  assert.equal(calls[0].input.transcript, save.text);
  assert.equal(calls[0].input.networks[0].limit, 280);
  assert.equal(ctx.saves, 1);
});

test('reject stale, unsupported and over-limit captions without applying changes', async () => {
  const { ctx, post, state, brief } = setup();
  await post('save', save);
  await assert.rejects(post('captions', { ...request, networks: ['fake'] }), { status: 400 });
  await assert.rejects(post('captions', { ...request, briefUpdatedAt: 'old' }), { status: 409 });
  for (const [network, caption] of [['x', '例'.repeat(141)], ['tiktok', 'a'.repeat(2201)],
    ['bluesky', 'a'.repeat(301)], ['reddit', 'b'.repeat(3001)], ['instagram', '']]) {
    ctx.generate = async () => ({ captions: { [network]: caption } });
    await assert.rejects(post('captions', { ...request, networks: [network] }), { status: 502 });
  }
  ctx.generate = async () => {
    brief.updatedAt = 'two';
    return { captions: { x: 'Old voice.' } };
  };
  await assert.rejects(post('captions', request), { status: 409 });
  ctx.generate = async () => {
    state.assets.clip.libraryRevision++;
    return { captions: { x: 'Old words.' } };
  };
  await assert.rejects(post('captions', { ...request, briefUpdatedAt: 'two' }), { status: 409 });
  assert.equal(ctx.saves, 1);
});

test('escaped long transcripts respect the total adapter limit while retaining original text', async () => {
  const { post, calls, state } = setup();
  const text = 'Start ' + '"\\😀'.repeat(24000) + ' end';
  await post('save', { ...save, text });
  const response = await post('captions', request);
  const { instructions, input } = calls[0];
  assert.ok(response.excerpted);
  assert.ok(instructions.length + JSON.stringify(input).length <= 60000);
  assert.ok(input.transcript.startsWith('Start') && input.transcript.endsWith('end'));
  assert.equal(state.assets.clip.transcript.text, text);
});

test('failed persistence keeps the old asset and image uploads reject transcripts', async () => {
  const { ctx, post, state, asset } = setup();
  ctx.save = () => { throw Error('no space'); };
  await assert.rejects(post('save', save), /no space/);
  assert.equal(state.assets.clip, asset);
  asset.type = 'image/png';
  await assert.rejects(post('save', save), { status: 404 });
  assert.equal(await route({ method: 'POST' }, {}, '/api/other', {}), false);
});
