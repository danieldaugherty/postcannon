import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { inspectMedia } from '../media.mjs';
import { checkTarget } from '../public/media.js';

const mp4 = {
  type: 'video/mp4', size: 12345, width: 720, height: 1280,
  codec: 'h264', duration: 20, fps: 30, audioCodec: 'aac',
};
const jpeg = { type: 'image/jpeg', width: 1080, height: 1080, codec: 'mjpeg', size: 12345 };
const check = (network, asset, caption = '') => checkTarget({ network, caption }, asset);

test('only selected destinations gate the queue, including caption overrides', () => {
  const targets = [
    { network: 'bluesky', caption: 'a'.repeat(301) },
    { network: 'instagram', caption: 'a'.repeat(301) },
    { network: 'x', caption: 'Short version' },
    { network: 'reddit', caption: 'Long version', subreddit: 'demo' },
  ];
  const clip = { ...mp4, duration: 2 };
  const canQueue = selected => selected.every(target => checkTarget(target, clip).ok);
  assert.equal(canQueue(targets), false);
  assert.match(checkTarget(targets[0], clip).errors.join(), /300 characters/);
  assert.match(checkTarget(targets[1], clip).errors.join(), /3–900/);
  assert.equal(canQueue(targets.slice(2)), true);
  assert.equal(check('bluesky', clip, 'Shorter').ok, true);
  assert.equal(check('x', null, '  ').ok, false);
  assert.equal(check('bluesky', null, 'Text only').ok, true);
  assert.equal(check('instagram', null, 'Text only').ok, false);
  assert.equal(check('tiktok', null, 'Text only').ok, false);
});

test('network-specific caption counts and byte ceilings', () => {
  const family = '👩‍👩‍👦';
  assert.equal(check('bluesky', null, family.repeat(100)).count, 100);
  assert.match(check('bluesky', null, family.repeat(200)).errors.join(), /3000 UTF-8/);
  assert.equal(check('bluesky', null, '👍'.repeat(300)).ok, true);
  assert.equal(check('x', null, family + '漢e\u0301 https://example.org').count, 29);
  assert.equal(check('x', null, 'example.org/a-long-link.').count, 24);
  assert.equal(check('x', null, '漢'.repeat(140)).ok, true);
  assert.equal(check('x', null, '漢'.repeat(141)).ok, false);
  assert.equal(check('instagram', mp4, 'a'.repeat(2200)).ok, true);
  assert.equal(check('instagram', mp4, 'a'.repeat(2201)).ok, false);
  assert.equal(check('tiktok', mp4, 'a'.repeat(2201)).warnings.length, 1);
  assert.equal(check('tiktok', jpeg, 'a'.repeat(2201)).warnings.length, 0);
  assert.equal(checkTarget({ network: 'reddit', redditTitle: 'a'.repeat(301) }, jpeg).ok, false);
});

test('upload containers and missing inspection never silently pass direct delivery', () => {
  for (const type of ['video/webm', 'video/quicktime']) {
    const clip = { ...mp4, type };
    for (const network of ['instagram', 'bluesky']) {
      assert.match(check(network, clip).errors.join(), /MP4/);
    }
    assert.equal(check('tiktok', clip).ok, true);
    assert.equal(check('reddit', clip).ok, type === 'video/quicktime');
  }
  assert.equal(check('instagram', { ...mp4, fps: null }).ok, false);
  assert.equal(check('instagram', { ...mp4, inspectionError: 'File missing' }).ok, false);
  assert.equal(check('bluesky', { ...mp4, duration: NaN }).ok, false);
  assert.equal(check('reddit', { ...mp4, size: 2 * 1024 ** 3 + 1 }).ok, false);
  const pending = check('bluesky', new Blob(['file'], { type: 'video/mp4' }));
  assert.equal(pending.ok, false);
  assert.deepEqual(pending.errors, []);
});

test('video boundaries, advisory warnings and corrective messages', () => {
  for (const [network, duration, size] of [
    ['bluesky', 600, 300000000], ['instagram', 900, 300000000], ['x', 140, 512000000],
  ]) {
    assert.equal(check(network, { ...mp4, duration, size }).ok, true);
    assert.equal(check(network, { ...mp4, duration: duration + 0.01 }).ok, false);
    assert.equal(check(network, { ...mp4, size: size + 1 }).ok, false);
  }
  const issues = check('instagram', {
    ...mp4, width: 2100, height: 100, fps: 90, codec: 'vp9', pixelFormat: 'yuv444p',
    audioCodec: 'mp3', bitrate: 26_000_000,
  }).errors.join(' ');
  for (const message of ['1920', 'aspect ratio', 'fps', 'H.264', 'AAC', '4:2:0', 'Mbps']) {
    assert.ok(issues.includes(message), message);
  }
  assert.equal(check('instagram', { ...mp4, duration: 3, codec: 'hevc' }).ok, true);
  assert.equal(check('x', { ...mp4, aspectRatio: 3 }).ok, false);
  assert.equal(check('reddit', { ...mp4, duration: 901 }).ok, false);
  assert.ok(check('tiktok', { ...mp4, width: 120, codec: 'ffv1' }).warnings.length >= 2);
});

test('image rules distinguish PNG, JPEG, aspect ratio and decimal MB', () => {
  const png = { ...jpeg, type: 'image/png', codec: 'png' };
  assert.equal(check('x', png).ok, true);
  assert.equal(check('instagram', png).ok, false);
  assert.equal(check('instagram', { ...jpeg, height: 1350, size: 8000000 }).ok, true);
  assert.equal(check('instagram', { ...jpeg, height: 1351 }).ok, false);
  assert.equal(check('bluesky', { ...png, size: 2000000 }).ok, true);
  assert.equal(check('bluesky', { ...png, size: 2000001 }).ok, false);
  assert.equal(check('x', { ...png, size: 5000001 }).ok, false);
});

test('ffprobe inspects extensionless sources with tiny single-threaded fixtures', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'postcannon-media-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'upload with spaces');
  const encode = (...args) => promisify(execFile)('ffmpeg', [
    '-v', 'error', '-nostdin', '-y', '-threads', '1', '-filter_threads', '1', ...args,
    '-threads', '1', file,
  ], { timeout: 10000, killSignal: 'SIGKILL' });
  for (const [type, format, encoder, codec] of [
    ['image/png', 'image2pipe', 'png', 'png'], ['image/jpeg', 'image2pipe', 'mjpeg', 'mjpeg'],
    ['video/webm', 'webm', 'libvpx-vp9', 'vp9'], ['video/quicktime', 'mov', 'libx264', 'h264'],
    ['video/mp4', 'mp4', 'libx264', 'h264'],
  ]) {
    await encode('-f', 'lavfi', '-i', 'color=s=64x48:r=24:d=0.5', '-c:v', encoder,
      '-frames:v', type.startsWith('image/') ? '1' : '12', '-f', format);
    const size = (await stat(file)).size;
    const info = await inspectMedia(file, { type, size });
    assert.deepEqual([info.width, info.height, info.aspectRatio, info.codec], [64, 48, 4 / 3, codec]);
    if (type.startsWith('video/')) assert.deepEqual([info.duration, info.fps], [0.5, 24]);
    await assert.rejects(inspectMedia(file, { type: type === 'video/mp4' ? 'video/quicktime' : 'video/mp4' }), { status: 415 });
  }
  const rotated = join(dir, 'rotated');
  await promisify(execFile)('ffmpeg', ['-v', 'error', '-threads', '1', '-display_rotation:v:0', '90',
    '-i', file, '-c', 'copy', '-f', 'mp4', rotated], { timeout: 10000, killSignal: 'SIGKILL' });
  const info = await inspectMedia(rotated, { type: 'video/mp4' });
  assert.deepEqual([info.width, info.height, info.aspectRatio], [48, 64, 0.75]);
  await writeFile(file, 'this is not a movie');
  await assert.rejects(inspectMedia(file, { type: 'video/mp4' }), { status: 415 });
  await assert.rejects(inspectMedia(file, { type: 'image/png', size: 1 }), { status: 415 });
  await assert.rejects(inspectMedia(file, { type: 'text/html' }), { status: 415 });
});
