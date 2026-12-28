import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { importMedia } from './assets.mjs';

const run = promisify(execFile);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isId = value => typeof value === 'string' && uuid.test(value);
const demuxers = { 'video/mp4': 'mov', 'video/quicktime': 'mov', 'video/webm': 'matroska' };
const active = new WeakMap();

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function validFrame(source, ms) {
  return source && !source.inspectionError && Object.hasOwn(demuxers, source.type) &&
    Number.isSafeInteger(ms) && ms >= 0 && ms < source.duration * 1000;
}

export function applyCover(state, target, chosen, coverId) {
  if (coverId == null) return;
  const cover = isId(coverId) && state.assets[coverId];
  if (!cover || cover.id !== coverId || cover.type !== 'image/jpeg' || cover.inspectionError ||
      !validFrame(chosen, cover.coverMs) || cover.sourceId !== chosen.id) {
    fail(400, 'Choose a saved frame from the video assigned to this destination.');
  }
  target.coverId = cover.id;
  target.coverMs = cover.coverMs;
}

async function extract(ctx, source, ms) {
  const file = join(ctx.mediaDirectory, source.id);
  const info = await lstat(file).catch(() => null);
  if (!info?.isFile() || info.size !== source.size) fail(409, 'The source video changed. Attach the original again.');
  const cached = Object.values(ctx.state.assets).find(asset =>
    asset.type === 'image/jpeg' && asset.sourceId === source.id && asset.coverMs === ms &&
    isId(asset.id) && !asset.inspectionError);
  if (cached) {
    const image = await lstat(join(ctx.mediaDirectory, cached.id)).catch(() => null);
    if (image?.isFile() && image.size === cached.size) return cached;
  }
  const ratio = source.aspectRatio;
  if (!Number.isFinite(ratio) || ratio <= 0 || source.width * source.height > 40_000_000) {
    fail(400, 'Create an MP4 version first, then choose its cover.');
  }
  const even = n => Math.max(2, 2 * Math.round(n / 2));
  const height = even(Math.min(source.height, 1920, 1920 / ratio));
  const width = even(Math.min(1920, height * ratio));
  const demuxer = demuxers[source.type];
  let jpeg;
  try {
    // Keep timestamps from the preceding keyframe. Rounding up maps the last
    // frame at or before the requested instant to output frame zero. Accurate
    // input seeking alone can jump forward across a cut or drop the last frame.
    const { stdout } = await run('ffmpeg', [
      '-v', 'error', '-nostdin', '-cpucount', '1', '-threads', '1', '-filter_threads', '1',
      '-max_alloc', '268435456', '-max_pixels', '40000000', '-max_streams', '32',
      '-protocol_whitelist', 'file', '-f', demuxer,
      ...(demuxer === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
      '-noaccurate_seek', '-ss', (ms / 1000).toFixed(3), '-i', file,
      '-map', '0:V:0', '-an', '-sn', '-dn', '-map_metadata', '-1', '-frames:v', '1',
      '-vf', 'fps=1:start_time=0:round=up:eof_action=pass,scale=' + width + ':' + height + ',setsar=1,format=yuvj420p',
      '-c:v', 'mjpeg', '-threads:v', '1', '-q:v', '3', '-f', 'image2pipe', 'pipe:1',
    ], {
      env: { PATH: process.env.PATH, LC_ALL: 'C' }, encoding: 'buffer',
      timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 8_000_000,
    });
    jpeg = stdout;
  } catch (error) {
    if (['ENOENT', 'EACCES'].includes(error.code)) fail(503, 'Install FFmpeg to save video covers.');
    if (error.killed) fail(422, 'Frame extraction timed out. Try a shorter MP4 version.');
    fail(422, 'Could not decode that frame. Try another time or create an MP4 version.');
  }
  if (!jpeg.length) fail(422, 'No picture at this time. Choose an earlier frame.');
  if (ctx.state.assets[source.id] !== source) fail(409, 'The video changed. Select it again.');
  const name = (source.name || 'Video').replace(/\.[^.]+$/, '').slice(0, 210) + '-cover-' + ms + 'ms.jpg';
  const asset = await importMedia(Readable.from([jpeg]), { type: 'image/jpeg', name, size: jpeg.length }, ctx);
  Object.assign(asset, { sourceId: source.id, coverMs: ms });
  ctx.state.assets[asset.id] = asset;
  ctx.save();
  return asset;
}

export async function route(req, res, path, ctx) {
  if (req.method !== 'POST' || path !== '/api/covers') return false;
  const { sourceId, coverMs } = await ctx.readJson(req);
  const source = isId(sourceId) && ctx.state.assets[sourceId];
  if (!source || source.id !== sourceId || !Object.hasOwn(demuxers, source.type)) {
    fail(400, 'Choose an uploaded video or a finished video version.');
  }
  if (!validFrame(source, coverMs)) fail(400, 'Choose a frame within this video, in whole milliseconds.');

  let current = active.get(ctx.state);
  if (current && (current.sourceId !== sourceId || current.coverMs !== coverMs)) {
    fail(429, 'Another cover is being saved. Try again in a moment.');
  }
  if (!current) {
    const result = extract(ctx, source, coverMs).finally(() => active.delete(ctx.state));
    current = { sourceId, coverMs, result };
    active.set(ctx.state, current);
  }
  ctx.send(res, 201, await current.result);
  return true;
}
