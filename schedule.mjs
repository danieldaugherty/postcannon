import { findDuplicates } from './duplicates.mjs';

function field(input, target, key) {
  return Object.hasOwn(input, key) ? input[key] : target[key] ?? '';
}

export async function route(req, res, path, ctx) {
  const match = path.match(/^\/api\/posts\/([a-zA-Z0-9_-]+)\/([a-z]+)\/edit$/);
  if (req.method !== 'POST' || !match) return false;
  const { state, readJson, createPost, save, fail, send } = ctx;
  const [, id, original] = match;
  const input = await readJson(req);

  if (ctx.reddit && (input.network ?? original) === 'reddit') {
    const prior = state.posts.find(p=>p.id===id)?.targets.find(t=>t.network===original);
    await ctx.reddit.load(input.subreddit ?? prior?.subreddit);
  }

  // No await from here through save. A worker may have claimed this delivery
  // while the request was being read, including during a replacement upload.
  const post = state.posts.find(item => item.id === id);
  const index = post?.targets.findIndex(item => item.network === original);
  const target = post?.targets[index];
  if (!target) fail(404, 'This destination is no longer on the post.');
  if (target.status !== 'scheduled' || target.remoteId || target.publishedAt || target.stagedObject) {
    fail(409, 'Delivery has already started or stopped. Only scheduled destinations can be edited.');
  }
  if (input.version !== (target.version ?? 0)) fail(409, 'This delivery changed. Reopen it to see the latest version.');

  const network = field(input, target, 'network');
  if (post.targets.some(item => item !== target && item.network === network)) {
    fail(409, 'That destination is already on this post.');
  }
  const due = Object.hasOwn(input, 'due') ? input.due : target.due ?? post.due;
  if (typeof due !== 'string' || !/(Z|[+-]\d\d:\d\d)$/i.test(due) ||
      !Number.isFinite(Date.parse(due)) || Date.parse(due) <= Date.now()) {
    fail(400, 'Choose a future date and time with a time zone.');
  }
  const timeZone = input.timeZone ?? target.timeZone ?? post.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    if (typeof timeZone !== 'string') throw Error();
    new Intl.DateTimeFormat(undefined, { timeZone });
  } catch {
    fail(400, 'Choose a valid time zone.');
  }
  const current = (target.assetId ?? post.assetId) || null;
  const media = Object.hasOwn(input, 'assetId') ? input.assetId : current;
  if (media !== null && (typeof media !== 'string' || !Object.hasOwn(state.assets, media))) {
    fail(400, 'Choose an available media file.');
  }

  // Validate just the new destination. Other accounts and their assets may
  // have changed since they published and must never be queued a second time.
  const entry = { network, caption: field(input, target, 'caption'), alt: field(input, target, 'alt') };
  if (network === 'instagram' && (target.delivery === 'dia' || input.delivery === 'dia')) entry.delivery = 'dia';
  if (network === 'reddit') {
    for (const key of ['subreddit', 'redditTitle', 'flair']) entry[key] = field(input, target, key);
  }
  if (media && media === current && target.coverId) entry.coverId = target.coverId;
  // Only a timing-only move can reuse the original disclosure review.
  const changed = media !== current || Object.keys(entry).some(key =>
    (entry[key] ?? '') !== (target[key] ?? ''));
  const validated = createPost({
    policy: Object.hasOwn(input,'policy') ? input.policy : changed ? undefined : target.policy,
    mode: 'schedule', title: post.title, due, timeZone, assetId: media, targets: [entry],
  });
  ctx.reddit?.enforce(validated,post.id);
  const next = validated.targets[0];
  if (network === original && target.accountId && target.accountId !== next.accountId) {
    fail(409, 'The connected account changed. Restore the original account before editing.');
  }
  // Changing only the time cannot create a new copy. A previously approved
  // reuse remains editable, but changing the creative requires another review.
  const timingOnly = post.intentionalReuse && media === current &&
    ['network', 'caption', 'subreddit', 'redditTitle', 'flair', 'alt'].every(key =>
      (target[key] ?? '') === (next[key] ?? ''));
  const duplicates = timingOnly ? [] : findDuplicates(state, { ...validated, id: post.id });
  if (duplicates.length) {
    send(res, 409, { error: 'This change would repeat an earlier delivery.', duplicates });
    return true;
  }

  // Empty string intentionally overrides the fallback in target.assetId ?? post.assetId.
  // Do not change post defaults or detach other target objects held by workers.
  if (media !== (post.assetId || null)) next.assetId = media ?? '';
  if (entry.coverId) next.coverId = entry.coverId;
  if (target.attempts) next.attempts = target.attempts;
  if (target.cleanupPending) next.cleanupPending = target.cleanupPending;
  next.due = validated.due;
  next.timeZone = timeZone;
  next.version = (target.version ?? 0) + 1;
  // A network reassigned to a different target must not reuse an old version.
  if (network !== original) next.version = Math.max(next.version, (post.version ?? 0) + 1);
  next.updatedAt = new Date().toISOString();
  next.events = [...(target.events ?? []), {
    at: next.updatedAt, status: 'scheduled', message: 'Edited scheduled delivery.',
    previousNetwork: original, network, due: next.due, accountId: next.accountId, handle: next.handle,
  }];

  const oldVersion = post.version;
  post.targets[index] = next;
  post.version = (oldVersion ?? 0) + 1;
  try {
    save();
  } catch (error) {
    post.targets[index] = target;
    if (oldVersion === undefined) delete post.version;
    else post.version = oldVersion;
    throw error;
  }
  send(res, 200, post);
  return true;
}
