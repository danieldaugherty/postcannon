import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { openLocalApp } from './harness.mjs';

// Keep real gcloud, real credentials, real data and all remote fetches out of this test.
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'postcannon-mock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['ffprobe', 'ffmpeg']) {
    symlinkSync(execFileSync('which', [name], { encoding: 'utf8' }).trim(), join(root, name));
  }
  writeFileSync(join(root, 'gcloud'), `#!${process.execPath}
const { appendFileSync, copyFileSync, unlinkSync } = require('node:fs');
const { join, basename } = require('node:path');
const args = process.argv.slice(2);
const root = process.env.POSTCANNON_FAKE_SERVICES;
const object = args.find(arg => arg.startsWith('gs://accelery-ai-postcannon-staging/instagram/'));
if (!object || !args.includes('--project=accelery-ai') || !args.includes('--quiet')) process.exit(2);
const file = join(root, basename(object));
appendFileSync(join(root, 'events'), args[1] + '\\n');
if (args[1] === 'cp') copyFileSync(args[args.indexOf(object) - 1], file);
else if (args[1] === 'sign-url' && args.includes('--duration=30m')) {
  console.log(JSON.stringify([{ signed_url: 'https://storage.googleapis.com/' + basename(object) }]));
} else if (args[1] === 'rm') unlinkSync(file);
else process.exit(3);
`, { mode: 0o700 });
  const fake = new URL('./simulated-networks.mjs', import.meta.url).href;
  return { root, env: { PATH: root, POSTCANNON_FAKE_SERVICES: root, NODE_OPTIONS: '--import=' + fake } };
}

async function waitForResults(app, count) {
  let last;
  for (let i = 0; i < 100; i++) {
    last = await app.api('/api/state');
    const deliveries = last.posts.flatMap(post => post.targets);
    const failed = deliveries.find(row => ['verify', 'failed'].includes(row.status));
    if (failed) assert.fail(failed.network + ' ' + failed.message);
    if (deliveries.length === count && deliveries.every(row => ['published', 'ready'].includes(row.status))) return last;
    await delay(150);
  }
  assert.fail('Delivery timeout ' + last.posts.flatMap(post => post.targets.map(row => row.status)));
}

test('dashboard setup, five simulated direct publications, three manual reviews, storage cleanup and restart',
  { skip: !process.env.POSTCANNON_TEST_BROWSER, timeout: 45000 }, async t => {
    const { root, env } = setup(t);
    const app = await openLocalApp(t, env);
    const { activeBriefId: briefId } = await app.api('/api/creative/briefs', { name: 'Foliage' }, 201);
    const browser = await chromium.launch({ executablePath: process.env.POSTCANNON_TEST_BROWSER, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1220, height: 830 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => new URL(route.request().url()).origin === app.base ? route.continue() : route.abort());
    await page.goto(app.base + '/#compose');
    for (const [name, fields] of [
      ['Instagram', { IG_TOKEN: 'demo-unified-private' }],
      ['Bluesky', { BSKY_HANDLE: '@notebook.bsky.social', BSKY_APP_PASSWORD: 'demo-bsky-private' }],
    ]) {
      const composer = page.locator('#composer');
      await composer.getByRole('button', { name: 'Set up ' + name }).click();
      const dialog = page.getByRole('dialog');
      for (const [key, value] of Object.entries(fields)) await dialog.locator('[name=' + key + ']').fill(value);
      if (name === 'Instagram') {
        assert.equal(await dialog.locator('[name=IG_LOGIN]').inputValue(),'unified');
        await dialog.getByRole('button', {name:'Find accounts'}).click();
        const options = dialog.locator('[name=IG_ACCOUNT_ID]');
        await options.waitFor();
        assert.equal(await options.inputValue(), '');
        assert.equal((await app.api('/api/state')).configured.instagram, false);
        await options.selectOption({label:'@notebook'});
        await dialog.locator('[name=IG_TOKEN]').fill('changed');
        assert.equal(await options.isVisible(), false);
        await dialog.locator('[name=IG_TOKEN]').fill(fields.IG_TOKEN);
        await dialog.getByRole('button', {name:'Find accounts'}).click();
        await options.selectOption({label:'@notebook'});
      }
      const checked = page.waitForResponse(res => res.url().endsWith('/api/accounts/check'));
      await dialog.getByRole('button', { name: 'Save & test' }).click();
      const health = await (await checked).json();
      assert.equal(health.status, 'ready', health.message);
    }
    const accounts = statSync(join(app.directory, 'accounts.json'));
    assert.equal(accounts.mode & 0o777, 0o600);
    const paths = ['video.mp4', 'still.jpg'].map(name => join(app.directory, name));
    for (const [i, file] of paths.entries()) {
      execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-cpucount', '1', '-threads', '1', '-filter_threads', '1',
        '-f', 'lavfi', '-i', 'color=green:s=360x640:r=24:d=3', '-threads', '1',
        ...(i ? ['-frames:v', '1', '-vf', 'crop=360:360'] : ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']), file],
      { timeout: 10000 });
    }
    await page.locator('#draft-title').fill('A review with five destinations');
    await page.getByLabel('Draft campaign').selectOption(briefId);
    await page.locator('#composer [name=caption]').fill('Three seconds of green');
    await page.locator('#preset').selectOption('all');
    await page.locator('#composer [name=reddit-subreddit]').fill('filmmakers');
    await page.locator('#file').setInputFiles(paths[0]);
    await page.locator('#preflight').getByText('Instagram · Ready').waitFor();
    await page.locator('#save-draft').click();
    await page.locator('#notice').getByText('Draft saved.').waitFor();
    await page.reload();
    await page.locator('#preflight').getByText('Instagram · Ready').waitFor();
    assert.equal(await page.getByLabel('Draft campaign').inputValue(), briefId);
    await page.locator('#disclosures [name=promotion]').selectOption('none');
    await page.locator('#disclosures [name=ai]').selectOption('none');
    if (await page.locator('#disclosures input').isVisible()) await page.locator('#disclosures input').check();
    await page.locator('#composer [type=submit]').click();
    await page.locator('#queue .post-card').waitFor();
    const first = await waitForResults(app, 5);
    assert.equal(first.drafts.length, 0);
    assert.equal(first.posts[0].source.briefId, briefId);
    assert.equal(first.alerts.length, 3);
    assert.equal(first.posts[0].targets.filter(row => row.status === 'ready').length, 3);
    assert.doesNotMatch(JSON.stringify(first), /demo-unified-private|demo-ig-private|demo-bsky-private|session-private|video-private/);
    assert.equal(first.accounts.instagram.login, 'unified');
    await page.reload();
    const row = page.locator('#queue .delivery').filter({ has: page.locator('.network-x') });
    await row.getByRole('button', { name: 'Mark published' }).click();
    const confirmation = page.getByRole('dialog', { name: 'Confirm publication' });
    await confirmation.getByLabel('Live post URL').fill('https://x.com/notebook/status/34567');
    await confirmation.getByLabel('Active account handle').fill('@notebook');
    await confirmation.getByRole('button', { name: 'Mark published' }).click();
    assert.equal(await confirmation.isVisible(), true);
    await confirmation.getByRole('checkbox').check();
    await confirmation.getByRole('button', { name: 'Mark published' }).click();
    await confirmation.waitFor({ state: 'hidden' });
    const repeat = await app.api('/api/posts', {policy:{promotion:'none',ai:'none',reviewed:true}, title: 'Repeated after confirmation',
      targets: [{ network: 'x', caption: 'Three seconds of green' }] }, 409);
    assert.equal(repeat.duplicates[0].handle, 'notebook');
    const uploaded = await fetch(app.base + '/api/media', {
      method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: readFileSync(paths[1]),
    });
    assert.equal(uploaded.status, 201);
    const { id: assetId } = await uploaded.json();
    await app.api('/api/posts', {policy:{promotion:'none',ai:'none',reviewed:true}, title: 'Image', assetId,
      targets: ['instagram', 'bluesky'].map(network => ({ network, caption: 'Still life in green' })) }, 201);
    await delay(2); // Distinct due times make FIFO order deterministic on fast machines.
    await app.api('/api/posts', {policy:{promotion:'none',ai:'none',reviewed:true}, title: 'Text', targets: [{ network: 'bluesky', caption: 'A quiet day' }] }, 201);
    const state = await waitForResults(app, 8);
    assert.equal(state.alerts.length, 2);
    assert.equal(state.posts.flatMap(post => post.targets).filter(t => t.remoteId && t.url).length, 6);
    assert.deepEqual(readdirSync(root).filter(file => /\.(mp4|jpg)$/.test(file)), []);
    const events = readFileSync(join(root, 'events'), 'utf8').trim().split('\n');
    assert.deepEqual(events.filter(e => !e.includes('bluesky') && !e.startsWith('video-')), [
      'cp', 'sign-url', 'download-check', 'rm',
      'cp', 'sign-url', 'ingest-mp4', 'finished', 'rm', 'submit-instagram',
      'cp', 'sign-url', 'ingest-jpeg', 'finished', 'rm', 'submit-instagram',
    ]);
    assert.deepEqual(events.filter(e => e.includes('bluesky') || e.startsWith('video-')), [
      'video-accepted', 'video-ready', 'submit-bluesky-video', 'submit-bluesky-image', 'submit-bluesky-text',
    ]);
    await app.start();
    await page.goto(app.base + '/#history');
    await page.locator('#history').getByText('8 deliveries · 6 published').waitFor();
    const live = page.locator('#history').getByRole('link', { name: 'View live post' });
    assert.equal(await live.count(), 6);
    assert.equal((await app.api('/api/state')).configured.instagram, true);
    assert.equal((await app.api('/api/state')).accounts.instagram.login, 'unified');
    assert.deepEqual((await app.api('/api/state')).posts, state.posts);
    const report = await app.api('/api/analytics?briefId=' + briefId);
    assert.equal(report.coverage.published, 3);
    assert.equal(report.coverage.measured, 0);
    await app.api('/api/analytics/import', { rows: [{ network: 'instagram', postId: first.posts[0].id,
      source: 'Sample', collectedAt: new Date().toISOString(), views: 191, engagements: 9 }] });
    await page.goto(app.base + '/#ideas');
    await page.locator('#ideas .campaign-results > summary').click();
    await page.locator('#ideas .cr-cards').getByText('Intentional reuse').waitFor();
    await page.locator('#ideas .cr-example a').first().click();
    await page.locator('#history [role=status]').filter({ hasText: '1–1 of 1' }).waitFor();
    await page.locator('#history article').getByText('Instagram', { exact: true }).waitFor();
    assert.equal(await page.locator('#history article').count(), 1);
    assert.equal(readFileSync(join(root, 'events'), 'utf8').trim(), events.join('\n'));
    assert.deepEqual(errors, []);
  });

test('Instagram in Dia is persistent, requires review, never stages and records the confirmed handle and Reel', {
  skip: !process.env.POSTCANNON_TEST_BROWSER, timeout:30000,
}, async t => {
  const { root, env } = setup(t);
  const app = await openLocalApp(t, env);
  const browser = await chromium.launch({ executablePath:process.env.POSTCANNON_TEST_BROWSER,headless:true });
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:850}});
  page.setDefaultTimeout(5500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>new URL(route.request().url()).origin===app.base ? route.continue() : route.abort());
  await page.goto(app.base+'/#accounts');
  await page.getByRole('button',{name:'Use Dia',exact:true}).click();
  await page.getByRole('button',{name:'Open Instagram in Dia'}).waitFor();
  page.once('dialog', d => d.accept('@my.business'));
  await page.getByRole('button',{name:'Edit handle'}).click();
  await page.locator('#accounts').getByText(/Instagram\s+@my\.business/).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await app.start();
  await page.goto(app.base+'/#accounts?setup=instagram');
  await page.reload();
  const setupDialog = page.getByRole('dialog');
  await setupDialog.getByRole('button',{name:'Find accounts'}).waitFor();
  assert.equal(await setupDialog.getByLabel('Login type in Meta Apps').inputValue(),'unified');
  await setupDialog.getByText('First time connecting Instagram?').click();
  assert.match(await setupDialog.getByRole('link',{name:/setup guide/}).getAttribute('href'),/unified-login\/get-started$/);
  await setupDialog.getByRole('button',{name:'Cancel'}).click();
  const state=await app.api('/api/state');
  assert.equal(state.accounts.instagram.delivery,'dia');
  assert.equal(state.accounts.instagram.handle,'my.business');
  assert.equal(state.health.instagram.status,'review');
  assert.equal(state.configured.instagram,false);
  const file=join(app.directory,'review.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-threads','1','-filter_threads','1','-f','lavfi','-i',
    'color=yellow:s=180x320:r=24:d=3','-c:v','libx264','-pix_fmt','yuv420p','-threads','1',file]);
  await page.goto(app.base+'/#compose');
  await page.reload();
  const ig=page.locator('.composer-choice').filter({has:page.locator('[value=instagram]')});
  await ig.getByText('Review in Dia').waitFor();
  await ig.getByRole('checkbox').check();
  await page.locator('#draft-title').fill('Local video');
  await page.locator('#composer [name=caption]').fill('The yellow studio');
  await page.locator('#file').setInputFiles(file);
  await page.locator('#preflight').getByText('Instagram · Ready').waitFor();
  assert.match(await page.locator('#delivery-summary').textContent(),/Review in Dia · Instagram/);
  await page.locator('#disclosures [name=promotion]').selectOption('none');
    await page.locator('#disclosures [name=ai]').selectOption('none');
    if (await page.locator('#disclosures input').isVisible()) await page.locator('#disclosures input').check();
    await page.locator('#composer').getByRole('button',{name:'Queue for review'}).click();
  const state2=await waitForResults(app,1);
  assert.equal(state2.posts[0].targets[0].delivery,'dia');
  assert.equal(state2.posts[0].targets[0].handle,'my.business');
  assert.equal(state2.posts[0].targets[0].status,'ready');
  assert.equal(state2.posts[0].targets[0].attempts,undefined);
  assert.equal(state2.alerts.length,1);
  await page.reload();
  const delivery=page.locator('#queue .delivery');
  for (const name of ['Prepare in Dia','Show file in Finder','Copy caption']) {
    await delivery.getByRole('button',{name,exact:true}).waitFor();
  }
  assert.equal(await delivery.getByRole('link',{name:'Open Instagram'}).getAttribute('href'),'https://www.instagram.com/');
  await delivery.getByRole('button',{name:'Mark published'}).click();
  const confirm=page.getByRole('dialog',{name:'Confirm publication'});
  await confirm.getByLabel('Live post URL').fill('https://www.instagram.com/reel/aB3_Zx/');
  await confirm.getByLabel('Active account handle').fill('@my.business');
  await confirm.getByRole('checkbox').check();
  await confirm.getByRole('button',{name:'Mark published'}).click();
  await confirm.waitFor({state:'hidden'});
  const history=await app.api('/api/history?network=instagram');
  assert.equal(history.items[0].handoff,true);
  assert.equal(history.items[0].handle,'my.business');
  assert.equal(history.items[0].shortcode,'aB3_Zx');
  assert.equal((await app.api('/api/state')).alerts.length,0);
  assert.equal(readdirSync(root).includes('events'),false);
  assert.deepEqual(errors,[]);
});
