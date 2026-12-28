import test from 'node:test';
import assert from 'node:assert/strict';
import { transition } from '../workers.mjs';
import { buildHistory, route, validatePublication } from '../history.mjs';

const due = '2026-01-02T12:00:00Z';
const published = '2026-01-02T12:05:00Z';
const live = 'https://x.com/river/status/123456';
function fixture(targets) {
  const post = {
    id: 'a', title: 'River trail', due, assetId: 'master',
    source: { briefId: 'b', ideaId: 'i', workshopId: 'w', libraryId: 'post:z' }, targets,
  };
  const state = { posts: [post], creative: { briefs: [{ id: 'b', name: 'Summer' }] } };
  let saved;
  const ctx = {
    state, save() { saved = JSON.stringify(state); },
    readJson: async req => req.body,
    send(res, status, result) { assert.equal(status, 200); res.result = result; },
    fail(status, message) { throw Object.assign(new Error(message), { status }); },
  };
  async function request(url, body) {
    const res = {};
    const req = { method: body ? 'POST' : 'GET', url, body };
    assert.equal(await route(req, res, url.split('?')[0], ctx), true);
    return res.result;
  }
  return { state, post, ctx, request, restart: () => JSON.parse(saved),
    search: (q = '') => request('/api/history?' + q),
    link: (network, data) => request('/api/history/a/' + network + '/link', data) };
}

test('direct HTTPS post links provide stable IDs and handoff handles, dropping tracking data', () => {
  assert.deepEqual(validatePublication('x', { url: live + '?s=20#comments', handle: '@River' }),
    { url: live, remoteId: '123456', handle: 'River' });
  assert.equal(validatePublication('x', { url: 'https://twitter.com/i/web/status/12345' }).remoteId, '12345');
  assert.deepEqual(validatePublication('reddit', { url: 'https://redd.it/ab395', handle: 'u/field-team' }),
    { url: 'https://redd.it/ab395', handle: 'field-team', remoteId: 'ab395' });
  assert.equal(validatePublication('reddit', { url: 'https://www.reddit.com/r/trees/comments/abc12/old_oak/' }).remoteId, 'abc12');
  const video = 'https://www.tiktok.com/@river.trail/video/7199829246212345678';
  assert.deepEqual(validatePublication('tiktok', { url: video }),
    { url: video, remoteId: '7199829246212345678', handle: 'river.trail' });
  const reel = 'https://www.instagram.com/reel/M7x_C-a/';
  assert.deepEqual(validatePublication('instagram', { url: reel }, { remoteId: '123' }), { url: reel, shortcode: 'M7x_C-a' });
  assert.equal(validatePublication('bluesky', { url: 'https://bsky.app/profile/did:plc:xyz/post/3lk' }).remoteId,
    'at://did:plc:xyz/app.bsky.feed.post/3lk');
  assert.deepEqual(validatePublication('x', { url: '', version: 5, remoteId: 'forged', status: 'failed' }), {});
  assert.deepEqual(validatePublication('reddit', { handle: '@forest' }), { handle: 'forest' });
});

test('rejects wrong networks, redirects, profiles, malformed URLs, bad handles and conflicting IDs', () => {
  for (const url of [
    'http://x.com/river/status/123', 'javascript:alert(1)', 'https://x.com.evil.test/river/status/123',
    'https://evil.test@x.com/river/status/123', 'https://x.com:8080/river/status/123', 'https://x.com/river',
    'https://x.com/compose/post', 'https://x.com/a/../river/status/123', 'https://x.com/river/status/123%2f',
    'https://x.com/river/status/123\nextra', 'https://x.com\\@evil.test/river/status/123', 'https://redd.it/ab395',
    'https://x.com/river/status/123' + '0'.repeat(2100), 42,
  ]) assert.throws(() => validatePublication('x', { url }), { status: 400 });
  for (const [network, url] of [
    ['reddit', 'https://reddit.com/r/trees/submit'], ['instagram', 'https://instagram.com/accounts/login'],
    ['tiktok', 'https://www.tiktok.com/@river'], ['bluesky', 'https://bsky.app/profile/river.test'],
    ['__proto__', live],
  ]) assert.throws(() => validatePublication(network, { url }), { status: 400 });
  assert.throws(() => validatePublication('x', { url: live, handle: '@someone' }), { status: 400 });
  assert.throws(() => validatePublication('x', { url: live }, { remoteId: '2' }), { status: 400 });
  assert.throws(() => validatePublication('bluesky', { url: 'https://bsky.app/profile/did:plc:other/post/3lk' },
    { remoteId: 'at://did:plc:original/app.bsky.feed.post/3lk' }), { status: 400 });
  assert.throws(() => validatePublication('x', { handle: 'someone else' }), { status: 400 });
  assert.throws(() => validatePublication('bluesky', { handle: 'forged' }), { status: 400 });
});

test('result filters separate published, both pending states, failed, canceled and scheduled', async () => {
  const targets = [
    { network: 'x', status: 'ready', due: '2026-01-01T18:30:00Z', assetId: 'square', caption: 'Trail map' },
    { network: 'reddit', status: 'ready' }, { network: 'bluesky', status: 'verify' },
    { network: 'instagram', status: 'failed', message: 'Connection lost' }, { network: 'tiktok', status: 'canceled' },
  ];
  const { post, state, search, ctx } = fixture(targets);
  Object.assign(targets[0], validatePublication('x', { url: live }));
  transition(post, targets[0], 'published', '', published);
  state.posts.push({ id: 'b', title: 'Later', due, targets: [{ network: 'x', status: 'scheduled' }] });
  for (const [status, total] of Object.entries({ published: 1, awaiting: 2, verify: 1, ready: 1, failed: 1, canceled: 1, scheduled: 1 })) {
    assert.equal((await search('status=' + status)).total, total);
  }
  const { items, total, coverage } = await search('q=summer+%40river+map+123456&network=x&postId=a');
  assert.equal(total, 1);
  assert.equal(coverage.total, 5);
  assert.equal(items[0].publishedAt, published);
  assert.equal(items[0].due, targets[0].due);
  assert.equal(items[0].assetId, 'square');
  assert.equal(items[0].masterId, 'master');
  assert.equal(items[0].workshopId, 'w');
  assert.equal(items[0].libraryId, 'post:z');
  assert.equal(items[0].events[0].url, live);
  assert.equal((await search('q=connection')).items[0].status, 'failed');
  assert.equal((await search('offset=1&limit=2')).items.length, 2);
  for (const q of ['limit=-1', 'status=random', 'network=__proto__']) await assert.rejects(search(q), { status: 400 });
  assert.equal(await route({ method: 'POST' }, {}, '/api/posts/a/x/confirm', ctx), false);
});

test('late capture after confirmation records metadata without changing the publication time or count', async () => {
  const target = { network: 'x', status: 'scheduled' };
  const { post, state, link, restart } = fixture([target]);
  transition(post, target, 'ready', '', due);
  Object.assign(target, validatePublication('x', { url: '' }, target));
  transition(post, target, 'published', '', published);
  await link('x', { version: 2, url: live });
  const [row] = buildHistory(restart());
  assert.equal(row.at, published);
  assert.equal(row.publishedAt, published);
  assert.equal(row.url, live);
  assert.equal(row.handle, 'river');
  assert.equal(row.remoteId, '123456');
  assert.equal(post.version, 3);
  assert.equal(row.version, 3);
  assert.deepEqual(row.events.map(e => e.status), ['ready', 'published', 'details']);
  assert.equal(row.events[1].url, undefined);
  assert.equal(row.events[2].url, live);
  const before = structuredClone(state);
  await assert.rejects(link('x', { version: 2, url: live }), { status: 409 });
  await assert.rejects(link('x', { version: 3, url: 'https://twitter.com/river/status/123456' }), { status: 409 });
  assert.deepEqual(state, before);
});

test('legacy coverage gaps stay explicit after a bad URL is replaced and the handoff handle is added', async () => {
  const target = { network: 'reddit', status: 'published', url: 'https://example.test/fake', updatedAt: published };
  const { search, link, state } = fixture([target]);
  const before = await search();
  assert.equal(before.items[0].invalidLink, true);
  assert.equal(before.items[0].url, undefined);
  assert.deepEqual(before.coverage, {
    total: 1, published: 1, missingTimes: 1, missingAccounts: 1, missingLinks: 1, missingIds: 1, missingEvents: 1,
  });
  await link('reddit', { version: 0, url: 'https://redd.it/abc12' });
  await link('reddit', { version: 1, handle: 'u/field-team' });
  const after = await search('q=field-team');
  assert.equal(after.total, 1);
  assert.equal(after.coverage.missingEvents, 1);
  assert.equal(after.coverage.missingTimes, 1);
  assert.equal(after.coverage.missingLinks, 0);
  assert.equal(after.coverage.missingAccounts, 0);
  assert.equal(after.items[0].at, null);
  assert.equal(after.items[0].publishedAt, null);
  assert.equal(after.items[0].url, 'https://redd.it/abc12');
  assert.equal(after.items[0].remoteId, 'abc12');
  assert.equal(state.posts[0].targets[0].publishedAt, undefined);
});

test('event evidence restores a missing timestamp and account while preserving the direct API ID', async () => {
  const target = { network: 'instagram', status: 'published', remoteId: '112233',
    events: [{ status: 'failed', at: due }, { status: 'published', at: published, accountId: 'account-5', handle: 'trees' }] };
  const { search, link } = fixture([target]);
  await link('instagram', { url: 'https://www.instagram.com/p/Ab_CD/', version: 0 });
  const { items, total } = await search('q=account-5+trees+112233');
  assert.equal(total, 1);
  assert.equal(items[0].publishedAt, published);
  assert.equal(items[0].remoteId, '112233');
  assert.equal(items[0].shortcode, 'Ab_CD');
  assert.deepEqual(items[0].events.map(event => event.status), ['failed', 'published', 'details']);
});

test('link backfill is limited to confirmed deliveries and rolls back if persistence fails', async () => {
  const { ctx, state, link } = fixture([{ network: 'x', status: 'published' }, { network: 'reddit', status: 'verify' }]);
  const before = structuredClone(state);
  await assert.rejects(link('reddit', { version: 0, url: 'https://redd.it/ab395' }), { status: 409 });
  await assert.rejects(link('instagram', { version: 0 }), { status: 404 });
  await assert.rejects(link('x', { url: live }), { status: 409 });
  await assert.rejects(link('x', { version: 0, url: 'https://example.test/' }), { status: 400 });
  ctx.save = () => { throw new Error('Disk full'); };
  await assert.rejects(link('x', { version: 0, url: live }), /Disk full/);
  assert.deepEqual(state, before);
});

const executablePath = process.env.POSTCANNON_TEST_BROWSER;
test('History opens a specific post, confirms a handoff, and adds a link later in an isolated browser',
  { skip: !executablePath && 'Set POSTCANNON_TEST_BROWSER for Chromium', timeout: 20000 }, async t => {
    const { chromium } = await import('playwright-core');
    const { readFile } = await import('node:fs/promises');
    const target = { network: 'x', status: 'ready', caption: 'Find the waterfall' };
    const { post, request, state } = fixture([target, { network: 'instagram', status: 'failed' }]);
    state.posts.push({ id: 'other', title: 'Elsewhere', targets: [{ status: 'published', network: 'reddit' }] });
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(3500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async intercepted => {
      const req = intercepted.request();
      const { pathname, search, origin } = new URL(req.url());
      if (origin !== 'http://localhost') return intercepted.abort();
      if (pathname === '/') return intercepted.fulfill({ contentType: 'text/html', body: `
        <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <link rel="stylesheet" href="/studio.css"><link rel="stylesheet" href="/history.css">
        <section id="history"></section><script type="module">
          import {mount} from '/history.js';
          async function call(path, options) {
            const res = await fetch(path, options);
            const body = await res.json();
            if (!res.ok) throw Error(body.error);
            return body;
          }
          const view = mount(document.querySelector('#history'), {
            element(tag, text, cls) {
              const el = document.createElement(tag);
              el.textContent = text ?? '';
              el.className = cls ?? '';
              return el;
            },
            call, notify() {}, refresh() {},
            postJson(path, body) { return call(path, { method: 'POST', body: JSON.stringify(body) }); }
          });
          view.show(Object.fromEntries(new URLSearchParams(location.hash.split('?')[1])));
        </script>` });
      if (['/history.js', '/time.js', '/studio.css', '/history.css'].includes(pathname)) {
        return intercepted.fulfill({ body: await readFile(new URL('../public' + pathname, import.meta.url)),
          contentType: pathname.endsWith('.js') ? 'text/javascript' : 'text/css' });
      }
      if (pathname === '/api/posts/a/x/confirm') {
        const input = req.postDataJSON();
        assert.equal(input.version, 0);
        Object.assign(target, validatePublication('x', input, target));
        transition(post, target, 'published', '', published);
        return intercepted.fulfill({ json: target });
      }
      if (!pathname.startsWith('/api/history')) return intercepted.abort();
      try {
        const body = req.method() === 'POST' ? req.postDataJSON() : undefined;
        return await intercepted.fulfill({ json: await request(pathname + search, body) });
      } catch (error) {
        return intercepted.fulfill({ status: error.status || 500, json: { error: error.message } });
      }
    });
    await page.goto('http://localhost/#history?postId=a');
    await page.locator('article').getByText('Awaiting confirmation', { exact: true }).waitFor();
    assert.equal(await page.getByRole('article').count(), 2);
    await page.getByRole('combobox', { name: 'Result' }).selectOption('awaiting');
    await page.getByRole('button', { name: 'Confirm publication' }).click();
    await page.getByLabel('Active account handle').fill('@river');
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Mark published' }).click();
    await page.getByText(/No matching deliveries/).waitFor();
    await page.getByRole('combobox', { name: 'Result' }).selectOption('published');
    await page.getByRole('button', { name: 'Add post link' }).click();
    await page.getByLabel('Live post URL').fill('https://example.test/wrong');
    await page.getByRole('button', { name: 'Save details' }).click();
    await page.getByRole('alert').waitFor();
    await page.getByLabel('Live post URL').fill(live);
    await page.getByRole('button', { name: 'Save details' }).click();
    await page.getByRole('link', { name: 'View live post' }).waitFor();
    await page.getByRole('searchbox').fill('123456');
    await page.getByRole('combobox', { name: 'Network' }).selectOption('x');
    assert.equal(await page.getByRole('link', { name: 'View live post' }).getAttribute('href'), live);
    assert.equal(await page.getByRole('link', { name: 'Summer' }).getAttribute('href'), '#ideas?briefId=b');
    assert.equal(await page.getByRole('link', { name: 'Workshop' }).getAttribute('href'), '#workshop?workshopId=w');
    assert.equal(target.publishedAt, published);
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
  });
