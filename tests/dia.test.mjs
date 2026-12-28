import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkDia, prepareDia, revealMedia, clearHandoff } from '../dia.mjs';
import { reviewLink } from '../public/handoff.js';

for (const network of ['x','tiktok','reddit','instagram']) {
  test(network + ' requires review, preserves the copy, can reopen after login and has no submission action', async t => {
    const dir = mkdtempSync(join(tmpdir(),'postcannon-handoff-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const id = randomUUID();
    const asset = { id:randomUUID(), type:'video/mp4', path:join(dir, 'source') };
    writeFileSync(asset.path, 'master');
    const target = { network, status:'ready', caption:'A&B? #3 🐈\nsecond line', subreddit:'mod_test',redditTitle:'Question?',flair:'Feedback' };
    const snapshot = structuredClone(target);
    const tabs = [];
    const open = url => tabs.push(new URL(url));
    const health = await checkDia(network,dir,open);
    assert.equal(health.status,'review');
    assert.match(health.message,/sign in|active profile/);
    const error = await checkDia(network,dir,()=>{throw new Error('Dia unavailable')});
    assert.equal(error.status,'error');
    for (let i=0;i<2;i++) assert.match(await prepareDia(target, asset, open),/Review in Dia/);
    assert.equal(tabs.length,3);
    assert.deepEqual(target,snapshot);
    const tab = tabs[1];
    assert.equal(tab.protocol,'https:');
    assert.equal(tab.href,tabs[2].href);
    if (network==='x') {
      assert.equal(tab.pathname,'/intent/tweet');
      assert.equal(tab.searchParams.get('text'),target.caption);
    } else if (network==='reddit') {
      assert.equal(tab.pathname,'/r/mod_test/submit');
      assert.equal(tab.searchParams.get('title'),target.redditTitle);
      assert.equal(new URL(reviewLink(target,false)).searchParams.get('text'),target.caption);
      assert.ok(!tab.searchParams.has('text'));
    } else if (network==='instagram') {
      assert.equal(tab.href,'https://www.instagram.com/');
    } else {
      assert.equal(tab.href,'https://www.tiktok.com/tiktokstudio/upload');
    }
    let file;
    await revealMedia(dir,id,network,asset,path=>{file=path;});
    assert.match(file,/\.mp4$/);
    assert.equal(readFileSync(file,'utf8'),'master');
    writeFileSync(file,'review copy');
    await clearHandoff(dir,id,network,asset);
    assert.ok(!existsSync(file));
    assert.equal(readFileSync(asset.path,'utf8'),'master');
  });
}
test('review destinations cannot be changed by caption or community input', () => {
  assert.equal(new URL(reviewLink({network:'reddit',subreddit:'../bad?a=2'})).href, 'https://www.reddit.com/submit');
  assert.throws(()=>reviewLink({network:'unknown'}), /direct/);
});
