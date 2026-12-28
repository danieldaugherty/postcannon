import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalApp } from './harness.mjs';
import { reserveMediaSpace } from '../assets.mjs';

function samples(directory) {
  const source=join(directory,'sample.mp4');
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=red:s=160x90:r=24',
    '-t','2','-threads','1','-c:v','libx264','-pix_fmt','yuv420p',source],{timeout:10000});
  const input=readFileSync(source);
  return Array.from({length:20},(_,i)=>{
    // Distinct valid free atoms keep this regression under 100 kB of media.
    const bytes=Buffer.concat([input,Buffer.from([0,0,0,12,102,114,101,101,0,0,0,i])]);
    return {file:{name:'clip-'+(i+1)+'.mp4',size:bytes.length,lastModified:Date.now()+i},bytes};
  });
}

test('20-clip review keeps order across interruption, retries, occupied slots and edits with atomic scheduling',async t=>{
  const app=await openLocalApp(t);
  const {api,base}=app;
  const clips=samples(app.directory);
  const preset=await api('/api/presets',{name:'X review',networks:['x']},201);
  const first=Math.ceil((Date.now()+86400000)/60000)*60000;
  const iso=n=>new Date(first+30*60000*n).toISOString();
  await api('/api/posts',{policy:{promotion:'none',ai:'none',reviewed:true},mode:'schedule',title:'Occupied',due:iso(1),targets:[{network:'x',caption:'Occupied'}]},201);
  const id=randomUUID();
  const endpoint='/api/batches/'+id;
  const input={id,presetId:preset.id,start:iso(0),minutes:30,timeZone:'America/Chicago',files:clips.map(c=>c.file)};
  let batch=await api('/api/batches',input);
  assert.equal(batch.items[1].due,iso(2));
  assert.equal(batch.items[19].due,iso(20));
  async function upload(i,invalid=false) {
    const {file,bytes}=clips[i];
    const response=await fetch(base+endpoint+'/'+batch.items[i].id,{method:'POST',headers:{
      Origin:base,'Content-Type':'video/mp4','X-File-Name':file.name,'X-File-Modified':String(file.lastModified),
    },body:invalid?Buffer.alloc(bytes.length):bytes});
    assert.equal(response.status,invalid?415:200,JSON.stringify(await response.json()));
  }
  for (let i=0;i<7;i++) await upload(i);
  await upload(7,true);
  await app.start();
  batch=await api('/api/batches',input);
  assert.equal(batch.items.filter(i=>i.status==='ready').length,7);
  assert.match(batch.items[7].error,/media|format/i);
  for (let i=0;i<20;i++) await upload(i);
  batch=await api(endpoint);
  const state=await api('/api/state');
  const storage = await api('/api/media/storage');
  assert.equal(storage.count, 20);
  assert.equal(storage.used, clips.reduce((sum, clip) => sum + clip.bytes.length, 0));
  assert.ok(storage.available >= 0);
  assert.equal(state.drafts.length,20);
  assert.equal(Object.keys(state.assets).length,20);
  assert.equal(batch.items.filter(i=>i.status==='ready').length,20);
  function edit(i,due) {
    const row=batch.items[i];
    return api(endpoint+'/edit',{id:row.id,previousDue:row.due,draftVersion:row.draftVersion,
      title:'Edited',caption:'Revised copy',due});
  }
  batch=await edit(3,iso(1));
  assert.equal(batch.items[3].status,'exception');
  const select=()=>({policy:{promotion:'none',ai:'none'},items:batch.items.map(({id,draftVersion,due})=>({id,draftVersion,due})),confirm:true});
  await api(endpoint+'/schedule',select(),409);
  assert.equal((await api('/api/state')).drafts.length,20);
  batch=await edit(3,new Date(Date.parse(iso(4))+5*60000).toISOString());
  const selected=select();
  await api(endpoint+'/schedule',{...selected,confirm:false},400);
  await api(endpoint+'/schedule',{...selected,policy:undefined},409);
  await api(endpoint+'/schedule',{...selected,policy:{promotion:'partner',ai:'none',reviewed:true}},409);
  assert.equal((await api('/api/state')).drafts.length,20);
  await api(endpoint+'/schedule',selected);
  await api(endpoint+'/schedule',selected);
  await app.start();
  const final=await api('/api/state');
  assert.equal(final.posts.length,21);
  assert.equal(final.drafts.length,0);
  assert.equal(final.posts[3].title,'Edited');
  assert.equal(final.posts[3].targets[0].caption,'Revised copy');
  assert.deepEqual(final.posts.slice(0,20).map(p=>p.source.position),Array.from({length:20},(_,i)=>i+1));
  assert.equal(new Set(final.posts.slice(0,20).map(p=>p.draftId)).size,20);
  assert.ok(final.posts.every(p=>p.targets.every(t=>t.status==='scheduled')));
});

test('restart removes only PostCannon temporary uploads interrupted before commit', async t => {
  const app = await openLocalApp(t);
  await app.stop();
  const directory = join(app.directory, 'media');
  const tmp = join(directory, '.postcannon-' + randomUUID() + '.part');
  const other = ['other.part', randomUUID(), '.postcannon-backup.part'].map(name => join(directory, name));
  for (const file of [tmp, ...other]) writeFileSync(file, 'fixture');
  await app.start();
  assert.equal(existsSync(tmp), false);
  assert.ok(other.every(existsSync));
});

test('concurrent imports and conversions share a reservation without allocating the requested bytes', async t => {
  const app = await openLocalApp(t);
  const directory = join(app.directory, 'media');
  const { available } = await app.api('/api/media/storage');
  assert.ok(available > 0);
  const release = await reserveMediaSpace(directory, Math.floor(available * 0.75));
  try {
    await assert.rejects(reserveMediaSpace(directory, Math.floor(available * 0.75)), { status: 507 });
  } finally { release(); }
  const recovered = await reserveMediaSpace(directory, Math.floor(available * 0.75));
  recovered();
});

test('batch UI checks available space before import and confirms two scheduled clips', {
  skip: !process.env.POSTCANNON_TEST_BROWSER, timeout: 30000,
}, async t => {
  const { chromium } = await import('playwright-core');
  const app = await openLocalApp(t);
  const clips = samples(app.directory).slice(0, 2).map(({ file, bytes }) => ({
    name: file.name, mimeType: 'video/mp4', buffer: bytes,
  }));
  const preset = await app.api('/api/presets', { name: 'Review in X', networks: ['x'] }, 201);
  const browser = await chromium.launch({ executablePath: process.env.POSTCANNON_TEST_BROWSER, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/media/storage', route => route.fulfill({ json: { used: 0, available: 1 } }));
  await page.goto(app.base + '/#imports');
  await page.locator('.batch-new select[name=presetId]').selectOption(preset.id);
  await page.locator('.batch-new [type=file]').setInputFiles(clips);
  const button = page.getByText('Import for review', { exact: true });
  await button.click();
  await page.locator('.batch-storage').filter({ hasText: 'Choose fewer clips' }).waitFor();
  assert.equal((await app.api('/api/state')).batches.length, 0);
  await page.unroute('**/api/media/storage');
  await button.click();
  await page.locator('.batch-stats').filter({ hasText: '2 ready' }).waitFor();
  await page.getByText('Select ready clips').click();
  await page.locator('[data-queue]').click();
  await page.locator('.batch-review').waitFor();
  assert.equal((await app.api('/api/state')).posts.length, 0);
  await page.locator('.batch-review .primary').click();
  assert.equal((await app.api('/api/state')).posts.length, 0);
  await page.locator('.batch-review [name=promotion]').selectOption('none');
  await page.locator('.batch-review [name=ai]').selectOption('none');
  await page.locator('.batch-review .primary').click();
  await page.locator('.batch-stats').filter({ hasText: '2 queued' }).waitFor();
  assert.equal((await app.api('/api/state')).posts.length, 2);
  await page.goto(app.base + '/#compose');
  await page.route('**/api/media/storage', route => route.fulfill({ json: { available: 1 } }));
  await page.locator('#file').setInputFiles(clips[0]);
  await page.locator('#notice').filter({ hasText: 'Free up disk space' }).waitFor();
  assert.equal((await app.api('/api/media/storage')).count, 2);
  await page.unroute('**/api/media/storage');
  await page.route('**/api/media/storage', route => route.fulfill({ json: { available: clips[0].buffer.length } }));
  await page.locator('#save-draft').click();
  await page.locator('#notice').filter({hasText:'Draft saved.'}).waitFor();
  assert.equal((await app.api('/api/media/storage')).count, 3);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.deepEqual(errors, []);
});
