import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, readdir, rename, statfs, unlink } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { inspectMedia } from './media.mjs';

export const extensions = {
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
  'image/jpeg': 'jpg', 'image/png': 'png',
};
export const maxUpload = 2 * 1024 ** 3;
const reserve = 256 * 1024 ** 2;
let reserved = 0;
function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export async function fingerprint(path) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(path)) hash.update(data);
  return hash.digest('hex');
}

// Reserve the whole pending output before opening it. Jobs share one media
// directory, so an import cannot spend space already promised to an export.
async function spaceForMedia(directory) {
  const { bavail, bsize } = await statfs(directory);
  return Math.max(0, bavail * bsize - reserve);
}

export async function reserveMediaSpace(directory, bytes) {
  const capacity = await spaceForMedia(directory);
  if (capacity - reserved < bytes) fail(507, 'Free up disk space before saving this media.');
  reserved += bytes;
  return () => { reserved -= bytes; };
}

export async function importMedia(stream, { type, name, size }, { mediaDirectory }) {
  if (!Object.hasOwn(extensions, type)) fail(415, 'Choose an MP4, MOV, WebM, JPEG or PNG.');
  if (!Number.isSafeInteger(size) || size < 1 || size > maxUpload) fail(413, 'Choose a file up to 2 GiB.');
  const id = randomUUID();
  const file = resolve(mediaDirectory, id);
  const temp = resolve(mediaDirectory, '.postcannon-' + id + '.part');
  const hash = createHash('sha256');
  let bytes = 0;
  const meter = new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      if (bytes > size) return callback(Object.assign(new Error('File changed during import.'), { status: 409 }));
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  const release = await reserveMediaSpace(mediaDirectory, size);
  try {
    await pipeline(stream, meter, createWriteStream(temp, { flags: 'wx', mode: 0o600, flush: true }));
    if (bytes !== size) fail(409, 'File changed during import. Try again when the copy finishes.');
    const details = await inspectMedia(temp, { type, size });
    await rename(temp, file);
    return {
      id, type, size, name: basename(name || 'postcannon.' + extensions[type]).slice(0,255),
      sha256: hash.digest('hex'), createdAt: new Date().toISOString(), ...details,
    };
  } catch (error) {
    await unlink(temp).catch(() => {});
    if (error.code === 'ENOSPC') fail(507, 'There is not enough space to save this file.');
    throw error;
  } finally {
    release();
  }
}

export async function upgradeMedia({ state, save, mediaDirectory }) {
  // Startup owns the exclusive database lock and has not started any importers.
  // A killed upload can leave a multi-gigabyte private temporary file.
  for (const entry of await readdir(mediaDirectory, { withFileTypes: true })) {
    if (entry.isFile() && /^\.postcannon-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.part$/.test(entry.name)) {
      await unlink(resolve(mediaDirectory, entry.name)).catch(() => {});
    }
  }
  for (const asset of Object.values(state.assets)) {
    if (asset.sha256 && asset.width && !asset.inspectionError) continue;
    const path = resolve(mediaDirectory, asset.id);
    try {
      const stats = await lstat(path);
      const details = await inspectMedia(path, asset);
      Object.assign(asset, details, { size: stats.size, sha256: await fingerprint(path),
        createdAt: asset.createdAt || stats.birthtime.toISOString() });
      delete asset.inspectionError;
    } catch (error) {
      asset.inspectionError = error.status ? error.message : 'Could not read this file. Attach the original again.';
    }
    save();
  }
}

export async function route(req, res, path, ctx) {
  if (req.method === 'GET' && path === '/api/media/storage') {
    const capacity = await spaceForMedia(ctx.mediaDirectory);
    const assets = Object.values(ctx.state.assets);
    ctx.send(res, 200, {
      available: Math.max(0, capacity - reserved),
      used: assets.reduce((n, asset) => n + (asset.size || 0), 0),
      count: assets.length,
    });
    return true;
  }
  if (req.method === 'POST' && path === '/api/media') {
    let name;
    try { name = decodeURIComponent(req.headers['x-file-name'] || ''); }
    catch { fail(400, 'Invalid file name.'); }
    const asset = await importMedia(req, {
      type:req.headers['content-type'], size:Number(req.headers['content-length']), name,
    }, ctx);
    ctx.state.assets[asset.id] = asset;
    ctx.save();
    ctx.send(res, 201, asset);
    return true;
  }
  const match = path.match(/^\/media\/([a-f\d-]{36})$/);
  if (!match || !['GET', 'HEAD'].includes(req.method)) return false;
  const asset = ctx.state.assets[match[1]];
  if (!asset) fail(404, 'Media not found.');
  const file = resolve(ctx.mediaDirectory, asset.id);
  const info = await lstat(file).catch(() => null);
  if (!info?.isFile() || !info.size) fail(404, 'Source file missing. Attach it again.');
  const { size } = info;
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  const start = range ? (range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))) : 0;
  const end = range?.[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end || (req.headers.range && (!range || (!range[1] && !range[2])))) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + size });
    res.end();
    return true;
  }
  const headers = {
    'Content-Disposition': 'inline; filename="postcannon.' + extensions[asset.type] + '"',
    'Content-Type': asset.type, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400',
  };
  if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') res.end();
  else {
    const stream = createReadStream(file, { start, end });
    res.on('close', () => stream.destroy());
    stream.on('error', () => res.destroy()).pipe(res);
  }
  return true;
}
