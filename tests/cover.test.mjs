import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fingerprint } from '../assets.mjs';
import { inspectMedia } from '../media.mjs';
import { applyCover, route } from '../cover.mjs';
import { applyAccounts, publishers } from '../publishers.mjs';

async function ffmpeg(...args) {
  const { stdout } = await promisify(execFile)('ffmpeg', [
    '-nostdin', '-v', 'error', '-cpucount', '1', '-threads', '1', '-filter_threads', '1', ...args,
  ], { encoding: 'buffer', timeout: 10000, killSignal: 'SIGKILL' });
  return stdout;
}

function context(mediaDirectory) {
  return {
    state: { assets: {} }, mediaDirectory, saves: 0,
    save() { this.saves++; },
    readJson: async req => req.body,
    send(res, status, body) { Object.assign(res, { status, body }); },
  };
}

async function choose(ctx, sourceId, coverMs) {
  const res = {};
  assert.equal(await route({ method: 'POST', body: { sourceId, coverMs } }, res, '/api/covers', ctx), true);
  assert.equal(res.status, 201);
  return res.body;
}

test('reject paths, missing media, static pictures and out-of-range timestamps', async () => {
  const ctx = context();
  const id = randomUUID();
  ctx.state.assets[id] = { id, type: 'video/mp4', duration: 2 };
  for (const ms of [-1, 2000, 2001, '0', null, NaN, 0.5]) {
    await assert.rejects(choose(ctx, id, ms), { status: 400 });
  }
  await assert.rejects(choose(ctx, '../source', 0), { status: 400 });
  await assert.rejects(choose(ctx, randomUUID(), 0), { status: 400 });
  ctx.state.assets[id].type = 'image/jpeg';
  await assert.rejects(choose(ctx, id, 0), { status: 400 });
  assert.equal(await route({ method: 'GET' }, {}, '/api/covers', ctx), false);
  assert.equal(ctx.saves, 0);
});

test('extract the displayed frame across a cut, reuse covers and bind to the exact export', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'postcannon-cover-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ctx = context(dir);
  const id = randomUUID();
  const file = join(dir, id);
  await ffmpeg('-f', 'lavfi', '-i', "color=black:s=96x54:d=2:r=2,drawbox=color=white:t=fill:enable='gte(t,1)'",
    '-threads', '1', '-c:v', 'libx264', '-f', 'mp4', file);
  const sha256 = await fingerprint(file);
  const video = ctx.state.assets[id] = {
    id, sourceId: randomUUID(), type: 'video/mp4', size: (await stat(file)).size, name: 'version.mp4',
    sha256, ...await inspectMedia(file, { type: 'video/mp4' }),
  };
  const [start, same] = await Promise.all([choose(ctx, id, 0), choose(ctx, id, 0)]);
  assert.equal(start.id, same.id);
  assert.equal(start.id, (await choose(ctx, id, 0)).id);
  assert.equal(ctx.saves, 1);
  const covers = [start, await choose(ctx, id, 999), await choose(ctx, id, 1000), await choose(ctx, id, 1999)];
  for (const cover of covers) {
    assert.equal(cover.sourceId, id);
    assert.deepEqual([cover.type, cover.width, cover.height], ['image/jpeg', 96, 54]);
    const path = join(dir, cover.id);
    assert.equal(cover.sha256, await fingerprint(path));
    const pixels = await ffmpeg('-i', path, '-vf', 'scale=2:2,format=gray', '-frames:v', '1', '-threads', '1', '-f', 'rawvideo', '-');
    assert.equal(pixels.length, 4);
    assert.equal(pixels[0] > 128, cover.coverMs >= 1000, 'wrong frame at ' + cover.coverMs);
    const target = { network: 'instagram' };
    applyCover(ctx.state, target, video, cover.id);
    assert.equal(target.coverId, cover.id);
    assert.equal(target.coverMs, cover.coverMs);
    assert.throws(() => applyCover(ctx.state, {}, { ...video, id: video.sourceId }, cover.id), { status: 400 });
  }
  assert.equal((await readdir(dir)).length, 5);
  assert.equal(await fingerprint(file), sha256);
  assert.throws(() => applyCover(ctx.state, {}, video, video.id), { status: 400 });
  assert.throws(() => applyCover(ctx.state, {}, null, start.id), { status: 400 });
  const legacy = { network: 'x' };
  applyCover(ctx.state, legacy, video);
  assert.deepEqual(legacy, { network: 'x' });
});

test('Instagram Reel container gets thumb_offset including zero, without a network request', async t => {
  applyAccounts({instagram:{ IG_ACCOUNT_ID:'123', IG_API_VERSION:'v27.0', IG_TOKEN:'fixture' }});
  const stopped = new Error('Captured the local container options');
  let body;
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    body = init.body;
    throw stopped;
  });
  for (const coverMs of [0, 1091, undefined]) {
    await assert.rejects(publishers.instagram({
      asset: { type: 'video/mp4' }, target: { caption: '', coverMs }, stage: async () => 'about:blank',
    }), stopped);
    assert.equal(body.get('thumb_offset'), coverMs == null ? null : String(coverMs));
  }
});
