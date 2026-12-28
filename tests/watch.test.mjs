import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, copyFileSync, symlinkSync, unlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openStore } from '../storage.mjs';
import { createWatcher, publicWatch } from '../watch.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'postcannon-watch-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'clips');
  const directory=join(dir,'app');
  const mediaDirectory=join(directory,'media');
  mkdirSync(path);
  mkdirSync(mediaDirectory,{recursive:true});
  const original=join(dir,'input.mp4');
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=red:s=160x90:r=24',
    '-t','1','-threads','1','-c:v','libx264','-pix_fmt','yuv420p',original],{timeout:10000});
  const open=()=>{
    const db=openStore(directory);
    db.state.creative??={briefs:[{id:'brief'}]};
    return {...db,directory,mediaDirectory,fail(status,message){throw Object.assign(Error(message),{status});}};
  };
  return {path,original,open};
}
test('partial copy, writer lock, simultaneous events, renamed copy and restarts yield one review draft',async t=>{
  const {path,original,open}=fixture(t);
  let ctx=open();
  let now=Date.now()+5000;
  let writer=false;
  const options={now:()=>now,settle:15000,isWriting:async()=>writer};
  let watcher=createWatcher(ctx,options);
  await watcher.configure({path,presetId:'all',briefId:'brief',includeTranscripts:true});
  const file=join(path,'Launch.mp4');
  writeFileSync(join(path,'Launch.txt'),'Original transcript');
  writeFileSync(file,readFileSync(original).subarray(0,25));
  await watcher.scan();
  now+=18000;
  await watcher.scan();
  assert.ok(publicWatch(ctx.state).error);
  assert.equal(ctx.state.drafts.length,0);
  copyFileSync(original,file);
  await watcher.scan();
  assert.equal(ctx.state.drafts.length,0);
  writer=true;
  now+=18000;
  await watcher.scan();
  assert.equal(ctx.state.drafts.length,0);
  writer=false;
  await Promise.all([watcher.scan(),watcher.scan(),watcher.scan()]);
  assert.equal(ctx.state.drafts.length,1);
  const draft=ctx.state.drafts[0];
  assert.equal(draft.fields.filter(([key])=>key==='network').length,5);
  assert.equal(draft.source.briefId,'brief');
  assert.equal(ctx.state.assets[draft.assetId].transcript.text,'Original transcript');
  assert.equal(ctx.state.posts.length,0);
  assert.equal(publicWatch(ctx.state).error,'');
  ctx.close();
  ctx=open();
  watcher=createWatcher(ctx,options);
  assert.equal(publicWatch(ctx.state).includeTranscripts,true);
  writeFileSync(join(path,'Launch.txt'),'Later revision');
  copyFileSync(file,join(path,'Duplicate.mp4'));
  symlinkSync(file,join(path,'Link.mp4'));
  await watcher.scan();
  now+=20000;
  await watcher.scan();
  assert.equal(ctx.state.drafts.length,1);
  assert.equal(ctx.state.drafts[0].id,draft.id);
  assert.equal(ctx.state.assets[draft.assetId].transcript.text,'Original transcript');
  assert.equal(ctx.state.posts.length,0);
  assert.deepEqual(readdirSync(ctx.mediaDirectory),[draft.assetId]);
  assert.deepEqual(readFileSync(original),readFileSync(file));
  ctx.close();
});
test('existing files require opt-in, disabling prevents work and unsafe folders are rejected',async t=>{
  const {path,original,open}=fixture(t);
  const ctx=open();
  const watcher=createWatcher(ctx,{settle:0,isWriting:async()=>false});
  copyFileSync(original,join(path,'Before.mp4'));
  await assert.rejects(watcher.configure({path:ctx.mediaDirectory,presetId:'text'}),{status:400});
  await watcher.configure({path,presetId:'short-video'});
  await watcher.scan();await watcher.scan();
  assert.equal(ctx.state.drafts.length,0);
  await watcher.configure({path,presetId:'short-video',includeExisting:true});
  await watcher.scan();await watcher.scan();
  assert.equal(ctx.state.drafts.length,1);
  assert.deepEqual(ctx.state.drafts[0].fields.filter(pair=>pair[0]==='network').map(pair=>pair[1]),['instagram','tiktok']);
  await watcher.configure({enabled:false});
  assert.equal(publicWatch(ctx.state).enabled,false);
  ctx.close();
});

test('sidecars require opt-in, a unique matching name and a stable bounded UTF-8 regular file', async t => {
  const root = mkdtempSync(join(tmpdir(), 'postcannon-sidecars-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'drop');
  const directory = join(root, 'storage');
  const mediaDirectory = join(directory, 'media');
  mkdirSync(path);
  mkdirSync(mediaDirectory, { recursive: true });
  const state = { assets: {}, drafts: [], posts: [], creative: { briefs: [] } };
  const ctx = { state, directory, mediaDirectory, save() {}, fail(status, message) { throw Error(message); } };
  const external = join(root, 'outside.txt');
  writeFileSync(external, 'must stay outside');
  const watcher = createWatcher(ctx, {
    settle: 0, now: () => Date.now() + 1000,
    isWriting: async file => {
      if (file.endsWith('swap.txt')) {
        unlinkSync(file);
        symlinkSync(external, file);
      }
      return file.endsWith('busy.txt');
    },
    async ingest(stream, clip) {
      for await (const _ of stream) { /* tiny stand-in clips keep this test focused on sidecars */ }
      return { id: clip.name, type: clip.type, sha256: clip.name };
    },
  });
  await watcher.configure({ path, presetId: 'all' });
  async function drop(name) {
    writeFileSync(join(path, name + '.mp4'), name);
    const before = state.drafts.length;
    await watcher.scan();
    await watcher.scan();
    assert.equal(state.drafts.length, before + 1);
    assert.equal(state.posts.length, 0);
    const draft = state.drafts[0];
    assert.equal(draft.source.filename, name + '.mp4');
    assert.ok(!JSON.stringify(draft).includes(path));
    return { transcript: state.assets[draft.assetId].transcript, issue: state.watch.recent[0].transcriptIssue };
  }
  writeFileSync(join(path, 'off.txt'), 'ignored');
  assert.equal((await drop('off')).transcript, undefined);
  assert.equal(publicWatch(state).includeTranscripts, false);
  await watcher.configure({ path, presetId: 'all', includeTranscripts: true });
  writeFileSync(join(path, 'talk.1.TXT'), '  First sentence.  ');
  writeFileSync(join(path, 'talk.2.srt'), '1\n00:00:00,000 --> 00:00:01,000\nSecond sentence.\n');
  writeFileSync(join(path, 'talk.3.vtt'), 'WEBVTT\n\n00:00.000 --> 00:01.000\n<b>Third</b> sentence.\n');
  for (const [index, word] of ['First', 'Second', 'Third'].entries()) {
    const { transcript, issue } = await drop('talk.' + (index + 1));
    assert.equal(transcript.text, word + ' sentence.');
    assert.ok(Date.parse(transcript.updatedAt));
    assert.equal(issue, undefined);
  }
  writeFileSync(join(path, 'missing-extra.txt'), 'wrong basename');
  symlinkSync(external, join(path, 'linked.txt'));
  mkdirSync(join(path, 'directory.txt'));
  writeFileSync(join(path, 'malformed.txt'), Buffer.from([0xff, 0xfe, 0x41]));
  writeFileSync(join(path, 'invalid.srt'), 'no cues');
  writeFileSync(join(path, 'busy.txt'), 'not finished');
  writeFileSync(join(path, 'swap.txt'), 'regular file before opening');
  writeFileSync(join(path, 'oversize.txt'), Buffer.alloc(1000001));
  writeFileSync(join(path, 'multiple.txt'), 'first');
  writeFileSync(join(path, 'multiple.vtt'), 'second');
  for (const [name, reason] of Object.entries({
    missing: /No matching/, linked: /regular file/, directory: /regular file/, busy: /changing/, swap: /unreadable/,
    invalid: /No transcript text/, malformed: /UTF-8/, oversize: /1 MB/, multiple: /Multiple matching/,
  })) {
    const { transcript, issue } = await drop(name);
    assert.equal(transcript, undefined);
    assert.match(issue, reason);
    assert.ok(!issue.includes(path));
  }
  assert.ok(!JSON.stringify(state).includes('must stay outside'));
  assert.equal(publicWatch(state).includeTranscripts, true);
  const count = state.drafts.length;
  await watcher.scan();
  assert.equal(state.drafts.length, count);
});
