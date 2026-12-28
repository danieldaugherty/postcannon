import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fingerprint } from '../assets.mjs';
import { inspectMedia } from '../media.mjs';
import { checkTarget } from '../public/media.js';
import { resumeConversions, route, targetAsset } from '../conversion.mjs';

function ffmpeg(...args) {
  return promisify(execFile)('ffmpeg', [
    '-v', 'error', '-nostdin', '-cpucount', '1', '-threads', '1', '-filter_threads', '1',
    '-filter_complex_threads', '1', ...args,
  ], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'buffer' });
}

function context(mediaDirectory) {
  const state = { assets: {}, conversions: [] };
  const saves = [];
  return {
    mediaDirectory, state, saves,
    readJson: async req => req.body,
    send(res, status, body) { Object.assign(res, { status, body }); },
    save() { saves.push(structuredClone(state)); },
  };
}

async function request(ctx, input) {
  const get = typeof input === 'string';
  const res = {};
  const path = '/api/conversions' + (get ? '/' + input : '');
  assert.equal(await route({ method: get ? 'GET' : 'POST', body: input }, res, path, ctx), true);
  assert.ok([200, 202].includes(res.status));
  return res.body;
}

async function wait(ctx, id) {
  const until = Date.now() + 40000;
  let job;
  do {
    await delay(30);
    job = await request(ctx, id);
    assert.ok(job.progress >= 0 && job.progress <= 100);
    if (['ready', 'failed'].includes(job.status)) return job;
  } while (Date.now() < until);
  assert.fail('Timed out waiting for conversion');
}

test('reject invalid time ranges, filters, source paths and unrelated output references', async () => {
  const ctx = context();
  const sourceId = randomUUID();
  const source = ctx.state.assets[sourceId] = {
    id: sourceId, type: 'video/mp4', width: 72, height: 128, aspectRatio: 9 / 16, duration: 180, sha256: 'valid',
  };
  const input = { sourceId, network: 'x', fit: 'crop', shape: 'square', end: 20 };
  for (const bad of [
    { start: -1 }, { start: '0' }, { end: 181 }, { end: 141 }, { network: 'instagram', end: 2 },
    { shape: 'square;movie=/file' }, { fit: 'pad,scale=0' }, { sourceId: '../etc/passwd' },
    { network: 'toString' }, { sourceId: randomUUID() },
  ]) await assert.rejects(request(ctx, { ...input, ...bad }), { status: 400 });
  assert.equal(ctx.saves.length, 0);
  assert.equal(targetAsset(ctx.state, source), source);
  assert.throws(() => targetAsset(ctx.state, source, randomUUID()), { status: 400 });
  assert.equal(await route({ method: 'GET' }, {}, '/api/state', ctx), false);
});

test('a missing or modified master fails safely and can be retried without changing the draft reference', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'postcannon-failure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ctx = context(dir);
  const sourceId = randomUUID();
  ctx.state.assets[sourceId] = {
    id: sourceId, type: 'video/mp4', width: 72, height: 128, aspectRatio: 9 / 16, duration: 4,
    sha256: '0'.repeat(64), size: 7,
  };
  const settings = { sourceId, network: 'x', fit: 'pad', shape: 'square' };
  const job = await request(ctx, settings);
  assert.match((await wait(ctx, job.id)).error, /missing/);
  await writeFile(join(dir, sourceId), 'changed');
  const retry = await request(ctx, settings);
  assert.equal(retry.id, job.id);
  assert.equal(retry.reused, false);
  assert.match((await wait(ctx, job.id)).error, /changed/);
  assert.deepEqual(await readdir(dir), [sourceId]);
  assert.deepEqual(Object.keys(ctx.state.assets), [sourceId]);
  assert.throws(() => targetAsset(ctx.state, ctx.state.assets[sourceId], job.id), { status: 400 });
});

test('4K master, shared exports, crop, padding, trim, decoding, audio sync and restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'postcannon-versions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ctx = context(dir);
  const sourceId = randomUUID();
  const path = join(dir, sourceId);
  // Sixteen synthetic UHD frames. At 1.6 seconds the screen turns white and a
  // calibration tone starts. Compare decoded pixels and samples after trimming.
  await ffmpeg('-f', 'lavfi', '-i', "color=c=blue:s=3840x2160:r=5:d=3.2,drawbox=color=white:t=fill:enable='gte(t,1.6)'",
    '-f', 'lavfi', '-i', 'sine=frequency=800:duration=1.6:sample_rate=48000,adelay=1600:all=1',
    '-c:v', 'libx264', '-threads:v', '1', '-preset', 'ultrafast', '-c:a', 'aac', '-threads:a', '1', '-f', 'mp4', path);
  const sha256 = await fingerprint(path);
  const master = ctx.state.assets[sourceId] = {
    id: sourceId, name: '4K master.mp4', type: 'video/mp4', size: (await stat(path)).size,
    sha256, ...await inspectMedia(path, { type: 'video/mp4' }),
  };
  assert.equal(master.width, 3840);
  const input = { sourceId, network: 'instagram', shape: 'portrait', fit: 'pad' };
  const first = await request(ctx, input);
  const shared = await request(ctx, { ...input, network: 'tiktok' });
  assert.ok(shared.reused);
  assert.equal(first.id, shared.id);
  const second = await request(ctx, { ...input, network: 'x', fit: 'crop', start: 0.4, end: 2.4 });
  assert.notEqual(second.id, first.id);
  assert.equal(second.status, 'queued');
  const padded = await wait(ctx, first.id);
  const cropped = await wait(ctx, second.id);
  for (const job of [padded, cropped]) {
    assert.equal(job.status, 'ready', job.error);
    assert.equal(job.progress, 100);
    const { asset } = job;
    assert.equal(asset.sourceId, sourceId);
    assert.equal(asset.sha256, await fingerprint(join(dir, asset.id)));
    assert.equal(asset.codec, 'h264');
    assert.equal(asset.audioCodec, 'aac');
    assert.deepEqual([asset.width, asset.height, asset.fps], [720, 1280, 30]);
    assert.ok(asset.size < 300_000_000);
    assert.equal(targetAsset(ctx.state, master, asset.id), asset);
    assert.throws(() => targetAsset(ctx.state, { id: randomUUID() }, asset.id), { status: 400 });
  }
  assert.ok(checkTarget({ network: 'instagram' }, padded.asset).ok);
  assert.ok(checkTarget({ network: 'x' }, cropped.asset).ok);
  assert.ok(ctx.saves.every(s => s.conversions.filter(j => j.status === 'running').length <= 1));
  assert.equal((await request(ctx, input)).id, first.id);
  assert.equal(sha256, await fingerprint(path));

  for (const job of [padded, cropped]) {
    const file = join(dir, job.id);
    const { stdout: pixels } = await ffmpeg('-xerror', '-i', file, '-vf', 'scale=2:4,format=gray',
      '-an', '-threads', '1', '-f', 'rawvideo', '-');
    const { stdout: samples } = await ffmpeg('-xerror', '-i', file, '-vn', '-ac', '1', '-ar', '8000',
      '-threads', '1', '-f', 's16le', '-');
    const white = pixels.findIndex((v, i) => i % 8 === 2 && v > 130) / 8 / 30;
    let tone = 0;
    while (tone < samples.length && Math.abs(samples.readInt16LE(tone)) < 600) tone += 2;
    assert.ok(Math.abs(white - (1.6 - job.start)) < 0.08, 'expected visual transition at ' + (1.6 - job.start) + ', got ' + white);
    assert.ok(Math.abs(tone / 16000 - white) < 0.08, 'decoded sound and picture must agree');
    assert.equal(pixels.at(-8) < 40, job.fit === 'pad', 'only padding has a black border');
  }
  // Replay the saved running record in a fresh store, simulating a process exit.
  const restartDir = await mkdtemp(join(tmpdir(), 'postcannon-resume-'));
  t.after(() => rm(restartDir, { recursive: true, force: true }));
  const restart = context(restartDir);
  restart.state = ctx.saves.find(s => s.conversions.some(j => j.id === first.id && j.status === 'running'));
  const pending = restart.state.conversions.find(j => j.id === first.id);
  const stale = '.' + first.id + '.' + pending.attempt + '.mp4';
  await writeFile(join(restartDir, stale), 'interrupted');
  await copyFile(path, join(restartDir, sourceId));
  resumeConversions(restart);
  const resumed = await wait(restart, first.id);
  assert.equal(resumed.status, 'ready', resumed.error);
  assert.equal((await readdir(restartDir)).includes(stale), false);
  assert.equal((await request(restart, input)).id, first.id);
});
