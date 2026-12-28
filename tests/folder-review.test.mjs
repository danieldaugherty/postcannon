import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { openLocalApp } from './harness.mjs';

const captions = {
  instagram: 'Blue hour on the bike path. A quiet ride home.',
  tiktok: 'Is this the best time for a bike ride?',
  x: 'A quiet bike path at blue hour.',
  bluesky: 'I love the quiet on this bike path. What is your favorite time to ride?',
  reddit: 'I filmed this stretch of bike path during blue hour. What time do you go out?',
};
const executablePath = process.env.POSTCANNON_TEST_BROWSER;

test('one drop to five editable previews, explicit captions and export, no publication',
  { skip: !executablePath && 'Set POSTCANNON_TEST_BROWSER to a Chromium executable', timeout: 75000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'postcannon-review-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const folder = join(root, 'private-clips');
    mkdirSync(folder);
    const mock = join(root, 'mock-captions');
    const log = join(root, 'calls.jsonl');
    // The actual caption adapter runs this fixture instead of a model. No
    // credentials, external network, or running user service are involved.
    writeFileSync(mock, `#!/usr/bin/env node
const fs = require('node:fs');
const prompt = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(prompt) + '\\n');
fs.writeFileSync(process.argv[process.argv.indexOf('-o') + 1], JSON.stringify({ captions: ${JSON.stringify(captions)} }));
`, { mode: 0o700 });
    const app = await openLocalApp(t, { POSTCANNON_CODEX: mock });
    const brief = await app.api('/api/creative/briefs', { name: 'Bike rides', voice: 'Relaxed and specific' }, 201);
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 }, serviceWorkers: 'block' });
    const errors = [];
    const blocked = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === app.base && url.pathname !== '/api/posts') return route.continue();
      blocked.push(url.pathname);
      return route.abort();
    });
    page.setDefaultTimeout(6000);
    await page.goto(app.base + '/#imports');
    const panel = page.locator('.import-watch');
    await panel.locator('[name=path]').fill(folder);
    await panel.locator('[name=presetId]').selectOption('all');
    await panel.locator('[name=briefId]').selectOption(brief.activeBriefId);
    await panel.locator('[name=includeTranscripts]').check();
    await panel.locator('[type=submit]').click();
    await panel.locator('[data-scan]').waitFor();
    const video = join(folder, 'Private-name.webm');
    const words = 'A quiet ride on the bike path at blue hour.';
    writeFileSync(join(folder, 'Private-name.vtt'), 'WEBVTT\n\n00:00.000 --> 00:03.000\n' + words);
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-cpucount', '1', '-threads', '1', '-filter_threads', '1',
      '-f', 'lavfi', '-i', 'color=blue:s=128x72:r=24:d=3', '-c:v', 'libvpx-vp9', '-threads', '1', video],
    { timeout: 10000 });
    await panel.locator('[data-scan]').click();
    const row = panel.locator('.import-row');
    await row.waitFor({ timeout: 34000 });
    assert.match(await row.innerText(), /Transcript saved/);
    assert.match(await row.innerText(), /5 previews/);
    await row.locator('summary').click();
    assert.match(await row.innerText(), /Convert to MP4/);
    assert.match(await row.innerText(), /Enter a subreddit/);
    let state = await app.api('/api/state');
    assert.equal(state.drafts.length, 1);
    assert.equal(state.posts.length, 0);
    const draft = state.drafts[0];
    assert.equal(draft.source.briefId, brief.activeBriefId);
    assert.equal(state.assets[draft.assetId].transcript.text, words);
    assert.equal(state.watch.includeTranscripts, true);
    assert.equal(Object.keys(state.assets).length, 1);
    await row.getByRole('button', { name: 'Review draft' }).click();
    await page.locator('#watch-review').waitFor();
    assert.equal(await page.locator('.composer-variant:visible').count(), 5);
    assert.equal(await page.locator('#transcript-tools textarea').inputValue(), words);
    assert.equal(await page.locator('.transcript-brief').inputValue(), brief.activeBriefId);
    assert.equal(existsSync(log), false);
    await page.locator('.transcript-generate').click();
    await page.locator('[data-apply=instagram]').waitFor();
    const prompts = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(prompts.length, 1);
    assert.ok(prompts[0].includes(words) && prompts[0].includes('Relaxed and specific'));
    assert.ok(!prompts[0].includes('Private-name') && !prompts[0].includes(folder));
    for (const [network, caption] of Object.entries(captions)) {
      const input = page.locator('[name="' + network + '-caption"]');
      assert.equal(await input.inputValue(), '');
      await page.locator('[data-apply="' + network + '"]').click();
      assert.equal(await input.inputValue(), caption);
      assert.equal(await page.locator('[data-network="' + network + '"] .composer-caption').innerText(), caption);
    }
    await page.locator('[name=x-caption]').fill('Edited for X.');
    await page.locator('[name=reddit-subreddit]').fill('bicycling');
    assert.match(await page.locator('#preflight').innerText(), /Convert to MP4/);
    await page.locator('#video-versions summary').click();
    for (const [index, network] of ['instagram', 'x', 'bluesky', 'reddit'].entries()) {
      await page.selectOption('.version-destination', network);
      await page.selectOption('.version-frame', 'portrait');
      await page.locator('.version-export').click();
      await page.locator('.version-row').getByText('Preview MP4', { exact: true }).nth(index).waitFor();
    }
    assert.doesNotMatch(await page.locator('#preflight').innerText(), /Needs changes|Wait for the export/);
    await page.locator('#disclosures [name=promotion]').selectOption('none');
    assert.equal(await page.locator('#disclosures [name=ai]').inputValue(),'text');
    await page.locator('#disclosures button').click();
    await page.locator('#disclosures input').check();
    await page.locator('#save-draft').click();
    await page.locator('#notice').filter({hasText:'Draft saved.'}).waitFor();
    const confirm = page.waitForEvent('dialog');
    const submit = page.locator('#composer [type=submit]').click();
    const dialog = await confirm;
    const question = dialog.message();
    await dialog.dismiss();
    await submit;
    assert.match(question, /Review complete/);
    for (const name of ['Instagram', 'TikTok', 'X', 'Bluesky', 'Reddit']) assert.ok(question.includes(name));
    await page.locator('#notice').filter({ hasText: 'No post was added' }).waitFor();
    await app.api('/api/watch/scan', {});
    state = await app.api('/api/state');
    assert.equal(state.posts.length, 0);
    assert.equal(state.drafts.length, 1);
    assert.equal(state.drafts[0].id, draft.id);
    const fields = new Map(state.drafts[0].fields);
    assert.equal(fields.get('x-caption'), 'Edited for X.');
    const versions = JSON.parse(fields.get('videoVersions'));
    assert.equal(versions.instagram, versions.x);
    assert.equal(versions.tiktok, undefined);
    assert.equal(state.assets[versions.instagram].sourceId, draft.assetId);
    assert.equal(Object.keys(state.assets).length, 2);
    await page.reload();
    await page.locator('#watch-review').waitFor();
    assert.equal(await page.locator('.composer-variant:visible').count(), 5);
    assert.equal(await page.locator('[name=x-caption]').inputValue(), 'Edited for X.');
    assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 1);
    assert.deepEqual(blocked, []);
    assert.deepEqual(errors, []);
  });
