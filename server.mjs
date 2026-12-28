import { route as analyticsRoute } from './analytics.mjs';
import { route as recommendationsRoute } from './recommendations.mjs';
import { route as batchRoute, batchList } from './batch.mjs';
import { route as transcriptRoute } from './transcript.mjs';
import { createReddit } from './reddit.mjs';
import { createWatcher, publicWatch } from './watch.mjs';
import { validatePublication, route as historyRoute } from './history.mjs';
import { route as coverRoute, applyCover } from './cover.mjs';
import { route as scheduleRoute } from './schedule.mjs';
import { alertsFor, route as alertsRoute } from './notifications.mjs';
import { findDuplicates } from './duplicates.mjs';
import { route as conversionRoute, resumeConversions, targetAsset } from './conversion.mjs';
import { presetsFor, route as presetRoute } from './presets.mjs';
import { route as mediaRoute, importMedia, upgradeMedia } from './assets.mjs';
import { approvePolicy, deliveryIssue, policyAsset } from './public/policy.js';
import { checkTarget } from './public/media.js';
import { generate } from './model.mjs';
import { openStore } from './storage.mjs';
import { createServer } from 'node:http';
import { createReadStream, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { applyAccounts, configured } from './publishers.mjs';
import { accountRoute, publicAccounts, accountIdentity } from './accounts.mjs';
import { saveDraft, consumeDraft } from './drafts.mjs';
import { route as creativeRoute } from './creative.mjs';
import { route as memoryRoute } from './memory.mjs';
import { prepareDia, revealMedia, clearHandoff } from './dia.mjs';
import { createWorkers, deliveryAsset, transition } from './workers.mjs';
import { isHandoff } from './public/handoff.js';

const port = Number(process.env.PORT ?? 4376);
const directory = resolve(process.env.POSTCANNON_DATA ?? 'data');
const mediaDirectory = resolve(directory, 'media');
mkdirSync(mediaDirectory, { recursive: true, mode: 0o700 });
const store = openStore(directory);
const { state } = store;

state.creative ??= { briefs: [], activeBriefId: null, ideas: [], workshops: [] };
state.health ??= {};
const accountFile = resolve(directory, 'accounts.json');
let accounts = {};
try {
  accounts = JSON.parse(readFileSync(accountFile, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
applyAccounts(accounts);

function writePrivate(path, data) {
  const temp = `${path}.tmp`;
  writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(temp, path);
}

const serverId = randomUUID();
let revision = 0;
function save() {
  try {
    store.save();
  } catch (error) {
    // Never submit anything from a memory snapshot that could not be committed.
    console.error('Storage commit failed. Stopping PostCannon for recovery.', error);
    process.exit(1);
  }
  revision++;
}

const preparing = new Set();
function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > 2_000_000) fail(413, 'Input exceeds 2 MB.');
  }
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    fail(400, 'Invalid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail(400, 'Expected a JSON object.');
  return parsed;
}

function string(value, max = 3000) {
  if (typeof value !== 'string' || value.length > max) fail(400, 'Check the length of your post fields.');
  return value.trim();
}

function createPost(input, preview = false) {
  const title = string(input.title, 120);
  if (!title) fail(400, 'Give the draft a name.');
  if (!Array.isArray(input.targets) || !input.targets.length) fail(400, 'Choose at least one network.');
  if (input.assetId != null && typeof input.assetId !== 'string') fail(400, 'Invalid media identifier.');
  const asset = input.assetId ? Object.hasOwn(state.assets, input.assetId) && state.assets[input.assetId] : null;
  if (input.assetId && !asset) fail(400, 'Media file was not found.');
  const seen = new Set();
  const targets = input.targets.map((entry) => {
    if (!entry || typeof entry !== 'object') fail(400, 'Invalid destination.');
    const { network } = entry;
    if (typeof network !== 'string' || !Object.hasOwn(configured, network) || seen.has(network)) {
      fail(400, 'Choose distinct, supported networks.');
    }
    seen.add(network);
    const reviewInstagram = network === 'instagram' && (state.instagramDelivery === 'dia' || entry.delivery === 'dia');
    if (!isHandoff({ network, delivery: reviewInstagram ? 'dia' : 'direct' }) && !configured[network]) {
      fail(400, `Configure ${network} before scheduling.`);
    }
    const caption = string(entry.caption);
    const subreddit = network === 'reddit' ? string(entry.subreddit, 21) : '';
    if (network === 'reddit' && !/^[a-zA-Z0-9_]{2,21}$/.test(subreddit)) fail(400, 'Enter a subreddit name without r/.');
    const redditTitle = network === 'reddit' ? string(entry.redditTitle || title, 300) : '';
    const target = { network, caption, subreddit, redditTitle, flair: string(entry.flair ?? '', 100),
      alt: string(entry.alt ?? '', 1000), status: 'scheduled' };
    const chosen = targetAsset(state, asset, entry.assetId);
    if (chosen && chosen !== asset) target.assetId = chosen.id;
    if (network === 'instagram') target.delivery = reviewInstagram ? 'dia' : 'direct';
    if (!isHandoff(target)) target.accountId = accountIdentity(network);
    target.handle = state.health?.[network]?.handle || (network === 'bluesky' ? target.accountId : undefined);
    applyCover(state, target, chosen, entry.coverId);
    const check = checkTarget(target, chosen);
    if (!check.ok) fail(400, check.label + ' — ' + check.errors.join(' '));
    if (!preview) approvePolicy(target, input.policy, policyAsset(state.assets,chosen));
    return target;
  });
  // Old clients omit mode. A misspelled schedule must never become an immediate delivery.
  if (input.mode !== undefined && !['schedule', 'now'].includes(input.mode)) fail(400, 'Choose Publish now or a schedule.');
  if (input.due != null && typeof input.due !== 'string') fail(400, 'Choose a valid date and time.');
  if (input.mode === 'schedule' && !/(Z|[+-]\d\d:\d\d)$/i.test(input.due ?? '')) {
    fail(400, 'Choose a future date and time with a time zone.');
  }
  const timeZone = string(input.timeZone ?? '', 120) || Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
  } catch {
    fail(400, 'Choose a valid time zone.');
  }
  const due = input.due ? new Date(input.due) : new Date();
  if (!Number.isFinite(due.getTime())) fail(400, 'Choose a valid date and time.');
  if (input.mode === 'schedule' && (!input.due || due.getTime() <= Date.now())) fail(400, 'Choose a future time to schedule.');
  if (input.mode === 'now' && input.due) fail(400, 'Choose Publish now or a schedule.');
  return { id: randomUUID(), title, assetId: asset?.id ?? null, due: due.toISOString(), targets,
    version: 1, createdAt: new Date().toISOString(), timeZone };
}

const context = {
  state, save, readJson, send, fail, directory, mediaDirectory, generate, importMedia, createPost,
  writeAccount(network, values) {
    const next = { ...accounts, [network]: values };
    writePrivate(accountFile, next);
    accounts = next;
  },
};
const reddit = context.reddit = createReddit(context);
const workers = createWorkers(context);
context.deferCleanup = workers.deferCleanup;
workers.recover();
await upgradeMedia(context);
resumeConversions(context);
const watcher = createWatcher(context);
const routes = [reddit.route, analyticsRoute, recommendationsRoute, batchRoute, transcriptRoute, watcher.route, historyRoute,
  coverRoute, scheduleRoute, alertsRoute, conversionRoute, presetRoute, mediaRoute, accountRoute, creativeRoute, memoryRoute];
const staticFiles = new Map([
  ['/', ['index.html', 'text/html']],
  ['/dm-license.txt', ['dm-license.txt', 'text/plain']],
]);
for (const filename of readdirSync(new URL('./public/', import.meta.url))) {
  const types = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', woff: 'font/woff', png: 'image/png', svg: 'image/svg+xml' };
  const type = types[filename.split('.').at(-1)];
  if (type) staticFiles.set('/' + filename, [filename, type]);
}

const server = createServer(async (req, res) => {
  try {
    const approvedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!approvedHosts.includes(req.headers.host)) fail(403, 'Open PostCannon on localhost.');
    const path = new URL(req.url, 'http://localhost').pathname;
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate') {
      fail(403, 'Open PostCannon on localhost.');
    }
    if (req.method === 'POST' && req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
      fail(403, 'Cross-origin request rejected.');
    }
    if (['GET', 'HEAD'].includes(req.method) && staticFiles.has(path)) {
      const [file, type] = staticFiles.get(path);
      res.writeHead(200, { 'Content-Type': type.startsWith('text/') ? type+'; charset=utf-8' : type,
        'Cache-Control': type.startsWith('font/') ? 'public, max-age=86400' : 'no-cache',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'",
        'X-Content-Type-Options': 'nosniff' });
      if (req.method === 'HEAD') return res.end();
      return createReadStream(new URL(`./public/${file}`, import.meta.url)).on('error', () => res.destroy()).pipe(res);
    }
    if (req.method === 'GET' && path === '/api/state') {
      const etag = '"' + serverId + '-' + revision + '"';
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304);
        return res.end();
      }
      return send(res, 200, {
        performanceMetrics: state.performanceMetrics?.length ?? 0,
        batches: batchList(state), watch: publicWatch(state), alerts: alertsFor(state), posts: state.posts, drafts: state.drafts, configured, accounts: publicAccounts(state),
        health: state.health, creative: state.creative, assets: state.assets, presets: presetsFor(state),
      });
    }
    for (const route of routes) {
      if (await route(req, res, path, context)) return;
    }
    if (req.method === 'POST' && path === '/api/drafts') {
      const draft = saveDraft(state, await readJson(req));
      save();
      return send(res, 200, draft);
    }
    if (req.method === 'POST' && path === '/api/posts') {
      const input = await readJson(req);
      if (Array.isArray(input.targets)) await reddit.load(input.targets.find(t=>t?.network==='reddit')?.subreddit);
      const post = createPost(input);
      reddit.enforce(post);
      if (input.draftId) {
        const current=state.drafts.find(item=>item.id===input.draftId);
        if (!current || (current.version??0)!==(input.draftVersion??0)) fail(409, 'This draft changed or was already queued.');
        post.draftId = current.id;
      }
      const duplicates = findDuplicates(state, post);
      if (duplicates.length && input.allowDuplicate !== true) {
        return send(res, 409, { error: 'Review these earlier deliveries before reusing this content.', duplicates });
      }
      if (duplicates.length) post.intentionalReuse = true;
      const draft = consumeDraft(state, input);
      if (draft) {
        post.draftId = draft.id;
        post.source = draft.source;
      }
      state.posts.unshift(post);
      save();
      return send(res, 201, post);
    }
    const action = path.match(/^\/api\/posts\/([a-f\d-]{36})\/([a-z]+)\/(confirm|retry|cancel|prepare|reveal)$/);
    if (req.method === 'POST' && action) {
      const [, id, network, operation] = action;
      const input = await readJson(req);
      const preparingReddit = network==='reddit' && ['prepare','reveal','retry'].includes(operation);
      if (preparingReddit) {
        const prior = state.posts.find(item=>item.id===id)?.targets.find(t=>t.network===network);
        if (prior) await reddit.load(prior.subreddit);
      }
      const post = state.posts.find((item) => item.id === id);
      const target = post?.targets.find((item) => item.network === network);
      if (!target) fail(404, 'Delivery not found.');
      if (input.version !== undefined && input.version !== (target.version ?? 0)) fail(409, 'Refresh to see this delivery’s latest status.');
      if (['prepare', 'reveal', 'retry'].includes(operation)) {
        if (preparingReddit) reddit.enforce(post,id,[],true);
        const issue = deliveryIssue(target, policyAsset(state.assets,state.assets[target.assetId ?? post.assetId]));
        if (issue) fail(409, issue);
      }
      if (operation === 'prepare' || operation === 'reveal') {
        if (!isHandoff(target) || target.status !== 'ready') fail(409, 'Delivery is not ready to prepare.');
        if (req.headers.origin !== 'http://' + req.headers.host) fail(403, 'Open the local Queue to prepare this delivery.');
        if (preparing.has(id)) fail(409, 'Dia is already preparing this post.');
        preparing.add(id);
        try {
          const asset = deliveryAsset(context, post, target);
          if (operation === 'reveal') {
            await revealMedia(directory, id, network, asset);
            return send(res, 200, { message: 'Drag the highlighted file into the composer in Dia.' });
          }
          const blank = network === 'reddit' && input.blank === true;
          const message = await prepareDia(blank ? {network,subreddit:target.subreddit} : target, asset);
          return send(res, 200, { message });
        } catch (error) {
          fail(502, error.message);
        } finally {
          preparing.delete(id);
        }
      }
      if (preparing.has(id)) fail(409, 'Dia is still preparing this post.');
      if (operation === 'confirm' && ['ready', 'verify'].includes(target.status)) {
        Object.assign(target, validatePublication(network, input, target));
        transition(post, target, 'published');
      } else if (operation === 'retry' && ['failed', 'verify'].includes(target.status)) {
        if (target.status === 'verify' && input.checked !== true) fail(409, 'Confirm that the post is absent first.');
        transition(post, target, 'scheduled');
      } else if (operation === 'cancel' && ['scheduled', 'ready', 'failed'].includes(target.status)) {
        transition(post, target, 'canceled');
      } else fail(409, 'That delivery has already changed status.');
      save();
      if (isHandoff(target) && ['published', 'canceled'].includes(target.status)) {
        await clearHandoff(directory, id, network, deliveryAsset(context, post, target));
      }
      return send(res, 200, target);
    }
    fail(404, 'Page not found.');
  } catch (error) {
    if (!res.headersSent && !res.destroyed) send(res, error.status ?? 500, { error: error.status ? error.message : 'Request failed.' });
    if (!error.status) console.error(error);
  }
});
server.listen(port, '127.0.0.1', () => console.log(`PostCannon runs at http://localhost:${port}`));
function processDue() {
  for (const task of workers.tick()) task.catch(error => console.error('Delivery worker failed', error.message));
}
server.once('listening', () => {
  processDue();
  setInterval(processDue, 2500);
  const scan = () => { if (state.watch?.enabled) watcher.scan().catch(error=>console.error('Folder import failed',error.message)); };
  scan();
  setInterval(scan, 8000);
});
