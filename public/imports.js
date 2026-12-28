import { mount as mountBatch } from './batch.js';
import { formatLocal } from './time.js';
import { checkTarget } from './media.js';

// Read the saved draft on each revision. A preset is only the starting point,
// so removed channels, edited captions and completed exports all change this list.
function reviewChecks(draft, state) {
  const fields = new Map(draft.fields);
  const value = key => fields.get(key)?.trim() || '';
  let versions;
  try { versions = JSON.parse(value('videoVersions') || 'null'); }
  catch { versions = null; }
  return draft.fields.filter(([key]) => key === 'network').map(([, network]) => {
    const override = versions?.sourceId === draft.assetId && versions?.[network];
    const asset = state.assets[override || draft.assetId];
    const caption = value(network + '-caption') || value('caption');
    const delivery = state.accounts?.[network]?.delivery;
    const { label, errors, warnings } = checkTarget({
      network, delivery, caption, alt: value('alt'), redditTitle: value('reddit-title') || value('title'),
    }, asset);
    if (override && (!asset || asset.sourceId !== draft.assetId)) {
      errors.splice(0, errors.length, 'Wait for the export or choose the original in Video versions.');
    }
    if (network === 'reddit' && !/^[a-zA-Z0-9_]{2,21}$/.test(value('reddit-subreddit'))) {
      errors.push('Enter a subreddit without r/.');
    }
    if (['instagram','bluesky'].includes(network) && delivery !== 'dia' && !state.configured?.[network]) {
      errors.push('Connect the account before scheduling.');
    }
    return { label:delivery === 'dia' ? label + ' · Review in Dia' : label, errors, warnings, caption };
  });
}

export function mount(root, api) {
  const {element,icon,navigate,notify}=api;
  const watch=element('section',null,'panel import-watch');
  watch.innerHTML=`
    <header><div><h2>Watched folder</h2><p class="muted">Each finished video creates one draft. Review the selected destinations before publishing.</p></div>
      <span class="status">Off</span></header>
    <form>
      <label>Local folder
        <span class="path-picker"><input name="path" type="text" placeholder="~/Movies/Ready" required autocomplete="off">
          <button type="button" data-picker>Choose folder</button></span>
      </label>
      <div class="import-pair">
        <label>Destination preset<select name="presetId"></select></label>
        <label>Campaign<select name="briefId"></select></label>
      </div>
      <label class="import-check"><input type="checkbox" name="includeTranscripts" aria-describedby="import-sidecar"> Import a matching transcript</label>
      <small id="import-sidecar">Place one UTF-8 .txt, .vtt or .srt file beside the video with the same name, for example Launch.mp4 and Launch.vtt. Up to 1 MB and 100,000 text characters. Captions are generated only when you ask in Compose.</small>
      <label class="import-check"><input type="checkbox" name="includeExisting"> Include existing videos in this folder</label>
      <small>MP4, MOV or WebM · up to 2 GiB each. Files must stay unchanged for 15 seconds. Identical copies are skipped.</small>
      <div class="actions">
        <button class="primary" type="submit">Start watching</button>
        <button type="button" data-stop hidden>Stop watching</button>
        <button type="button" data-scan hidden>Check now</button>
      </div>
      <p class="error" role="alert"></p>
    </form>
    <div class="import-recent"></div>`;
  const batchPanel=element('section');
  root.append(watch,batchPanel);
  const batch=mountBatch(batchPanel,api);
  const form=watch.querySelector('form');
  const find=selector=>watch.querySelector(selector);
  const {path,presetId,briefId,includeExisting,includeTranscripts}=form.elements;
  const alert=find('.error');
  const picker=find('[data-picker]');
  const start=find('[type=submit]');
  const stop=find('[data-stop]');
  const scan=find('[data-scan]');
  const badge=find('.status');
  picker.prepend(icon('folder-open'));
  let dirty=false;
  let busy=false;
  let last;
  let latest;
  function options(select,items,selected) {
    select.replaceChildren(...items.map(item=>new Option(item.name,item.id)));
    if (items.some(item=>item.id===selected)) select.value=selected;
  }
  function addReview(details, item, draft, state) {
    const checks = reviewChecks(draft, state);
    const count = checks.length;
    const written = checks.filter(check => check.caption).length;
    const attached = state.assets[draft.assetId]?.transcript;
    const transcript = attached ? 'Transcript saved' : item.transcriptIssue || 'No transcript attached';
    const outstanding = checks.filter(check => check.errors.length);
    details.append(element('small', transcript, !attached && item.transcriptIssue ? 'import-issue' : 'muted'));
    if (!count) {
      details.append(element('small', 'Select destinations in Compose.', 'import-issue'));
      return;
    }
    const review = element('details', null, 'import-checks');
    const summary = element('summary', count + (count === 1 ? ' preview' : ' previews') +
      ' · ' + written + ' of ' + count + ' captions' +
      (outstanding.length ? ' · Check ' + outstanding.map(check => check.label).join(', ') : ''));
    const list = element('ul');
    for (const { label, errors, warnings } of checks) {
      const line = element('li');
      line.append(element('strong', label), ' · ' + ([...errors, ...warnings].join(' ') || 'Ready for review.'));
      list.append(line);
    }
    review.append(summary, list);
    if (outstanding.length) review.append(element('small', 'Open the draft to create compatible exports in Video versions, fix the highlighted fields or deselect a destination.'));
    details.append(review);
  }
  function refresh(state) {
    batch.refresh(state);
    latest=state;
    const info=state.watch;
    const key=JSON.stringify([info,state.presets,state.creative.briefs.map(b=>[b.id,b.name]),state.configured,
      Object.keys(state.assets).length,state.drafts.map(d=>[d.id,d.version,state.assets[d.assetId]?.libraryRevision])]);
    if (key===last) return;
    last=key;
    badge.textContent=info.enabled?'Watching':'Off';
    badge.dataset.status=info.enabled?'published':'';
    start.textContent=info.enabled?'Update folder':'Start watching';
    stop.hidden=scan.hidden=!info.enabled;
    options(presetId,state.presets,dirty?presetId.value:info.presetId);
    options(briefId,[{id:'',name:'No campaign'},...state.creative.briefs],dirty?briefId.value:info.briefId);
    if (!dirty) {
      path.value=info.path??'';
      includeExisting.checked=Boolean(info.includeExisting);
      includeTranscripts.checked=Boolean(info.includeTranscripts);
      alert.textContent=info.error??'';
    }
    const recent=find('.import-recent');
    const expanded = new Set([...recent.querySelectorAll('details[open]')].map(el=>el.closest('.import-row').dataset.id));
    recent.replaceChildren();
    if (info.recent?.length) {
      recent.append(element('h3','Recent imports'));
      for (const item of info.recent.slice(0,10)) {
        const row=element('div',null,'import-row');
        row.dataset.id=item.id;
        const details=element('div');
        details.append(element('strong',item.name),element('small',formatLocal(item.importedAt)));
        const draft=state.drafts.find(d=>d.id===item.id);
        const post=state.posts.find(p=>p.draftId===item.id);
        if (draft) addReview(details,item,draft,state);
        if (expanded.has(item.id) && details.querySelector('details')) details.querySelector('details').open=true;
        const action=element('button',draft?'Review draft':'View delivery');
        action.disabled=!draft && !post;
        action.onclick=()=>draft ? navigate('compose',{draftId:item.id}) :
          navigate(post.targets.every(t=>['published','canceled'].includes(t.status))?'history':'queue',{postId:post.id});
        row.append(details,action);
        recent.append(row);
      }
    }
  }
  async function run(task) {
    if (busy) return;
    busy=form.inert=true;
    alert.textContent='';
    try { await task(); }
    catch (error) {alert.textContent=error.message;}
    finally { busy=form.inert=false; }
  }
  async function save(endpoint,body,message) {
    await api.postJson(endpoint,body);
    dirty=false;
    last=undefined;
    await api.refresh();
    notify(message);
  }
  picker.onclick=()=>run(async()=>{
    const result=await api.postJson('/api/watch/choose',{});
    if (result.path) {path.value=result.path;dirty=true;}
  });
  form.oninput=()=>{dirty=true;};
  form.onsubmit=event=>{
    event.preventDefault();
    run(()=>save('/api/watch',{enabled:true,path:path.value,presetId:presetId.value,
      briefId:briefId.value,includeExisting:includeExisting.checked,includeTranscripts:includeTranscripts.checked},'Watching for finished clips.'));
  };
  stop.onclick=()=>run(()=>save('/api/watch',{enabled:false},'Folder watching stopped.'));
  scan.onclick=()=>run(async()=>{
    const previous=latest.watch.recent?.[0]?.id;
    const next=await api.postJson('/api/watch/scan',{});
    await api.refresh();
    notify(next.recent?.[0]?.id!==previous ? 'New draft ready.' : next.error || 'No new finished clips yet.');
  });
  return {refresh,show:batch.show};
}
