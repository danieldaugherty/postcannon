import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, link, lstat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fingerprint, reserveMediaSpace } from './assets.mjs';
import { inspectMedia } from './media.mjs';
import { checkTarget } from './public/media.js';
import { limits, shapes } from './public/conversion.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const workers = new WeakMap();
const ceiling = 300_000_000;
const isId = id => typeof id === 'string' && uuid.test(id);
const demuxers = { 'video/mp4': 'mov', 'video/quicktime': 'mov', 'video/webm': 'matroska' };

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function targetAsset(state, master, assetId) {
  if (assetId == null || assetId === master?.id) return master;
  const asset = isId(assetId) && state.assets[assetId];
  if (!master || !asset || asset.sourceId !== master.id || asset.type !== 'video/mp4' || asset.inspectionError) {
    fail(400, 'Choose a finished export from the attached video.');
  }
  return asset;
}

function plan(state, input) {
  const { sourceId, shape, fit, network, start = 0 } = input;
  const source = isId(sourceId) && state.assets[sourceId];
  if (!source || source.id !== sourceId || !Object.hasOwn(demuxers, source.type)) {
    fail(400, 'Attach an MP4, MOV or WebM video before creating a version.');
  }
  if (source.inspectionError || !source.sha256 || !Number.isFinite(source.duration) ||
      !(source.aspectRatio > 0) || !source.width || !source.height) {
    fail(400, 'Reattach the original so PostCannon can read its video details.');
  }
  if (Math.max(source.width, source.height) > 8192 || source.width * source.height > 40_000_000 ||
      Math.min(source.width, source.height) < 2 || source.fps > 240) {
    fail(400, 'Export a smaller source up to 8K and 240 fps before converting locally.');
  }
  if (typeof network !== 'string' || !Object.hasOwn(limits, network) ||
      typeof shape !== 'string' || !Object.hasOwn(shapes, shape) || !['crop', 'pad'].includes(fit)) {
    fail(400, 'Choose a destination, frame size and crop or padding.');
  }
  const end = input.end ?? source.duration;
  if (![start, end].every(Number.isFinite) || start < 0 || end > source.duration || end <= start) {
    fail(400, 'Choose a start and end within the original video.');
  }
  const min = network === 'instagram' ? 3 : 0.5;
  if (end - start < min || end - start > limits[network]) {
    fail(400, 'Set a clip length of ' + min + '–' + limits[network] + ' seconds for this destination.');
  }
  const [width, height] = shapes[shape];
  // Drop the destination from the cache key. Two destinations choosing the
  // same master, layout and time range use one file and one running job.
  const normalizedFit = Math.abs(source.aspectRatio - width / height) < 0.000001 ? 'pad' : fit;
  const key = JSON.stringify([1, sourceId, source.sha256, shape, normalizedFit, start, end]);
  return { sourceId, network, shape, fit: normalizedFit, width, height, start, end, key };
}

function filter(source, job) {
  const { width, height, fit } = job;
  const relative = source.aspectRatio * height / width;
  const even = n => Math.max(2, Math.floor(n / 2) * 2);
  // Crop before scaling, so a panoramic input cannot create a giant intermediate.
  // The probe and ffmpeg's autorotation both use display orientation.
  let geometry;
  if (fit === 'crop') {
    const w = even(source.width / Math.max(1, relative));
    const h = even(source.height * Math.min(1, relative));
    geometry = 'crop=' + w + ':' + h + ',scale=' + width + ':' + height;
  } else {
    const w = even(width * Math.min(1, relative));
    const h = even(height / Math.max(1, relative));
    geometry = 'scale=' + w + ':' + h + ',pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2:black';
  }
  return 'fps=30:start_time=0,' + geometry + ',setsar=1,format=yuv420p';
}

function encode(source, job, input, output) {
  const duration = job.end - job.start;
  // Leave room for AAC, VBV bursts and MP4 indexes under the tightest
  // direct publisher size limit. Verify the actual bytes after encoding.
  const kbps = Math.min(6000, Math.floor(ceiling * 8 * 0.88 / (1000 * duration)) - 128);
  const demuxer = demuxers[source.type];
  const args = [
    '-hide_banner', '-v', 'error', '-nostdin', '-n', '-xerror', '-progress', 'pipe:1',
    '-cpucount', '1', '-filter_threads', '1', '-filter_complex_threads', '1',
    '-threads', '1', '-max_alloc', '268435456', '-max_pixels', '40000000', '-max_streams', '32',
    '-protocol_whitelist', 'file', '-f', demuxer,
    ...(demuxer === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
    '-ss', String(job.start), '-i', input, '-t', String(duration),
    '-map', '0:V:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', filter(source, job), '-c:v', 'libx264', '-threads:v', '1', '-preset', 'veryfast',
    '-x264-params', 'threads=1:lookahead_threads=1:open-gop=0', '-crf', '20',
    '-maxrate', kbps + 'k', '-bufsize', (kbps * 2) + 'k',
    '-c:a', 'aac', '-threads:a', '1', '-ac', '2', '-ar', '48000', '-b:a', '128k',
    '-af', 'aresample=48000:async=1:first_pts=0,apad', '-movflags', '+faststart',
    '-fs', String(ceiling + 1000000), '-f', 'mp4', output,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: Math.max(60_000, Math.ceil(duration * 5000)),
      killSignal: 'SIGKILL', env: { PATH: process.env.PATH, LC_ALL: 'C' },
    });
    let tail = '', log = '';
    child.stdout.setEncoding('utf8').on('data', text => {
      const lines = (tail + text).split('\n');
      tail = lines.pop().slice(-256);
      for (const line of lines) {
        if (!/^out_time_us=\d+$/.test(line)) continue;
        job.progress = Math.min(99, Math.floor(Number(line.slice(12)) / (duration * 10000)));
      }
    });
    child.stderr.setEncoding('utf8').on('data', text => { log = (log + text).slice(-8192); });
    child.once('error', () => reject(new Error('Install FFmpeg with libx264 and AAC, then retry the export.')));
    child.once('close', code => {
      if (code === 0) return resolve();
      let message = 'FFmpeg could not decode the full file. Re-export the master or select a shorter range.';
      if (child.killed) message = 'Conversion timed out. Select a shorter range or a smaller source.';
      else if (/No space left/i.test(log)) message = 'Free disk space and retry the export.';
      else if (/Unknown encoder|not found|Unrecognized option/i.test(log)) message = 'Install a current FFmpeg build with libx264 and AAC.';
      reject(new Error(message));
    });
  });
}

async function cleanup(ctx, job) {
  if (!isId(job.id) || !isId(job.attempt)) return;
  const temp = join(ctx.mediaDirectory, '.' + job.id + '.' + job.attempt + '.mp4');
  // A crash can leave both names between link() and the SQLite commit.
  // Only remove an unpublished final name if it is this attempt's hard link.
  const output = join(ctx.mediaDirectory, job.id);
  if (!ctx.state.assets[job.id]) {
    const a = await lstat(temp).catch(() => null);
    const b = await lstat(output).catch(() => null);
    if (a && b && a.dev === b.dev && a.ino === b.ino) await unlink(output);
  }
  await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
  delete job.attempt;
}

async function convert(ctx, job) {
  const { state, mediaDirectory } = ctx;
  if (!isId(job.id) || plan(state, job).key !== job.key) fail(409, 'The master changed. Create a new version.');
  const source = state.assets[job.sourceId];
  const file = join(mediaDirectory, source.id);
  const original = await lstat(file);
  if (!original.isFile() || original.size !== source.size || await fingerprint(file) !== source.sha256) {
    fail(409, 'The master file changed. Attach the original again.');
  }
  const temp = join(mediaDirectory, '.' + job.id + '.' + job.attempt + '.mp4');
  const release = await reserveMediaSpace(mediaDirectory, ceiling + 1_000_000);
  try { await encode(source, job, file, temp); }
  finally { release(); }
  await chmod(temp, 0o600);
  const { size } = await lstat(temp);
  const details = await inspectMedia(temp, { type: 'video/mp4', size });
  if (size > ceiling) fail(422, 'This export exceeds 300 MB. Select a shorter time range.');
  if (details.width !== job.width || details.height !== job.height || details.codec !== 'h264' ||
      Math.abs(details.duration - (job.end - job.start)) > 0.12 ||
      (source.audioCodec && details.audioCodec !== 'aac')) {
    fail(422, 'The export has incomplete video or audio. Try another time range or repair the master.');
  }
  const asset = {
    id: job.id, sourceId: source.id, type: 'video/mp4', size, ...details,
    name: (source.name || 'Video').replace(/\.[^.]+$/, '').slice(0, 210) + '-' + job.shape + '-' + job.fit + '.mp4',
    createdAt: new Date().toISOString(), sha256: await fingerprint(temp),
    conversion: { shape: job.shape, fit: job.fit, start: job.start, end: job.end },
  };
  const check = checkTarget({ network: job.network }, asset);
  if (!check.ok) fail(422, check.errors.join(' '));
  if (state.assets[source.id]?.sha256 !== source.sha256) fail(409, 'The master was removed. Attach it again.');
  await link(temp, join(mediaDirectory, job.id));
  state.assets[job.id] = asset;
}

async function drain(ctx) {
  const jobs = ctx.state.conversions;
  let job;
  while ((job = jobs.find(item => item.status === 'queued'))) {
    try {
      await cleanup(ctx, job);
      Object.assign(job, { status: 'running', attempt: randomUUID(), progress: 0 });
      ctx.save();
      await convert(ctx, job);
      Object.assign(job, { status: 'ready', progress: 100 });
    } catch (error) {
      job.status = 'failed';
      job.error = error.code === 'ENOENT' ? 'Source file missing. Attach the original again.' :
        error.code ? 'Could not read or write the export. Check the media drive and retry.' : error.message;
    }
    ctx.save();
    await cleanup(ctx, job).catch(() => {});
  }
}

function schedule(ctx) {
  if (workers.has(ctx.state)) return;
  const running = drain(ctx).finally(() => {
    workers.delete(ctx.state);
    if (ctx.state.conversions.some(job => job.status === 'queued')) schedule(ctx);
  });
  workers.set(ctx.state, running);
}

export function resumeConversions(ctx) {
  const jobs = ctx.state.conversions ??= [];
  for (const job of jobs) {
    if (job.status === 'running') Object.assign(job, { status: 'queued', progress: 0 });
    else if (job.attempt && job.status === 'ready') cleanup(ctx, job).catch(() => {});
  }
  if (jobs.some(job => job.status === 'queued')) schedule(ctx);
}

function result(ctx, job) {
  const { id, sourceId, shape, fit, start, end, width, height, status, progress, error } = job;
  const asset = status === 'ready' ? ctx.state.assets[id] : undefined;
  if (status === 'ready' && !asset) fail(404, 'This export was removed. Create a new version.');
  return { id, sourceId, shape, fit, start, end, width, height, status, progress, error, asset };
}

export async function route(req, res, path, ctx) {
  const create = req.method === 'POST' && path === '/api/conversions';
  const match = req.method === 'GET' && path.match(/^\/api\/conversions\/([0-9a-f-]{36})$/i);
  if (!create && !match) return false;
  const jobs = ctx.state.conversions ??= [];
  if (match) {
    const job = jobs.find(item => item.id === match[1]);
    if (!job) fail(404, 'Export unavailable. Create a new version.');
    ctx.send(res, 200, result(ctx, job));
    return true;
  }
  const settings = plan(ctx.state, await ctx.readJson(req));
  let job = jobs.find(item => item.key === settings.key &&
    (item.status !== 'ready' || ctx.state.assets[item.id]));
  const reused = !!job && job.status !== 'failed';
  if (!reused) {
    if (jobs.filter(item => ['queued', 'running'].includes(item.status)).length >= 12) {
      fail(429, 'The local export queue is full. Wait for an export to finish.');
    }
    if (!job) {
      job = { id: randomUUID(), ...settings };
      jobs.push(job);
    }
    delete job.error;
    Object.assign(job, { status: 'queued', progress: 0 });
    ctx.save();
  }
  ctx.send(res, job.status === 'ready' ? 200 : 202, { ...result(ctx, job), reused });
  schedule(ctx);
  return true;
}
