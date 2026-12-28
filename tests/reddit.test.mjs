import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createReddit, interpret } from '../reddit.mjs';
import { assessReddit } from '../public/reddit.js';
import { openLocalApp } from './harness.mjs';

const day=86400000;
const brand={promotion:'own',ai:'none',reviewed:true};
const organic={...brand,promotion:'none'};
const sample={network:'reddit',subreddit:'Demo',redditTitle:'Promo: Demo',caption:'A launch'};
const manual={subreddit:'DEMO',mode:'allow',confirmed:true,rules:'One self-promotion per 60 days',pins:'',noPins:true};
const post=(n,offset)=>({title:'Local '+n,policy:brand,mode:'schedule',due:new Date(Date.now()+offset*day).toISOString(),
  targets:[{...sample,caption:'A different launch '+n,redditTitle:'Promo: Launch '+n}]});

test('Dia transfer only returns a matching local preview and never records a review',async()=>{
  let calls=0;
  const ctx={readJson:async req=>req.body,fail:(status)=>{throw Error(String(status))},send:(res,status,data)=>Object.assign(res,data)};
  const service=createReddit(ctx,{copyRules:async name=>{
    calls++;
    if(name!=='demo') throw Error('private browser error');
    return 'No self-promotion';
  }});
  const res={};
  const run=(subreddit,origin='http://localhost:4376')=>service.route({method:'POST',body:{subreddit},headers:{origin,host:'localhost:4376'}},res,'/api/reddit/import');
  await assert.rejects(run('demo','https://example.com'),/403/);
  await assert.rejects(run('demo/other'),/400/);
  assert.equal(calls,0);
  await assert.rejects(run('other'),/422/);
  await run('DEMO');
  assert.deepEqual(res,{subreddit:'demo',rules:'No self-promotion'});
});

test('community text separates prohibitions, conditional restrictions and numeric windows',()=>{
  for (const [text,flag] of [['No self-promotion','ban'],['Advertising prohibited','ban'],
    ['Do not promote your own business','ban'],['Self-promo only in the weekly thread','thread'],
    ['Advertising requires mod approval','approval'],['No AI-generated content','aiBan'],
    ['Promotion must follow the 10% rule','ratio']]) {
    assert.ok(interpret([{source:'Rule 1',text}]).flags.includes(flag),text);
  }
  for (const [text,count,days] of [['Self promotion limited to once every 60 days',1,60],
    ['No more than 2 promotional posts per week',2,7],['Self promo. One post every two weeks',1,14]]) {
    const report=interpret([{source:'Rule 1',text}]);
    assert.ok(!report.flags.includes('ban'));
    assert.deepEqual(report.limits,[{count,span:days*day}]);
  }
  assert.deepEqual(interpret([{text:'No politics. Self promo is fine.'}]).flags,['mentioned']);
});

test('approved lookup reads rules and stickied posts only, coalesces requests, checks age and fails closed',async()=>{
  const env={REDDIT_USER_AGENT:'local-test',REDDIT_ACCESS_TOKEN:'private-test',REDDIT_APPROVED:'true'};
  const ctx={state:{posts:[]}};
  let now=Date.now(),bad=false;
  const requests=[];
  async function request(url,opts) {
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.Authorization,'Bearer private-test');
    assert.equal(new URL(url).hostname,'oauth.reddit.com');
    requests.push(url);
    if (url.includes('/about/rules')) return Response.json({rules:[
      {short_name:'Self promotion',description:'Allowed once per 60 days.'},
      {kind:'comment',short_name:'No advertising',description:''}]});
    if (bad) return new Response('',{status:403});
    const row={id:'abc',title:'New rule',selftext:'Self promotion only in the pinned thread.',stickied:true,subreddit:'Demo'};
    return Response.json({data:{children:[{data:row},{data:{...row,stickied:false,title:'No self promotion'}}]}});
  }
  const api=createReddit(ctx,{env,request,clock:()=>now});
  await api.load('../demo');
  await createReddit(ctx,{env:{...env,REDDIT_APPROVED:'false'},request}).load('demo');
  assert.equal(requests.length,0);
  await Promise.all([api.load('Demo'),api.load('demo')]);
  await api.load('demo');
  assert.equal(requests.length,2);
  const data=api.report('demo');
  assert.equal(data.kind,'api');
  assert.deepEqual(data.pins,['abc']);
  assert.ok(data.flags.includes('thread'));
  assert.ok(!data.flags.includes('ban'));
  assert.equal(data.limits[0].span,60*day);
  assert.doesNotMatch(JSON.stringify(data),/private-test|Self promotion only/);
  assert.match(assessReddit(data,sample,brand).issue,/designated thread/);
  now+=16*60000;
  bad=true;
  await api.load('demo');
  assert.equal(api.report('demo').kind,'unknown');
  assert.equal(api.report('demo').unavailable,true);
  assert.ok(assessReddit(api.report('demo'),sample,brand).issue);
});

test('rolling windows include future conflicts, exclude canceled, self, and other communities',()=>{
  const start=Date.now();
  const rows=['published','scheduled','canceled','verify','ready'].map((status,n)=>({
    id:String(n),due:new Date(start+(n+1)*day).toISOString(),
    targets:[{...sample,status,policy:brand,publishedAt:new Date(start-day).toISOString()}]}));
  rows[3].targets[0].subreddit='other';
  const api=createReddit({state:{posts:rows}},{env:{},clock:()=>start});
  const report={...api.report('demo','4'),kind:'manual',checked:start,limits:[{count:2,span:4*day}]};
  assert.deepEqual(report.history,[{at:start-day,published:true},{at:start+2*day,published:false}]);
  assert.match(assessReddit(report,sample,brand,start).issue,/limit reached/);
  assert.equal(assessReddit(report,sample,brand,start+3*day).issue,'');
  assert.ok(assessReddit(report,sample,organic,start).issue);
  assert.equal(assessReddit(report,{...sample,redditTitle:'My tutorial'},organic,start).issue,'');
});

test('live routes enforce review, atomic queue, restart, calendar, handoff and updated pin restrictions',async t=>{
  // Replace macOS Launch Services in this isolated process. No browser
  // session, live platform, or network credentials are needed.
  const stub = `
    import child from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    import {appendFileSync} from 'node:fs';
    child.execFile=(file,args,options,done)=>{
      if (file!=='/usr/bin/open') return done(new Error('Unexpected command'));
      appendFileSync(process.env.POSTCANNON_DATA+'/launches',args.at(-1)+'\\n');
      done(null,'','');
    };
    syncBuiltinESMExports();
  `;
  const app=await openLocalApp(t,{NODE_OPTIONS:'--import=data:text/javascript;base64,'+Buffer.from(stub).toString('base64')});
  const {api}=app;
  const check=(subreddit='demo')=>api('/api/reddit/check',{subreddit});
  assert.equal((await check()).kind,'unknown');
  await api('/api/reddit/check',{subreddit:'bad/../name'},400);
  await api('/api/reddit/review',{...manual,noPins:false},400);
  await api('/api/posts',post(1,1),400);
  await api('/api/reddit/review',manual);
  const first=await api('/api/posts',post(1,1),201);
  await app.start();
  assert.equal((await check()).history.length,1);
  await api('/api/posts',{...post(2,30),allowDuplicate:true},400);
  const second=await api('/api/posts',post(3,80),201);
  await api('/api/posts/'+second.id+'/reddit/edit',{version:0,due:post(4,31).due},400);
  await api('/api/posts/'+second.id+'/reddit/edit',{version:0,due:post(4,89).due});
  await api('/api/posts/'+first.id+'/reddit/cancel',{});
  const queued=await api('/api/posts',{...post(5,0),due:'',mode:'now'},201);
  const path='/api/posts/'+queued.id+'/reddit/prepare';
  for (let i=0;i<40;i++) {
    if ((await api('/api/state')).posts[0].targets[0].status==='ready') break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  await api(path,{blank:true});
  await api(path,{});
  const launches=()=>readFileSync(join(app.directory,'launches'),'utf8').trim().split('\n');
  const [blank,prefilled]=launches();
  assert.equal(blank,'https://www.reddit.com/r/Demo/submit');
  assert.equal(new URL(prefilled).searchParams.get('title'),queued.targets[0].redditTitle);
  assert.equal(new URL(prefilled).searchParams.get('text'),queued.targets[0].caption);
  await api('/api/reddit/review',{...manual,pins:'No self-promotion',noPins:false});
  assert.match((await api(path,{blank:true},400)).error,/prohibit/);
  assert.match((await api(path,{},400)).error,/prohibit/);
  await api('/api/reddit/open',{subreddit:'../outside'},400);
  assert.equal(launches().length,2);
  await api('/api/reddit/open',{subreddit:'DeMo',url:'https://example.org',caption:'private'});
  assert.deepEqual(launches().slice(2),['https://www.reddit.com/r/demo/hot/','https://www.reddit.com/r/demo/about/rules/']);
  const draft=await api('/api/drafts',{fields:[['title','keep']]});
  const mixed={...post(6,200),draftId:draft.id,draftVersion:draft.version};
  mixed.targets.unshift({network:'x',caption:'Promo: a demo'});
  await api('/api/posts',mixed,400);
  const state=await api('/api/state');
  assert.deepEqual(state.drafts,[draft]);
  assert.equal(state.posts.length,3);
});

test('phone review keeps notes local, offers educational alternatives, and gates Dia preparation', {
  skip:!process.env.POSTCANNON_TEST_BROWSER,timeout:30000,
},async t=>{
  const app=await openLocalApp(t);
  const browser=await chromium.launch({executablePath:process.env.POSTCANNON_TEST_BROWSER,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:850}});
  page.setDefaultTimeout(6500);
  const faults=[];
  page.on('pageerror',e=>faults.push(e.message));
  await page.route('**/*',route=>new URL(route.request().url()).origin===app.base?route.continue():route.abort());
  await page.goto(app.base+'/#compose');
  await page.locator('#draft-title').fill('Promo: A video tutorial');
  await page.locator('#composer [name=caption]').fill('Making our first video');
  await page.locator('#composer [name=network][value=reddit]').check();
  await page.locator('#composer [name=reddit-subreddit]').fill('demo');
  await page.locator('#disclosures [name=promotion]').selectOption('own');
  await page.locator('#disclosures [name=ai]').selectOption('none');
  const panel=page.locator('#reddit-review');
  await panel.getByText(/Automatic lookup needs/).waitFor();
  await panel.getByText('Educational alternatives').click();
  await panel.getByText(/editing a short video/).waitFor();
  let launch;
  await page.route('**/api/reddit/open',route=>{
    launch=route.request().postDataJSON();
    return route.fulfill({json:{opened:true}});
  });
  await panel.getByRole('button',{name:'Review in Dia'}).click();
  await panel.getByText(/Check the rules and community highlights/).waitFor();
  assert.deepEqual(launch,{subreddit:'demo'});
  const notes='No more than one promo post per week. Private local note.';
  let attempts=0;
  await page.route('**/api/reddit/import',route=>route.fulfill({json:{subreddit:attempts++?'other':'demo',rules:attempts===1?notes:'Wrong community'}}));
  const transfer=panel.getByRole('button',{name:'Import rules from Dia'});
  await transfer.click();
  await panel.getByText(/Imported r\/demo/).waitFor();
  assert.equal(await panel.locator('[data-checked]').isChecked(),false);
  await transfer.click();
  await panel.getByText(/Check the subreddit in Dia/).waitFor();
  assert.equal(await panel.getByLabel('Community rules').inputValue(),notes);
  await panel.locator('[data-detected]').filter({hasText:'7 days'}).waitFor();
  await panel.locator('[data-no-pins]').check();
  await panel.locator('select').selectOption('allow');
  await panel.locator('[data-checked]').check();
  await panel.locator('[data-record]').click();
  await panel.getByText(/Promotion limits/).waitFor();
  await page.locator('#disclosures input').check();
  await page.locator('#save-draft').click();
  await page.locator('#notice').filter({hasText:'Draft saved.'}).waitFor();
  assert.doesNotMatch(JSON.stringify(await app.api('/api/state')),/Private local note/);
  await page.locator('#composer [type=submit]').click();
  await page.locator('#queue').getByText('Open blank in Dia').waitFor();
  await page.locator('#queue .reddit-result').getByText(/Manual review/).waitFor();
  assert.equal(await page.locator('#queue').getByText('Open blank in Dia').isEnabled(),true);
  await app.api('/api/reddit/review',{...manual,mode:'ban'});
  await page.locator('#queue [data-recheck]').click();
  await page.locator('#queue .reddit-result').getByText(/prohibit promotion/).waitFor();
  assert.equal(await page.locator('#queue').getByText('Open blank in Dia').isEnabled(),false);
  assert.equal(await page.locator('#queue').getByText('Prepare in Dia',{exact:true}).isEnabled(),false);
  assert.equal(await page.locator('#queue a[href*="/submit"]').count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  assert.deepEqual(faults,[]);
});

const suggestion={title:'Debugging a missing jump',body:'Record the input and physics ticks separately. Try pressing jump one tick before landing and inspect the first tick where the contact flag changes.',fit:'Rule 2 · practical debugging example.'};
test('generation honors AI restrictions, checks copy and screens history without saving',async()=>{
  let calls=0;
  const state={posts:[],drafts:[]};
  const ctx={state,readJson:async req=>req.body,fail:(_,msg)=>{throw Error(msg)},send:(res,status,data)=>Object.assign(res,data),
    generate:async({input})=>{
      calls++;
      assert.deepEqual(input,{rules:'No self-promotion',pins:'Technical posts only',topic:'physics',subreddit:'demo',restrictions:['ban','mentioned']});
      return {posts:[suggestion,{...suggestion,body:suggestion.body+' Visit https://example.com'},suggestion]};
    }};
  const service=createReddit(ctx);
  const res={};
  const run=body=>service.route({method:'POST',body:{subreddit:'demo',rules:'No self-promotion',pins:'Technical posts only',topic:'physics',...body},
    headers:{origin:'http://localhost:4376',host:'localhost:4376'}},res,'/api/reddit/generate');
  await assert.rejects(run({rules:''}),/Import/);
  await assert.rejects(run({pins:'No AI-generated content'}),/restricts AI/);
  await assert.rejects(run({banAI:true}),/restricts AI/);
  assert.equal(calls,0);
  await run();
  assert.equal(res.posts.length,1);
  assert.equal(res.filtered,2);
  assert.equal(state.drafts.length,0);
  state.drafts.push({id:'prior',fields:[['title',suggestion.title],['caption',suggestion.body],['reddit-title',res.posts[0].redditTitle]]});
  await run();
  assert.equal(res.posts.length,0);
  state.redditReviews={'r/demo':{flags:['aiBan'],limits:[],sources:[]}};
  await assert.rejects(run(),/restricts AI/);
  assert.equal(calls,2);
});

test('imported rules generate previews on demand, edits invalidate results, save opens a separate disclosed draft',{
  skip:!process.env.POSTCANNON_TEST_BROWSER,timeout:30000
},async t=>{
  const app=await openLocalApp(t);
  const browser=await chromium.launch({executablePath:process.env.POSTCANNON_TEST_BROWSER,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:850}});
  page.setDefaultTimeout(5000);
  const panel=page.locator('dialog[open] .reddit-review');
  const rules='Only technical posts. No self-promotion.';
  await page.route('**/api/reddit/import',route=>route.fulfill({json:{subreddit:'gamedev',rules}}));
  const requests=[];
  await page.route('**/api/reddit/generate',route=>{
    requests.push(route.request().postDataJSON());
    return route.fulfill({json:{posts:[{...suggestion,redditTitle:'[AI-generated] '+suggestion.title}]}});
  });
  await page.goto(app.base+'/#compose?community=gamedev');
  await panel.locator('[data-import-dia]').click();
  await panel.getByText(/Imported r/).waitFor();
  assert.equal(requests.length,0);
  await panel.locator('[data-topic]').fill('jump buffering');
  await panel.locator('[data-generate]').click();
  const save=panel.getByRole('button',{name:'Save as draft'});
  await save.waitFor();
  assert.deepEqual(requests,[{subreddit:'gamedev',rules,pins:'',topic:'jump buffering',banAI:false}]);
  assert.equal((await app.api('/api/state')).drafts.length,0);
  await panel.getByLabel('Pinned notices',{exact:true}).fill('Keep it technical.');
  assert.equal(await save.count(),0);
  await panel.locator('[data-generate]').click();
  await save.click();
  await panel.getByText(/Open draft/).click();
  await page.waitForFunction(()=>document.querySelector('#draft-title').value==='Debugging a missing jump');
  const state=await app.api('/api/state');
  assert.equal(state.posts.length,0);
  assert.equal(state.drafts.length,1);
  assert.ok(!JSON.stringify(state.drafts).includes(rules));
  assert.equal(await page.locator('#composer [name=ai]').inputValue(),'text');
  assert.equal(await page.locator('#composer [name=reddit-subreddit]').inputValue(),'gamedev');
  assert.equal(await page.locator('#composer [name=caption]').inputValue(),suggestion.body);
});
