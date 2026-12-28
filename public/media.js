// Local checks only. Account eligibility, quotas and final processing stay with the platform.
// References checked 2026-12-26. MB here is decimal, the local source limit is 2 GiB.
// https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media
// https://help.x.com/en/using-x/x-videos (web handoff, standard account)
// https://help.x.com/en/using-x/posting-gifs-and-pictures
// https://docs.x.com/fundamentals/counting-characters
// https://developers.tiktok.com/docs/en/content-posting-api-media-requirements
// https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
// https://developers.tiktok.com/doc/content-posting-api-reference-photo-post
// https://support.reddithelp.com/hc/en-us/articles/360043034412
// https://redditinc.com/news/video-is-coming-to-reddit
const networks = {
  instagram: { label: 'Instagram', caption: 2200, video: 300, image: 8 },
  bluesky: { label: 'Bluesky', caption: 300, video: 300, image: 2 },
  x: { label: 'X', caption: 280, video: 512, image: 5 },
  reddit: { label: 'Reddit', caption: 40000 },
  tiktok: { label: 'TikTok', caption: 2200 },
};
const formats = {
  'video/mp4': 'MP4', 'video/quicktime': 'MOV', 'video/webm': 'WebM',
  'image/jpeg': 'JPEG', 'image/png': 'PNG',
};
const mb = 1_000_000;
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

// Estimate the web counter without twitter-text. NFC, weighted code points,
// emoji clusters and links shortened by t.co. Link recognition is approximate.
// https://github.com/twitter/twitter-text/blob/master/config/v3.json
function xCount(text) {
  let count = 0;
  const link = /(?<![\w@.])(?:https?:\/\/[^\s<>]+|(?:[\w-]+\.)+[a-z]{2,63}\b(?:[/?#][^\s<>]*)?)/giu;
  const shortened = text.normalize().replace(link, value => 'x'.repeat(23) + value.match(/[.,!?;:)]*$/u)[0]);
  for (const { segment } of segmenter.segment(shortened)) {
    if (/\p{Emoji_Presentation}|\uFE0F|\u20E3/u.test(segment)) {
      count += 2;
      continue;
    }
    for (const char of segment) {
      const n = char.codePointAt(0);
      count += n <= 4351 || (n >= 8192 && n <= 8205) || (n >= 8208 && n <= 8223) ||
        (n >= 8242 && n <= 8247) ? 1 : 2;
    }
  }
  return count;
}

// Single-request uploadVideo specifies MP4, without its own numeric per-file cap.
// Use the embed limits and app duration as local ceilings. getUploadLimits is
// authenticated and reports remaining daily quotas, not per-file limits.
// https://github.com/bluesky-social/atproto/tree/main/packages/api/lexicons/app/bsky/video
// https://github.com/bluesky-social/atproto/tree/main/packages/api/lexicons/app/bsky/embed
// https://github.com/bluesky-social/atproto/blob/main/packages/api/lexicons/app/bsky/feed/post.json
// https://github.com/bluesky-social/social-app/blob/main/src/lib/constants.ts
// https://github.com/bluesky-social/social-app/pull/11528
function captionCount(network, text) {
  if (network === 'x') return xCount(text);
  if (network === 'tiktok') return text.length;
  if (network !== 'bluesky') return Array.from(text).length;
  let count = 0;
  for (const _ of segmenter.segment(text)) count++;
  return count;
}

function checkVideo(network, asset, errors, warnings) {
  const { width, height, codec, duration, fps, audioCodec, audioChannels, sampleRate, bitrate } = asset;
  const ratio = asset.aspectRatio || width / height;
  if (network === 'instagram') {
    if (duration < 3 || duration > 900) errors.push('Trim or extend the Reel to 3–900 seconds.');
    if (width > 1920) errors.push('Resize to at most 1920 pixels wide.');
    if (ratio < 0.01 || ratio > 10) errors.push('Crop to an aspect ratio between 0.01:1 and 10:1.');
    else if (Math.abs(ratio - 9 / 16) > 0.01) warnings.push('Use 9:16 to avoid cropping or empty space.');
    if (!['h264', 'hevc'].includes(codec)) errors.push('Encode the video as H.264 or HEVC.');
    if (fps < 23 || fps > 60) errors.push('Export at 23–60 fps.');
    if (audioCodec && (audioCodec !== 'aac' || sampleRate > 48000 || audioChannels > 2)) {
      errors.push('Use mono or stereo AAC audio at 48 kHz or less.');
    }
    if ((asset.pixelFormat && !/^(yuva?j?420|nv12|p010)/.test(asset.pixelFormat)) ||
        (asset.fieldOrder && !['unknown', 'progressive'].includes(asset.fieldOrder))) {
      errors.push('Export progressive video with 4:2:0 color sampling.');
    }
    if (bitrate > 25 * mb) errors.push('Reduce the video bitrate to 25 Mbps or less.');
  } else if (network === 'bluesky') {
    if (duration > 600) errors.push('Trim the video to 10 minutes or less.');
    if (codec !== 'h264') warnings.push('For reliable playback, export an H.264 MP4.');
  } else if (network === 'x') {
    if (duration > 140) errors.push('Trim to 140 seconds for a standard X account.');
    if (width < 32 || height < 32 || width > 1920 || height > 1900 || Math.min(width, height) > 1200) {
      errors.push('Resize within 32 × 32 and 1920 × 1200 landscape or 1200 × 1900 portrait for X web.');
    }
    if (ratio < 1 / 2.39 || ratio > 2.39) errors.push('Crop to between 1:2.39 and 2.39:1.');
    if (fps > 40) errors.push('Export at 40 fps or less for X web.');
    if (bitrate > 25 * mb) errors.push('Reduce the video bitrate to 25 Mbps or less.');
    if (codec !== 'h264' || (audioCodec && audioCodec !== 'aac')) warnings.push('Use H.264 with AAC audio for X web.');
  } else if (network === 'reddit') {
    if (duration > 900) errors.push('Trim to 15 minutes for a standard Reddit account.');
    if (codec !== 'h264') warnings.push('Use H.264 for broader playback support.');
  } else if (network === 'tiktok') {
    // Manual uploads can differ from TikTok's documented API recommendations.
    if (duration > 600) warnings.push('Trim to 10 minutes or check your in-app upload limit.');
    if (Math.min(width, height) < 360 || Math.max(width, height) > 4096) warnings.push('Aim for 360–4096 pixels per side.');
    if (!['h264', 'hevc', 'vp8', 'vp9'].includes(codec)) warnings.push('Export H.264, HEVC, VP8 or VP9 video.');
    if (fps < 23 || fps > 60) warnings.push('Use 23–60 fps for compatibility.');
  }
}

function checkMedia(network, asset, errors, warnings, pending, delivery) {
  if (asset.inspectionError) {
    errors.push('This file could not be inspected. Select the original file again.');
    return;
  }
  if (!Object.hasOwn(formats, asset.type) || !Number.isSafeInteger(asset.size) ||
      asset.size < 1 || asset.size > 2 * 1024 ** 3) {
    errors.push('Choose an MP4, MOV, WebM, JPEG or PNG up to 2 GiB.');
    return;
  }
  const video = asset.type.startsWith('video/');
  const reviewInstagram = network === 'instagram' && delivery === 'dia';
  if (reviewInstagram) {
    // The web uploader has its own constraints. Keep API constraints advisory
    // while still rejecting unreadable files and requiring a compatible container.
    if (asset.type === 'video/webm') errors.push('Convert the WebM file to MP4 for Instagram.');
    if (!pending && (!asset.width || !asset.height || !asset.codec || (video && (!asset.duration || !asset.fps)))) {
      errors.push('Media details are missing. Select the original file again.');
    } else if (!pending && video) {
      checkVideo(network, asset, warnings, warnings);
    }
    return;
  }
  const max = networks[network][video ? 'video' : 'image'];
  if (max && asset.size > max * mb) errors.push('Compress to ' + max + ' MB or less.');
  if (video && ['instagram', 'bluesky'].includes(network) && asset.type !== 'video/mp4') {
    errors.push('Convert to MP4 for direct publishing.');
  } else if (asset.type === 'video/webm' && ['reddit', 'x'].includes(network)) {
    errors.push('Convert the WebM file to MP4 or MOV.');
  }
  if (network === 'instagram' && asset.type === 'image/png') errors.push('Export the image as JPEG.');
  if (network === 'tiktok' && !video && (asset.type !== 'image/jpeg' || asset.size > 20 * mb)) {
    warnings.push('Use a JPEG up to 20 MB for compatibility.');
  }
  // Conservative handoff guidance only. Reddit documents its duration limit
  // but doesn't publish a uniform file-size cap for every posting client.
  if (network === 'reddit' && asset.size >= (video ? 1000 : 20) * mb) {
    warnings.push('Check the Reddit uploader or compress below ' + (video ? '1 GB.' : '20 MB.'));
  }
  if (pending) return;
  if (![asset.width, asset.height].every(n => Number.isInteger(n) && n > 0) || !asset.codec ||
      (video && ![asset.duration, asset.fps].every(n => Number.isFinite(n) && n > 0))) {
    errors.push('Media details are missing. Select the original file again.');
    return;
  }
  if (video) return checkVideo(network, asset, errors, warnings);
  if (network === 'instagram') {
    const ratio = asset.aspectRatio || asset.width / asset.height;
    if (ratio < 0.8 || ratio > 1.91) errors.push('Crop the photo to between 4:5 and 1.91:1.');
    if (asset.width < 320 || asset.width > 1440) warnings.push('Use a width of 320–1440 pixels to avoid resizing.');
  }
}

export function checkTarget(target, asset) {
  const pending = asset instanceof Blob;
  const { network } = target;
  const errors = [], warnings = [];
  const caption = (target.caption ?? '').trim();
  const label = Object.hasOwn(networks, network) && networks[network].label;
  const limit = network === 'tiktok' && asset?.type?.startsWith('image/') ? 4000 : networks[network]?.caption;
  const count = captionCount(network, caption);
  if (!label) errors.push('Choose a supported destination.');
  else {
    if (count > limit) {
      const message = 'Shorten the caption to ' + limit + (network === 'x' ? ' weighted characters for standard X.' : ' characters.');
      (network === 'tiktok' ? warnings : errors).push(message);
    }
    if (network === 'bluesky') {
      if (new TextEncoder().encode(caption).length > 3000) errors.push('Shorten the caption to 3000 UTF-8 bytes or less.');
      if (target.alt?.length > 1000) errors.push('Shorten alt text to 1000 characters.');
    }
    if (network === 'reddit' && target.redditTitle?.length > 300) errors.push('Shorten the post title to 300 characters.');
    if (asset) checkMedia(network, asset, errors, warnings, pending, target.delivery);
    else if (network === 'instagram' || network === 'tiktok') errors.push('Add a photo or video.');
    else if (!caption) errors.push('Write a caption or add media.');
  }
  return { network, label, ok: !pending && !errors.length, errors, warnings, count, limit };
}

function describeMedia(asset) {
  const { width, height, duration, codec, fps, aspectRatio, type, size } = asset;
  const info = [formats[type]];
  if (size) info.push(size < mb ? Math.ceil(size / 1000) + ' KB' : +(size / mb).toFixed(2) + ' MB');
  if (width && height) {
    const ratio = aspectRatio || width / height;
    const common = [[9, 16], [16, 9], [4, 5], [1, 1], [4, 3], [3, 4]].find(([a, b]) => Math.abs(ratio - a / b) < 0.0001);
    info.push(width + ' × ' + height, common ? common.join(':') : +ratio.toFixed(3) + ':1');
  }
  if (Number.isFinite(duration)) info.push(+duration.toFixed(2) + ' s', codec?.toUpperCase());
  if (Number.isFinite(fps)) info.push(+fps.toFixed(2) + ' fps');
  if (asset instanceof Blob) info.push('Checking media…');
  return info.filter(Boolean).join(' · ');
}

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}

export function renderPreflight(root, targets, asset) {
  const checks = targets.map(target => checkTarget(target, asset));
  root.replaceChildren();
  if (!checks.length && !asset) return false;
  const section = node('section', '', 'media-checks');
  section.setAttribute('aria-label', 'Media and caption checks');
  if (asset) section.append(node('p', describeMedia(asset), 'muted'));
  for (const { label, network, errors, warnings, count, limit, ok } of checks) {
    const row = node('div', '', 'media-result');
    const title = node('div', '', 'media-heading');
    const status = errors.length ? 'Needs changes' : !ok ? 'Checking' : warnings.length ? 'Review' : 'Ready';
    title.append(node('strong', label + ' · ' + status),
      node('span', (network === 'x' ? '≈ ' : '') + count + ' / ' + limit, 'muted'));
    row.append(title);
    if (errors.length) row.append(node('p', errors.join(' '), 'media-error'));
    if (warnings.length) row.append(node('p', warnings.join(' '), 'muted'));
    section.append(row);
  }
  const failed = checks.filter(check => check.errors.length);
  if (failed.length && checks.some(check => check.ok)) {
    section.append(node('p', 'Fix or deselect ' + failed.map(check => check.label).join(', ') + ' to queue the other destinations.'));
  }
  root.append(section);
  return !!checks.length && checks.every(check => check.ok);
}
