import { isHandoff } from './public/handoff.js';

const hosts = {
  x: ['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'],
  tiktok: ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'],
  reddit: ['reddit.com', 'www.reddit.com', 'old.reddit.com', 'new.reddit.com', 'redd.it'],
  bluesky: ['bsky.app'],
  instagram: ['instagram.com', 'www.instagram.com'],
};
const handles = {
  x: /^[a-z0-9_]{1,15}$/i,
  tiktok: /^(?!.*\.\.)[a-z0-9_.]{1,23}[a-z0-9_]$/i,
  reddit: /^[a-z0-9_-]{1,20}$/i,
};

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function parseLink(network, value) {
  // Match the literal authority before URL parsing. Reject credentials, ports,
  // lookalike hosts, escaped separators and dot segments, even after normalization.
  const match = /^https:\/\/([a-z0-9.-]+)(\/[^?#]*)(?:[?#].*)?$/i.exec(value);
  const host = match?.[1].toLowerCase();
  const path = match?.[2];
  if (!hosts[network]?.includes(host) || /[\s\\\x00-\x1f\x7f]/.test(value) ||
      /%(?:2f|5c|2e|00)|\/\.{1,2}(?:\/|$)/i.test(path)) invalid('Use a direct HTTPS post link from ' + hosts[network][0] + '.');
  // Tracking parameters and fragments are unnecessary for these post URLs.
  const url = new URL('https://' + host + path).href;
  let parts;
  if (network === 'x') {
    parts = /^\/(?:([a-z0-9_]{1,15})\/status|i\/web\/status)\/(\d{1,25})(?:\/(?:photo|video)\/\d+)?\/?$/i.exec(path);
    if (parts) return { url, remoteId: parts[2], author: parts[1]?.toLowerCase() === 'i' ? undefined : parts[1] };
  } else if (network === 'tiktok') {
    if (['vm.tiktok.com', 'vt.tiktok.com'].includes(host)) {
      if (/^\/[a-z0-9_-]{5,40}\/?$/i.test(path)) return { url };
    } else {
      parts = /^\/@([^/]+)\/(?:video|photo)\/(\d{1,25})\/?$/.exec(path);
      if (parts && handles.tiktok.test(parts[1])) return { url, remoteId: parts[2], author: parts[1] };
      if (/^\/t\/[a-z0-9_-]{5,40}\/?$/i.test(path)) return { url };
    }
  } else if (network === 'reddit') {
    if (host === 'redd.it') parts = /^\/([a-z0-9]{2,20})\/?$/i.exec(path);
    else {
      parts = /^\/(?:(?:r|user)\/[a-z0-9_-]{1,24}\/)?comments\/([a-z0-9]{2,20})(?:\/[^/]+)?\/?$/i.exec(path);
      if (/^\/r\/[a-z0-9_]{2,21}\/s\/[a-z0-9_-]{5,40}\/?$/i.test(path)) return { url };
    }
    if (parts) return { url, remoteId: parts[1].toLowerCase() };
  } else if (network === 'instagram') {
    // The share shortcode is different from the API's numeric media ID.
    parts = /^\/(?:[a-z0-9_.]{1,30}\/)?(?:p|reels?|tv)\/([a-z0-9_-]{2,64})\/?$/i.exec(path);
    if (parts) return { url, shortcode: parts[1] };
  } else if (network === 'bluesky') {
    parts = /^\/profile\/(did:(?:plc|web):[a-z0-9.:-]+|[a-z0-9-]+(?:\.[a-z0-9-]+)+)\/post\/([a-z0-9_-]{2,64})\/?$/i.exec(path);
    if (parts) return { url, remoteId: 'at://' + parts[1] + '/app.bsky.feed.post/' + parts[2] };
  }
  invalid('Use the published post link, including the post identifier.');
}

// Shared by initial confirmations and later history corrections. Only return
// fields derived from the supplied URL and handoff handle, never raw input.
export function validatePublication(network, input, target = {}) {
  if (!Object.hasOwn(hosts, network)) invalid('Unknown destination.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Provide publication details.');
  const { url = '', handle = '' } = input;
  if (typeof url !== 'string' || url.length > 2048) invalid('Enter a post URL up to 2,048 characters.');
  if (typeof handle !== 'string' || handle.length > 64) invalid('Enter the active account handle.');
  const details = {};
  const active = handle.trim().replace(network === 'reddit' ? /^(?:@|\/?u\/)/i : /^@/, '');
  const handlePattern = network === 'instagram' && target.delivery === 'dia'
    ? /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9_.]{1,30}$/i : handles[network];
  if (handle.trim() && !handlePattern?.test(active)) invalid('Check the active account handle for this destination.');
  const { author, remoteId, ...link } = url.trim() ? parseLink(network, url.trim()) : {};
  const recorded = target.status === 'published' ? target.handle : undefined;
  const user = active || author;
  if ((author && active && author.toLowerCase() !== active.toLowerCase()) ||
      (recorded && user && recorded.replace(/^@/, '').toLowerCase() !== user.toLowerCase())) {
    invalid('The post link and active account must refer to the same handle.');
  }
  if (user && !recorded) details.handle = user;
  if (remoteId && target.remoteId) {
    const known = String(target.remoteId);
    // A profile handle can point to the stored DID. Two explicit DIDs,
    // however, must match in addition to the record key.
    const bothDids = known.startsWith('at://did:') && remoteId.startsWith('at://did:');
    const sameId = network === 'bluesky' && !bothDids ? known.split('/').at(-1) === remoteId.split('/').at(-1)
      : network === 'reddit' ? known.toLowerCase().replace(/^t3_/, '') === remoteId : known === remoteId;
    if (!sameId) invalid('The post link does not match the recorded remote ID.');
  } else if (remoteId) details.remoteId = remoteId;
  return { ...details, ...link };
}

const results = {
  published: 'published', ready: 'awaiting', verify: 'awaiting', failed: 'failed', canceled: 'canceled',
  scheduled: 'scheduled', submitting: 'sending', uploading: 'sending',
};
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

function storedLink(network, value, target) {
  if (!value) return {};
  try { return validatePublication(network, { url: value }, target); }
  catch { return {}; } // Old confirmations only checked the scheme. Don't render unsafe links.
}

function delivery(post, target, campaigns) {
  const { network, status, version = 0, message } = target;
  const events = (target.events ?? []).map(event => ({
    at: time(event.at), status: event.status ?? event.kind, message: event.message,
    network: event.network, previousNetwork: event.previousNetwork, due: time(event.due),
    accountId: event.accountId, handle: event.handle, remoteId: event.remoteId,
    url: storedLink(event.network ?? network, event.url, event).url,
  }));
  const latest = events.findLast(event => event.status === status);
  const publishedAt = status === 'published' ? time(target.publishedAt) ?? latest?.at ?? null : null;
  const at = status === 'published' ? publishedAt : latest?.at ?? time(target.updatedAt) ??
    (status === 'ready' ? time(target.readyAt) : null);
  const handoff = isHandoff(target);
  const savedUrl = target.url || latest?.url;
  const link = storedLink(network, savedUrl, { status, handle: target.handle || latest?.handle,
    remoteId: target.remoteId || latest?.remoteId });
  const source = post.source ?? {};
  const briefId = post.briefId ?? source.briefId;
  return {
    id: post.id + ':' + network, postId: post.id, title: post.title || 'Untitled post', network, status,
    result: Object.hasOwn(results, status) ? results[status] : 'unknown',
    version, at, publishedAt, due: time(target.due ?? post.due), events, message, handoff,
    accountId: target.accountId || latest?.accountId, handle: target.handle || latest?.handle || link.handle,
    remoteId: target.remoteId || latest?.remoteId || link.remoteId, shortcode: target.shortcode || link.shortcode,
    url: link.url, invalidLink: Boolean(savedUrl && !link.url),
    policy: target.policy,
    caption: target.caption, redditTitle: target.redditTitle, subreddit: target.subreddit,
    assetId: target.assetId ?? post.assetId, masterId: post.assetId, draftId: post.draftId,
    campaign: campaigns.get(briefId), briefId, ideaId: source.ideaId, libraryId: source.libraryId,
    workshopId: source.workshopId ?? source.conversationId, revision: source.revision,
    intentionalReuse: Boolean(post.intentionalReuse || source.intentionalReuse),
  };
}

// One result per destination, even after retries. Only actual status events
// and publishedAt establish a publication time. A due date is never evidence.
export function buildHistory(state) {
  const campaigns = new Map((state.creative?.briefs ?? []).map(brief => [brief.id, brief.name]));
  const rows = (state.posts ?? []).flatMap(post => post.targets.map(target => delivery(post, target, campaigns)));
  const timestamp = row => Date.parse(row.at || row.due) || 0;
  return rows.sort((a, b) => timestamp(b) - timestamp(a));
}

function search(state, params) {
  const status = params.get('status');
  const network = params.get('network');
  const postId = params.get('postId');
  const limit = Number(params.get('limit') ?? 25);
  const offset = Number(params.get('offset') ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) invalid('Invalid page.');
  if (network && !Object.hasOwn(hosts, network)) invalid('Choose a destination.');
  if (status && !Object.hasOwn(results, status) && !Object.values(results).includes(status) && status !== 'unknown') {
    invalid('Choose a result.');
  }
  const query = (params.get('q') ?? '').trim().toLowerCase();
  if (query.length > 300) invalid('Use up to 300 characters in your search.');
  const terms = query.split(/\s+/).filter(Boolean);
  const all = buildHistory(state).filter(row => !postId || row.postId === postId);
  const published = all.filter(row => row.result === 'published');
  const coverage = {
    total: all.length, published: published.length,
    missingTimes: published.filter(row => !row.publishedAt).length,
    missingAccounts: published.filter(row => !row.accountId && !row.handle).length,
    missingIds: published.filter(row => !row.remoteId).length,
    missingLinks: published.filter(row => !row.url).length,
    missingEvents: all.filter(row => !row.events.some(event => event.status !== 'details')).length,
  };
  const rows = all.filter(row => {
    if (network && network !== row.network) return false;
    if (status && status !== row.result && status !== row.status) return false;
    if (!terms.length) return true;
    const text = [
      row.title, row.caption, row.redditTitle, row.subreddit, row.campaign, row.postId, row.network, row.status, row.result,
      row.handle && '@' + row.handle, row.accountId, row.remoteId, row.shortcode, row.url, row.message, row.at, row.due,
      ...row.events.flatMap(event => [event.status, event.message, event.handle, event.accountId, event.remoteId]),
    ].join('\n').toLowerCase();
    return terms.every(term => text.includes(term));
  });
  return { items: rows.slice(offset, offset + limit), total: rows.length, coverage };
}

function addDetails(postId, network, input, { state, save, fail }) {
  const post = state.posts.find(item => item.id === postId);
  const target = post?.targets.find(item => item.network === network);
  if (!target) fail(404, 'Delivery not found.');
  if (target.status !== 'published') fail(409, 'Confirm publication before adding details.');
  if (input.version !== (target.version ?? 0)) fail(409, 'This delivery changed. Refresh and try again.');
  const current = delivery(post, target, new Map());
  const details = validatePublication(network, input, current);
  if (current.url && details.url && current.url !== details.url) fail(409, 'This delivery already has a link.');
  if (current.url === details.url) delete details.url;
  if (!details.url && !details.handle) invalid('Provide a missing post link or active account handle.');

  // This is a metadata event, not a second publication. Keep worker references
  // intact, including while a direct adapter is completing media cleanup.
  const at = new Date().toISOString();
  const event = {
    kind: 'details', at, network, accountId: target.accountId, handle: details.handle ?? current.handle,
    remoteId: details.remoteId ?? current.remoteId, url: details.url ?? current.url,
  };
  const previous = { ...target };
  const version = post.version;
  Object.assign(target, details, { updatedAt: at, version: (target.version ?? 0) + 1,
    events: [...(target.events ?? []), event] });
  post.version = (version ?? 0) + 1;
  try { save(); }
  catch (error) {
    for (const key of Object.keys(target)) if (!Object.hasOwn(previous, key)) delete target[key];
    Object.assign(target, previous);
    if (version === undefined) delete post.version;
    else post.version = version;
    throw error;
  }
  return { postId, network, version: target.version, url: target.url, handle: target.handle, remoteId: target.remoteId };
}

export async function route(req, res, path, ctx) {
  if (req.method === 'GET' && path === '/api/history') {
    ctx.send(res, 200, search(ctx.state, new URL(req.url, 'http://localhost').searchParams));
    return true;
  }
  const link = path.match(/^\/api\/history\/([a-zA-Z0-9_-]+)\/([a-z]+)\/link$/);
  if (!link || req.method !== 'POST') return false;
  ctx.send(res, 200, addDetails(link[1], link[2], await ctx.readJson(req), ctx));
  return true;
}
