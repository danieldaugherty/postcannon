import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { calendarDays } from '../public/calendar.js';
import { localInput, localTime } from '../public/time.js';
import { openLocalApp } from './harness.mjs';

process.env.TZ='America/Chicago';
test('invalid delivery instructions never fall through to immediate publication or consume a draft', async t => {
  const app = await openLocalApp(t);
  const draft = await app.api('/api/drafts',{fields:[['title','Keep this draft']]});
  const post = {title:'Check timing', draftId:draft.id, draftVersion:draft.version, targets:[{network:'x', caption:'Sample'}]};
  const due = new Date(Date.now()+3600000).toISOString();
  for (const change of [
    {mode:'scheduled'}, {mode:null}, {mode:'schedule'}, {mode:'schedule',due:due.slice(0,-1)},
    {mode:'schedule',due:[]}, {mode:'schedule',due,timeZone:'Invalid/City'}, {mode:'now',due},
    {mode:'now',assetId:[]}, {targets:[{network:['x'],caption:'Invalid'}]},
    {targets:[{network:'bluesky',caption:'No credentials'}]},
  ]) {
    await app.api('/api/posts',{policy:{promotion:'none',ai:'none',reviewed:true},...post,...change},400);
  }
  const state=await app.api('/api/state');
  assert.deepEqual(state.posts,[]);
  assert.deepEqual(state.drafts,[draft]);
  const queued=await app.api('/api/posts',{policy:{promotion:'none',ai:'none',reviewed:true},...post,mode:'schedule',due,timeZone:'America/Chicago'},201);
  assert.equal(queued.timeZone,'America/Chicago');
  assert.equal(queued.due,due);
  assert.equal((await app.api('/api/state')).drafts.length,0);
});

test('opening a draft link after an interrupted edit saves the earlier draft without replacing the linked one',
  {skip:!process.env.POSTCANNON_TEST_BROWSER,timeout:20000},async t=>{
    const app = await openLocalApp(t);
    const saved = await app.api('/api/drafts',{fields:[['title','Linked draft']]});
    const browser = await chromium.launch({executablePath:process.env.POSTCANNON_TEST_BROWSER,headless:true});
    t.after(()=>browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.addInitScript(()=>{
      sessionStorage.setItem('postcannon.composer.v1',JSON.stringify({
        id:crypto.randomUUID(),dirty:true,version:null,assetId:null,fields:[['title','Unsaved edits']],
      }));
    });
    await page.goto(app.base+'/#compose?draftId='+saved.id);
    await page.waitForFunction(()=>document.querySelector('#draft-title')?.value==='Linked draft');
    const {drafts,posts}=await app.api('/api/state');
    assert.equal(drafts.length,2);
    assert.deepEqual(drafts[0].fields,[['title','Unsaved edits']]);
    assert.deepEqual(drafts[1],saved);
    assert.equal(posts.length,0);
  });

test('calendar uses local days, detects overlaps, and separates repeated daylight saving hours', ()=>{
  const first=localTime('2027-11-07T01:30','earlier').iso;
  const second=localTime('2027-11-07T01:30','later').iso;
  assert.ok(first && second && first!==second);
  assert.equal(localTime('2027-03-14T02:30').iso,null);
  const rows=[{due:first,targets:[{network:'x'},{network:'reddit'},{network:'instagram',due:second}]}];
  const days=calendarDays(rows,'2027-11-07','week');
  assert.equal(days.length,7);
  assert.deepEqual(days.at(-1).rows.map(r=>r.overlap),[1,1,0]);
  assert.equal(calendarDays(rows,'2027-11-07','day','x')[0].rows.length,1);
});
test('calendar moves one delivery, editor and queue see it, alerts navigate to the correct post',
  {skip:!process.env.POSTCANNON_TEST_BROWSER,timeout:50000},async t=>{
    const app=await openLocalApp(t);
    const browser=await chromium.launch({executablePath:process.env.POSTCANNON_TEST_BROWSER,headless:true});
    t.after(()=>browser.close());
    const page=await browser.newPage({timezoneId:'America/Chicago',viewport:{width:1300,height:800}});
    page.setDefaultTimeout(5000);
    await page.addInitScript(()=>{
      window.Notification = class {
        static permission = localStorage.getItem('postcannon.alerts') ? 'granted' : 'default';
        static async requestPermission() { return this.permission='granted'; }
        constructor(title,options) {
          const log=JSON.parse(sessionStorage.getItem('test-alerts')??'[]');
          sessionStorage.setItem('test-alerts',JSON.stringify([...log,{title,...options}]));
        }
      };
    });
    const faults=[];
    page.on('pageerror',e=>faults.push(e.message));
    page.on('response',r=>{if (r.status()>=400 && !r.url().includes('/api/')) faults.push(r.status()+' '+r.url());});
    const due=new Date(Date.now()+86400000);
    due.setHours(14,0,0,0);
    const post=await app.api('/api/posts',{policy:{promotion:'none',ai:'none',reviewed:true},title:'Bicycle launch',mode:'schedule',due:due.toISOString(),
      targets:[{network:'x',caption:'Test'}, {network:'reddit',caption:'Test',subreddit:'cycling'}]},201);
    const date=localInput(due).slice(0,10);
    await page.goto(app.base+'/#calendar?date='+date);
    await page.locator('.calendar-card').first().waitFor();
    assert.equal(await page.locator('.overlap').count(),2);
    await page.locator('[aria-label="Filter calendar by network"]').selectOption('x');
    assert.equal(await page.locator('.calendar-card').count(),1);
    await page.getByRole('button',{name:'Day',exact:true}).click();
    await page.getByRole('button',{name:'Move',exact:true}).click();
    const newTime=date+'T16:25';
    await page.locator('#calendar dialog input').fill(newTime);
    await page.locator('#calendar dialog .primary').click();
    await page.locator('#calendar dialog').waitFor({state:'hidden'});
    await page.getByRole('link',{name:/Queue/}).click();
    await page.locator('#queue .delivery-header').filter({hasText:/4:25/}).waitFor();
    const result=(await app.api('/api/state')).posts[0];
    assert.equal(result.targets[0].due,localTime(newTime).iso);
    assert.equal(result.targets[1].due??result.due,due.toISOString());
    await page.locator('#queue').getByText('Edit or reschedule').first().click();
    await page.locator('#editor').waitFor();
    assert.equal(await page.locator('#editor [type=datetime-local]').inputValue(),newTime);
    await page.keyboard.press('Escape');
    await app.api('/api/posts/'+post.id+'/x/edit',{version:0,due:due.toISOString()},409);
    const manual=await app.api('/api/posts',{policy:{promotion:'none',ai:'none',reviewed:true},title:'Review this',targets:[{network:'x',caption:'Unrelated'}]},201);
    await app.start();
    await page.reload();
    await page.getByRole('button',{name:'Notifications',exact:true}).click();
    await page.locator('.alert-row').filter({hasText:'Review this'}).waitFor();
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('test-alerts')),null);
    await page.getByRole('button',{name:'Enable desktop alerts'}).click();
    await page.waitForFunction(()=>sessionStorage.getItem('test-alerts')!==null);
    await page.reload();
    await page.getByRole('button',{name:'Notifications',exact:true}).click();
    await page.locator('.alert-row').filter({hasText:'Review this'}).click();
    await page.locator('#post-'+manual.id+':focus').waitFor();
    const sent=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('test-alerts')));
    assert.deepEqual(sent.map(item=>item.body),['Review this']);
    await page.setViewportSize({width:390,height:820});
    for (const section of ['compose','accounts','calendar','ideas','workshop','library','queue','drafts','imports','history','analytics']) {
      await page.goto(app.base+'/#'+section);
      await page.locator('#'+section).waitFor({state:'attached'});
      await page.waitForFunction(section=>!document.getElementById(section).hidden,section);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390,section);
    }
    assert.deepEqual(faults,[]);
  });
