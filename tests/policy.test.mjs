import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { checkPolicy, approvePolicy, deliveryIssue, policyAsset } from '../public/policy.js';
import { createWorkers } from '../workers.mjs';
import { openLocalApp } from './harness.mjs';

const partner = { promotion:'partner', ai:'realistic', reviewed:true };
const ordinary = { promotion:'none', ai:'none' };
const caption = '#ad AI-generated: A new demo';
const target = network => ({network,caption,delivery:'dia'});
test('platform disclosures distinguish own-brand, incentivized, realistic and generated text',()=>{
  const check = (n,p=partner) => checkPolicy(target(n),p);
  assert.match(check('tiktok').steps.join(' '),/Branded content.*AI-generated/);
  assert.match(check('tiktok',{...partner,promotion:'own'}).steps.join(' '),/Your brand/);
  assert.match(check('x').steps.join(' '),/Paid Partnership/);
  assert.match(check('instagram').steps.join(' '),/Paid partnership.*AI disclosure/);
  assert.match(checkPolicy({...target('instagram'),delivery:'direct'},partner).issue,/Dia/);
  assert.equal(checkPolicy({...target('instagram'),delivery:'direct'},{promotion:'own',ai:'text',reviewed:true}).issue,'');
  assert.equal(check('bluesky').issue,'');
  const reddit = {...target('reddit'),subreddit:'filmmakers',redditTitle:'Demo'};
  const generated = {...ordinary,ai:'text',reviewed:true};
  assert.match(checkPolicy(reddit,generated).issue,/Reddit title/);
  reddit.redditTitle = 'AI-generated: Demo';
  assert.equal(checkPolicy(reddit,generated).issue,'');
  assert.match(checkPolicy(reddit,generated).links[0],/filmmakers\/about\/rules/);
});
test('invalid declarations, missing review, misleading claims and restricted categories',()=>{
  for (const policy of [null, {}, {...ordinary,ai:[]},{...partner,reviewed:'yes'},
    {...partner,ai:'deceptive'}, {...partner,promotion:'placement'}]) {
    assert.throws(()=>approvePolicy(target('x'),policy),{status:400});
  }
  for (const invalid of ['#adventure AI-generated: Hello','A demo #ad AI-generated:', '#ad Hello']) {
    assert.ok(checkPolicy({network:'bluesky',caption:invalid},partner).issue);
  }
  assert.match(checkPolicy({network:'x',caption:caption+' for beer'},partner).issue,/prohibited/);
  assert.match(checkPolicy(target('tiktok'),{...ordinary,reviewed:true}).issue,/conflicts/);
  assert.match(checkPolicy(target('x'),{...partner,ai:'none'}).issue,/AI label/);
  assert.match(checkPolicy(target('tiktok'),partner,{type:'video/mp4'}).steps.join(' '),/Commercial Music Library/);
  const master={transcript:{text:'Guaranteed returns!',updatedAt:'today'}};
  const exportAsset=policyAsset({master},{sourceId:'master'});
  assert.equal(exportAsset.transcript.text,master.transcript.text);
  const post = {network:'bluesky',caption:'New demo'};
  approvePolicy(post,ordinary);
  assert.equal(deliveryIssue(post),'');
  assert.match(deliveryIssue(post,{transcript:{text:'Guaranteed returns!'}}),/Confirm/);
  post.policy.revision='old';
  assert.match(deliveryIssue(post),/outdated/);
});
test('queue and scheduled edits recheck each destination atomically, with durable declarations', async t=>{
  const app=await openLocalApp(t);
  const draft=await app.api('/api/drafts',{fields:[['title','Disclosure test']]});
  const due=new Date(Date.now()+7200000).toISOString();
  const input={draftId:draft.id,draftVersion:draft.version,title:'Review',mode:'schedule',due,
    targets:[target('x'),{network:'reddit',subreddit:'test',redditTitle:'Hidden disclosure',caption}]};
  await app.api('/api/posts',input,400);
  await app.api('/api/posts',{...input,policy:partner,allowDuplicate:true},400);
  const kept=await app.api('/api/state');
  assert.deepEqual(kept.drafts,[draft]);
  assert.equal(kept.posts.length,0);
  input.targets[1].redditTitle=caption;
  await app.api('/api/posts',{...input,policy:partner},400);
  await app.api('/api/reddit/review',{subreddit:'test',rules:'Promotion allowed',pins:'',noPins:true,mode:'allow',confirmed:true});
  const post=await app.api('/api/posts',{...input,policy:partner},201);
  const path='/api/posts/'+post.id+'/x/edit';
  await app.api(path,{version:0,due,caption:'Missing disclosure'},400);
  await app.api(path,{version:0,due,caption:'Missing disclosure',policy:partner},400);
  await app.api(path,{version:0,due,caption:caption+' version 2',policy:{...partner,reviewed:false}},400);
  await app.api(path,{version:0,due});
  await app.start();
  const [saved]=(await app.api('/api/state')).posts;
  assert.equal(saved.targets[0].policy.ai,'realistic');
  assert.equal(saved.targets[0].caption,caption);
  assert.equal(saved.targets[1].policy.promotion,'partner');
});
test('worker holds legacy posts and missing disclosures without sending or staging',async()=>{
  const targets=[{network:'bluesky',status:'scheduled'}, {...target('x'),status:'scheduled'}];
  approvePolicy(targets[1],partner);
  targets[1].caption='Disclosure removed';
  const state={posts:[{due:new Date(0).toISOString(),targets}]};
  let calls=0;
  const workers=createWorkers({state, save(){}},{configured:{bluesky:true},
    publishers:{bluesky:()=>calls++},stage:()=>calls++});
  await Promise.all(workers.tick());
  assert.equal(calls,0);
  assert.deepEqual(targets.map(t=>t.status),['failed','failed']);
});
test('phone composer fixes channel copy only, resets review, and shows native instructions in Queue',
  {skip:!process.env.POSTCANNON_TEST_BROWSER,timeout:30000},async t=>{
    const app=await openLocalApp(t);
    const browser=await chromium.launch({executablePath:process.env.POSTCANNON_TEST_BROWSER,headless:true});
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width:390,height:850}});
    page.setDefaultTimeout(5500);
    const faults=[];
    page.on('pageerror',e=>faults.push(e.message));
    await page.route('**/*',route=>new URL(route.request().url()).origin===app.base ? route.continue() : route.abort());
    await page.goto(app.base+'/#compose');
    await page.locator('#draft-title').fill('Sponsor');
    await page.locator('#composer [name=caption]').fill('Our demonstration');
    await page.locator('#composer [name=network][value=x]').check();
    const submit=page.locator('#composer [type=submit]');
    await submit.click();
    await page.locator('#notice').filter({hasText:'Ads & AI'}).waitFor();
    assert.equal((await app.api('/api/state')).drafts.length,1);
    const panel=page.locator('#disclosures');
    await panel.locator('[name=promotion]').selectOption('partner');
    await panel.locator('[name=ai]').selectOption('realistic');
    await panel.getByRole('button',{name:/Add/}).click();
    assert.equal(await page.locator('[name=x-caption]').inputValue(),'#ad AI-generated: Our demonstration');
    assert.equal(await page.locator('#composer [name=caption]').inputValue(),'Our demonstration');
    await panel.getByRole('checkbox').check();
    await page.locator('[name=x-caption]').fill(caption);
    assert.equal(await panel.getByRole('checkbox').isChecked(),false);
    await page.locator('#save-draft').click();
    await page.locator('#notice').filter({hasText:'Draft saved.'}).waitFor();
    await page.reload();
    await panel.getByRole('checkbox').waitFor();
    assert.equal(await panel.locator('[name=promotion]').inputValue(),'partner');
    assert.equal(await panel.getByRole('checkbox').isChecked(),false);
    await panel.getByRole('checkbox').check();
    await submit.click();
    await page.locator('#queue .policy-note').filter({hasText:'Paid Partnership'}).waitFor();
    await page.locator('#queue').getByText('Prepare in Dia').waitFor();
    await page.locator('#queue').getByText('Mark published').click();
    await page.getByRole('dialog').getByText(/Paid Partnership/).waitFor();
    await page.keyboard.press('Escape');
    await page.goto(app.base+'/#history');
    await page.locator('#history').getByText('Delivery events').click();
    await page.locator('#history').getByText(/Realistic AI media/).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    assert.deepEqual(faults,[]);
  });
