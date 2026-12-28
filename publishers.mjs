import { openAsBlob } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const env = process.env;
const videoService = 'https://video.bsky.app';

async function request(url, { token, body, method, headers, videoUpload, timeout = 90_000, ...options } = {}) {
  const response = await fetch(url, {
    ...options,
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
  const data = await response.json().catch(() => ({}));
  const job = data.jobStatus ?? data;
  if (videoUpload && job.error === 'already_exists' && job.jobId) return job;
  if (!response.ok || data.error || data.errors?.length) {
    const authentication = [401,403].includes(response.status) || data.error?.code === 190;
    const message = authentication ? 'Authentication failed. Test the connection in Accounts.'
      : response.status === 429 ? 'Publishing limit reached. Try again later.'
      : 'Platform rejected the request (' + response.status + '). Check the post and account settings.';
    throw Object.assign(new Error(message), { authentication,
      rejected: response.status >= 400 && response.status < 500 && ![408,409].includes(response.status) });
  }
  return data;
}

function json(token, data) {
  return { token, body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } };
}

async function waitFor(check, readStatus, ready, failed, interval = () => 5_000) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const result = await check();
    const status = readStatus(result);
    if (ready.includes(status)) return result;
    if (failed.includes(status)) throw new Error(result.error ?? result.message ?? `Media processing: ${status}`);
    await delay(interval(result));
  }
  throw new Error('Media processing timed out before submission.');
}

export const accountFields = {
  instagram: ['IG_ACCOUNT_ID', 'IG_TOKEN', 'IG_API_VERSION'],
  bluesky: ['BSKY_HANDLE', 'BSKY_APP_PASSWORD'],
};

export const configured = Object.fromEntries(
  ['instagram', 'bluesky', 'x', 'tiktok', 'reddit'].map((network) => [network, false]),
);

export function instagramBase(login = env.IG_LOGIN || 'instagram', version = env.IG_API_VERSION) {
  if (!['instagram', 'unified'].includes(login) || !/^v\d+\.\d+$/.test(version)) {
    throw Object.assign(new Error('Choose a Meta login type and a Graph API version such as v27.0.'), { status: 400 });
  }
  const host = login === 'unified' ? 'graph.facebook.com' : 'graph.instagram.com';
  return 'https://' + host + '/' + version;
}

export function applyAccounts(accounts) {
  // Account files written before Unified Login contain Instagram User tokens.
  if (accounts.instagram) env.IG_LOGIN = accounts.instagram.IG_LOGIN || 'instagram';
  for (const [network, fields] of Object.entries(accountFields)) {
    for (const key of fields) {
      if (accounts[network]?.[key]) env[key] = accounts[network][key];
    }
    configured[network] = fields.every((key) => Boolean(env[key]));
  }
}

export const publishers = {
  async instagram({ target, asset, submit, stage, cleanup, published }) {
    const base = instagramBase();
    const token = env.IG_TOKEN;
    const accountId = env.IG_ACCOUNT_ID;
    const mediaUrl = await stage(asset);
    const isVideo = asset.type === 'video/mp4';
    const media = isVideo
      ? { media_type: 'REELS', video_url: mediaUrl }
      : { image_url: mediaUrl };
    if (isVideo && Number.isInteger(target.coverMs)) media.thumb_offset = String(target.coverMs);
    const container = await request(`${base}/${accountId}/media`, {
      token, body: new URLSearchParams({ ...media, caption: target.caption }),
    });
    if (!container.id) throw new Error('Instagram did not return a media container.');
    await waitFor(
      () => request(`${base}/${container.id}?fields=status_code`, { token }),
      (result) => result.status_code, ['FINISHED'], ['ERROR', 'EXPIRED'],
    );
    await cleanup();
    await submit();
    const result = await request(`${base}/${accountId}/media_publish`, {
      token, body: new URLSearchParams({ creation_id: container.id }),
    });
    if (!result.id) throw new Error('Missing Instagram post ID.');
    const delivery = { remoteId: String(result.id) };
    published?.(delivery);
    // Link retrieval is best effort. The publish call has already succeeded.
    try {
      const { permalink } = await request(base + '/' + result.id + '?fields=permalink', { token, timeout: 12000 });
      const link = new URL(permalink);
      if (link.protocol === 'https:' && ['instagram.com','www.instagram.com'].includes(link.host)) delivery.url = link.href;
    } catch { /* History retains the ID even if read access is restricted. */ }
    return delivery;
  },

  async bluesky({ target, asset, submit }) {
    const host = 'https://bsky.social/xrpc';
    const session = await request(`${host}/com.atproto.server.createSession`, json(null, {
      identifier: env.BSKY_HANDLE, password: env.BSKY_APP_PASSWORD,
    }));
    const pds = session.didDoc?.service?.find(({ id }) => id.endsWith('#atproto_pds'))?.serviceEndpoint;
    if (!session.did || !session.accessJwt || !pds || new URL(pds).protocol !== 'https:') throw new Error('Bluesky account host is unavailable.');
    const rpc = `${pds.replace(/\/$/, '')}/xrpc`;
    const token = session.accessJwt;
    const collection = 'app.bsky.feed.post';
    const record = { $type: collection, text: target.caption, createdAt: new Date().toISOString() };
    if (asset) {
      const bytes = await openAsBlob(asset.path, { type: asset.type });
      if (asset.type === 'video/mp4') {
        if (!session.emailConfirmed) throw new Error('Verify your Bluesky email before uploading video.');
        const auth = new URLSearchParams({
          aud: `did:web:${new URL(pds).hostname}`, lxm: 'com.atproto.repo.uploadBlob',
          exp: String(Math.floor(Date.now() / 1000) + 1800),
        });
        const service = await request(`${rpc}/com.atproto.server.getServiceAuth?${auth}`, { token });
        const query = new URLSearchParams({ did: session.did, name: 'postcannon.mp4' });
        const uploaded = await request(`${videoService}/xrpc/app.bsky.video.uploadVideo?${query}`, {
          token: service.token, body: bytes, videoUpload: true, timeout: 600000, headers: { 'Content-Type': 'video/mp4' },
        });
        const job = uploaded.jobStatus ?? uploaded;
        if (job.did && job.did !== session.did) throw new Error('Bluesky video belongs to a different account.');
        if (!job.blob && !job.jobId) throw new Error('Bluesky video was not accepted. Check email verification and upload limits.');
        const result = job.blob ? job : await waitFor(
          async () => (await request(`${videoService}/xrpc/app.bsky.video.getJobStatus?jobId=${encodeURIComponent(job.jobId)}`)).jobStatus,
          (status) => status.state, ['JOB_STATE_COMPLETED'], ['JOB_STATE_FAILED'],
        );
        if (!result.blob || (result.did && result.did !== session.did)) throw new Error('Bluesky did not return a processed video for this account.');
        record.embed = { $type: 'app.bsky.embed.video', video: result.blob, alt: target.alt };
      } else {
        const result = await request(`${rpc}/com.atproto.repo.uploadBlob`, {
          token, body: bytes, headers: { 'Content-Type': asset.type },
        });
        if (!result.blob) throw new Error('Bluesky did not return an uploaded image.');
        record.embed = { $type: 'app.bsky.embed.images', images: [{ image: result.blob, alt: target.alt }] };
      }
    }
    await submit();
    const result = await request(`${rpc}/com.atproto.repo.createRecord`, json(token, {
      repo: session.did, collection, record,
    }));
    if (!result.uri?.startsWith('at://' + session.did + '/' + collection + '/')) throw new Error('Missing Bluesky post ID.');
    return { remoteId: result.uri, url: `https://bsky.app/profile/${session.did}/post/${result.uri.split('/').pop()}` };
  },
};
