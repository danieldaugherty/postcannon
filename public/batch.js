import { mountPolicy, policyAsset } from './policy.js';
import { formatLocal, localInput, localTime } from './time.js';

const kinds={mp4:'video/mp4',mov:'video/quicktime',webm:'video/webm'};
const accept='video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov';
function filesOf(input) {
  return Array.from(input.files).sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
}
const endpoint='/api/batches';
function options(select, entries) {
  const chosen=select.value;
  select.replaceChildren(...entries.map(([name,value])=>new Option(name,value)));
  if (entries.some(([,value])=>chosen===value)) select.value=chosen;
}
export function mount(root,api) {
  const {element,notify,call,postJson,names,navigate}=api;
  root.className='panel batches';
  root.innerHTML=`
    <div class="batch-head"><h2>Batch schedule</h2><select aria-label="Open a batch"></select></div>
    <form class="batch-new">
      <label>Choose up to 50 clips<input type="file" accept="${accept}" multiple required></label>
      <small>Files import one at a time in filename order. Occupied minutes are skipped.</small>
      <small class="batch-storage" role="status"></small>
      <div class="import-pair">
        <label>Destination preset<select name="presetId"></select></label>
        <label>Campaign<select name="briefId"></select></label>
        <label>First local time<input type="datetime-local" name="start" required></label>
        <label>Space posts by minutes<input type="number" min="1" max="43200" name="minutes" value="60" required></label>
      </div>
      <label hidden>Clock change<select name="occurrence"></select></label>
      <small class="batch-zone"></small>
      <div><button class="primary">Import for review</button></div>
    </form>
    <div class="batch-report" hidden>
      <p class="batch-stats"></p>
      <small class="batch-sub"></small>
      <div class="retry-files" hidden>
        <label>Resume missing uploads<input type="file" accept="${accept}" multiple></label>
        <small>Reselect the original files. Completed rows will be skipped.</small>
      </div>
      <div class="actions">
        <button data-refresh>Refresh checks</button>
        <button data-select>Select ready clips</button>
        <button data-queue class="primary" disabled>Review schedule</button>
      </div>
      <div class="batch-rows"></div>
    </div>
    <p class="batch-progress" role="status"></p>
    <p role="alert" class="error"></p>
    <dialog class="batch-review" aria-labelledby="batch-review-title">
      <h2 id="batch-review-title">Confirm schedule</h2>
      <p></p><ul></ul>
      <small>Choose one classification for all selected clips. For mixed content, select separate groups. Edit disclosures in Compose.</small>
      <section class="batch-policy"></section>
      <small>Direct destinations publish automatically at the times shown. Dia handoffs wait for you.</small>
      <div class="actions"><button>Back</button><button class="primary">Schedule selected</button></div>
    </dialog>
    <dialog class="batch-edit" aria-labelledby="batch-edit-title">
      <form><h2 id="batch-edit-title">Edit clip</h2>
        <label>Draft name<input name="title" maxlength="120" required></label>
        <label>Shared caption<textarea name="caption" maxlength="3000" rows="4"></textarea></label>
        <small>Channel overrides stay in the draft. Open Compose to edit them.</small>
        <label>Local delivery time<input type="datetime-local" name="start" required></label>
        <label hidden>Clock change<select name="occurrence"></select></label>
        <small class="batch-zone"></small>
        <div class="actions"><button type="button">Cancel</button><button class="primary">Save changes</button></div>
      </form>
    </dialog>`;
  const find=selector=>root.querySelector(selector);
  const picker=find('.batch-head select');
  const create=find('.batch-new');
  const files=create.querySelector('[type=file]');
  const storage=find('.batch-storage');
  let storageCheck=0;
  function sizeLabel(bytes) {
    if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GiB';
    if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MiB';
    return Math.ceil(bytes / 1024) + ' KiB';
  }
  async function checkSpace() {
    const token = ++storageCheck;
    const total = Array.from(files.files).reduce((bytes, file) => bytes + file.size, 0);
    const label = total ? sizeLabel(total) + ' selected · ' : '';
    try {
      const { used, available } = await call('/api/media/storage');
      if (token !== storageCheck) return;
      const fits = total <= available;
      storage.textContent = label + sizeLabel(used) + ' in library · ' + sizeLabel(available) + ' available for imports' +
        (fits ? '' : '. Choose fewer clips or free space first.');
      storage.classList.toggle('error', !fits);
      return fits;
    } catch {
      if (token === storageCheck) storage.textContent = label + 'Space will be checked as each clip imports.';
    }
  }
  files.onchange = checkSpace;
  const {presetId,briefId}=create.elements;
  const report=find('.batch-report');
  const progress=find('.batch-progress');
  const problem=find('[role=alert]');
  const queue=find('[data-queue]');
  const retry=find('.retry-files input');
  const review=find('.batch-review');
  const policy=mountPolicy(find('.batch-policy'),api);
  function reviewItems() {
    return batch.items.filter(i=>selected.has(i.id)).flatMap(row=>row.channels.map(target=>({
      target,label:row.title,asset:policyAsset(currentState.assets,currentState.assets?.[target.assetId])
    })));
  }
  review.addEventListener('input',()=>policy.render(reviewItems()));
  const edit=find('.batch-edit');
  const editForm=edit.querySelector('form');
  let batch;
  let selected=new Set();
  let busy=false;
  let request=0;
  let editing;
  let last;
  let currentState;

  function refresh(state) {
    currentState=state;
    const signature=JSON.stringify([state.batches,state.presets,state.creative.briefs.map(b=>[b.id,b.name])]);
    if (signature===last) return;
    last=signature;
    options(presetId,state.presets.map(p=>[p.name,p.id]));
    options(briefId,[['No campaign',''],...state.creative.briefs.map(b=>[b.name,b.id])]);
    options(picker,[['New batch',''],...state.batches.map(b=>[b.first+' · '+b.queued+'/'+b.count+' queued',b.id])]);
    if (batch) picker.value=batch.id;
  }
  function clock(form,reset) {
    const {start,occurrence}=form.elements;
    if (reset) occurrence.replaceChildren(new Option('Choose occurrence',''));
    const result=localTime(start.value,occurrence.value);
    occurrence.parentElement.hidden=!result.choices.length;
    if (reset) for (const choice of result.choices) occurrence.add(new Option(choice.label,choice.value));
    form.querySelector('.batch-zone').textContent=result.warning||result.zone;
    return result;
  }
  for (const form of [create,editForm]) {
    form.elements.start.oninput=()=>clock(form,true);
    form.elements.occurrence.onchange=()=>clock(form,false);
  }
  const start=new Date(Date.now()+3600000);
  start.setMinutes(0,0,0);
  create.elements.start.value=localInput(start);
  clock(create,true);
  async function run(action) {
    if (busy) return;
    busy=true;
    root.inert=true;
    problem.textContent='';
    try { await action(); }
    catch (error) { problem.textContent=error.message; }
    finally { busy=root.inert=false;progress.textContent=''; }
  }
  function summary() {
    queue.disabled=!selected.size;
    queue.textContent=selected.size?'Review schedule ('+selected.size+')':'Review schedule';
  }
  function render(data) {
    batch=data;
    picker.value=data?.id??'';
    create.hidden=!!batch;
    report.hidden=!batch;
    selected.clear();
    summary();
    const list=find('.batch-rows');
    list.replaceChildren();
    if (!batch) { checkSpace(); return; }
    const count=status=>batch.items.filter(r=>r.status===status).length;
    const missing=count('pending');
    find('.retry-files').hidden=!missing;
    find('.batch-stats').textContent=[count('ready')+' ready',count('exception')+' need attention',missing+' missing',count('queued')+' queued'].join(' · ');
    find('.batch-sub').textContent=batch.preset.name+' · '+batch.minutes+' min spacing · '+Intl.DateTimeFormat().resolvedOptions().timeZone;
    find('[data-select]').disabled=!count('ready');
    for (const item of batch.items) {
      const row=element('article',null,'batch-row');
      const check=element('input');
      check.type='checkbox';
      check.value=item.id;
      check.disabled=item.status!=='ready';
      check.setAttribute('aria-label','Schedule '+item.name);
      check.onchange=()=>{if (check.checked) selected.add(item.id);else selected.delete(item.id);summary();};
      const info=element('div');
      info.append(element('strong',item.position+'. '+(item.title||item.name)),element('small',formatLocal(item.due)));
      if (item.channels) {
        const details=element('details');
        details.append(element('summary','Preview · '+item.channels.map(c=>names[c.network]+(c.delivery==='dia'?' (Dia)':'')).join(', ')));
        const players=new Set();
        for (const channel of item.channels) {
          if (channel.assetId && !players.has(channel.assetId)) {
            players.add(channel.assetId);
            const video=element('video');
            video.controls=true;
            video.playsInline=true;
            video.preload='none';
            video.src='/media/'+channel.assetId;
            details.append(video);
          }
          details.append(element('p',names[channel.network]+' · '+(channel.caption||'No caption')));
        }
        details.ontoggle=()=>{if(!details.open) for (const v of details.querySelectorAll('video')) v.pause();};
        info.append(details);
      }
      if (item.error) info.append(element('p',item.error,'error'));
      for (const message of item.errors??[]) info.append(element('p',message,'error'));
      for (const message of item.warnings??[]) info.append(element('small',message));
      const actions=element('div',null,'actions');
      if (item.status==='queued') {
        const link=element('button','View delivery');
        link.onclick=()=>{
          const delivery=currentState.posts.find(post=>post.id===item.postId);
          const done=delivery?.targets.every(t=>['published','canceled'].includes(t.status));
          navigate(done?'history':'queue',{postId:item.postId});
        };
        actions.append(link);
      } else if (item.status!=='pending') {
        const change=element('button','Edit');
        change.onclick=()=>openEdit(item);
        const open=element('button','Compose');
        open.onclick=()=>navigate('compose',{draftId:item.id});
        actions.append(change,open);
      }
      row.append(check,info,actions);
      list.append(row);
    }
  }
  async function load(id) {
    const token=++request;
    const data=id?await call(endpoint+'/'+id):null;
    if (token===request) render(data);
  }
  picker.onchange=()=>run(()=>load(picker.value));
  find('[data-refresh]').onclick=()=>run(()=>load(batch.id));
  find('[data-select]').onclick=()=>{
    const boxes=[...root.querySelectorAll('.batch-row input:enabled')];
    const on=boxes.some(box=>!box.checked);
    for (const box of boxes) {box.checked=on;box.onchange();}
  };
  async function upload(data,selectedFiles) {
    const used=new Set();
    const failures=[];
    for (const item of data.items) {
      if (item.status!=='pending') continue;
      const file=selectedFiles.find(f=>!used.has(f)&&f.name===item.name&&f.size===item.size&&f.lastModified===item.lastModified);
      if (!file) continue;
      used.add(file);
      progress.textContent='Importing '+item.position+' of '+data.items.length+' · '+file.name;
      const type=file.type||kinds[file.name.split('.').at(-1).toLowerCase()];
      try {
        await call(endpoint+'/'+data.id+'/'+item.id,{method:'POST',headers:{
          'Content-Type':type||'application/octet-stream','X-File-Name':encodeURIComponent(file.name),
          'X-File-Modified':String(file.lastModified),
        },body:file});
      } catch (error) {
        failures.push(file.name+' · '+error.message);
        if (!error.status || error.status===507) break;
      }
    }
    await load(data.id);
    await api.refresh();
    if (!used.size) problem.textContent='None of these files match missing clips. Select the original files.';
    else if (failures.length) problem.textContent=failures.slice(0,3).join(' · ');
    else notify('Clips imported for review.');
  }
  create.onsubmit=event=>{
    event.preventDefault();
    run(async()=>{
      const {iso,zone,warning}=clock(create,false);
      if (!iso) throw Error(warning);
      const chosen=filesOf(files);
      if (chosen.length>50) throw Error('Choose up to 50 clips per batch.');
      if (chosen.some(file => file.size > 2 * 1024 ** 3)) throw Error('Choose clips up to 2 GiB each.');
      if (await checkSpace() === false) return;
      const data=await postJson(endpoint,{id:crypto.randomUUID(),presetId:presetId.value,briefId:briefId.value,
        start:iso,timeZone:zone,minutes:Number(create.elements.minutes.value),
        files:chosen.map(({name,size,lastModified})=>({name,size,lastModified}))});
      render(data);
      files.value='';
      await upload(data,chosen);
    });
  };
  retry.onchange=()=>run(async()=>{
    const chosen=filesOf(retry);
    retry.value='';
    if (chosen.length) await upload(batch,chosen);
  });
  function openEdit(item) {
    editing=item;
    editForm.elements.title.value=item.title;
    editForm.elements.caption.value=item.caption;
    editForm.elements.start.value=localInput(item.due);
    const {choices}=clock(editForm,true);
    if (choices.length) {
      editForm.elements.occurrence.value=localTime(localInput(item.due),'earlier').iso===item.due?'earlier':'later';
    }
    edit.showModal();
  }
  editForm.querySelector('[type=button]').onclick=()=>edit.close();
  editForm.onsubmit=event=>{
    event.preventDefault();
    const {iso,warning}=clock(editForm,false);
    if (!iso) return notify(warning);
    edit.close();
    run(async()=>{
      const input={id:editing.id,draftVersion:editing.draftVersion,previousDue:editing.due,due:iso,
        title:editForm.elements.title.value,caption:editForm.elements.caption.value};
      render(await postJson(endpoint+'/'+batch.id+'/edit',input));
      await api.refresh();
    });
  };
  queue.onclick=()=>{
    const rows=batch.items.filter(i=>selected.has(i.id));
    review.querySelector('p').textContent='Review '+rows.length+' clips before adding them to your queue.';
    review.querySelector('ul').replaceChildren(...rows.map(row=>
      element('li',formatLocal(row.due)+' · '+row.title+' · '+row.channels.map(c=>names[c.network]+(c.delivery==='dia'?' (Dia)':'')).join(', '))));
    policy.reset();
    policy.render(reviewItems());
    review.showModal();
  };
  review.querySelector('button').onclick=()=>review.close();
  review.querySelector('.primary').onclick=()=>{
    if (!policy.confirm(reviewItems())) return;
    review.close();
    run(async()=>{
      const items=batch.items.filter(i=>selected.has(i.id)).map(({id,draftVersion,due,instagramDelivery})=>({id,draftVersion,due,instagramDelivery}));
      render(await postJson(endpoint+'/'+batch.id+'/schedule',{items,confirm:true,policy:policy.read()}));
      await api.refresh();
      notify('Scheduled '+items.length+' clips.');
    });
  };
  return {
    refresh,
    show(params={}) {
      const id=params.batchId||batch?.id;
      if (id && !busy) return run(()=>load(id));
      if (!id) return checkSpace();
    },
  };
}
