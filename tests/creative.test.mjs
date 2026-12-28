import assert from 'node:assert/strict';
import test from 'node:test';
import { isBuiltin } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { route } from '../creative.mjs';

const briefPath = '/api/creative/briefs';
const generatePath = '/api/creative/ideas/generate';
const decisionPath = '/api/creative/ideas/decision';
const campaign = {
  name: 'After hours', product: 'Clip lamp', audience: 'Readers on the move', problem: 'Dim pages',
  offer: 'Trial', goal: 'Request a demo', voice: 'Plain', evidence: 'Rechargeable battery', constraints: 'No superlatives',
};

function fixture() {
  let disk;
  const ctx = {
    state: { creative: { briefs: [], activeBriefId: null, ideas: [], workshops: [] } },
    fail(status, message) { throw Object.assign(new Error(message), { status }); },
    readJson: async req => req.body,
    send(res, status, data) { Object.assign(res, { status, data: structuredClone(data) }); },
    save() { disk = JSON.stringify(ctx.state); },
  };
  async function request(path, body) {
    const response = {};
    const method = body ? 'POST' : 'GET';
    assert.equal(await route({ method, body }, response, path, ctx), true);
    assert.ok([200, 201].includes(response.status));
    return response.data;
  }
  return { ctx, request, restart() { ctx.state = JSON.parse(disk); } };
}

function concept(format, title, hook, premise, problem, payoff, execution) {
  return {
    format, title, hook, premise, problem, payoff, execution, insight: problem,
    angle: premise, cta: 'Book a lamp demo', freshness: `Explores ${title} from the reader’s perspective.`,
  };
}

const night = concept('video', 'Quiet chapter', 'The other pillow stays dark.', 'Aim light away from a sleeping partner',
  'Overhead lighting wakes a partner', 'Read without disturbing sleep', 'Pan from the dark pillow to an illuminated page.');
const travel = concept('image', 'Packing list', 'Find the lamp in this carry-on.', 'Show a packing puzzle with tiny objects',
  'Luggage space is scarce', 'Pack a reading kit', 'Arrange passport, socks and clip in a flat lay.');
const camp = concept('text', 'Last log', 'The campfire goes out at page 90.', 'Tell a camp story past the final ember',
  'A campsite has no outlet', 'Finish the mystery in a tent', 'Write three short diary entries ending at dawn.');
const artist = concept('video', 'Paper stage', 'Cast a dragon on the wall.', 'Animate paper silhouettes with a movable beam',
  'Bedtime stories feel stale', 'Make a puppet theater', 'Reveal the cardboard dragon behind a curtain.');
const repair = concept('image', 'Under the hood', 'Can you spot the loose wire?', 'Point out a hidden fault with a repair diagram',
  'Tiny electrical parts hide in shadows', 'Inspect a bicycle cable', 'Overlay an arrow on a macro photograph of the gear.');
const gift = concept('text', 'Borrowed books', 'Tuck a surprise inside the cover.', 'Send a handwritten dedication with a gift',
  'Presents feel impersonal', 'Bring back a shared memory', 'Draft a note to an old classmate about a favorite novel.');

test('brief selection, partial edits and deletion survive reloading saved state', async () => {
  const { request, restart, ctx } = fixture();
  const a = await request(briefPath, campaign);
  const b = await request(briefPath, { problem: 'Glare' });
  assert.notEqual(a.activeBriefId, b.activeBriefId);
  const id = a.activeBriefId;
  await request(briefPath + '/select', { id });
  restart();
  const selected = await request(briefPath);
  assert.equal(selected.activeBriefId, id);
  assert.deepEqual(selected.briefs.find(item => item.id === id), a.briefs[0]);
  const updatedAt = a.briefs[0].updatedAt;
  await request(briefPath, { id, updatedAt, offer: 'Extended trial' });
  await assert.rejects(request(briefPath, { id, updatedAt, offer: 'Stale' }), { status: 409 });
  restart();
  const [first, second] = ctx.state.creative.briefs;
  assert.equal(first.offer, 'Extended trial');
  assert.equal(first.product, campaign.product);
  assert.equal(second.offer, '');
  await request(briefPath + '/delete', { id });
  restart();
  assert.equal(ctx.state.creative.activeBriefId, second.id);
  await assert.rejects(request(briefPath + '/select', { id }), { status: 404 });
  await assert.rejects(request(briefPath, {}), { status: 400 });
});

test('two distinct mixed batches, cross-format replacement, same-batch screening and honest exhaustion', async () => {
  const { request, ctx, restart } = fixture();
  const { activeBriefId: briefId } = await request(briefPath, campaign);
  const past = concept('text', 'Weather', 'Storm cut the power?', 'Prepare a blackout kit',
    'Lights fail', 'Find emergency supplies', 'List essentials for a storm.');
  ctx.state.posts = [{ id: 'past', targets: [{ status: 'published', caption: past.hook }] }];
  const calls = [];
  const batches = [
    [past, night, { ...night, format: 'image' }, travel, camp],
    [{ ...travel, format: 'text' }, artist, repair, gift],
    [night, travel, camp, artist, repair],
    [],
  ];
  ctx.generate = async prompt => { calls.push(prompt); return { ideas: batches.shift() }; };
  const first = await request(generatePath, { briefId });
  assert.equal(first.suppressed, 2);
  assert.deepEqual(first.ideas.map(i => i.title), [night.title, travel.title, camp.title]);
  assert.equal(first.exhausted, false);
  restart();
  const second = await request(generatePath, { briefId });
  assert.equal(second.suppressed, 1);
  assert.equal(second.exhausted, false);
  assert.deepEqual(second.ideas.map(i => i.title), [artist.title, repair.title, gift.title]);
  assert.notEqual(first.batchId, second.batchId);
  assert.deepEqual(calls[0].input.brief, campaign);
  assert.ok(calls[0].input.uncoveredTerms.evidence.includes('rechargeable'));
  assert.ok(calls[1].input.history.some(entry => entry.premise === night.premise));
  assert.deepEqual(calls[1].input.campaignFormatCounts, { video: 1, image: 1, text: 1 });
  const saved = [...second.ideas, ...first.ideas];
  assert.equal(new Set(saved.map(i => i.id)).size, 6);
  for (const idea of saved) {
    assert.equal(idea.briefId, briefId);
    assert.equal(idea.status, 'new');
    assert.ok(['fresh', 'uncertain'].includes(idea.originality.status));
    for (const key of Object.keys(night)) assert.ok(idea[key]);
  }
  for (const suppressed of [5, 0]) {
    const batch = await request(generatePath, { briefId });
    assert.equal(batch.exhausted, true);
    assert.equal(batch.suppressed, suppressed);
    assert.deepEqual(batch.ideas, []);
    assert.deepEqual(batch.missingFormats, ['video', 'image', 'text']);
    assert.deepEqual(ctx.state.creative.ideas, saved);
  }
  assert.equal(calls.length, 4);
});

test('large history stays bounded and rejections reach the model with feedback', async () => {
  const { request, ctx } = fixture();
  const { activeBriefId: briefId } = await request(briefPath, { ...campaign, evidence: 'x"'.repeat(1400) });
  ctx.state.posts = Array.from({ length: 100 }, (_, id) => ({
    id: String(id), targets: [{ status: 'published', caption: 'quote "'.repeat(100) }],
  }));
  ctx.state.creative.ideas.push({ ...night, briefId, id: 'old', status: 'rejected', feedback: 'Avoid bedtime' });
  ctx.generate = async ({ instructions, input }) => {
    assert.ok(instructions.length + JSON.stringify(input).length <= 36000);
    assert.deepEqual(input.requestedFormats, ['video', 'video', 'video']);
    assert.ok(input.history.length < input.memorySize);
    assert.ok(input.history.some(i => i.source === 'rejected' && i.feedback === 'Avoid bedtime'));
    return { ideas: [night, travel, { ...artist, id: 'forged', briefId: 'other', status: 'saved' }] };
  };
  const result = await request(generatePath, { briefId, format: 'video' });
  assert.equal(result.invalid, 1);
  assert.equal(result.suppressed, 1);
  assert.deepEqual(result.missingFormats, ['video', 'video']);
  assert.equal(result.ideas[0].status, 'new');
  assert.equal(result.ideas[0].briefId, briefId);
  assert.notEqual(result.ideas[0].id, 'forged');
});

test('idea, conversation and revision prompts use scoped performance and separate reuse from original pitches', async () => {
  const { request, ctx } = fixture();
  const { activeBriefId: other } = await request(briefPath, { name: 'Second campaign' });
  const { activeBriefId: briefId } = await request(briefPath, campaign);
  const publishedAt = new Date(Date.now() - 86400000).toISOString();
  const collectedAt = new Date(Date.now() - 60000).toISOString();
  ctx.state.posts = [briefId, other].map((id, i) => ({
    id: 'post' + i, source: { briefId: id }, title: 'Earlier post',
    targets: [{ network: 'bluesky', status: 'published', publishedAt, caption: 'Would a desk lamp help?' }],
  }));
  ctx.state.performanceMetrics = ctx.state.posts.map(({ id }, i) => ({
    deliveryId: id + ':bluesky', source: 'Private export name', collectedAt,
    metrics: { views: i ? 998877 : 230, engagements: 7 },
  }));
  const prompts = [];
  const replies = [
    { ideas: [{ ...travel, intentionalReuse: true }, { ...camp, kind: 'repurpose' }, night] },
    { reply: 'Test a question as the opening.' },
    { fields: { hook: 'Last page?', beats: ['Read a chapter.'], shots: ['Reveal the lamp.'],
      onScreen: ['A quiet read'], cta: 'See the lamp', copy: 'Take one more page.' } },
  ];
  ctx.generate = async prompt => { prompts.push(prompt); return replies.shift(); };
  const timeZone = 'Asia/Tokyo';
  const batch = await request(generatePath, { briefId, timeZone });
  assert.equal(batch.suppressed, 2);
  assert.deepEqual(batch.ideas.map(idea => idea.title), [night.title]);
  const path = '/api/creative/workshops/';
  const { workshop } = await request(path + 'open', { ideaId: batch.ideas[0].id });
  await request(path + 'message', { workshopId: workshop.id, message: 'What could we test?', timeZone });
  await request(path + 'revise', { workshopId: workshop.id, timeZone });
  assert.equal(prompts.length, 3);
  for (const { input: { performance }, instructions } of prompts) {
    assert.equal(performance.coverage.measured, 1);
    assert.equal(performance.coverage.sparse, true);
    assert.equal(performance.timeZone, timeZone);
    assert.ok(performance.recommendations.some(card => card.kind === 'repurpose' && card.intentionalReuse));
    assert.ok(performance.recommendations.every(card => card.confidence === 'low'));
    assert.match(JSON.stringify(performance), /230/);
    assert.doesNotMatch(JSON.stringify(performance), /998877|Private export name|Earlier post|post0|post1/);
    assert.match(instructions, /intentional reuse/);
  }
  assert.equal(ctx.state.posts.length, 2);
  assert.equal(ctx.state.creative.ideas.length, 1);
});

test('invalid model responses, missing provider and failed saves do not pollute history', async () => {
  const { request, ctx } = fixture();
  const { activeBriefId: briefId } = await request(briefPath, campaign);
  await assert.rejects(request(generatePath, { briefId }), { status: 503 });
  for (const response of [null, {}, { ideas: [{ format: 'video' }] }, { ideas: [night], extra: 'x'.repeat(24000) }]) {
    ctx.generate = async () => response;
    await assert.rejects(request(generatePath, { briefId }), { status: 502 });
  }
  ctx.generate = async () => ({ ideas: [night] });
  ctx.save = () => { throw Error('Disk full'); };
  await assert.rejects(request(generatePath, { briefId }), /Disk full/);
  assert.deepEqual(ctx.state.creative.ideas, []);
});

test('overlapping requests cannot duplicate a batch or attach ideas to a changed brief', async () => {
  const { request, ctx } = fixture();
  const { activeBriefId: briefId } = await request(briefPath, campaign);
  const { activeBriefId: other } = await request(briefPath, { name: 'Other' });
  let finish;
  ctx.generate = () => new Promise(resolve => { finish = () => resolve({ ideas: [night] }); });
  const pending = request(generatePath, { briefId });
  await assert.rejects(request(generatePath, { briefId }), { status: 409 });
  await request(briefPath, { id: briefId, product: 'Edited' });
  finish();
  await assert.rejects(pending, { status: 409 });
  assert.deepEqual(ctx.state.creative.ideas, []);
  const next = request(generatePath, { briefId });
  await request(briefPath + '/select', { id: other });
  finish();
  const result = await next;
  assert.equal(result.ideas[0].briefId, briefId);
  assert.equal(ctx.state.creative.activeBriefId, other);
});

test('SQLite reopen preserves the selected campaign, edits, shortlisted and dismissed ideas',
  { skip: !isBuiltin('node:sqlite') && 'Run with sh node-runtime for native SQLite' }, async t => {
    const { openStore } = await import('../storage.mjs');
    const dir = await mkdtemp(join(tmpdir(), 'postcannon-creative-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { request, ctx } = fixture();
    const store = openStore(dir);
    store.state.creative = ctx.state.creative;
    Object.assign(ctx, { state: store.state, save: store.save, generate: async () => ({ ideas: [night, travel] }) });
    let before;
    try {
      const { activeBriefId: briefId } = await request(briefPath, campaign);
      await request(briefPath, { product: 'Other' });
      await request(briefPath + '/select', { id: briefId });
      await request(briefPath, { id: briefId, offer: 'Updated' });
      const { ideas } = await request(generatePath, { briefId });
      await request(decisionPath, { briefId, ideaId: ideas[0].id, status: 'saved' });
      await request(decisionPath, { briefId, ideaId: ideas[1].id, status: 'rejected', feedback: 'No packing puzzles' });
      before = structuredClone(ctx.state.creative);
    } finally { store.close(); }
    const reopened = openStore(dir);
    try {
      assert.deepEqual(reopened.state.creative, before);
      const [saved, dismissed] = reopened.state.creative.ideas;
      assert.equal(saved.status, 'saved');
      assert.equal(dismissed.status, 'rejected');
      assert.equal(dismissed.feedback, 'No packing puzzles');
    } finally { reopened.close(); }
  });

const executablePath = process.env.POSTCANNON_TEST_BROWSER;
test('browser generates explicitly, separates campaigns, revisits decisions and opens the chosen idea',
  { skip: !executablePath && 'Set POSTCANNON_TEST_BROWSER to a local Chromium executable', timeout: 20000 }, async t => {
    const { chromium } = await import('playwright-core');
    const { request, ctx } = fixture();
    const { activeBriefId: other } = await request(briefPath, { product: 'Other' });
    const { activeBriefId: first } = await request(briefPath, campaign);
    let calls = 0;
    ctx.generate = async () => {
      calls++;
      return { ideas: [night, travel, camp] };
    };
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(3500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async intercepted => {
      const req = intercepted.request();
      const path = new URL(req.url()).pathname;
      if (path === '/') return intercepted.fulfill({ contentType: 'text/html', body: `
        <!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/studio.css">
        <link rel="stylesheet" href="/creative.css">
        <main id="workspace"><div id="views"><section id="ideas"></section></div></main>
        <script type="module">
          import { mount } from '/creative.js';
          const view = mount(document.querySelector('#ideas'), {
            element(tag, text, cls) {
              const el = document.createElement(tag);
              el.textContent = text ?? '';
              el.className = cls ?? '';
              return el;
            },
            notify() {}, navigate(view, params) { window.navigationTarget = { view, params }; },
            async postJson(path, data) {
              const response = await fetch(path, {method:'POST', body:JSON.stringify(data)});
              const result = await response.json();
              if (!response.ok) throw Error(result.error);
              return result;
            },
            async refresh() { view.refresh(await (await fetch('/api/state')).json()); }
          });
          view.refresh(await (await fetch('/api/state')).json());
        </script>` });
      if (['/creative.js', '/creative.css', '/studio.css'].includes(path)) {
        return intercepted.fulfill({
          contentType: path.endsWith('js') ? 'text/javascript' : 'text/css',
          body: await readFile(new URL('../public' + path, import.meta.url)),
        });
      }
      if (path === '/api/state') return intercepted.fulfill({ json: ctx.state });
      if (!path.startsWith('/api/creative/')) return intercepted.abort();
      try {
        return await intercepted.fulfill({ json: await request(path, req.postDataJSON()) });
      } catch (err) {
        return intercepted.fulfill({ status: err.status ?? 500, json: { error: err.message } });
      }
    });
    await page.goto('http://creative.test/');
    const generate = page.getByRole('button', { name: 'Generate ideas' });
    const picker = page.getByLabel('Switch campaign');
    await picker.waitFor();
    assert.equal(calls, 0);
    assert.match(await page.locator('#generate-disclosure').innerText(), /Codex/);
    await generate.click();
    await page.getByText('3 of 3 ideas added.', { exact: false }).waitFor();
    assert.equal(await page.getByRole('article').count(), 3);
    await page.getByText(night.execution).waitFor();
    await picker.selectOption(other);
    await page.getByRole('article').first().waitFor({ state: 'detached' });
    await picker.selectOption(first);
    await page.getByText(night.hook).waitFor();
    assert.equal(calls, 1);
    await generate.click();
    await page.getByText(/0 of 3 ideas added.*3 repeats filtered/).waitFor();
    assert.equal(calls, 2);
    assert.equal(await page.getByRole('article').count(), 3);
    const url = 'https://example.test/archive';
    ctx.state.creative.ideas[0].originality = {
      status: 'uncertain', score: 0.48,
      matches: [{ title: 'Related post', source: 'published', text: '<b>Read the old pitch</b>',
        url, links: [url, 'javascript:void(0)'], score: 0.48 }],
    };
    await page.reload();
    await page.getByText(/Possible overlap/).click();
    await page.getByText('<b>Read the old pitch</b>', { exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'View original' }).getAttribute('href'), url);
    assert.equal(calls, 2);
    const button = name => page.getByRole('button', { name, exact: true });
    const card = name => page.getByRole('article', { name, exact: true });
    await card(night.title).getByRole('button', { name: 'Save', exact: true }).click();
    await button('Saved (1)').waitFor();
    await card(travel.title).getByRole('button', { name: 'Dismiss' }).click();
    await page.getByLabel('Feedback (optional)').fill('Avoid packing puzzles.');
    await button('Dismiss idea').click();
    await button('Dismissed (1)').waitFor();
    await page.reload();
    await button('Saved (1)').click();
    await card(night.title).getByRole('button', { name: 'Open in workshop' }).click();
    assert.deepEqual(await page.evaluate(() => window.navigationTarget), {
      view: 'workshop', params: { ideaId: ctx.state.creative.ideas.find(i => i.title === night.title).id },
    });
    await button('Dismissed (1)').click();
    await card(travel.title).getByText('Avoid packing puzzles.').waitFor();
    await button('Edit feedback').click();
    await page.getByLabel('Feedback (optional)').fill('Avoid flat lays.');
    await button('Save feedback').click();
    await card(travel.title).getByText('Avoid flat lays.').waitFor();
    await button('Restore').click();
    await button('New (2)').click();
    await card(travel.title).waitFor();
    assert.equal(calls, 2);
    await page.getByRole('button', { name: 'Edit brief' }).click();
    await page.getByLabel('Offer', { exact: true }).fill('Different offer');
    assert.ok(await generate.isDisabled());
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.deepEqual(errors, []);
  });

test('rejected premises and paraphrases are screened after restart while a different pitch survives', async () => {
  const { request, ctx, restart } = fixture();
  const { activeBriefId: briefId } = await request(briefPath, { product: 'Ledger', audience: 'Freelancers' });
  const first = concept('text', 'Awkward reminders', 'Stop chasing overdue invoices.',
    'Automate payment reminders for overdue invoices', 'Time wasted following up on unpaid bills',
    'Get paid sooner without awkward emails', 'Write a note from the point of view of an invoice.');
  const paraphrase = concept('video', 'Smoother collections', 'Quit following up on late bills.',
    'Automatic payment nudges for unpaid bills', 'Hours lost chasing late invoices',
    'Collect money faster without uncomfortable messages', 'Time lapse of calendar reminders.');
  const fresh = concept('image', 'Year-end close', 'Is your accountant waiting?',
    'Export annual records with categorized expenses', 'Tax season means sorting receipts',
    'Prepare a filing report', 'Stack a tax folder beside an organized ledger.');
  ctx.generate = async () => ({ ideas: [first] });
  const { ideas: [idea] } = await request(generatePath, { briefId });
  const feedback = 'Skip automatic collections. Focus on bookkeeping.';
  await request(decisionPath, { briefId, ideaId: idea.id, status: 'rejected', feedback });
  restart();
  ctx.generate = async ({ input }) => {
    assert.ok(input.history.some(item => item.source === 'rejected' &&
      item.premise === first.premise && item.feedback === feedback));
    return { ideas: [{ ...fresh, format: 'text', premise: first.premise }, paraphrase, fresh] };
  };
  const result = await request(generatePath, { briefId });
  assert.equal(result.suppressed, 2);
  assert.deepEqual(result.ideas.map(i => i.title), [fresh.title]);
  assert.equal(result.exhausted, true);
  assert.equal(ctx.state.creative.ideas.length, 2);
});

test('decisions require the active campaign and correct idea, reject stale edits, and can be reversed', async () => {
  const { request, ctx, restart } = fixture();
  const { activeBriefId: briefId } = await request(briefPath, campaign);
  ctx.generate = async () => ({ ideas: [night] });
  const { ideas: [idea] } = await request(generatePath, { briefId });
  const body = { briefId, ideaId: idea.id, status: 'rejected', feedback: 'Avoid bedtime' };
  const { activeBriefId: other } = await request(briefPath, { product: 'Other campaign' });
  await assert.rejects(request(decisionPath, body), { status: 409 });
  await assert.rejects(request(decisionPath, { ...body, briefId: other }), { status: 404 });
  await request(briefPath + '/select', { id: briefId });
  for (const invalid of [{ status: 'invalid' }, { feedback: 2 }, { feedback: 'x'.repeat(501) }]) {
    await assert.rejects(request(decisionPath, { ...body, ...invalid }), { status: 400 });
  }
  const { idea: rejected } = await request(decisionPath, { ...body, updatedAt: idea.createdAt });
  await assert.rejects(request(decisionPath, { ...body, updatedAt: idea.createdAt }), { status: 409 });
  const { idea: edited } = await request(decisionPath, {
    ...body, updatedAt: rejected.updatedAt, feedback: 'No bedroom scenes',
  });
  assert.equal(edited.feedback, 'No bedroom scenes');
  const { idea: restored } = await request(decisionPath, { briefId, ideaId: idea.id, status: 'new' });
  assert.equal(restored.feedback, '');
  assert.equal(restored.status, 'new');
  ctx.save = () => { throw Error('Disk full'); };
  await assert.rejects(request(decisionPath, body), /Disk full/);
  assert.deepEqual(ctx.state.creative.ideas, [restored]);
  restart();
  assert.deepEqual(ctx.state.creative.ideas, [restored]);
});
