import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { configured, publishers } from './publishers.mjs';
import { accountIdentity } from './accounts.mjs';
import { stageMedia, removeStagedMedia } from './staging.mjs';

import { deliveryIssue, policyAsset } from './public/policy.js';
import { isHandoff } from './public/handoff.js';

export function transition(post, target, status, message = '', at = new Date().toISOString()) {
  target.status = status;
  target.message = message;
  target.updatedAt = at;
  target.version = (target.version ?? 0) + 1;
  post.version = (post.version ?? 0) + 1;
  if (status === 'published') target.publishedAt = at;
  if (status === 'ready') target.readyAt = at;
  target.events ??= [];
  target.events.push({ at, status, message, accountId: target.accountId, handle: target.handle,
    remoteId: target.remoteId, url: target.url });
}

export function deliveryAsset(ctx, post, target) {
  const assetId = target.assetId ?? post.assetId;
  if (!assetId) return;
  const media = ctx.state.assets[assetId];
  if (!media || media.inspectionError) throw new Error('Missing or invalid media. Attach the file again.');
  return { ...media, path: resolve(ctx.mediaDirectory, media.id) };
}

export function createWorkers(ctx, adapters = {}) {
  const { state, save } = ctx;
  const stage = adapters.stage ?? stageMedia;
  const remove = adapters.remove ?? removeStagedMedia;
  const channels = adapters.publishers ?? publishers;
  const enabled = adapters.configured ?? configured;
  const identity = adapters.identity ?? accountIdentity;
  const running = new Map();
  let removing;
  state.pendingRemoval ??= [];

  function deferCleanup(id, target) {
    if (!state.pendingRemoval.some(item => item.id === id)) {
      state.pendingRemoval.push({ id, after: 0 });
    }
    if (target) {
      delete target.stagedObject;
      target.cleanupPending = id;
    }
  }
  function recover() {
    for (const id of state.stagingChecks ?? []) deferCleanup(id);
    state.stagingChecks = [];
    for (const post of state.posts) for (const target of post.targets) {
      if (target.stagedObject) deferCleanup(target.stagedObject, target);
      if (!['uploading', 'submitting'].includes(target.status)) continue;
      if (target.remoteId) transition(post, target, 'published');
      else if (target.status === 'uploading') transition(post, target, 'scheduled');
      else transition(post, target, 'verify', 'Restarted during submission. Check the account before retrying.');
    }
    save();
  }

  async function removeOne(item) {
    try {
      await remove(item.id);
      state.pendingRemoval = state.pendingRemoval.filter(pending => pending.id !== item.id);
      for (const post of state.posts) for (const target of post.targets) {
        if (target.cleanupPending === item.id) delete target.cleanupPending;
      }
    } catch {
      item.after = Date.now() + 60_000;
    }
    save();
  }
  async function clean(target) {
    if (!target.stagedObject) return;
    const id = target.stagedObject;
    try {
      await remove(id);
      delete target.stagedObject;
    } catch {
      deferCleanup(id, target);
    }
    save();
  }

  async function deliver(post, target) {
    const { network } = target;
    function published(result) {
      if (!result?.remoteId) throw new Error('The platform did not return a post ID.');
      Object.assign(target, result);
      if (target.status !== 'published') transition(post, target, 'published');
      save();
    }
    try {
      if (!enabled[network]) throw Object.assign(new Error('Test this connection in Accounts.'), { authentication: true });
      if (target.accountId && target.accountId !== identity(network)) {
        throw Object.assign(new Error('The connected account changed. Restore it before retrying.'), { authentication: true });
      }
      target.accountId ??= identity(network);
      const result = await channels[network]({
        target, asset: deliveryAsset(ctx, post, target),
        async stage(asset) {
          target.stagedObject = randomUUID() + (asset.type === 'video/mp4' ? '.mp4' : '.jpg');
          save();
          return stage(target.stagedObject, asset);
        },
        cleanup: () => clean(target),
        submit() {
          if (target.status !== 'uploading') throw new Error('This delivery is no longer eligible.');
          transition(post, target, 'submitting');
          save();
        },
        published,
      });
      published(result);
    } catch (error) {
      if (target.status !== 'published') {
        const uncertain = target.status === 'submitting' && !error.rejected;
        target.authentication = Boolean(error.authentication);
        transition(post, target, uncertain ? 'verify' : 'failed', uncertain
          ? 'Submission could not be confirmed. Check the destination before retrying.'
          : String(error.message || 'Delivery failed.').slice(0, 400));
        save();
      }
    } finally {
      await clean(target);
    }
  }

  // All claims are synchronous and committed under the store's exclusive lock
  // before any network I/O. A slow service occupies only its own lane.
  function tick(now = Date.now()) {
    const due = [];
    for (const post of state.posts) for (const target of post.targets) {
      if (target.status !== 'scheduled') continue;
      const time = Date.parse(target.due ?? post.due);
      if (time <= now) due.push({ time, post, target });
    }
    due.sort((a,b) => a.time - b.time);
    const claims = new Map();
    let changed = false;
    for (const { post, target } of due) {
      const { network } = target;
      const issue = deliveryIssue(target, policyAsset(state.assets,state.assets?.[target.assetId ?? post.assetId]));
      if (issue) {
        transition(post, target, 'failed', 'Ads & AI · ' + issue);
      } else if (isHandoff(target)) {
        transition(post, target, 'ready');
      } else {
        if (running.has(network) || claims.has(network)) continue;
        target.attempts = (target.attempts || 0) + 1;
        target.authentication = false;
        transition(post, target, 'uploading');
        claims.set(network, {post, target});
      }
      changed = true;
    }
    if (changed) save();
    for (const [key, {post, target}] of claims) {
      running.set(key, Promise.resolve().then(() => deliver(post, target)).finally(() => running.delete(key)));
    }
    const pending = state.pendingRemoval.find(item => item.after <= now);
    if (pending && !removing) removing = removeOne(pending).finally(() => { removing = undefined; });
    return [...running.values(), removing].filter(Boolean);
  }
  return { recover, tick, deferCleanup };
}
