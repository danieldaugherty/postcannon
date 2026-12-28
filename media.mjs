import { execFile } from 'node:child_process';
import { lstat, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const demuxers = {
  'video/mp4': 'mov', 'video/quicktime': 'mov', 'video/webm': 'matroska',
  'image/jpeg': 'jpeg_pipe', 'image/png': 'png_pipe',
};
const entries = [
  'format=duration', 'format_tags=major_brand',
  'stream=codec_type,codec_name,width,height,duration,avg_frame_rate,r_frame_rate,sample_aspect_ratio,pix_fmt,field_order,bit_rate,channels,sample_rate',
  'stream_disposition=attached_pic,default', 'stream_side_data=rotation',
].join(':');

function rejectMedia(message, status = 415) {
  throw Object.assign(new Error(message), { status });
}

function rational(value) {
  const [n, d] = value?.split(/[/:]/).map(Number) ?? [];
  return n > 0 && d > 0 && Number.isFinite(n / d) ? n / d : 0;
}

async function validContainer(file, type, brand, codec) {
  if (type === 'image/png') return codec === 'png';
  if (type === 'image/jpeg') return codec === 'mjpeg';
  if (type === 'video/quicktime') return !brand || brand.trim() === 'qt';
  if (type === 'video/mp4') return /^(iso.|mp4[12v]|M4V |avc1|dash|MSNV|cmf[sc])$/i.test(brand);
  // ffprobe groups Matroska and WebM. Check the EBML DocType in the header.
  const handle = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096));
    return buffer.subarray(0, bytesRead).includes(Buffer.from('4282847765626d', 'hex'));
  } finally {
    await handle.close();
  }
}

async function probe(file, type) {
  try {
    // Force one local demuxer so an untrusted upload cannot select a playlist
    // or network input. execFile uses spawn without a shell and bounds both pipes.
    const { stdout, stderr } = await run('ffprobe', [
      '-v', 'error', '-protocol_whitelist', 'file', '-f', demuxers[type],
      '-threads', '1', '-max_streams', '32', '-max_alloc', '67108864',
      '-max_pixels', '100000000', '-probesize', '2097152', '-analyzeduration', '2000000',
      '-show_entries', entries, '-of', 'json', '-i', file,
    ], { timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 128 * 1024 });
    if (!stderr.trim()) return JSON.parse(stdout);
  } catch (error) {
    if (['ENOENT', 'EACCES'].includes(error.code)) {
      rejectMedia('Install ffprobe and make it available to PostCannon to inspect uploads.', 503);
    }
    if (error.killed) rejectMedia('Media inspection timed out. Re-export the file and try again.');
  }
  rejectMedia('Could not read this media. Re-export it as MP4, MOV, WebM, JPEG or PNG.');
}

export async function inspectMedia(path, asset) {
  const file = resolve(path);
  const { type } = asset;
  if (!Object.hasOwn(demuxers, type)) rejectMedia('Choose an MP4, MOV, WebM, JPEG or PNG file.');
  const stats = await lstat(file);
  if (!stats.isFile() || !stats.size || (asset.size != null && stats.size !== asset.size)) {
    rejectMedia('The upload is empty or incomplete. Select the file again.');
  }
  if (stats.size > 2 * 1024 ** 3) rejectMedia('Choose a file up to 2 GiB.', 413);

  const { streams = [], format } = await probe(file, type);
  const videos = streams.filter(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const video = videos.find(s => s.disposition?.default) ?? videos[0];
  if (!video?.codec_name || ![video.width, video.height].every(n => Number.isInteger(n) && n > 0) ||
      video.width * video.height > 100000000) {
    rejectMedia('Choose a readable image or a video with a playable picture track.');
  }
  if (!await validContainer(file, type, format?.tags?.major_brand, video.codec_name)) {
    rejectMedia('The file contents do not match its type. Export it again in the selected format.');
  }
  const rotation = video.side_data_list?.find(side => Number.isFinite(side.rotation))?.rotation ?? 0;
  const sideways = Math.abs(rotation) % 180 === 90;
  const width = sideways ? video.height : video.width;
  const height = sideways ? video.width : video.height;
  const sar = rational(video.sample_aspect_ratio) || 1;
  const aspectRatio = (width / height) * (sideways ? 1 / sar : sar);
  const details = { width, height, aspectRatio, codec: video.codec_name };
  if (type.startsWith('image/')) return details;

  const duration = Number(format?.duration ?? video.duration);
  const fps = rational(video.avg_frame_rate) || rational(video.r_frame_rate);
  if (!Number.isFinite(duration) || duration <= 0 || !fps) {
    rejectMedia('Video length or frame rate is missing. Export a finished video file.');
  }
  const audio = streams.find(s => s.codec_type === 'audio');
  return {
    ...details, duration, fps, rotation, pixelFormat: video.pix_fmt, fieldOrder: video.field_order,
    bitrate: Number(video.bit_rate) || null, audioCodec: audio?.codec_name ?? null,
    audioChannels: audio?.channels ?? null, sampleRate: Number(audio?.sample_rate) || null,
  };
}
