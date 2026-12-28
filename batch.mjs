import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { presetsFor, presetFields } from './presets.mjs';
import { importMedia, maxUpload } from './assets.mjs';
import { saveDraft, consumeDraft } from './drafts.mjs';
import { findDuplicates } from './duplicates.mjs';
import { checkTarget } from './public/media.js';

const minute=60000;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const importing=new Set();
const kinds=new Set(['video/mp4','video/quicktime','video/webm']);

function fail(status,message) { throw Object.assign(new Error(message),{status}); }
function time(value) {
  if (typeof value!=='string' || !/(Z|[+-]\d\d:\d\d)$/i.test(value) ||
      !Number.isFinite(Date.parse(value)) || Date.parse(value)<=Date.now()) fail(400,'Choose a future time.');
  return Date.parse(value);
}
function existingSlots(posts) {
  const slots=new Set();
  for (const post of posts) for (const target of post.targets) {
    if (!['canceled','failed'].includes(target.status)) slots.add(Math.floor(Date.parse(target.due??post.due)/minute));
  }
  return slots;
}
export function planSlots(posts,count,start,minutes) {
  const slots=existingSlots(posts);
  if (!Number.isInteger(minutes) || minutes<1 || minutes>60*24*30) fail(400,'Use intervals from 1 minute to 30 days.');
  let slot=Math.floor(time(start)/minute);
  if (slot*minute<=Date.now()) slot++;
  return Array.from({length:count},()=>{
    while (slots.has(slot)) slot+=minutes;
    const value=new Date(slot*minute).toISOString();
    slot+=minutes;
    return value;
  });
}
function createBatch(input,state) {
  if (typeof input.id!=='string' || !uuid.test(input.id)) fail(400,'Invalid import ID.');
  const preset=presetsFor(state).find(p=>p.id===input.presetId);
  if (!preset) fail(400,'Choose a destination preset.');
  const files=input.files;
  if (!Array.isArray(files) || !files.length || files.length>50) fail(400,'Choose 1–50 videos.');
  const briefId=input.briefId||null;
  if (briefId && !state.creative.briefs.some(b=>b.id===briefId)) fail(400,'Choose an existing campaign.');
  const timeZone=input.timeZone;
  try {
    if (typeof timeZone!=='string' || timeZone.length>100) throw Error();
    new Intl.DateTimeFormat(undefined,{timeZone});
  } catch { fail(400,'Choose a valid time zone.'); }
  const times=planSlots(state.posts,files.length,input.start,input.minutes);
  const items=files.map((file,index)=>{
    if (!file || typeof file.name!=='string' || !file.name.trim() || file.name.length>255 || /[\/\\\0]/.test(file.name) ||
        !Number.isSafeInteger(file.size) || file.size<1 || !Number.isSafeInteger(file.lastModified)) {
      fail(400,'Check the file names and sizes.');
    }
    const {name,size,lastModified}=file;
    return { id:randomUUID(), name, size, lastModified, due:times[index], position:index+1 };
  });
  return { id:input.id, items, preset, briefId, timeZone, minutes:input.minutes, createdAt:new Date().toISOString() };
}

export function batchList(state) {
  const queued=new Set(state.posts.map(p=>p.draftId).filter(Boolean));
  return (state.batches??[]).map(b=>({
    id:b.id,createdAt:b.createdAt,first:b.items[0].name,count:b.items.length,
    queued:b.items.filter(item=>queued.has(item.id)).length,preset:b.preset.name,
  }));
}

function readAssignments(value) {
  if (!value) return {};
  try { return JSON.parse(value)??{}; } catch { return {}; }
}
function requestFor(batch,item,draft) {
  const fields=new Map(draft.fields);
  const versions=readAssignments(fields.get('videoVersions'));
  const covers=readAssignments(fields.get('videoCovers'));
  const targets=draft.fields.filter(([key])=>key==='network').map(([,network])=>{
    const assetId=versions.sourceId===draft.assetId?versions[network]:undefined;
    const frame=covers.masterId===draft.assetId?covers.choices?.[network]:undefined;
    return { network, caption:fields.get(network+'-caption')?.trim() || fields.get('caption') || '',
      subreddit:fields.get('reddit-subreddit'),redditTitle:fields.get('reddit-title'),flair:fields.get('reddit-flair'),
      alt:fields.get('alt'),assetId,coverId:frame && frame.sourceId===(assetId??draft.assetId)?frame.coverId:undefined };
  });
  return { title:fields.get('title')??'',assetId:draft.assetId,mode:'schedule',due:item.due,timeZone:batch.timeZone,
    draftId:draft.id,draftVersion:draft.version,targets };
}

function review(ctx,batch,selected,policy) {
  const {state}=ctx;
  const slots=existingSlots(state.posts);
  const approved=[];
  const postsByDraft=new Map(state.posts.map(p=>[p.draftId,p]));
  const draftsById=new Map(state.drafts.map(d=>[d.id,d]));
  const rows=batch.items.map(item=>{
    const post=postsByDraft.get(item.id);
    if (post) return {...item,status:'queued',postId:post.id,title:post.title};
    const draft=draftsById.get(item.id);
    if (!draft) return {...item,status:'pending'};
    const request=requestFor(batch,item,draft);
    const instagram=request.targets.find(target=>target.network==='instagram');
    if (instagram) instagram.delivery=state.instagramDelivery??'direct';
    const errors=[];
    const warnings=[];
    const slot=Math.floor(Date.parse(item.due)/minute);
    if (slots.has(slot)) errors.push('This minute is occupied. Change the time.');
    const entries=request.targets;
    let candidate;
    // A preview can never be committed. Rebuild selected rows with the
    // declaration from the final review before consuming any batch draft.
    const preview = !selected?.has(item.id);
    const fields = new Map(draft.fields);
    const conflict = !preview && ['promotion','ai'].some(k=>fields.get(k) && fields.get(k)!==policy?.[k]);
    if (conflict) errors.push('Draft disclosures differ. Schedule separately or update in Compose.');
    try { candidate=ctx.createPost({...request,policy},preview); }
    catch (error) {
      if (!error.status) throw error;
      errors.push(error.message);
    }
    for (const target of entries) {
      const asset=state.assets[target.assetId??request.assetId];
      const report=checkTarget(target,asset);
      for (const warning of report.warnings) warnings.push(report.label+' · '+warning);
    }
    if (candidate && !preview) {
      try { ctx.reddit?.enforce(candidate,undefined,approved.map(row=>row.post)); }
      catch (error) { if (!error.status) throw error; errors.push(error.message); }
    }
    if (candidate) {
      const prior=findDuplicates({...state,posts:[...state.posts,...approved.map(a=>a.post)]},candidate);
      if (prior.length) errors.push('Matches '+prior[0].title+'. Review reuse individually in Compose.');
    }
    if (!errors.length && (!selected || selected.has(item.id))) {
      approved.push({post:candidate,request,draft});
      slots.add(slot);
    }
    return { ...item, status:errors.length?'exception':'ready', errors,warnings, draftVersion:draft.version,
      promotion:fields.get('promotion'),ai:fields.get('ai'),title:request.title, caption:new Map(draft.fields).get('caption')??'', assetId:draft.assetId,
      instagramDelivery:instagram?.delivery,
      channels:entries.map(entry=>({...entry,redditTitle:entry.redditTitle||request.title,assetId:entry.assetId??draft.assetId})) };
  });
  return {view:{...batch,items:rows},approved};
}

async function upload(ctx,batch,item,req) {
  const {state,save}=ctx;
  if (importing.has(item.id)) fail(409,'This clip is already importing.');
  if (state.drafts.some(d=>d.id===item.id) || state.posts.some(p=>p.draftId===item.id)) {
    req.resume();
    return;
  }
  const type=req.headers['content-type'];
  const name=encodeURIComponent(item.name);
  if (!kinds.has(type)) fail(415,'Choose an MP4, MOV or WebM clip.');
  if (item.size>maxUpload) fail(413,'This clip exceeds 2 GiB.');
  if (req.headers['x-file-name']!==name || Number(req.headers['content-length'])!==item.size ||
    Number(req.headers['x-file-modified'])!==item.lastModified) fail(409,'Select the original file to retry this row.');
  importing.add(item.id);
  let asset;
  try {
    asset=await importMedia(req,{name:item.name,type,size:item.size},ctx);
    const title=item.name.replace(/\.[^.]+$/,'').trim().slice(0,120)||'Clip '+item.position;
    asset.briefId=batch.briefId;
    state.assets[asset.id]=asset;
    saveDraft(state,{clientId:item.id,assetId:asset.id,fields:[['title',title],...presetFields(batch.preset)],
      source:{type:'batch',batchId:batch.id,position:item.position,briefId:batch.briefId,presetId:batch.preset.id}});
    delete item.error;
    save();
  } catch (error) {
    if (asset && !state.drafts.some(d=>d.id===item.id)) {
      delete state.assets[asset.id];
      await unlink(join(ctx.mediaDirectory,asset.id)).catch(()=>{});
    }
    item.error=error.status?error.message:'Upload interrupted. Reselect the file to retry.';
    save();
    throw error;
  } finally { importing.delete(item.id); }
}

function changeItem(ctx,batch,input) {
  const item=batch.items.find(i=>i.id===input.id);
  const draft=ctx.state.drafts.find(d=>d.id===item?.id);
  if (!item||!draft || item.due!==input.previousDue || draft.version!==input.draftVersion) fail(409,'Refresh this batch before editing.');
  const due=new Date(time(input.due)).toISOString();
  if (typeof input.title!=='string'||!input.title.trim()||input.title.length>120||
      typeof input.caption!=='string'||input.caption.length>3000) fail(400,'Enter a title and check the caption length.');
  const fields=draft.fields.filter(([k])=>!['title','caption'].includes(k));
  fields.push(['title',input.title.trim()],['caption',input.caption]);
  saveDraft(ctx.state,{id:draft.id,version:draft.version,assetId:draft.assetId,fields});
  item.due=due;
  ctx.save();
}

function schedule(ctx,batch,input) {
  if (input.confirm!==true || !Array.isArray(input.items) || !input.items.length ||
      input.items.length>batch.items.length) fail(400,'Confirm the deliveries you want to schedule.');
  const selected=new Map(input.items.map(item=>[item?.id,item]));
  if (selected.size!==input.items.length || [...selected.keys()].some(id=>!batch.items.some(item=>item.id===id))) {
    fail(400,'Choose distinct clips in this batch.');
  }
  const {view,approved}=review(ctx,batch,selected,input.policy);
  for (const item of view.items) {
    if (!selected.has(item.id)||item.status==='queued') continue;
    const expected=selected.get(item.id);
    if (item.errors?.length) fail(409,item.name+' · '+item.errors[0]);
    if (item.status!=='ready' || expected.draftVersion!==item.draftVersion || expected.due!==item.due ||
        expected.instagramDelivery!==item.instagramDelivery) {
      fail(409,'This batch changed or a time is occupied. Review the preview again.');
    }
  }
  if (!approved.length) return;
  for (const {post,request,draft} of approved) {
    consumeDraft(ctx.state,request);
    post.draftId=draft.id;
    post.source=draft.source;
  }
  ctx.state.posts.unshift(...approved.map(row=>row.post));
  ctx.save();
}

export async function route(req,res,path,ctx) {
  if (!path.startsWith('/api/batches')) return false;
  const {state,send,readJson,save}=ctx;
  const match=path.match(/^\/api\/batches(?:\/([a-f\d-]{36})(?:\/(edit|schedule|[a-f\d-]{36}))?)?$/);
  if (!match) return false;
  const [,id,op]=match;
  if (req.method==='POST' && req.headers.origin!=='http://'+req.headers.host) fail(403,'Use Import videos on this Mac.');
  if (!id && req.method==='POST') {
    const input=await readJson(req);
    state.batches??=[];
    const existing=state.batches.find(b=>b.id===input.id);
    const batch=existing??createBatch(input,state);
    if (!existing) { state.batches.unshift(batch);save(); }
    send(res,200,review(ctx,batch).view);
    return true;
  }
  const batch=state.batches?.find(item=>item.id===id);
  if (!batch) fail(404,'Batch not found.');
  if (req.method==='POST' && op) {
    if (op==='edit') changeItem(ctx,batch,await readJson(req));
    else if (op==='schedule') {
      const input=await readJson(req);
      if (ctx.reddit && Array.isArray(input.items)) {
        const ids=new Set(input.items.map(item=>item?.id));
        const subs=new Set();
        for (const item of batch.items) {
          if (!ids.has(item.id)) continue;
          const draft=state.drafts.find(d=>d.id===item.id);
          if (draft) subs.add(requestFor(batch,item,draft).targets.find(t=>t.network==='reddit')?.subreddit);
        }
        for (const sub of subs) await ctx.reddit.load(sub);
      }
      schedule(ctx,batch,input);
    }
    else {
      const item=batch.items.find(i=>i.id===op);
      if (!item) fail(404,'Clip not found.');
      await upload(ctx,batch,item,req);
      send(res,200,{id:item.id});
      return true;
    }
  } else if (req.method!=='GET'||op) return false;
  send(res,200,review(ctx,batch).view);
  return true;
}
