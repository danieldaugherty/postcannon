import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { route as analytics } from '../analytics.mjs';
import { route as creative } from '../creative.mjs';
import { buildRecommendations, recommendationContext, route } from '../recommendations.mjs';
import { screenIdeas } from '../originality.mjs';

const day = 86400000;
const now = Date.now();
const options = { now, timeZone: 'America/Chicago' };
function ago(days, hour) {
  const date = new Date(now - days * day);
  if (hour != null) date.setUTCHours(hour, 15, 0, 0);
  return date.toISOString();
}
const hook = 'Where did your quiet reading hour go?';
const copy = hook + ' Everyone deserves a moment before bed. A tiny warm glow leaves the rest of your home in the dark. Read without waking the family.';

function fixture() {
  const brief = { id: 'b', name: 'Readers', product: 'Clip lamp', audience: 'Students', goal: 'Book a demo' };
  const state = {
    posts: [], assets: {}, drafts: [], performanceMetrics: [],
    creative: { activeBriefId: 'b', briefs: [brief, { id: 'c', name: 'Other' }], ideas: [], workshops: [] },
  };
  const ctx = {
    state, save() {}, readJson: async req => req.body,
    fail(status, message) { throw Object.assign(new Error(message), { status }); },
    send(res, status, data) { res.status = status; res.body = data; },
  };
  async function request(handler, url, body) {
    const res = {};
    assert.equal(await handler({ url, method: body ? 'POST' : 'GET', body }, res, url.split('?')[0], ctx), true);
    assert.ok([200, 201].includes(res.status));
    return res.body;
  }
  function add(id, { briefId = 'b', network = 'instagram', caption = copy, publishedAt = ago(5, 15),
    collectedAt = ago(1), revisionId = id, metrics = { views: 200, engagements: 20 }, status = 'published',
    intentionalReuse, sourceReuse, assetId } = {}) {
    const post = { id, title: 'Story ' + id, assetId, intentionalReuse, source: { briefId, revisionId, intentionalReuse: sourceReuse },
      targets: [{ network, caption, status, publishedAt, handle: '@account', accountId: 'account-secret' }] };
    state.posts.push(post);
    if (metrics) state.performanceMetrics.push({ deliveryId: id + ':' + network, collectedAt, metrics,
      source: 'Private export @handle /Users/example/secret.csv' });
    return post;
  }
  return { state, ctx, request, add };
}

function sample() {
  const data = fixture();
  for (let i = 0; i < 3; i++) {
    data.add('early-' + i, { metrics: { views: 200, engagements: 12 + 2 * i }, publishedAt: ago(5 + i, 15) });
    data.add('late-' + i, { metrics: { views: 200, engagements: i * 2 }, publishedAt: ago(5 + i, 1),
      caption: 'Carry a library in your pocket.' });
  }
  return data;
}

test('compares medians within one campaign and network with links to both groups, independent of repeats', () => {
  const { add, state } = sample();
  add('same', { revisionId: 'early-1', publishedAt: ago(12), metrics: { views: 5000, engagements: 0 } });
  add('previous', { intentionalReuse: true, metrics: { views: 5000, engagements: 0 } });
  add('previous-source', { sourceReuse: true, metrics: { views: 5000, engagements: 0 } });
  add('other-network', { network: 'bluesky', revisionId: 'early-1' });
  add('elsewhere', { briefId: 'c' });
  const before = structuredClone(state);
  const { coverage, priorReuse, recommendations } = buildRecommendations(state, 'b', options);
  assert.equal(coverage.published, 10);
  assert.equal(coverage.reused, 2);
  assert.equal(coverage.creatives, 6);
  assert.equal(coverage.sparse, false);
  assert.equal(priorReuse.intentionalReuse, true);
  const [angle, timing, reuse] = recommendations;
  assert.deepEqual(recommendations.map(r => r.kind), ['angle', 'timing', 'repurpose']);
  for (const card of [angle, timing]) {
    assert.equal(card.confidence, 'moderate');
    assert.equal(card.network, 'instagram');
    assert.equal(card.intentionalReuse, false);
    assert.match(card.evidence, /7% engagement \(3 creatives\) versus 1% engagement \(3 creatives\)/);
    assert.deepEqual(card.examples.map(row => row.postId), ['early-1', 'late-1']);
  }
  assert.match(angle.evidence, /question/);
  assert.match(timing.suggestion, /06:00–11:59/);
  assert.equal(reuse.intentionalReuse, true);
  assert.equal(reuse.confidence, 'low');
  assert.equal(reuse.examples[0].postId, 'early-1');
  assert.deepEqual(before, state);
});

test('no all-campaign fallback, unknown, unrelated, stale, unmeasured and unconfirmed rows give no advice', async () => {
  const { add, state, request, ctx } = fixture();
  add('other', { briefId: 'c' });
  add('unscoped', { briefId: null });
  add('ambiguous', { briefId: 'c' }).briefId = 'b';
  add('waiting', { status: 'verify' });
  add('missing', { metrics: null });
  add('old', { publishedAt: ago(100) });
  add('stale', { publishedAt: ago(39), collectedAt: ago(31) });
  add('no-time', { publishedAt: null });
  add('future', { collectedAt: ago(-2) });
  for (const id of ['unknown', null, '', undefined]) {
    assert.equal(recommendationContext(state, id).coverage.published, 0);
  }
  const data = await request(route, '/api/recommendations?briefId=b&timeZone=UTC');
  assert.equal(data.timeZone, 'UTC');
  assert.deepEqual(data.coverage, { published: 5, measured: 4, recent: 0, reused: 0, creatives: 0, sparse: true });
  assert.deepEqual(data.recommendations, []);
  await assert.rejects(request(route, '/api/recommendations'), { status: 400 });
  await assert.rejects(request(route, '/api/recommendations?briefId=oops'), { status: 404 });
  assert.equal(await route({ method: 'POST' }, {}, '/api/recommendations', ctx), false);
});

test('imports flow through to low-confidence suggestions, excluding manual confirmation times and preserving missing counts', async () => {
  const { request, add, state } = fixture();
  add('clip', { metrics: null, network: 'x', assetId: 'video' });
  state.assets.video = { type: 'video/mp4', path: '/private/video' };
  await request(analytics, '/api/analytics/import', { rows: [
    { postId: 'clip', network: 'x', views: 0, collectedAt: ago(2), source: 'Export' },
  ] });
  assert.deepEqual(buildRecommendations(state, 'b').recommendations, []);
  await request(analytics, '/api/analytics/import', { rows: [
    { postId: 'clip', network: 'x', views: 342, collectedAt: ago(1), source: 'Export' },
  ] });
  const { coverage, recommendations } = recommendationContext(state, 'b');
  assert.ok(coverage.sparse);
  assert.deepEqual(recommendations.map(r => r.kind), ['angle', 'repurpose']);
  assert.ok(recommendations.every(card => card.confidence === 'low'));
  assert.equal(recommendations[1].examples[0].views, 342);
  assert.equal(recommendations[1].examples[0].engagements, null);
  assert.match(recommendations[1].suggestion, /clip/);
  state.posts[0].source.intentionalReuse = true;
  assert.deepEqual(recommendationContext(state, 'b').recommendations, []);
});

test('model projection contains only controlled patterns, dates and bounded same-campaign evidence', () => {
  const { state, add } = sample();
  state.credentials = { accessToken: 'dont-send' };
  add('secret', { briefId: 'c', metrics: { views: 981273, engagements: 4851 } });
  for (const post of state.posts) {
    post.title = '@owner /Users/example/private.mov';
    post.targets[0].caption += ' @private';
    post.assetId = 'private-media';
  }
  state.assets['private-media'] = { type: 'video/mp4', path: '/media/private.mov' };
  const value = JSON.stringify(recommendationContext(state, 'b', options));
  assert.ok(value.length < 3000);
  assert.doesNotMatch(value, /@|private|example\.mov|\/Users|981273|4851|dont-send|account-secret|early-1|quiet reading/i);
  assert.match(value, /7% engagement/);
  assert.match(value, /intentional reuse/);
});

const pitch = { title: 'Countdown', format: 'video', hook, premise: 'Read without waking the family',
  problem: 'Light wakes a sleeping partner', payoff: 'Read in bed', angle: 'Silent bedroom',
  execution: 'Zoom in on the lamp.', freshness: 'Completely new', cta: 'Try it', insight: 'Night reading' };

test('a marked adaptation stays out of new angles and its recycled concept cannot become a fresh video', () => {
  for (const flags of [{ intentionalReuse: true }, { sourceReuse: true }]) {
    const { state, add } = fixture();
    add('earlier', flags);
    const data = buildRecommendations(state, 'b');
    assert.equal(data.priorReuse.postId, 'earlier');
    assert.deepEqual(data.recommendations, []);
    const { accepted, suppressed } = screenIdeas(state, [pitch]);
    assert.deepEqual(accepted, []);
    assert.equal(suppressed[0].originality.matches[0].source, 'published');
  }
});

test('generator screens a previously published pitch even when the model calls it new and changes the format', async () => {
  const { add, request, ctx } = fixture();
  add('earlier', { sourceReuse: true });
  add('other', { briefId: 'c', metrics: { views: 734633 } });
  ctx.generate = async ({ input }) => {
    assert.equal(input.performance.coverage.reused, 1);
    assert.equal(input.performance.recommendations.length, 0);
    assert.doesNotMatch(JSON.stringify(input), /734633|account-secret|@account|Private export/);
    return { ideas: [pitch] };
  };
  const batch = await request(creative, '/api/creative/ideas/generate', { briefId: 'b' });
  assert.equal(batch.suppressed, 1);
  assert.deepEqual(batch.ideas, []);
  assert.deepEqual(ctx.state.creative.ideas, []);
});

const executablePath = process.env.POSTCANNON_TEST_BROWSER;
test('both host panels link their evidence, remain usable at phone width and clear stale campaign results',
  { skip: !executablePath && 'Set POSTCANNON_TEST_BROWSER to local Chromium', timeout: 20000 }, async t => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const { request, state, add } = sample();
    add('repeat', { sourceReuse: true });
    const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: options.timeZone, viewport: { width: 360, height: 720 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(3500);
    await page.route('**/*', async intercepted => {
      const { origin, pathname, search } = new URL(intercepted.request().url());
      if (origin !== 'http://localhost') return intercepted.abort();
      if (pathname === '/api/recommendations') return intercepted.fulfill({ json: await request(route, pathname + search) });
      if (/^\/(?:studio|creative|workshop|workshop-fields|recommendations)\.(?:css|js)$/.test(pathname)) {
        return intercepted.fulfill({ body: await readFile(new URL('../public' + pathname, import.meta.url)),
          contentType: pathname.endsWith('.js') ? 'text/javascript' : 'text/css' });
      }
      if (pathname !== '/') return intercepted.abort();
      return intercepted.fulfill({ contentType: 'text/html', body: `
        <!doctype html><meta charset="utf-8">
        <link rel="stylesheet" href="/studio.css"><link rel="stylesheet" href="/creative.css">
        <link rel="stylesheet" href="/workshop.css"><link rel="stylesheet" href="/recommendations.css">
        <div id="views"><section id="ideas"></section><section id="workshop" hidden></section></div>
        <script type="module">
          import {mount} from '/recommendations.js';
          import {mount as ideas} from '/creative.js';
          import {mount as workshop} from '/workshop.js';
          const api = {
            async call(url) { return (await fetch(url)).json(); },
            element(tag, text, cls) {
              const el = document.createElement(tag);
              el.textContent = text ?? '';
              el.className = cls ?? '';
              return el;
            }
          };
          const views = [ideas, workshop].map((host,i) => {
            const root = document.getElementById(i ? 'workshop' : 'ideas');
            return { root, host: host(root, api), insights: mount(root, api) };
          });
          window.render = async (i, state) => {
            for (const [index, view] of views.entries()) {
              view.root.hidden = index !== i;
              view.host.refresh(state);
              await view.insights.refresh(state);
            }
          };
        </script>` });
    });
    await page.goto('http://localhost/');
    for (const [i, name] of ['ideas', 'workshop'].entries()) {
      await page.evaluate(([i, state]) => window.render(i, state), [i, state]);
      const panel = page.locator('#' + name + ' .campaign-results');
      await panel.locator(':scope > summary').click();
      assert.match(await panel.innerText(), /moderate confidence/);
      assert.match(await panel.innerText(), /Intentional reuse/);
      assert.match(await panel.innerText(), /Prior intentional reuse/);
      assert.match(await panel.innerText(), /Private export/);
      assert.equal(await panel.locator('.cr-example a').first().getAttribute('href'), '#history?postId=early-1&network=instagram');
      assert.equal(await panel.locator('.cr-line a').getAttribute('href'), '#analytics?briefId=b');
      assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    state.creative.activeBriefId = 'c';
    await page.evaluate(state => window.render(1, state), state);
    const empty = await page.locator('#workshop .campaign-results').innerText();
    assert.match(empty, /Other.*No publications/);
    assert.doesNotMatch(empty, /Story|Private export|Readers/);
    assert.deepEqual(errors, []);
  });
