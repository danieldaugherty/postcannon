import { randomUUID } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { configured, accountFields, applyAccounts, instagramBase } from './publishers.mjs';
import { stageMedia, removeStagedMedia } from './staging.mjs';
import { checkDia } from './dia.mjs';

export function accountIdentity(network) {
  if (network === 'instagram') return process.env.IG_ACCOUNT_ID;
  if (network === 'bluesky') return process.env.BSKY_HANDLE?.replace(/^@/, '').toLowerCase();
}

export function publicAccounts(state = {}) {
  return {
    instagram: { delivery: state.instagramDelivery ?? 'direct',
      handle: state.instagramDelivery === 'dia' ? state.instagramReviewHandle : undefined,
      id: state.instagramDelivery === 'dia' ? undefined : process.env.IG_ACCOUNT_ID, version: process.env.IG_API_VERSION || 'v27.0',
      login: process.env.IG_LOGIN || (configured.instagram ? 'instagram' : 'unified') },
    bluesky: { handle: accountIdentity('bluesky') },
  };
}

// Instagram Login's /me identifies the professional account. With Unified
// Login it identifies a system user and can cover multiple Instagram accounts.
// Only return public identifiers. Never forward the token or Meta paging URLs.
export async function instagramAccounts({ IG_TOKEN: token, IG_API_VERSION: version, IG_LOGIN: login = 'instagram' }) {
  const base = instagramBase(login, version);
  const unified = login === 'unified';
  const path = unified ? '/me/assigned_instagram_accounts?fields=id,username&limit=100' : '/me?fields=id,user_id,username';
  const options = { headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(18000) };
  const rows = new Map();
  let cursor = '';
  for (let page = 0; page < 5; page++) {
    const suffix = cursor ? '&after=' + encodeURIComponent(cursor) : '';
    const response = await fetch(base + path + suffix, options);
    if (!response.ok) {
      const message = response.status === 429 ? 'Meta rate limit reached. Try again later.'
        : 'Check the selected login type and generate a new Instagram token in Meta Apps.';
      throw Object.assign(new Error(message), { status: 400 });
    }
    const data = await response.json();
    const accounts = Array.isArray(data?.data) ? data.data : unified ? [] : [data];
    for (const account of accounts) {
      const id = String(unified ? account?.id : account?.user_id ?? account?.id);
      if (/^\d+$/.test(id) && typeof account?.username === 'string' && account.username) {
        rows.set(id, { id, handle: account.username,
          ...(!unified && account.id && /^\d+$/.test(account.id) ? { scopedId: String(account.id) } : {}) });
      }
    }
    const next = data?.paging?.cursors?.after;
    if (!unified || !data?.paging?.next || !next || next === cursor) break;
    cursor = next;
  }
  if (!rows.size) throw Object.assign(new Error('No Instagram accounts found. Accept the tester invite, grant account access and generate a new token.'), { status: 400 });
  return [...rows.values()];
}

async function testStaging(ctx) {
  const id = randomUUID() + '.jpg';
  const path = resolve(ctx.directory, id);
  const payload = 'PostCannon media access check';
  await writeFile(path, payload, { flag: 'wx', mode: 0o600 });
  ctx.state.stagingChecks ??= [];
  ctx.state.stagingChecks.push(id);
  ctx.save();
  try {
    const url = await stageMedia(id, { type: 'image/jpeg', path });
    const download = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!download.ok || await download.text() !== payload) throw new Error('Media check failed.');
  } finally {
    await unlink(path).catch(() => {});
    try {
      await removeStagedMedia(id);
    } catch (error) {
      ctx.deferCleanup(id);
      ctx.state.stagingChecks = ctx.state.stagingChecks.filter(item => item !== id);
      ctx.save();
      throw error;
    }
    ctx.state.stagingChecks = ctx.state.stagingChecks.filter((item) => item !== id);
    ctx.save();
  }
}

export async function checkAccount(network, ctx = {}, { staging = testStaging, browser = checkDia } = {}) {
  if (!accountFields[network] || (network === 'instagram' && ctx.state?.instagramDelivery === 'dia')) {
    return browser(network, ctx.directory);
  }
  if (!configured[network]) return { status: 'setup', message: 'Enter your account details to test the connection.' };
  const signal = AbortSignal.timeout(18000);
  const options = { signal, redirect: 'error' };
  if (network === 'bluesky') {
    const result = await fetch('https://bsky.social/xrpc/com.atproto.server.createSession', {
      ...options, method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: accountIdentity(network), password: process.env.BSKY_APP_PASSWORD }),
    });
    if (result.status === 429) return { status: 'error', message: 'Bluesky rate limit reached. Try again later.' };
    const session = await result.json();
    if (!result.ok || !session.handle || !session.did || !session.accessJwt) {
      return { status: 'error', message: 'Check your Bluesky handle and create a new app password.' };
    }
    return {
      status: session.emailConfirmed ? 'ready' : 'review', handle: session.handle,
      message: session.emailConfirmed ? 'Signed in. Email verified for video.' : 'Verify your Bluesky email to post video.',
    };
  }

  const base = instagramBase();
  const headers = { Authorization: `Bearer ${process.env.IG_TOKEN}` };
  const id = accountIdentity(network);
  let accounts;
  try {
    accounts = await instagramAccounts(process.env);
  } catch (error) {
    if (error.status) return { status: 'error', message: error.message };
    throw error;
  }
  const account = accounts.find(item => item.id === id || item.scopedId === id);
  if (!account) return { status: 'error', message: 'Select an Instagram account that this token can access.' };
  const { handle } = account;
  const limit = await fetch(`${base}/${id}/content_publishing_limit?fields=quota_usage,config`, { ...options, headers });
  if (!limit.ok) return { status: 'error', handle, message: 'Check Instagram content publishing permission in Meta Apps.' };
  const quota = (await limit.json()).data?.[0];
  if (quota?.quota_usage >= quota?.config?.quota_total) {
    return { status: 'review', handle, message: 'Instagram publishing quota reached. Check again later.' };
  }
  try {
    await staging(ctx);
  } catch {
    return { status: 'error', handle, message: 'Media staging failed. Renew the Accelery Google Cloud login and retry.' };
  }
  return { status: 'ready', handle, message: 'Publishing access and temporary media storage verified.' };
}

const checking = new Set();

export async function accountRoute(req, res, path, ctx) {
  const lookup = path === '/api/accounts/instagram/lookup';
  if (req.method !== 'POST' || (!lookup && !['/api/accounts', '/api/accounts/check'].includes(path))) return false;
  const { fail, send, state, save } = ctx;
  if (req.headers.origin !== `http://${req.headers.host}` || req.headers['content-type'] !== 'application/json') {
    fail(403, 'Use the local account settings.');
  }
  const input = await ctx.readJson(req);
  const { network } = input;
  if (lookup && network !== 'instagram') fail(400, 'Choose Instagram.');
  if (typeof network !== 'string' || !Object.hasOwn(configured, network)) fail(400, 'Unknown account.');
  if (checking.has(network)) fail(409, 'Connection test in progress.');
  state.health ??= {};
  if (path === '/api/accounts' && network === 'instagram' && input.delivery === 'dia') {
    const handle = typeof input.handle === 'string' ? input.handle.trim().replace(/^@/, '') : state.instagramReviewHandle;
    if (handle && !/^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9_.]{1,30}$/i.test(handle)) fail(400, 'Enter your Instagram handle.');
    if (state.posts?.some(post => post.targets.some(target => target.network === 'instagram' &&
        target.delivery !== 'dia' && !['canceled','published'].includes(target.status)))) {
      fail(409, 'Resolve pending direct Instagram deliveries in Queue before switching to Dia.');
    }
    state.instagramDelivery = 'dia';
    state.instagramReviewHandle = handle || undefined;
    state.health.instagram = { status:'review', handle: state.instagramReviewHandle, message:handle
      ? 'Check that this profile is active in Dia before sharing.'
      : 'Sign in to Instagram in Dia. Review and share each post there.' };
    save();
    send(res, 200, { delivery:'dia' });
    return true;
  }
  if (path === '/api/accounts/check') {
    checking.add(network);
    let health;
    try {
      health = await checkAccount(network, ctx);
    } catch {
      health = { status: 'error', message: 'Connection failed. Check network access and try again.' };
    } finally {
      checking.delete(network);
    }
    if (network === 'instagram' && state.instagramDelivery === 'dia') health.handle = state.instagramReviewHandle;
    health.checkedAt = new Date().toISOString();
    state.health[network] = health;
    save();
    send(res, 200, health);
    return true;
  }

  if (!Object.hasOwn(accountFields, network)) fail(400, 'Use Dia for this account.');
  const values = {};
  for (const key of accountFields[network]) {
    if (lookup && key === 'IG_ACCOUNT_ID') continue;
    const value = input[key]?.trim?.();
    if (!value || value.length > 4096 || /[\r\n\0]/.test(value)) fail(400, 'Fill in every account field.');
    values[key] = value;
  }
  if (network === 'instagram') {
    values.IG_LOGIN = input.IG_LOGIN ?? 'instagram';
    instagramBase(values.IG_LOGIN, values.IG_API_VERSION);
    if (lookup) {
      checking.add(network);
      try {
        const rows = await instagramAccounts(values);
        send(res, 200, { accounts: rows.map(({ id, handle }) => ({ id, handle })) });
        return true;
      } catch (error) {
        if (error.status) throw error;
        fail(502, 'Could not reach Meta. Check the connection and try again.');
      } finally {
        checking.delete(network);
      }
    }
    if (!/^\d+$/.test(values.IG_ACCOUNT_ID)) fail(400, 'Choose your Instagram account.');
  }
  if (network === 'bluesky') values.BSKY_HANDLE = values.BSKY_HANDLE.replace(/^@/, '').toLowerCase();
  ctx.writeAccount(network, values);
  applyAccounts({ [network]: values });
  if (network === 'instagram') state.instagramDelivery = 'direct';
  delete state.health[network];
  save();
  send(res, 200, { configured });
  return true;
}
