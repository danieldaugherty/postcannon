import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { route } from '../creative.mjs';

const prefix = '/api/creative/workshops/';
const offer = 'Two weeks free';
function fixture() {
  const state = {
    posts: [{ id: 'post', title: 'Our launch', targets: [{ status: 'published', caption: 'A light for long journeys.' }] }],
    drafts: [], assets: {},
    creative: {
      briefs: [
        { id: 'a', name: 'Travel', product: 'Clip lamp', offer, audience: 'Readers', constraints: 'No guarantees' },
        { id: 'b', name: 'Studio', product: 'Easel', offer: 'Local pickup' },
      ],
      activeBriefId: 'a', workshops: [],
      ideas: [
        { id: 'one', title: 'By train', briefId: 'a', premise: 'Read while commuting', hook: 'All aboard!',
          format: 'video', angle: 'Evening ride', cta: 'Try the lamp', execution: 'Turn the page' },
        { id: 'two', title: 'On foot', briefId: 'a', premise: 'Walk the trail', format: 'text' },
        { id: 'three', title: 'Painting', briefId: 'b', premise: 'Paint a sunset', format: 'image' },
        { id: 'old', title: 'Bedtime', briefId: 'a', status: 'rejected', feedback: 'Skip bedtime' },
      ],
    },
  };
  const calls = [];
  const ctx = {
    state, save() {}, readJson: async req => req.body,
    fail(status, message) { throw Object.assign(Error(message), { status }); },
    send(res, status, body) { res.body = structuredClone(body); },
    async generate(prompt) {
      calls.push(structuredClone(prompt));
      return {
        reply: 'Why would a passenger trust the battery claim? Try a page turn or a reflection in the window.',
        fields: { hook: 'Last train. One chapter.', offer: 'Half price' },
        locked: [], messages: [], ideaId: 'forged',
      };
    },
  };
  const post = async (path, body) => {
    const res = {};
    assert.equal(await route({ method: 'POST', body }, res, path, ctx), true);
    return res.body;
  };
  const request = async (action, body) => (await post(prefix + action, body)).workshop;
  return { ctx, request, post, calls };
}

test('only an explicit message runs the model, carries relevant history, and respects approved fields', async () => {
  const { ctx, calls, request } = fixture();
  const thread = await request('open', { ideaId: 'one' });
  const workshopId = thread.id;
  const locked = await request('update', { workshopId, locked: ['offer'], fields: { beats: ['Reveal', 'Close'] } });
  assert.equal(calls.length, 0);
  const sent = await request('message', { workshopId, message: 'Challenge this hook. Give me a sharper one.' });
  assert.equal(sent.ideaId, 'one');
  assert.deepEqual(sent.locked, ['offer']);
  assert.equal(sent.fields.offer, offer);
  assert.equal(sent.fields.hook, 'Last train. One chapter.');
  assert.deepEqual(sent.fields.beats, ['Reveal', 'Close']);
  assert.deepEqual(sent.messages.map(item => item.role), ['user', 'assistant']);
  assert.deepEqual(sent.messages[1].protectedFields, ['offer']);
  const { input } = calls[0];
  assert.equal(input.brief.constraints, 'No guarantees');
  assert.equal(input.concept, thread.concept);
  assert.deepEqual(input.locked, ['offer']);
  assert.ok(input.history.some(row => row.feedback === 'Skip bedtime'));
  assert.ok(input.history.some(row => row.text.includes('long journeys')));
  assert.ok(!JSON.stringify(input).includes('Paint a sunset'));
  assert.equal(ctx.state.creative.ideas[0].hook, 'All aboard!');
  await assert.rejects(request('update', { workshopId, fields: { offer: 'Free' } }), { status: 409 });
  await assert.rejects(request('update', { workshopId, updatedAt: locked.updatedAt, fields: {} }), { status: 409 });
  const edited = await request('update', { workshopId, locked: [], fields: { offer: 'One week free' } });
  assert.equal(edited.fields.offer, 'One week free');
});

test('idea threads resume independently while a delayed reply is in flight', async () => {
  const { ctx, request, calls } = fixture();
  const { generate } = ctx;
  let finish;
  ctx.generate = () => new Promise(resolve => { finish = resolve; });
  const { id } = await request('open', { ideaId: 'one' });
  const reply = request('message', { workshopId: id, message: 'Private to the train' });
  await assert.rejects(request('message', { workshopId: id, message: 'Again' }), { status: 409 });
  await assert.rejects(request('update', { workshopId: id, locked: ['angle'] }), { status: 409 });
  const second = await request('open', { ideaId: 'two' });
  finish({ reply: 'Train reply' });
  await reply;
  assert.equal(ctx.state.creative.workshops[0].id, second.id);
  ctx.generate = generate;
  await request('message', { workshopId: second.id, message: 'Help me with a walk' });
  assert.deepEqual(calls[0].input.messages, []);
  assert.doesNotMatch(JSON.stringify(calls[0]), /Private to the train|Train reply/);
  const resumed = await request('open', { ideaId: 'one' });
  assert.equal(resumed.id, id);
  assert.deepEqual(resumed.messages.map(m => m.content), ['Private to the train', 'Train reply']);
  await request('message', { workshopId: id, message: 'Continue' });
  assert.deepEqual(calls[1].input.messages.map(m => m.content), ['Private to the train', 'Train reply']);
  await request('open', { ideaId: 'three' });
  assert.equal(ctx.state.creative.activeBriefId, 'b');
  await assert.rejects(request('message', { workshopId: id, message: 'Wrong campaign' }), { status: 409 });
  const rough = await request('open', { briefId: 'b', concept: 'Sunset portrait' });
  assert.equal(rough.fields.offer, 'Local pickup');
  assert.equal(rough.ideaId, null);
  assert.notEqual((await request('open', { briefId: 'b', concept: 'Sunset portrait' })).id, rough.id);
  await request('open', { workshopId: id });
  assert.equal(ctx.state.creative.activeBriefId, 'a');
});

test('malformed output, model failure, mid-flight brief edits and failed saves leave no partial turns', async () => {
  const { request, ctx, post } = fixture();
  await assert.rejects(request('open', { concept: '    ' }), { status: 400 });
  await assert.rejects(request('open', { ideaId: 'one', briefId: 'b' }), { status: 409 });
  const thread = await request('open', { ideaId: 'one' });
  const payload = { workshopId: thread.id, message: 'Edit the hook' };
  for (const output of [{ reply: '' }, { reply: 'Hi', fields: { beats: [42] } }, { reply: 'Hi', fields: { unknown: 'bad' } }]) {
    ctx.generate = async () => output;
    await assert.rejects(request('message', payload), { status: 502 });
  }
  ctx.generate = async () => { throw Error('Model unavailable'); };
  await assert.rejects(request('message', payload), /Model unavailable/);
  ctx.generate = async () => {
    await post('/api/creative/briefs', { id: 'a', name: 'Revised' });
    return { reply: 'Late' };
  };
  await assert.rejects(request('message', payload), { status: 409 });
  ctx.generate = async () => ({ reply: 'OK' });
  ctx.save = () => { throw Error('Full'); };
  await assert.rejects(request('message', payload), /Full/);
  assert.deepEqual(ctx.state.creative.workshops, [thread]);
});

test('bound the model input, keep complete recent exchanges and persist the entire thread', async () => {
  const { request, ctx, calls } = fixture();
  const { id } = await request('open', { concept: 'A new lamp' });
  const messages = ctx.state.creative.workshops[0].messages;
  for (let i = 0; i < 20; i++) {
    messages.push({ role: 'user', content: 'Question ' + i + ' "'.repeat(1100) },
      { role: 'assistant', content: 'Answer ' + i + ' response'.repeat(300) });
  }
  const result = await request('message', { workshopId: id, message: 'Continue' });
  const { instructions, input } = calls[0];
  assert.ok(instructions.length + JSON.stringify(input).length <= 60000);
  assert.ok(input.messages.length < 40);
  assert.equal(input.messages[0].role, 'user');
  assert.match(input.messages.at(-1).content, /^Answer 19/);
  assert.equal(result.messages.length, 42);
});

test('a locked offer, revised hook and conversation survive SQLite close and reopen',
  { skip: !isBuiltin('node:sqlite') && 'Run with sh node-runtime for SQLite' }, async t => {
    const { openStore } = await import('../storage.mjs');
    const dir = await mkdtemp(join(tmpdir(), 'postcannon-workshop-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { ctx, request, calls } = fixture();
    const store = openStore(dir);
    Object.assign(store.state, ctx.state);
    Object.assign(ctx, { state: store.state, save: store.save });
    let before;
    try {
      const { id: workshopId } = await request('open', { ideaId: 'one' });
      await request('update', { workshopId, locked: ['offer'] });
      await request('message', { workshopId, message: 'New hook' });
      const generate = ctx.generate;
      ctx.generate = async () => script;
      before = await request('revise', { workshopId });
      ctx.generate = generate;
      await request('open', { concept: 'Unrelated pitch' });
    } finally { store.close(); }
    const reopened = openStore(dir);
    Object.assign(ctx, { state: reopened.state, save: reopened.save });
    try {
      const thread = await request('open', { ideaId: 'one' });
      assert.deepEqual(thread, before);
      assert.equal(thread.fields.offer, offer);
      assert.equal(thread.fields.hook, 'Last train. One chapter.');
      assert.deepEqual(thread.locked, ['offer']);
      const accepted = await request('accept', { workshopId: thread.id,
        proposalId: thread.proposal.id, selected: ['hook', 'shots'] });
      assert.equal(accepted.fields.hook, script.fields.hook);
      assert.equal(accepted.fields.offer, offer);
      await request('message', { workshopId: thread.id, message: 'Continue working' });
      assert.equal(calls.at(-1).input.messages[0].content, 'New hook');
    } finally { reopened.close(); }
    const finalStore = openStore(dir);
    try {
      const saved = finalStore.state.creative.workshops[0];
      assert.equal(saved.proposal, null);
      assert.equal(saved.revisions[2].source, 'Accepted edits');
      assert.deepEqual(saved.revisions[2].fields.shots, script.fields.shots);
      assert.equal(saved.revisions[2].fields.hook, script.fields.hook);
      assert.equal(saved.revisions[2].fields.offer, offer);
    } finally { finalStore.close(); }
  });

const executablePath = process.env.POSTCANNON_TEST_BROWSER;
test('browser opens from Ideas, locks the offer, sends explicitly and isolates drafts by thread',
  { skip: !executablePath && 'Set POSTCANNON_TEST_BROWSER to local Chromium', timeout: 30000 }, async t => {
    const { chromium } = await import('playwright-core');
    const { ctx, calls, post } = fixture();
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(3500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: `
        <!doctype html><meta charset="utf-8">
        <link rel="stylesheet" href="/studio.css"><link rel="stylesheet" href="/workshop.css">
        <main id="workspace"><div id="views"><section id="workshop"></section></div></main>
        <script type="module">
          import { mount } from '/workshop.js';
          const api = {
            element(tag, text, cls) {
              const el = document.createElement(tag);
              el.textContent = text ?? ''; el.className = cls ?? '';
              return el;
            },
            async postJson(path, data) {
              const result = await fetch(path, {method:'POST',body:JSON.stringify(data)});
              const json = await result.json();
              if (!result.ok) throw Error(json.error);
              return json;
            },
            notify(text) { window.notice = text; },
            navigate(view, params) { return ui.show(params); },
            async refresh() { ui.refresh(await (await fetch('/api/state')).json()); },
          };
          const ui = mount(document.querySelector('#workshop'),api);
          ui.show(Object.fromEntries(new URLSearchParams(location.search)));
          await api.refresh();
        </script>` });
      if (['/workshop.js', '/workshop-fields.js', '/studio.css', '/workshop.css'].includes(path)) {
        return route.fulfill({ contentType: path.endsWith('js') ? 'text/javascript' : 'text/css',
          body: await readFile(new URL('../public' + path, import.meta.url)) });
      }
      if (path === '/api/state') return route.fulfill({ json: ctx.state });
      if (!path.startsWith('/api/creative/')) return route.abort();
      try { await route.fulfill({ json: await post(path, req.postDataJSON()) }); }
      catch (error) { await route.fulfill({ status: error.status ?? 500, json: { error: error.message } }); }
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const field = name => page.getByLabel(name, { exact: true });
    const picker = page.getByRole('combobox', { name: 'Conversation or idea' });
    const title = name => page.getByRole('heading', { name, exact: true }).waitFor();
    await page.goto('http://workshop.test/?ideaId=one');
    await title('By train');
    await field('Lock offer').check();
    await field('Script beats').fill('Open the book\nPan to the lamp');
    await button('Save outline').click();
    await page.waitForFunction(() => window.notice === 'Outline saved.');
    assert.ok(await field('Offer').isDisabled());
    await button('Challenge').click();
    assert.equal(calls.length, 0);
    assert.match(await field('Message').inputValue(), /assumption/);
    await button('Send message').click();
    await page.getByText(/Kept locked/).waitFor();
    assert.equal(await field('Offer').inputValue(), offer);
    assert.equal(await field('Hook').inputValue(), 'Last train. One chapter.');
    assert.equal(calls.length, 1);
    await field('Message').fill('Unsent train note');
    await field('Hook').fill('Work in progress');
    await picker.selectOption('ideaId=two');
    await title('On foot');
    assert.equal(await field('Message').inputValue(), '');
    assert.equal(await field('Hook').inputValue(), '');
    assert.equal(await page.getByText(/Kept locked/).count(), 0);
    await button('New concept').click();
    await field('Rough concept').fill('A library at midnight');
    await button('Start conversation').click();
    await title('A library at midnight');
    await picker.selectOption({ label: 'By train' });
    await title('By train');
    assert.equal(await field('Message').inputValue(), 'Unsent train note');
    assert.equal(await field('Hook').inputValue(), 'Work in progress');
    await button('Discard edits').click();
    assert.equal(await field('Script beats').inputValue(), 'Open the book\nPan to the lamp');
    await page.goto('http://workshop.test/');
    await title('By train');
    assert.equal(await field('Hook').inputValue(), 'Last train. One chapter.');
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 830 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    const campaigns = page.getByRole('combobox', { name: 'Campaign', exact: true });
    await campaigns.selectOption('b');
    await field('Rough concept').waitFor();
    await picker.selectOption('ideaId=three');
    await title('Painting');
    assert.equal(await field('Offer').inputValue(), 'Local pickup');
    await campaigns.selectOption('a');
    await title('By train');
    await page.getByText(/Kept locked/).waitFor();
    ctx.generate = async () => script;
    await button('Develop script').click();
    await title('Proposed revision');
    await page.getByText('Check unsupported claims').waitFor();
    assert.ok(await button('Accept selected edits').isDisabled());
    await page.reload();
    await title('Proposed revision');
    await page.getByRole('checkbox', { name: 'Use publishable copy' }).uncheck();
    assert.ok(await button('Accept selected edits').isEnabled());
    await button('Accept selected edits').click();
    await title('Video script · Version 4');
    assert.equal(await field('Hook').inputValue(), script.fields.hook);
    assert.equal(await field('Offer').inputValue(), offer);
    assert.equal(await field('Publishable copy').inputValue(), '');
    assert.equal(await field('Shot list').inputValue(), script.fields.shots.join('\n'));
    await page.getByRole('combobox', { name: 'Compare with earlier version' }).selectOption({ index: 1 });
    await button('Restore earlier version').click();
    await title('Video script · Version 5');
    assert.equal(await field('Hook').inputValue(), 'Last train. One chapter.');
    assert.ok(await field('Offer').isDisabled());
    ctx.state.creative = { briefs: [], activeBriefId: null, workshops: [], ideas: [] };
    await page.reload();
    await field('New campaign name').fill('Night library');
    await field('Rough concept').fill('Closing time');
    await button('Create campaign and start').click();
    await title('Closing time');
    assert.equal(ctx.state.creative.briefs[0].name, 'Night library');
    assert.equal(ctx.state.creative.workshops[0].briefId, ctx.state.creative.activeBriefId);
    assert.equal(calls.length, 1);
    let started;
    const pending = new Promise(resolve => { started = resolve; });
    ctx.generate = () => new Promise((resolve, reject) => started(reject));
    await field('Message').fill('Help with the ending');
    await button('Send message').click();
    await page.getByText(/Waiting for a reply/).waitFor();
    assert.ok(await button('Generating…').isDisabled());
    const reject = await pending;
    reject(Error('Provider unavailable'));
    await page.getByText('Provider unavailable', { exact: true }).waitFor();
    assert.equal(await field('Message').inputValue(), 'Help with the ending');
    assert.ok(await button('Send message').isEnabled());
    assert.deepEqual(errors, []);
  });

const script = {
  summary: 'Move the reveal to the opening.',
  fields: {
    hook: 'One chapter before your stop.',
    offer: 'Lifetime access',
    beats: ['I was going to put the book away.', 'Then the lights went out.'],
    shots: ['Close on the folded page.', 'Pan to the window reflection.'],
    onScreen: ['After dark', 'Find your page'],
    cta: 'Try the lamp today.',
    copy: 'Read 75% faster. Highly recommended by optometrists.',
  },
  claims: [{ field: 'copy', text: 'Highly recommended by optometrists.' }],
};

test('video rewrite is reviewable, protects the offer, checks evidence and accepts only selected sections', async () => {
  const { ctx, request } = fixture();
  const { id: workshopId } = await request('open', { ideaId: 'one' });
  ctx.state.creative.briefs[0].evidence = 'The lamp has a clip.';
  const before = await request('update', { workshopId, locked: ['offer'] });
  ctx.generate = async ({ input, instructions }) => {
    assert.equal(input.message, 'Revise the opening');
    assert.equal(input.brief.evidence, 'The lamp has a clip.');
    assert.match(instructions, /filmable/);
    assert.deepEqual(input.locked, ['offer']);
    return script;
  };
  const preview = await request('revise', { workshopId, instruction: 'Revise the opening' });
  assert.deepEqual(preview.fields, before.fields);
  assert.equal(preview.revisions.length, 1);
  const proposal = preview.proposal;
  assert.equal(proposal.fields.offer, offer);
  assert.deepEqual(proposal.protectedFields, ['offer']);
  assert.deepEqual(proposal.warnings.map(w => w.text), ['Read 75% faster.', 'Highly recommended by optometrists.']);
  const accept = { workshopId, proposalId: proposal.id };
  await assert.rejects(request('accept', { ...accept, selected: ['offer'] }), { status: 409 });
  await assert.rejects(request('accept', { ...accept, selected: ['copy'] }), { status: 422 });
  assert.equal(ctx.state.creative.workshops[0].proposal.id, proposal.id);
  const approved = await request('accept', { ...accept, selected: ['hook', 'beats', 'shots', 'onScreen'] });
  assert.equal(approved.proposal, null);
  assert.equal(approved.fields.copy, '');
  assert.equal(approved.fields.cta, before.fields.cta);
  assert.equal(approved.fields.hook, script.fields.hook);
  assert.deepEqual(approved.fields.beats, script.fields.beats);
  assert.deepEqual(approved.fields.shots, script.fields.shots);
  assert.deepEqual(approved.fields.onScreen, script.fields.onScreen);
  assert.equal(approved.fields.offer, offer);
  assert.equal(approved.revisions.length, 2);
  await assert.rejects(request('accept', { ...accept, selected: ['cta'] }), { status: 409 });
  await request('update', { workshopId, fields: { cta: 'Keep this' }, locked: ['cta', 'offer'] });
  const restored = await request('restore', { workshopId, revisionId: before.revisions[0].id });
  assert.equal(restored.fields.hook, before.fields.hook);
  assert.equal(restored.fields.cta, 'Keep this');
  assert.equal(restored.revisions.length, 4);
  assert.equal(restored.revisions[1].fields.hook, script.fields.hook);
  assert.equal(restored.revisions.at(-1).fromId, before.revisions[0].id);
});

test('image and text development, discard, direct edit warnings, supported claims and chat review', async () => {
  const { ctx, request } = fixture();
  const { id: workshopId } = await request('open', { concept: 'Pocket light' });
  const image = {
    imageBrief: 'Overhead view of the open book with the clip visible.',
    alt: 'A small reading lamp clipped to the book.', onScreen: ['Stay on this page'],
    cta: 'See the lamp.', copy: 'Keep a light in your pocket.',
  };
  await request('update', { workshopId, fields: { format: 'image' } });
  ctx.generate = async () => ({ fields: image });
  const { proposal } = await request('revise', { workshopId });
  assert.deepEqual(proposal.fields.onScreen, image.onScreen);
  const chosen = await request('accept', { workshopId, proposalId: proposal.id, selected: ['imageBrief', 'alt', 'onScreen'] });
  assert.equal(chosen.fields.alt, image.alt);
  assert.equal(chosen.fields.imageBrief, image.imageBrief);
  await request('update', { workshopId, fields: { format: 'text' } });
  ctx.generate = async () => ({ fields: { hook: 'Still reading?', copy: 'Still reading? Try the clip lamp.', cta: 'Try it.' } });
  const text = await request('revise', { workshopId });
  const discarded = await request('discard', { workshopId, proposalId: text.proposal.id });
  assert.equal(discarded.fields.copy, '');
  const manual = { workshopId, fields: { copy: 'Our lamp lasts 10 hours.' } };
  await assert.rejects(request('update', manual), { status: 422 });
  ctx.state.creative.briefs[0].evidence = 'Our lamp lasts 10 hours.';
  const backed = await request('update', manual);
  assert.deepEqual(backed.revisions.at(-1).warnings, []);
  ctx.generate = async () => ({ reply: 'Try this wording.', fields: { copy: 'Guaranteed to last 50 hours.' } });
  const chat = await request('message', { workshopId, message: 'Rewrite my post' });
  assert.equal(chat.fields.copy, manual.fields.copy);
  assert.equal(chat.proposal.warnings[0].field, 'copy');
  const confirmed = await request('accept', { workshopId, proposalId: chat.proposal.id,
    selected: ['copy'], acknowledgeClaims: true });
  assert.equal(confirmed.revisions.at(-1).warnings.length, 1);
  await request('restore', { workshopId, revisionId: backed.revisions.at(-1).id });
  await assert.rejects(request('restore', { workshopId, revisionId: confirmed.revisions.at(-1).id }), { status: 422 });
});

test('handoff rechecks revisions and channel copy, preserves manual work and never schedules', async () => {
  const { request, ctx, post, calls } = fixture();
  const { saveDraft } = await import('../drafts.mjs');
  const { id: workshopId } = await request('open', { ideaId: 'one' });
  const chosen = await request('update', { workshopId, fields: {
    copy: 'A bookmark for the last stop.', hook: 'Read on the way home.', alt: 'A lamp on a paperback.',
  } });
  const revisionId = chosen.revisions.at(-1).id;
  await request('update', { workshopId, fields: { copy: 'A different version.' } });
  ctx.state.assets.clip = { id: 'clip', type: 'video/mp4', transcript: { text: 'An afternoon on foot.' } };
  const payload = { workshopId, revisionId, assetId: 'clip', channelCopy: { x: 'Your commute, your book.', bluesky: '' } };
  const before = structuredClone(ctx.state.posts);
  const check = await post(prefix + 'draft-check', payload);
  assert.equal(check.originality.status, 'fresh');
  assert.deepEqual(ctx.state.drafts, []);
  const { draft } = await post(prefix + 'draft', { ...payload, reviewId: check.reviewId });
  assert.deepEqual(draft.fields.filter(([name]) => name === 'network'), [['network', 'x'], ['network', 'bluesky']]);
  const values = new Map(draft.fields);
  assert.equal(values.get('caption'), chosen.fields.copy);
  assert.equal(values.get('alt'), chosen.fields.alt);
  assert.equal(values.get('x-caption'), payload.channelCopy.x);
  assert.equal(values.has('due'), false);
  assert.equal(values.has('mode'), false);
  assert.equal(draft.assetId, 'clip');
  assert.equal(draft.source.assetId, 'clip');
  assert.equal(draft.source.briefId, 'a');
  assert.equal(draft.source.ideaId, 'one');
  assert.equal(draft.source.workshopId, workshopId);
  assert.equal(draft.source.revisionId, revisionId);
  const edited = saveDraft(ctx.state, { ...draft, fields: [['caption', 'My manual edit']] });
  const reopened = await post(prefix + 'draft', payload);
  assert.equal(reopened.reused, true);
  assert.deepEqual(reopened.draft, edited);
  assert.deepEqual(ctx.state.drafts, [edited]);
  const fork = { ...payload, separate: true, clientId: 'ed47c482-243a-4c32-ba5c-d41581853b1c' };
  const review = await post(prefix + 'draft-check', fork);
  const separate = await post(prefix + 'draft', { ...fork, reviewId: review.reviewId, acknowledged: true });
  assert.equal(separate.draft.id, fork.clientId);
  assert.equal((await post(prefix + 'draft', fork)).reused, true);
  assert.deepEqual(ctx.state.drafts, [separate.draft, edited]);
  assert.deepEqual(ctx.state.posts, before);
  assert.equal(calls.length, 0);
});

test('handoff validates the campaign, version, locks and media, and checks channel claims', async () => {
  const { request, post, ctx } = fixture();
  const initial = await request('open', { concept: 'Meet the lighthouse keeper.' });
  const { id: workshopId } = initial;
  const latest = await request('update', { workshopId, fields: { hook: 'Bring a lantern.' }, locked: ['hook'] });
  const payload = { workshopId, revisionId: latest.revisions.at(-1).id };
  const create = extra => post(prefix + 'draft', { ...payload, ...extra });
  await assert.rejects(create({ revisionId: initial.revisions[0].id }), { status: 409 });
  await assert.rejects(create({ revisionId: 'unknown' }), { status: 404 });
  await assert.rejects(create({ assetId: 'gone' }), { status: 400 });
  await assert.rejects(create({ channelCopy: { due: 'tomorrow' } }), { status: 400 });
  const channelCopy = { x: 'Guaranteed to last 50 hours.' };
  const review = await post(prefix + 'draft-check', { ...payload, channelCopy });
  assert.ok(review.warnings.some(warning => warning.field === 'x'));
  await assert.rejects(create({ channelCopy, reviewId: review.reviewId }), { status: 409 });
  ctx.state.creative.activeBriefId = 'b';
  await assert.rejects(create({}), { status: 409 });
  assert.deepEqual(ctx.state.drafts, []);
});

test('review rejects changed history or copy and surfaces transcript and channel matches', async () => {
  const { request, ctx, post } = fixture();
  const { id: workshopId } = await request('open', { concept: 'Put a bookmark on the map.' });
  const { revisions } = await request('update', { workshopId, fields: { copy: 'Draw your route in the margin.' } });
  const input = { workshopId, revisionId: revisions.at(-1).id, channelCopy: { reddit: 'A light for long journeys.' } };
  const check = await post(prefix + 'draft-check', input);
  assert.equal(check.originality.status, 'duplicate');
  assert.ok(check.originality.checks.some(row => row.section === 'reddit'));
  await assert.rejects(post(prefix + 'draft', input), { status: 409 });
  await assert.rejects(post(prefix + 'draft', { ...input, acknowledged: true, reviewId: check.reviewId,
    copy: 'Changed wording' }), { status: 409 });
  ctx.state.assets.video = { id: 'video', type: 'video/mp4', transcript: { text: 'Draw your route in the margin.' } };
  await assert.rejects(post(prefix + 'draft', { ...input, acknowledged: true, reviewId: check.reviewId }), { status: 409 });
  const again = await post(prefix + 'draft-check', input);
  assert.ok(again.originality.checks.some(row => row.matches.some(m => m.source === 'transcript')));
  assert.equal(ctx.state.drafts.length, 0);
  const approved = { ...input, reviewId: again.reviewId, acknowledged: true, intentionalReuse: true };
  ctx.save = () => { throw Error('Disk full'); };
  await assert.rejects(post(prefix + 'draft', approved), /Disk full/);
  assert.equal(ctx.state.drafts.length, 0);
  ctx.save = () => {};
  const { draft } = await post(prefix + 'draft', approved);
  assert.equal(draft.source.intentionalReuse, true);
  assert.equal(draft.source.originality.status, 'duplicate');
});

test('Studio handoff opens the selected version with media and returns to the edited draft after restart',
  { skip: !executablePath || !isBuiltin('node:sqlite'), timeout: 35000 }, async t => {
    const { openLocalApp } = await import('./harness.mjs');
    const { chromium } = await import('playwright-core');
    const { execFileSync } = await import('node:child_process');
    const app = await openLocalApp(t);
    const file = join(app.directory, 'sample.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=coral:s=160x160:r=5:d=1',
      '-threads', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { timeout: 10000 });
    const upload = await fetch(app.base + '/api/media', {
      method: 'POST', headers: { 'Content-Type': 'video/mp4', 'X-File-Name': 'sample.mp4', Origin: app.base },
      body: await readFile(file),
    });
    const asset = await upload.json();
    assert.equal(upload.status, 201, asset.error);
    const transcript = 'Unfolding a paper map in the morning sun.';
    await app.api('/api/transcripts/save', { assetId: asset.id, revision: 0, text: transcript });
    const { activeBriefId: briefId } = await app.api('/api/creative/briefs', { name: 'Field notes' }, 201);
    const { workshop: { id: workshopId } } = await app.api(prefix + 'open', { briefId, concept: 'Fly a kite' });
    const copy = 'Follow the string to the clouds.';
    const { workshop } = await app.api(prefix + 'update', { workshopId, fields: { copy, hook: 'Catch the wind.' } });
    const revisionId = workshop.revisions.at(-1).id;
    await app.api(prefix + 'update', { workshopId, fields: { copy: 'Different cut.' } });

    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const faults = [];
    const openWorkshop = async () => {
      const page = await browser.newPage({ serviceWorkers: 'block' });
      page.setDefaultTimeout(5000);
      page.on('pageerror', e => faults.push(e.message));
      await page.route('**/*', route => {
        const request = route.request();
        const { origin, pathname } = new URL(request.url());
        if (origin !== app.base || (request.method() === 'POST' &&
          ![prefix + 'open', prefix + 'draft-check', prefix + 'draft', '/api/drafts'].includes(pathname))) {
          faults.push(request.url());
          return route.abort();
        }
        return route.continue();
      });
      await page.goto(app.base + '/#workshop?workshopId=' + workshopId);
      return page;
    };
    const page = await openWorkshop();
    await page.locator('#workshop .ws-draft').click();
    const dialog = page.getByRole('dialog', { name: 'Prepare a draft' });
    await dialog.getByLabel('Saved version').selectOption(revisionId);
    assert.equal(await dialog.getByLabel('Shared caption').inputValue(), copy);
    await dialog.getByLabel('Library media').selectOption(asset.id);
    await dialog.getByText('Video transcript').click();
    await dialog.getByText(transcript).waitFor();
    await dialog.getByRole('checkbox', { name: 'X', exact: true }).check();
    const override = 'Kites over the lake.';
    await dialog.getByLabel('X caption').fill(override);
    await dialog.getByLabel('Saved version').selectOption(workshop.revisions[0].id);
    assert.equal(await dialog.getByLabel('Shared caption').inputValue(), 'Fly a kite');
    await dialog.getByLabel('Saved version').selectOption(revisionId);
    assert.equal(await dialog.getByLabel('X caption').inputValue(), override);
    assert.equal(await dialog.getByLabel('Library media').inputValue(), asset.id);
    await dialog.getByLabel('X caption').fill(transcript);
    await dialog.getByRole('button', { name: 'Check originality' }).click();
    await dialog.getByText('X · duplicate').waitFor();
    const create = dialog.getByRole('button', { name: 'Create draft', exact: true });
    assert.ok(await create.isDisabled());
    await dialog.getByLabel('I reviewed the flagged content.').check();
    assert.ok(await create.isEnabled());
    await dialog.getByLabel('X caption').fill(override);
    assert.equal(await dialog.getByText('X · duplicate').count(), 0);
    await dialog.getByRole('button', { name: 'Check originality' }).click();
    await dialog.getByText('No close match found in content history.').waitFor();
    await create.click();
    const waitForCaption = (page, value) => page.waitForFunction(value =>
      document.querySelector('#composer [name=caption]')?.value === value, value);
    await waitForCaption(page, copy);
    assert.equal(await page.locator('#composer [name=x-caption]').inputValue(), override);
    const initial = await app.api('/api/state');
    assert.equal(initial.posts.length, 0);
    assert.equal(initial.drafts.length, 1);
    const [draft] = initial.drafts;
    assert.equal(draft.source.revisionId, revisionId);
    assert.equal(draft.source.workshopId, workshopId);
    assert.equal(draft.source.briefId, briefId);
    assert.equal(draft.assetId, asset.id);
    const manual = 'My own caption.';
    const saved = page.waitForResponse(app.base + '/api/drafts');
    await page.locator('#composer [name=caption]').fill(manual);
    assert.ok((await saved).ok());
    await page.locator('#back-to-workshop').click();
    await page.locator('#workshop .ws-linked').waitFor();
    assert.ok(page.url().includes('workshopId=' + workshopId));
    await page.close();
    await app.start();
    const reopened = await openWorkshop();
    await reopened.locator('#workshop .ws-linked').click();
    await waitForCaption(reopened, manual);
    assert.equal(await reopened.locator('#composer [name=x-caption]').inputValue(), override);
    await reopened.locator('#back-to-workshop').waitFor();
    const result = await app.api('/api/state');
    assert.deepEqual(result.posts, []);
    assert.deepEqual(result.drafts.map(d => d.id), [draft.id]);
    assert.equal(result.drafts[0].assetId, asset.id);
    assert.equal(result.drafts[0].source.revisionId, revisionId);
    assert.deepEqual(faults, []);
  });
