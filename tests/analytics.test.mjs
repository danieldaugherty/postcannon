import assert from 'node:assert/strict';
import test from 'node:test';
import { isBuiltin } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAnalytics, route } from '../analytics.mjs';

const collectedAt = '2025-03-10T10:00:00Z';
const snapshot = { postId: 'first', network: 'x', source: 'Account export', collectedAt, views: 100 };
function fixture() {
  const state = {
    creative: { briefs: [{ id: 'b', name: 'Spring launch' }], ideas: [{ id: 'i', title: 'Early start' }] },
    posts: [
      { id: 'first', title: 'Day one', source: { briefId: 'b', ideaId: 'i', workshopId: 'w', revisionId: 'r' }, targets: [
        { network: 'x', handle: 'dawn', status: 'published', remoteId: '132', url: 'https://x.com/dawn/status/132', publishedAt: '2025-03-08T11:15:00Z' },
        { network: 'bluesky', accountId: 'dawn.test', status: 'published', publishedAt: '2025-03-09T11:15:00Z' },
        { network: 'instagram', status: 'ready' },
      ] },
      { id: 'second', title: 'Later', source: { ideaId: 'i', revisionId: 'r2', briefId: 'b', intentionalReuse: true },
        targets: [{ network: 'x', status: 'published', publishedAt: '2025-03-09T11:00:00Z' }] },
      { id: 'legacy', title: 'Legacy', due: '2025-03-05T14:00:00Z', targets: [{ network: 'reddit', status: 'published' }] },
      { id: 'queued', targets: [{ network: 'x', status: 'scheduled' }, { network: 'reddit', status: 'failed' }] },
    ],
  };
  let saves = 0;
  const ctx = {
    state, save() { saves++; }, readJson: async req => req.body,
    send(res, status, result) { assert.equal(status, 200); res.result = result; },
  };
  async function request(url, body) {
    const res = {};
    const req = { method: body ? 'POST' : 'GET', url, body };
    assert.equal(await route(req, res, url.split('?')[0], ctx), true);
    return res.result;
  }
  const ingest = input => request('/api/analytics/import', input);
  return { state, ctx, saves: () => saves, request, ingest, add: (...rows) => ingest({ rows }) };
}

test('published cross-posts roll up by revision, retaining account, source, concept, and reuse attribution', async () => {
  const { state, add, request } = fixture();
  const initial = buildAnalytics(state);
  assert.equal(initial.coverage.published, 4);
  assert.equal(initial.coverage.measured, 0);
  assert.equal(initial.coverage.totals.views, null);
  assert.equal(initial.coverage.engagementRate, null);
  assert.equal(initial.creatives.length, 3);
  await add(snapshot, { ...snapshot, network: 'bluesky', views: 40 });
  const data = await request('/api/analytics?briefId=b&timeZone=UTC');
  assert.equal(data.creatives.length, 2);
  const creative = data.creatives.find(item => item.revisionId === 'r');
  assert.equal(creative.title, 'Early start');
  assert.equal(creative.published, 2);
  assert.equal(creative.totals.views, 140);
  const x = data.deliveries.find(item => item.id === 'first:x');
  assert.equal(x.source, 'Account export');
  assert.equal(x.collectedAt, '2025-03-10T10:00:00.000Z');
  assert.equal(x.workshopId, 'w');
  assert.equal(x.handle, 'dawn');
  assert.equal(x.campaign, 'Spring launch');
  assert.equal(x.url, 'https://x.com/dawn/status/132');
  assert.equal(data.deliveries.find(item => item.network === 'bluesky').accountId, 'dawn.test');
  assert.equal(data.coverage.intentionalReuse, 1);
  assert.equal((await request('/api/analytics?network=x')).coverage.published, 2);
});

test('zeroes survive import and incomplete components never create an engagement total or a rate', async () => {
  const { add, state } = fixture();
  await add({ ...snapshot, views: 0, likes: 0, comments: 0, shares: 0 },
    { ...snapshot, network: 'bluesky', likes: 0, shares: 1 },
    { ...snapshot, postId: 'second', views: 25, engagements: 0 },
    { ...snapshot, postId: 'legacy', network: 'reddit', views: null, saves: 0 });
  const data = buildAnalytics(state);
  const find = id => data.deliveries.find(row => row.id === id);
  assert.equal(find('first:x').metrics.views, 0);
  assert.equal(find('first:x').metrics.engagements, 0);
  assert.equal(find('first:x').metrics.engagementRate, null);
  assert.equal(find('first:bluesky').metrics.engagements, null);
  assert.equal(find('first:bluesky').metrics.comments, null);
  assert.equal(find('second:x').metrics.engagementRate, 0);
  assert.equal(find('legacy:reddit').metrics.views, null);
  assert.equal(data.coverage.totals.saves, 0);
  assert.equal(data.coverage.totals.engagements, 0);
  assert.equal(data.coverage.samples.engagementRate, 1);
  assert.equal(data.coverage.engagementRate, 0);
});

test('group rates use paired observations, and times follow local daylight changes without deriving times from due dates', async () => {
  const { state, add } = fixture();
  await add({ ...snapshot, likes: 4, comments: 2, shares: 4, saves: 9 },
    { ...snapshot, postId: 'second', views: 900, engagements: 9 },
    { ...snapshot, network: 'bluesky', views: 5000 },
    { ...snapshot, postId: 'legacy', network: 'reddit', views: null, engagements: 9 });
  const data = buildAnalytics(state, { timeZone: 'America/Chicago' });
  assert.equal(data.coverage.missingTimes, 1);
  assert.equal(data.coverage.totals.engagements, 28);
  assert.equal(data.coverage.samples.engagementRate, 2);
  assert.equal(data.coverage.engagementRate, 1.9);
  const x = data.networks.find(item => item.network === 'x');
  assert.equal(x.averageViews, 500);
  assert.equal(x.averageEngagements, 9.5);
  assert.equal(data.deliveries.find(row => row.id === 'first:x').localTime, '05:15');
  assert.equal(data.deliveries.find(row => row.id === 'first:bluesky').localTime, '06:15');
  assert.equal(data.deliveries.find(row => row.id === 'legacy:reddit').window, null);
  assert.deepEqual(data.windows.filter(row => row.network === 'x').map(row => row.window), ['00:00–05:59', '06:00–11:59']);
  assert.throws(() => buildAnalytics(state, { timeZone: 'invalid' }), { status: 400 });
});

test('CSV/JSON replay, timestamp normalization and out-of-order snapshots never inflate totals or mix readings', async () => {
  const { ctx, saves, ingest, add } = fixture();
  const csv = '\uFEFFpost_id,network,source,collected_at,views,likes,comments,shares\r\nfirst,X,"Weekly, ""export""",2025-03-10T05:00:00-05:00,100,0,,4';
  assert.deepEqual(await ingest({ format: 'csv', content: csv }), { added: 1, skipped: 0 });
  ctx.state = JSON.parse(JSON.stringify(ctx.state));
  const json = JSON.stringify([{ ...snapshot, likes: 0, comments: null, shares: 4, source: 'Weekly, "export"' }]);
  assert.deepEqual(await ingest({ format: 'json', content: json }), { added: 0, skipped: 1 });
  assert.equal(saves(), 1);
  await add({ deliveryId: 'first:x', source: 'Later', collectedAt: '2025-03-11T12:00:00Z', likes: 5 });
  await add({ network: 'x', remoteId: '132', source: 'Earlier', collectedAt: '2025-03-09T10:00:00Z', views: 45 });
  const latest = buildAnalytics(ctx.state).deliveries.find(row => row.id === 'first:x');
  assert.equal(latest.source, 'Later');
  assert.equal(latest.metrics.views, null);
  assert.equal(latest.metrics.likes, 5);
  assert.equal(latest.metrics.shares, null);
  assert.equal(ctx.state.performanceMetrics.length, 3);
});

test('unknown, pending, mismatched or ambiguous deliveries and invalid counts fail the entire batch', async () => {
  const { ctx, state, saves, add, ingest } = fixture();
  for (const row of [
    { postId: 'queued' }, { postId: 'missing' }, { network: 'instagram' }, { deliveryId: 'second:x' },
    { postId: {} }, { remoteId: 'other' }, { likes: false }, { views: -1 }, { shares: 0.5 },
    { views: 2 ** 53 }, { comments: '1e2' }, { views: ' ' }, { source: '  ' },
    { collectedAt: '2025-02-30T00:00:00Z' }, { collectedAt: '2025-03-09T18:00:00' },
    { collectedAt: '2099-03-10T10:00:00Z' }, { collectedAt: '2025-03-08T10:00:00Z' },
    { views: 104 }, { extraField: true },
  ]) await assert.rejects(add(snapshot, { ...snapshot, ...row }), { status: 400 });
  state.posts[1].targets[0].remoteId = '132';
  await assert.rejects(add({ ...snapshot, postId: null, remoteId: '132' }), { status: 400 });
  for (const content of ['postId,views,views\na,1,2', 'views\n"10', 'views\n10,20']) {
    await assert.rejects(ingest({ format: 'csv', content }), { status: 400 });
  }
  assert.equal(state.performanceMetrics, undefined);
  assert.equal(saves(), 0);
  assert.equal(await route({ method: 'POST' }, {}, '/other', ctx), false);
});

test('failed saves restore the previous snapshot list', async () => {
  const { state, ctx, add } = fixture();
  await add(snapshot);
  const before = structuredClone(state);
  ctx.save = () => { throw new Error('No disk space'); };
  await assert.rejects(add({ ...snapshot, collectedAt: '2025-03-11T10:00:00Z', views: 200 }), /No disk space/);
  assert.deepEqual(state, before);
});

test('separate posts sharing a revision group together without merging unrelated posts that use the same asset', () => {
  const { state } = fixture();
  const extra = { ...structuredClone(state.posts[0]), id: 'fifth', intentionalReuse: true };
  extra.targets = [{ network: 'reddit', status: 'published' }];
  state.posts.push(extra);
  for (const post of state.posts) post.assetId = 'logo';
  const results = buildAnalytics(state);
  assert.equal(results.creatives.length, 3);
  assert.equal(results.creatives.find(group => group.revisionId === 'r').published, 3);
  assert.equal(results.deliveries.find(row => row.postId === 'fifth').intentionalReuse, true);
  assert.equal(results.coverage.missingTimes, 2);
});

test('snapshots survive a SQLite reopen and remain idempotent', { skip: !isBuiltin('node:sqlite') }, async t => {
  const { openStore } = await import('../storage.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'postcannon-analytics-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { state, ctx, add } = fixture();
  let store = openStore(directory);
  try {
    Object.assign(store.state, state);
    Object.assign(ctx, { state: store.state, save: store.save });
    await add({ ...snapshot, views: 0 });
  } finally { store.close(); }
  store = openStore(directory);
  try {
    Object.assign(ctx, { state: store.state, save: store.save });
    assert.deepEqual(await add({ ...snapshot, views: 0 }), { added: 0, skipped: 1 });
    const data = buildAnalytics(store.state);
    assert.equal(data.coverage.measured, 1);
    assert.equal(data.coverage.totals.views, 0);
    assert.equal(data.coverage.totals.engagements, null);
  } finally { store.close(); }
});

const executablePath = process.env.POSTCANNON_TEST_BROWSER;
test('browser enters a delivery snapshot, imports CSV, and shows coverage and source links',
  { skip: !executablePath && 'Set POSTCANNON_TEST_BROWSER to local Chromium', timeout: 20000 }, async t => {
    const { chromium } = await import('playwright-core');
    const { readFile } = await import('node:fs/promises');
    const { state, request } = fixture();
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'America/Chicago' });
    page.setDefaultTimeout(3500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async intercepted => {
      const req = intercepted.request();
      const { origin, pathname, search } = new URL(req.url());
      if (origin !== 'http://localhost') return intercepted.abort();
      if (pathname === '/') return intercepted.fulfill({ contentType: 'text/html', body: `
        <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <link rel="stylesheet" href="/studio.css"><link rel="stylesheet" href="/analytics.css">
        <section id="analytics"></section><div id="notice"></div>
        <script type="module">
          import {mount} from '/analytics.js';
          async function call(path,options) {
            const res = await fetch(path,options);
            const value = await res.json();
            if (!res.ok) throw Error(value.error);
            return value;
          }
          const view = mount(document.querySelector('#analytics'), {
            element(tag,text,cls) {
              const el = document.createElement(tag);
              el.textContent = text ?? '';
              el.className = cls ?? '';
              return el;
            },
            call, names:{x:'X',bluesky:'Bluesky',reddit:'Reddit'},
            notify(text) { document.querySelector('#notice').textContent = text; },
            postJson(path,body) { return call(path, {method:'POST', body:JSON.stringify(body)}); }
          });
          view.show();
        </script>` });
      if (['/analytics.js', '/time.js', '/analytics.css', '/studio.css'].includes(pathname)) {
        return intercepted.fulfill({ body: await readFile(new URL('../public' + pathname, import.meta.url)),
          contentType: pathname.endsWith('.js') ? 'text/javascript' : 'text/css' });
      }
      if (!pathname.startsWith('/api/analytics')) return intercepted.abort();
      try {
        const body = req.method() === 'POST' ? req.postDataJSON() : undefined;
        return intercepted.fulfill({ json: await request(pathname + search, body) });
      } catch (error) {
        return intercepted.fulfill({ status: error.status || 500, json: { error: error.message } });
      }
    });
    await page.goto('http://localhost/#analytics');
    await page.getByText(/0 of 4 published deliveries/).waitFor();
    const x = page.locator('.analytics-delivery').filter({ hasText: '@dawn' });
    assert.equal(await x.getByRole('link', { name: 'X · @dawn' }).getAttribute('href'), '#history?postId=first&network=x');
    await x.getByRole('button', { name: 'Add metrics' }).click();
    await page.getByLabel('Source', { exact: true }).fill('Creator dashboard');
    await page.getByLabel('Views', { exact: true }).fill('0');
    await page.getByRole('button', { name: 'Save metrics' }).click();
    await x.getByText(/Creator dashboard/).waitFor();
    assert.equal(await x.locator('dd').first().textContent(), '0');
    assert.equal(await x.locator('dd').last().textContent(), '—');
    await page.getByRole('button', { name: 'Import metrics' }).click();
    await page.getByLabel('Paste instead').fill('postId,network,source,collectedAt,views,engagements\nfirst,bluesky,Export,2025-03-10T10:00:00Z,200,10');
    await page.getByRole('button', { name: 'Save metrics' }).click();
    await page.getByText(/2 of 4 published deliveries/).waitFor();
    assert.equal(state.performanceMetrics.length, 2);
    const group = page.getByRole('article').filter({ hasText: 'Early start' }).filter({ hasText: 'dawn.test' });
    assert.equal(await group.locator('.analytics-delivery').count(), 2);
    assert.equal(await group.locator('dd').last().textContent(), '—');
    await page.getByRole('combobox', { name: 'Network' }).selectOption('bluesky');
    await page.getByText(/1 of 1 published/).waitFor();
    assert.equal(await group.locator('dd').last().textContent(), '5%');
    await page.setViewportSize({ width: 375, height: 820 });
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
  });
