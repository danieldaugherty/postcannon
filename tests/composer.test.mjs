import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { presetsFor, route as presetRoute } from '../presets.mjs';
import { route as editRoute } from '../schedule.mjs';
import { route as transcriptRoute } from '../transcript.mjs';
import { findDuplicates } from '../duplicates.mjs';
import { saveDraft, consumeDraft } from '../drafts.mjs';

// Set POSTCANNON_TEST_BROWSER to a local Chromium executable. One disposable
// context, with all traffic intercepted and no app server or external calls.
const executablePath = process.env.POSTCANNON_TEST_BROWSER;
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
  <link rel="stylesheet" href="/studio.css"><link rel="stylesheet" href="/media.css">
  <link rel="stylesheet" href="/conversion.css"><link rel="stylesheet" href="/composer.css"><section id="compose"></section><section id="drafts"></section>
  <link rel="stylesheet" href="/transcript.css"><link rel="stylesheet" href="/cover.css"><link rel="stylesheet" href="/editor.css"><dialog id="editor"></dialog>
  <script type="module">
  import { mount } from '/composer.js';
  import { mount as mountEditor } from '/editor.js';
  async function call(path, options) {
    const res = await fetch(path, options);
    const data = await res.json();
    if (!res.ok) throw Object.assign(Error(data.error), {status:res.status, data});
    return data;
  }
  let editor;
  const api = {
    call, postJson: (path, data) => call(path, {method:'POST', body:JSON.stringify(data)}),
    element(tag,text,cls) {
      const el = document.createElement(tag);
      el.textContent = text ?? '';
      el.className = cls ?? '';
      return el;
    },
    names: { instagram:'Instagram', tiktok:'TikTok', x:'X', bluesky:'Bluesky', reddit:'Reddit' },
    icon(name) { return Object.assign(document.createElement('i'), { className: 'ti ti-' + name }); },
    networkIcon(name) { return Object.assign(document.createElement('i'), { className: 'brand-icon network-' + name }); },
    openAccount(network) { window.account = network; },
    refresh: async () => {
      const data = await call('/api/state');
      view.refresh(data);
      editor?.refresh(data);
    },
    navigate(name, params) {
      window.navigationTarget = { name, params };
      if (name === 'compose') return view.show(params);
    },
    notify: message => window.notice = message
  };
  const view = mount(document.querySelector('#compose'), api);
  window.edit = async (postId, network) => {
    editor ??= mountEditor(document.querySelector('#editor'), api);
    await api.refresh();
    editor.show({ postId, network });
  };
  window.syncState = api.refresh;
  view.show({});
  await api.refresh();
  </script>`;

test('composer presets, preview, schedule, upload recovery, conflicts and queue consumption',
  { skip: !executablePath && 'Set POSTCANNON_TEST_BROWSER to a Chromium executable', timeout: 30000 }, async t => {
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'America/Chicago' });
    context.setDefaultTimeout(4500);
    const state = {
      drafts: [{ id: 'legacy', source: { idea: 'i1', workshopId: 'w1' }, fields: [['title', 'Existing'], ['network', 'reddit'],
        ['reddit-title', 'Old title'], ['reddit-subreddit', 'example']] }],
      presets: presetsFor({}), assets: {}, posts: [], configured: { instagram: true, bluesky: true },
      accounts: { bluesky: { handle: 'demo.bsky.social' } },
      health: {
        x: { handle: 'example', status: 'review', message: 'Check your Dia session.' },
        instagram: { handle: '@demo', status: 'ready', message: 'Publishing verified.' },
      },
    };
    const js = await readFile(new URL('../public/composer.js', import.meta.url));
    const editor = await readFile(new URL('../public/editor.js', import.meta.url));
    const editorStyles = await readFile(new URL('../public/editor.css', import.meta.url));
    const time = await readFile(new URL('../public/time.js', import.meta.url));
    const media = await readFile(new URL('../public/media.js', import.meta.url));
    const duplicates = await readFile(new URL('../public/duplicates.js', import.meta.url));
    const conversion = await readFile(new URL('../public/conversion.js', import.meta.url));
    const conversionStyles = await readFile(new URL('../public/conversion.css', import.meta.url));
    const cover = await readFile(new URL('../public/cover.js', import.meta.url));
    const coverStyles = await readFile(new URL('../public/cover.css', import.meta.url));
    const transcript = await readFile(new URL('../public/transcript.js', import.meta.url));
    const transcriptStyles = await readFile(new URL('../public/transcript.css', import.meta.url));
    const mediaStyles = await readFile(new URL('../public/media.css', import.meta.url));
    const styles = await readFile(new URL('../public/studio.css', import.meta.url));
    const css = await readFile(new URL('../public/composer.css', import.meta.url));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    const uploads = [];
    const fileNames = [];
    const errors = [];
    let failNext = false;
    let loseResponse = false;
    let rejectQueue = true;
    let loseQueueResponse = false;
    const submissions = [];
    const generations = [];
    let gate;
    let held;
    await context.route('**/*', async route => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (pathname === '/reddit.js') return route.fulfill({ contentType:'text/javascript', body:await readFile(new URL('../public/reddit.js', import.meta.url)) });
      if (pathname === '/api/reddit/check') return route.fulfill({json:{name:'example',kind:'unknown',flags:[],sources:[],limits:[],pins:[],history:[]}});
      if (pathname === '/policy.js') return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('../public/policy.js', import.meta.url)) });
      if (pathname === '/composer.js') return route.fulfill({ contentType: 'text/javascript', body: js });
      if (pathname === '/conversion.js') return route.fulfill({ contentType: 'text/javascript', body: conversion });
      if (pathname === '/cover.js') return route.fulfill({ contentType: 'text/javascript', body: cover });
      if (pathname === '/transcript.js') return route.fulfill({ contentType: 'text/javascript', body: transcript });
      if (pathname === '/transcript.css') return route.fulfill({ contentType: 'text/css', body: transcriptStyles });
      if (pathname === '/cover.css') return route.fulfill({ contentType: 'text/css', body: coverStyles });
      if (pathname === '/duplicates.js') return route.fulfill({ contentType: 'text/javascript', body: duplicates });
      if (pathname === '/conversion.css') return route.fulfill({ contentType: 'text/css', body: conversionStyles });
      if (pathname === '/editor.js') return route.fulfill({ contentType: 'text/javascript', body: editor });
      if (pathname === '/editor.css') return route.fulfill({ contentType: 'text/css', body: editorStyles });
      if (pathname === '/time.js') return route.fulfill({ contentType: 'text/javascript', body: time });
      if (pathname === '/media.js') return route.fulfill({ contentType: 'text/javascript', body: media });
      if (pathname === '/media.css') return route.fulfill({ contentType: 'text/css', body: mediaStyles });
      if (pathname === '/studio.css') return route.fulfill({ contentType: 'text/css', body: styles });
      if (pathname === '/composer.css') return route.fulfill({ contentType: 'text/css', body: css });
      if (pathname === '/api/state') return route.fulfill({ json: state });
      if (pathname === '/api/media/storage') return route.fulfill({ json: { available: 1_000_000 } });
      if (pathname === '/media/picture') return route.fulfill({ contentType: 'image/png', body: png });
      if (pathname === '/api/media') {
        uploads.push(request.postDataBuffer());
        fileNames.push(request.headers()['x-file-name']);
        if (uploads.length === 1) {
          held = route;
          return;
        }
        state.assets.picture = { id: 'picture', type: 'image/png', sha256: 'ab'.repeat(32), size: png.length,
          width: 1080, height: 1080, aspectRatio: 1, codec: 'png' };
        return route.fulfill({ json: state.assets.picture });
      }
      try {
        if (pathname.startsWith('/api/transcripts/')) {
          let response;
          await transcriptRoute({ method: request.method() }, {}, pathname, {
            state, save() {}, readJson: async () => request.postDataJSON(),
            send: (_, status, json) => { response = { status, json }; },
            generate: async ({ input }) => {
              const version = generations.push(input);
              await gate;
              return { captions: Object.fromEntries(input.networks.map(({ network }) => [network, network + ' idea ' + version])) };
            },
          });
          return route.fulfill(response);
        }
        if (pathname === '/api/presets' || pathname.endsWith('/edit')) {
          let response;
          const handler = pathname === '/api/presets' ? presetRoute : editRoute;
          await handler({ method: request.method() }, {}, pathname, {
            createPost: data => ({ ...data, targets: data.targets.map(target => ({ ...target, status: 'scheduled' })) }),
            state, save() {}, readJson: async () => request.postDataJSON(),
            send: (_, status, json) => { response = { status, json }; },
            fail: (status, message) => { throw Object.assign(Error(message), { status }); },
          });
          return route.fulfill(response);
        }
        if (pathname === '/api/drafts') {
          if (failNext) {
            failNext = false;
            return route.fulfill({ status: 503, json: { error: 'Offline' } });
          }
          const draft = saveDraft(state, request.postDataJSON());
          if (loseResponse) {
            loseResponse = false;
            return route.abort();
          }
          return route.fulfill({ json: draft });
        }
        if (pathname === '/api/posts') {
          const input = request.postDataJSON();
          if (rejectQueue) {
            rejectQueue = false;
            return route.fulfill({ status: 400, json: { error: 'Fix schedule' } });
          }
          submissions.push(input);
          const post = { ...input, id: 'post-' + (state.posts.length + 1),
            targets: input.targets.map(target => ({
              ...target, policy:input.policy, status: 'scheduled', handle: state.health[target.network]?.handle,
              accountId: state.accounts[target.network]?.handle,
            })),
          };
          const matches = findDuplicates(state, post);
          if (matches.length && input.allowDuplicate !== true) {
            return route.fulfill({ status: 409, json: { error: 'Review prior deliveries', duplicates: matches } });
          }
          consumeDraft(state, input);
          state.posts.push(post);
          if (loseQueueResponse) {
            loseQueueResponse = false;
            return route.abort();
          }
          return route.fulfill({ json: post });
        }
      } catch (error) {
        return route.fulfill({ status: error.status ?? 500, json: { error: error.message } });
      }
      return route.abort();
    });
    async function open() {
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto('https://composer.test/');
      return page;
    }
    const saved = page => page.locator('#notice').filter({ hasText: 'Draft saved.' }).waitFor();
    const field = (page, name) => page.locator('[name="' + name + '"]');
    const a = await open();
    assert.equal(await a.locator('#back-to-workshop').isVisible(), false);
    await a.locator('#drafts .composer-draft').click();
    assert.equal(await field(a, 'reddit-title').inputValue(), 'Old title');
    await a.getByRole('button', { name: 'Settings Instagram' }).click();
    assert.equal(await a.evaluate(() => window.account), 'instagram');
    assert.equal(await a.locator('#composer [type=submit]').innerText(), 'Queue for review');
    await a.locator('[name=mode][value=schedule]').check();
    assert.equal(await a.locator('#composer [type=submit]').innerText(), 'Schedule');
    await field(a, 'due').fill('2032-03-14T02:30');
    assert.match(await a.locator('#due-warning').innerText(), /does not exist/);
    await field(a, 'due').fill('2032-11-07T01:30');
    assert.match(await a.locator('#due-warning').innerText(), /occurs twice/);
    await field(a, 'occurrence').selectOption('later');
    assert.match(await a.locator('#due-zone').innerText(), /America\/Chicago/);
    const edits = { title: 'Recovered', caption: 'Shared', alt: 'White tile', 'reddit-title': 'New title',
      'reddit-flair': 'Demo', 'reddit-caption': 'Only Reddit', due: '2032-11-07T01:30' };
    for (const [key, value] of Object.entries(edits)) if (key !== 'due') await field(a, key).fill(value);
    const choice = name => a.locator('.composer-choice').filter({ has: a.locator('[value=' + name + ']') });
    const card = name => a.locator('[data-network=' + name + '] .composer-post');
    const captions = () => a.locator('.composer-variant:not([hidden]) .composer-caption').allTextContents();
    assert.equal(await a.locator('#choices .brand-icon').count(), 5);
    assert.match(await choice('instagram').innerText(), /@demo[\s\S]*Ready[\s\S]*Direct/);
    assert.match(await choice('bluesky').innerText(), /@demo.bsky.social/);
    await a.locator('[value=x]').check();
    await a.locator('[value=bluesky]').check();
    assert.match(await choice('x').innerText(), /@example[\s\S]*Review in Dia[\s\S]*Check your Dia session/);
    assert.match(await card('reddit').innerText(), /r\/example · New title · Demo/);
    assert.match(await card('bluesky').innerText(), /Alt text · White tile/);
    assert.deepEqual(await captions(), ['Shared', 'Shared', 'Only Reddit']);
    await field(a, 'x-caption').fill('X only');
    assert.deepEqual(await captions(), ['X only', 'Shared', 'Only Reddit']);
    await field(a, 'x-caption').fill('');
    await field(a, 'caption').fill('Shared edit');
    assert.deepEqual(await captions(), ['Shared edit', 'Shared edit', 'Only Reddit']);
    await field(a, 'bluesky-caption').fill('a'.repeat(301));
    await a.locator('#composer [type=submit]').click();
    await a.locator('#notice').filter({ hasText: 'Fix the highlighted destinations' }).waitFor();
    assert.equal(state.posts.length, 0);
    assert.equal(new Map(state.drafts[0].fields).get('bluesky-caption').length, 301);
    assert.match(await a.locator('#preflight').innerText(), /Shorten the caption to 300 characters/);
    await field(a, 'bluesky-caption').fill('');
    await a.locator('[value=bluesky]').uncheck();
    await saved(a);
    assert.ok(state.drafts[0].version >= 1);
    const started = a.waitForRequest('**/api/media');
    const chooser = a.waitForEvent('filechooser');
    await a.locator('#browse-media').press('Enter');
    await (await chooser).setFiles({ name: 'demo #1.png', mimeType: 'image/png', buffer: png });
    await started;
    await field(a, 'caption').fill('Last keystroke');
    await a.reload();
    await held.abort().catch(() => {});
    await a.locator('#preview img[src="/media/picture"]').waitFor();
    await saved(a);
    await card('x').locator('canvas').waitFor();
    assert.equal(await card('x').locator('canvas').evaluate(c => c.width / c.height), 16 / 9);
    assert.deepEqual(await captions(), ['Last keystroke', 'Only Reddit']);
    assert.deepEqual(uploads, [png, png]);
    assert.deepEqual(fileNames, ['demo%20%231.png', 'demo%20%231.png']);
    assert.equal(await field(a, 'occurrence').inputValue(), 'later');
    assert.equal(await a.locator('#composer [type=submit]').innerText(), 'Schedule');
    assert.equal(state.drafts[0].assetId, 'picture');
    assert.deepEqual(state.drafts[0].source, { idea: 'i1', workshopId: 'w1' });
    await a.getByRole('button', { name: 'Back to workshop' }).click();
    assert.deepEqual(await a.evaluate(() => window.navigationTarget), { name: 'workshop', params: { workshopId: 'w1' } });
    for (const [key, value] of Object.entries({ ...edits, caption: 'Last keystroke' })) {
      assert.equal(await field(a, key).inputValue(), value);
    }
    assert.ok(await a.locator('[value=x]').isChecked());
    const b = await open();
    await saved(b);
    await field(a, 'caption').fill('Winning edit');
    await saved(a);
    await field(b, 'caption').fill('Conflicting edit');
    await b.locator('#reload-draft').waitFor();
    assert.match(await b.locator('#notice').innerText(), /Save failed/);
    await b.reload();
    await b.locator('#reload-draft').waitFor();
    assert.equal(await field(b, 'caption').inputValue(), 'Conflicting edit');
    await b.locator('#reload-draft').click();
    await saved(b);
    assert.equal(await field(b, 'caption').inputValue(), 'Winning edit');
    await a.locator('#disclosures [name=promotion]').selectOption('none');
    await a.locator('#disclosures [name=ai]').selectOption('none');
    if (await a.locator('#disclosures input').isVisible()) await a.locator('#disclosures input').check();
    await a.locator('#composer [type=submit]').click();
    await a.locator('#notice').filter({ hasText: 'Fix schedule' }).waitFor();
    assert.equal(state.drafts.length, 1);
    assert.equal(state.posts.length, 0);
    await a.locator('#composer [type=submit]').click();
    await a.waitForFunction(() => window.notice === 'Added to the queue.');
    assert.equal(state.posts.length, 1);
    assert.deepEqual(await a.evaluate(() => window.navigationTarget), { name: 'queue', params: { postId: 'post-1' } });
    assert.deepEqual(state.posts[0].targets.map(x => x.caption), ['Winning edit', 'Only Reddit']);
    assert.equal(state.posts[0].targets[1].flair, 'Demo');
    assert.equal(state.posts[0].targets[1].subreddit, 'example');
    assert.equal(state.posts[0].assetId, 'picture');
    assert.equal(state.posts[0].timeZone, 'America/Chicago');
    assert.equal(state.posts[0].mode, 'schedule');
    assert.equal(state.posts[0].due, '2032-11-07T07:30:00.000Z');
    await field(b, 'caption').fill('Stale edit');
    await b.locator('#reload-draft').waitFor();
    for (const page of [a, b]) {
      await page.reload();
      assert.equal(await field(page, 'title').inputValue(), '');
      assert.equal(await field(page, 'caption').inputValue(), '');
    }
    assert.equal(state.drafts.length, 0);
    failNext = true;
    await field(a, 'title').fill('Offline edit');
    await a.locator('#notice').filter({ hasText: 'Offline' }).waitFor();
    loseResponse = true;
    await a.reload();
    await a.locator('#notice').filter({ hasText: 'Save failed' }).waitFor();
    await a.reload();
    await saved(a);
    assert.equal(await field(a, 'title').inputValue(), 'Offline edit');
    assert.equal(state.drafts.length, 1);
    await field(a, 'title').fill('Manual save');
    await a.locator('#save-draft').click();
    await saved(a);
    await a.locator('#new-draft').click();
    await a.locator('#drafts .composer-draft').click();
    await saved(a);
    assert.equal(await field(a, 'title').inputValue(), 'Manual save');
    await a.locator('#preset').selectOption('text');
    const selected = () => a.locator('[name=network]:checked').evaluateAll(items => items.map(item => item.value));
    assert.deepEqual(await selected(), ['x', 'bluesky', 'reddit']);
    await a.locator('[value=reddit]').uncheck();
    assert.match(await a.locator('#delivery-summary').innerText(), /Direct · Bluesky.*Review in Dia · X/);
    await a.locator('#save-preset').click();
    await field(a, 'presetName').fill('Updates');
    await a.locator('#preset-editor [type=submit]').click();
    await a.locator('#preset-editor').waitFor({ state: 'hidden' });
    const custom = state.presets.find(preset => preset.name === 'Updates');
    assert.deepEqual(custom.networks, ['x', 'bluesky']);
    state.configured.instagram = false;
    await a.reload();
    await saved(a);
    assert.equal(await a.getByRole('button', { name: 'Set up Instagram' }).innerText(), 'Set up');
    await a.locator('#preset').selectOption('short-video');
    assert.deepEqual(await selected(), ['instagram', 'tiktok']);
    await a.locator('#preset').selectOption(custom.id);
    assert.deepEqual(await selected(), ['x', 'bluesky']);
    await a.locator('[value=bluesky]').uncheck();
    await field(a, 'caption').fill('One post override');
    await a.locator('#disclosures [name=promotion]').selectOption('none');
    await a.locator('#disclosures [name=ai]').selectOption('none');
    if (await a.locator('#disclosures input').isVisible()) await a.locator('#disclosures input').check();
    await a.getByRole('button', { name: 'Queue for review', exact: true }).click();
    await a.waitForFunction(() => window.notice === 'Added to the queue.');
    assert.equal(state.posts[1].mode, 'now');
    assert.equal(state.posts[1].due, '');
    assert.deepEqual(state.posts[1].targets.map(target => target.network), ['x']);
    await a.locator('#preset').selectOption(custom.id);
    assert.deepEqual(await selected(), ['x', 'bluesky']);
    await a.locator('#media-drop').evaluate((zone, bytes) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([new Uint8Array(bytes)], 'drop.png', { type: 'image/png' }));
      zone.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
    }, [...png]);
    await a.locator('[value=tiktok]').check();
    await card('tiktok').locator('canvas').waitFor();
    assert.equal(await card('tiktok').locator('canvas').evaluate(c => c.width / c.height), 9 / 16);
    await saved(a);
    assert.equal(uploads.length, 3);
    await a.setViewportSize({ width: 375, height: 760 });
    assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await a.locator('#duplicate-check summary').click();
    assert.match(await a.locator('#duplicate-check').innerText(), /Recovered[\s\S]*Same media/);
    await field(a, 'title').fill('Deliberate reuse');
    await a.locator('#disclosures [name=promotion]').selectOption('none');
    await a.locator('#disclosures [name=ai]').selectOption('none');
    if (await a.locator('#disclosures input').isVisible()) await a.locator('#disclosures input').check();
    const publish = a.locator('#composer [type=submit]');
    await publish.click();
    const dialog = a.locator('.composer-reuse');
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /Recovered[\s\S]*X @example[\s\S]*2032/);
    assert.equal(await a.locator('#draft-conflict').isVisible(), false);
    await dialog.getByText('Keep editing').click();
    await a.locator('#notice').filter({ hasText: 'No post was added' }).waitFor();
    assert.equal(await field(a, 'title').inputValue(), 'Deliberate reuse');
    assert.equal(state.posts.length, 2);
    await publish.click();
    await dialog.getByText('Publish again').click();
    await a.waitForFunction(() => window.navigationTarget?.params?.postId === 'post-3');
    assert.equal(state.posts.length, 3);
    assert.deepEqual(submissions.at(-1), { ...submissions.at(-2), allowDuplicate: true });
    await field(a, 'title').fill('Already queued');
    await field(a, 'caption').fill('This response will be lost');
    await a.locator('[value=x]').check();
    await a.locator('#disclosures [name=promotion]').selectOption('none');
    await a.locator('#disclosures [name=ai]').selectOption('none');
    if (await a.locator('#disclosures input').isVisible()) await a.locator('#disclosures input').check();
    loseQueueResponse = true;
    await publish.click();
    await a.locator('#notice[data-failed=true]').waitFor();
    assert.equal(state.posts.length, 4);
    assert.equal(submissions.at(-1).allowDuplicate, undefined);
    await publish.click();
    await a.waitForFunction(() => window.navigationTarget?.params?.postId === 'post-4');
    assert.equal(state.posts.length, 4);
    assert.equal(await dialog.isVisible(), false);
    assert.equal(await a.locator('#draft-conflict').isVisible(), false);
    assert.equal(await field(a, 'title').inputValue(), '');
    const delivery = a.locator('#editor');
    const editField = name => delivery.locator('[name=' + name + ']');
    await a.evaluate(() => window.edit('post-1', 'x'));
    await delivery.waitFor();
    assert.equal(await editField('occurrence').inputValue(), 'later');
    await editField('due').fill('2033-03-13T02:30');
    assert.match(await delivery.locator('#editor-time').innerText(), /does not exist/);
    await editField('due').fill('2033-11-06T01:30');
    await editField('occurrence').selectOption('earlier');
    await editField('network').selectOption('bluesky');
    await editField('caption').fill('Edited for Bluesky');
    await delivery.getByText('Remove media').click();
    await delivery.getByText('Save changes').click();
    await delivery.waitFor({ state: 'hidden' });
    const edited = state.posts[0].targets[0];
    assert.equal(edited.due, '2033-11-06T06:30:00.000Z');
    assert.equal(edited.caption, 'Edited for Bluesky');
    assert.equal(edited.assetId, '');
    assert.equal(edited.network, 'bluesky');
    assert.equal(state.posts[0].assetId, 'picture');
    assert.equal(state.posts[0].targets[1].caption, 'Only Reddit');
    await a.evaluate(() => window.edit('post-1', 'bluesky'));
    await editField('caption').fill('Must not overwrite worker');
    edited.status = 'uploading';
    await a.evaluate(() => window.syncState());
    assert.ok(await delivery.getByText('Save changes').isDisabled());
    assert.equal(edited.caption, 'Edited for Bluesky');
    assert.ok(await a.evaluate(() => document.querySelector('#editor').scrollWidth <= innerWidth));
    await delivery.getByText('Cancel').click();
    await a.setViewportSize({ width: 1080, height: 760 });
    state.creative = { activeBriefId: 'other', briefs: [
      { id: 'other', name: 'Other campaign', voice: 'Formal', updatedAt: '1' },
      { id: 'launch', name: 'Launch campaign', voice: 'Friendly', updatedAt: '2' },
    ] };
    state.assets.clip = { id: 'clip', type: 'video/mp4', width: 720, height: 1280, fps: 30,
      codec: 'h264', size: 20000, duration: 12 };
    state.drafts.unshift({ id: 'video', assetId: 'clip', mediaType: 'video/mp4', source: { type: 'watch', filename: 'private.mp4', briefId: 'launch' },
      fields: [['title', 'Video draft'], ['network', 'x'], ['network', 'bluesky'], ['x-caption', 'My original X copy']] });
    await a.evaluate(() => window.syncState());
    await a.locator('#drafts').getByText('Video draft').click();
    const tools = a.locator('#transcript-tools');
    assert.ok(await tools.locator('details[open]').isVisible());
    assert.ok(await a.locator('#watch-review').isVisible());
    assert.match(await tools.innerText(), /No transcript yet/);
    assert.ok(await tools.locator('.transcript-generate').isDisabled());
    assert.equal(await tools.locator('.transcript-brief').inputValue(), 'launch');
    await tools.locator('input[type=file]').setInputFiles({
      name: 'demo.srt', mimeType: 'text/plain', buffer: Buffer.from('1\n00:00:01,500 --> 00:00:02,800\nHello there.'),
    });
    await a.waitForFunction(() => document.querySelector('#transcript-tools textarea').value === 'Hello there.');
    await tools.locator('textarea').fill('Hello, corrected transcript.');
    await tools.getByText('Save transcript', { exact: true }).click();
    await tools.getByText('Transcript saved.', { exact: true }).waitFor();
    assert.equal(generations.length, 0);
    await tools.locator('.transcript-generate').click();
    await tools.getByText('Use Bluesky caption').click();
    assert.equal(generations[0].campaign.voice, 'Friendly');
    assert.doesNotMatch(JSON.stringify(generations[0]), /private.mp4/);
    assert.equal(generations[0].transcript, 'Hello, corrected transcript.');
    assert.equal(await field(a, 'x-caption').inputValue(), 'My original X copy');
    await field(a, 'bluesky-caption').fill('My Bluesky edit');
    await tools.getByText('Regenerate X').click();
    await tools.getByText('x idea 2').waitFor();
    assert.deepEqual(generations[1].networks.map(item => item.network), ['x']);
    assert.equal(await field(a, 'x-caption').inputValue(), 'My original X copy');
    await tools.getByText('Replace X override').click();
    assert.equal(await field(a, 'x-caption').inputValue(), 'x idea 2');
    assert.equal(await field(a, 'bluesky-caption').inputValue(), 'My Bluesky edit');
    await tools.locator('.transcript-destinations').selectOption('x');
    let release;
    gate = new Promise(resolve => { release = resolve; });
    await tools.locator('.transcript-generate').click();
    await tools.getByText('Drafting captions…', { exact: true }).waitFor();
    await field(a, 'x-caption').fill('Written while waiting');
    release();
    await tools.locator('[role=status]').filter({ hasText: 'Kept your recent edits' }).waitFor();
    await saved(a);
    const videoFields = new Map(state.drafts.find(draft => draft.id === 'video').fields);
    assert.equal(videoFields.get('x-caption'), 'Written while waiting');
    assert.equal(videoFields.get('bluesky-caption'), 'My Bluesky edit');
    assert.ok(![...videoFields.values()].includes('Hello, corrected transcript.'));
    await a.locator('#disclosures [name=promotion]').selectOption('none');
    assert.equal(await a.locator('#disclosures [name=ai]').inputValue(),'text');
    await a.locator('#disclosures input').check();
    await saved(a);
    let confirmation;
    a.once('dialog', async prompt => { confirmation = prompt.message(); await prompt.dismiss(); });
    await publish.click();
    assert.match(confirmation, /Review complete.*Publish now[\s\S]*Bluesky[\s\S]*Review in Dia · X/);
    assert.equal(state.posts.length, 4);
    gate = new Promise(resolve => { release = resolve; });
    const late = a.waitForResponse('**/api/transcripts/captions');
    await tools.locator('.transcript-generate').click();
    await tools.getByText('Drafting captions…', { exact: true }).waitFor();
    await a.locator('#new-draft').click();
    release();
    await late;
    assert.equal(await field(a, 'x-caption').inputValue(), '');
    assert.equal(await tools.locator('.transcript-results article').count(), 0);
    state.drafts.unshift({ id: 'batch-draft', source: { type: 'batch', batchId: 'batch-1' },
      fields: [['title', 'Batch clip']] });
    await a.evaluate(() => window.syncState());
    const search = a.getByRole('searchbox', { name: 'Search drafts' });
    await search.fill('unknown query');
    await a.getByText('No matching drafts').waitFor();
    await search.fill('video Watched');
    assert.equal(await a.locator('#drafts .composer-draft').count(), 1);
    await a.locator('#drafts').getByText('Video draft').waitFor();
    await search.fill('batch');
    await a.locator('#drafts').getByText('Batch clip').click();
    assert.equal(await a.locator('#watch-review').isVisible(), false);
    await a.getByRole('button', { name: 'Back to batch' }).click();
    assert.deepEqual(await a.evaluate(() => window.navigationTarget), { name: 'imports', params: { batchId: 'batch-1' } });
    assert.deepEqual(errors, []);
  });
