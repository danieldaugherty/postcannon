import { constants } from 'node:fs';
import { open, lstat, readdir, realpath, unlink } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { importMedia, maxUpload } from './assets.mjs';
import { saveDraft } from './drafts.mjs';
import { presetsFor, presetFields } from './presets.mjs';
import { parseTranscript } from './transcript.mjs';

const command = promisify(execFile);
const types = { '.mp4':'video/mp4', '.mov':'video/quicktime', '.webm':'video/webm' };
const digest = value => createHash('sha256').update(value).digest('hex');

async function chooseFolder() {
  if (process.platform !== 'darwin') return null;
  try {
    const { stdout } = await command('/usr/bin/osascript', ['-e',
      'POSIX path of (choose folder with prompt "Choose a folder of finished PostCannon videos")'],
      { timeout:120000, maxBuffer:16384 });
    return stdout.trim();
  } catch (error) {
    if (error.stderr?.includes('-128')) return null;
    throw Object.assign(new Error('Could not open the folder picker. Paste a folder path instead.'), { status:400 });
  }
}

function fileKey(stats) {
  return [stats.dev,stats.ino,stats.size,stats.mtimeMs,stats.ctimeMs].join(':');
}

const transcriptLimit = 1_000_000;
// Sidecars are a one-time import. A missing or changing transcript must never
// block the clip, duplicate its draft or overwrite later edits in the library.
async function sidecar(folder, videoName, isWriting) {
  const stem = basename(videoName, extname(videoName));
  const unreadable = { issue: 'Transcript unreadable. Import a complete UTF-8 file in Compose.' };
  const changing = { issue: 'Transcript still changing. Import it in Compose when finished.' };
  let handle;
  try {
    if (await realpath(folder) !== folder) return unreadable;
    const matches = (await readdir(folder)).filter(name =>
      /\.(txt|vtt|srt)$/i.test(name) && basename(name, extname(name)) === stem);
    if (!matches.length) return { issue: 'No matching transcript. Import a file or paste the text in Compose.' };
    if (matches.length > 1) return { issue: 'Multiple matching transcripts. Choose one in Compose.' };
    const [name] = matches;
    const file = join(folder, name);
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) {
      return { issue: 'Transcript must be a regular file. Links and folders are skipped.' };
    }
    if (info.size > transcriptLimit) return { issue: 'Transcript exceeds 1 MB. Import a shorter file in Compose.' };
    if (await isWriting(file)) return changing;
    // A replacement between lstat and open must not redirect a read or make
    // the watcher block on a FIFO. Bound the read even if the file grows.
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const key = fileKey(info);
    if (fileKey(await handle.stat()) !== key || await realpath(folder) !== folder) return changing;
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) return changing;
      offset += bytesRead;
    }
    if (fileKey(await handle.stat()) !== key || fileKey(await lstat(file)) !== key ||
        await realpath(folder) !== folder) return changing;
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const text = parseTranscript(raw, name);
    return { transcript: { text, updatedAt: new Date().toISOString() } };
  } catch (error) {
    // Avoid exposing the absolute path in an OS error or storing file contents in diagnostics.
    return error.status === 400 || error.status === 413 ? { issue: error.message } : unreadable;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function clips(path) {
  const files = [];
  const folder = await realpath(path);
  if (folder !== path) throw new Error('Folder moved. Select it again.');
  const entries = await readdir(path, {withFileTypes:true});
  for (const entry of entries) {
    const name = entry.name;
    const type = types[extname(name).toLowerCase()];
    if (!entry.isFile() || !type || name.startsWith('.') || /\.(partial|part|tmp|crdownload)\./i.test(name)) continue;
    const file = join(path, name);
    const info = await lstat(file).catch(()=>null);
    if (!info?.isFile() || info.isSymbolicLink()) continue;
    files.push({file, type, name, size:info.size, modified:info.mtimeMs, key:fileKey(info)});
  }
  return files.sort((a,b)=>a.modified-b.modified || a.name.localeCompare(b.name,undefined,{numeric:true}));
}

async function writing(path) {
  if (process.platform !== 'darwin') return false;
  try {
    const {stdout} = await command('/usr/sbin/lsof', ['-Fa', '--', path], {timeout:3000, maxBuffer:64*1024});
    return /^a[wu]/m.test(stdout);
  } catch (error) {
    // lsof returns 1 when the file is not open.
    return Boolean(error.killed);
  }
}

export function publicWatch(state) {
  if (!state.watch) return {enabled:false, includeTranscripts:false, recent:[]};
  const {path, presetId, briefId, enabled, recent, error, includeExisting} = state.watch;
  return {path,presetId,briefId,enabled,recent,error,includeExisting,includeTranscripts:state.watch.includeTranscripts===true};
}

export function createWatcher(ctx, { now=Date.now, settle=15000, isWriting=writing, ingest=importMedia }={}) {
  const {state,fail,save}=ctx;
  let scanning;
  const observations = new Map();
  async function configure(input) {
    if (input.enabled === false) {
      if (state.watch) {
        state.watch.enabled=false;
        state.watch.id=randomUUID();
        observations.clear();
        save();
      }
      return publicWatch(state);
    }
    const raw = typeof input.path==='string' ? input.path.trim().replace(/^~\//,homedir()+'/') : '';
    if (!isAbsolute(raw) || raw.includes('\0')) fail(400,'Choose a folder or paste an absolute path.');
    const path=await realpath(raw).catch(()=>null);
    const storage=await realpath(ctx.directory);
    if (!path || path==='/' || path===storage || path.startsWith(storage+sep)) {
      fail(400,'Choose a readable folder outside PostCannon storage.');
    }
    const files=await clips(path).catch(()=>null);
    if (!files) fail(400,'Cannot read this folder. Check its location and permissions.');
    const preset=presetsFor(state).find(item=>item.id===input.presetId);
    if (!preset) fail(400,'Choose an existing destination preset.');
    const briefId=input.briefId || null;
    if (briefId && !state.creative.briefs.some(brief=>brief.id===briefId)) fail(400,'Choose an existing campaign.');
    const existing=state.watch?.path===path ? state.watch : null;
    const includeExisting=Boolean(input.includeExisting);
    const seen=existing?.seen ?? {};
    if (!includeExisting) for (const file of files) seen[file.key] ??= 'skip';
    else for (const key of Object.keys(seen)) if (seen[key]==='skip') delete seen[key];
    state.watch={id:randomUUID(),path,presetId:preset.id,briefId,enabled:true,seen,includeExisting,
      includeTranscripts:input.includeTranscripts===true,
      recent:existing?.recent ?? [],error:''};
    observations.clear();
    save();
    return publicWatch(state);
  }
  async function importOne(watch,clip) {
    const handle=await open(clip.file, constants.O_RDONLY | constants.O_NOFOLLOW);
    let asset;
    try {
      if (fileKey(await handle.stat())!==clip.key) return;
      const stream=handle.createReadStream({autoClose:false});
      asset=await ingest(stream,clip,ctx);
      const after=await lstat(clip.file);
      if (state.watch!==watch || !watch.enabled || fileKey(after)!==clip.key ||
          fileKey(await handle.stat())!==clip.key || await isWriting(clip.file)) return;
      if (state.watch!==watch || !watch.enabled) return;
      const stamp=digest(watch.path+'\0'+asset.sha256);
      const receipt=state.watchReceipts?.[stamp];
      if (receipt) {
        watch.seen[clip.key]=receipt;
        save();
        return;
      }
      let transcriptIssue;
      if (watch.includeTranscripts) {
        const result = await sidecar(watch.path, clip.name, isWriting);
        const current = await lstat(clip.file);
        if (state.watch !== watch || !watch.enabled || fileKey(current) !== clip.key) return;
        if (result.transcript) asset.transcript = result.transcript;
        transcriptIssue = result.issue;
      }
      const preset=presetsFor(state).find(item=>item.id===watch.presetId);
      if (!preset) fail(400,'Update the watched folder to use an existing preset.');
      if (watch.briefId && !state.creative.briefs.some(item=>item.id===watch.briefId)) {
        fail(400,'Update the watched folder to use an existing campaign.');
      }
      const title=basename(clip.name,extname(clip.name)).trim().slice(0,120) || 'New video';
      const source={type:'watch',presetId:preset.id,briefId:watch.briefId,filename:clip.name};
      asset.briefId=watch.briefId;
      state.assets[asset.id]=asset;
      const draft=saveDraft(state,{assetId:asset.id,fields:[['title',title],...presetFields(preset)],source});
      watch.seen[clip.key]=draft.id;
      state.watchReceipts ??= {};
      state.watchReceipts[stamp]=draft.id;
      watch.recent=[{id:draft.id, name:clip.name, assetId:asset.id, importedAt:draft.updatedAt,
        ...(transcriptIssue && {transcriptIssue})},...watch.recent].slice(0,50);
      watch.error='';
      save();
    } finally {
      await handle.close().catch(()=>{});
      if (asset && !state.assets[asset.id]) await unlink(resolve(ctx.mediaDirectory,asset.id)).catch(()=>{});
      observations.delete(clip.key);
    }
  }
  function warn(watch,message) {
    if (state.watch===watch && watch.enabled && watch.error!==message) { watch.error=message; save(); }
  }
  async function check() {
    const watch=state.watch;
    if (!watch?.enabled) return;
    let list;
    try { list=await clips(watch.path); }
    catch { warn(watch,'Folder unavailable. Check the location and macOS permissions.');return; }
    if (state.watch!==watch || !watch.enabled) return;
    let chosen;
    let problem='';
    const present=new Set();
    for (const clip of list) {
      if (watch.seen[clip.key] || !clip.size) continue;
      if (clip.size>maxUpload) {problem=clip.name+' exceeds 2 GiB.';continue;}
      present.add(clip.key);
      const item=observations.get(clip.key);
      if (!item) { observations.set(clip.key,{since:now()}); continue; }
      if (item.error) problem=item.error;
      if (!chosen && now()-Math.max(item.since,clip.modified)>=settle && now()>=(item.retry??0)) chosen=clip;
    }
    for (const key of observations.keys()) if (!present.has(key)) observations.delete(key);
    warn(watch,problem);
    if (!chosen || await isWriting(chosen.file) || state.watch!==watch || !watch.enabled) return;
    try { await importOne(watch,chosen); }
    catch (error) {
      const message=chosen.name+' · '+(error.status ? error.message : 'Waiting for a complete, readable file.');
      observations.set(chosen.key,{since:now(),error:message,retry:now()+60000});
      warn(watch,message);
    }
  }
  function scan() {
    if (!scanning) scanning=check().finally(()=>{scanning=undefined;});
    return scanning;
  }
  async function route(req,res,path) {
    if (req.method!=='POST' || !['/api/watch','/api/watch/choose','/api/watch/scan'].includes(path)) return false;
    if (req.headers.origin!=='http://'+req.headers.host) fail(403,'Use PostCannon on this Mac.');
    const input=await ctx.readJson(req);
    if (path==='/api/watch/choose') ctx.send(res,200,{path:await chooseFolder()});
    else {
      if (path==='/api/watch') await configure(input);
      await scan();
      ctx.send(res,200,publicWatch(state));
    }
    return true;
  }
  return {configure,scan,route};
}
