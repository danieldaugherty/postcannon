import { formatLocal, localInput, localTime } from './time.js';
import { statuses } from './queue.js';

function shifted(date, delta) {
  const at = new Date(date);
  at.setDate(at.getDate() + delta);
  at.setHours(12,0,0,0);
  return at;
}
const dateKey = date => localInput(date).slice(0,10);
const shortDay = date => date.toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short'});

export function calendarDays(posts, date, mode = 'week', network = '') {
  const anchor = new Date(date + 'T12:00:00');
  const first = shifted(anchor, mode === 'day' ? 0 : -((anchor.getDay() + 6) % 7));
  const days = Array.from({length: mode === 'day' ? 1 : 7}, (_,i) => ({day:shifted(first,i), rows:[]}));
  const byDay = new Map(days.map(day=>[dateKey(day.day),day.rows]));
  const slots = new Map();
  for (const post of posts) for (const target of post.targets) {
    if (network && network !== target.network) continue;
    const due = target.due ?? post.due;
    const bucket = byDay.get(dateKey(due));
    if (!bucket) continue;
    const slot = Math.floor(Date.parse(due)/60_000);
    if (target.status !== 'canceled') slots.set(slot,(slots.get(slot) ?? 0) + 1);
    bucket.push({ post, target, due, slot });
  }
  for (const day of days) {
    day.rows.sort((a,b)=>Date.parse(a.due)-Date.parse(b.due));
    for (const row of day.rows) row.overlap = row.target.status === 'canceled' ? 0 : slots.get(row.slot)-1;
  }
  return days;
}

export function mount(root, api) {
  const { element, names, icon, networkIcon } = api;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  root.innerHTML = `
    <div class="calendar-controls">
      <div class="actions calendar-dates">
        <button type="button" data-prev aria-label="Previous period"></button>
        <input type="date" aria-label="Calendar date">
        <button type="button" data-next aria-label="Next period"></button>
        <button type="button" data-today>Today</button>
      </div>
      <div class="actions">
        <select aria-label="Filter calendar by network"><option value="">All networks</option></select>
        <div class="calendar-switch"><button data-mode="day">Day</button><button data-mode="week">Week</button></div>
      </div>
    </div>
    <div class="calendar-period"><h2></h2><small></small></div>
    <div class="calendar-days"></div>
    <dialog aria-labelledby="move-heading">
      <form>
        <h2 id="move-heading">Move delivery</h2>
        <p class="move-detail"></p>
        <label>New local time<input type="datetime-local" required></label>
        <label hidden>Clock change<select name="occurrence"></select></label>
        <p class="move-zone muted"></p>
        <p class="move-overlap muted"></p>
        <p role="alert" class="error"></p>
        <div class="actions"><button type="button">Cancel</button><button class="primary">Move</button></div>
      </form>
    </dialog>`;
  const find = selector=>root.querySelector(selector);
  const days = find('.calendar-days');
  const input = find('[type=date]');
  const network = find('select');
  const dialog = find('dialog');
  const form = find('form');
  const time = find('[type=datetime-local]');
  const occurrence = find('[name=occurrence]');
  const error = find('.error');
  let mode='week';
  let posts=[];
  let selected;
  let signature;
  input.value = dateKey(new Date());
  for (const [id,name] of Object.entries(names)) network.add(new Option(name,id));
  for (const [key,delta] of [['prev',-1],['next',1]]) {
    const button = find('[data-'+key+']');
    button.append(icon(delta===1?'chevron-right':'chevron-left'));
    button.onclick=()=>{
      input.value=dateKey(shifted(input.value+'T12:00:00',delta*(mode==='week'?7:1)));
      render();
    };
  }
  find('[data-today]').onclick=()=>{input.value=dateKey(new Date());render();};
  network.onchange=()=>render();
  input.onchange=()=>{if (!input.value) input.value=dateKey(new Date());render();};
  for (const button of root.querySelectorAll('[data-mode]')) {
    button.onclick=()=>{mode=button.dataset.mode;render();};
  }
  function checkMove(reset) {
    if (reset) occurrence.replaceChildren(new Option('Select a time',''));
    const result=localTime(time.value,occurrence.value);
    if (reset) for (const choice of result.choices) occurrence.add(new Option(choice.label,choice.value));
    occurrence.parentElement.hidden=!result.choices.length;
    find('.move-zone').textContent=result.warning || zone;
    const others = result.iso ? calendarDays(posts,dateKey(result.iso),'day')[0].rows.filter(row=>
      row.slot===Math.floor(Date.parse(result.iso)/60000) && row.target.status!=='canceled' &&
      (row.post.id!==selected.post.id || row.target.network!==selected.target.network)) : [];
    find('.move-overlap').textContent=others.length ? 'Shares this minute with ' +
      others.map(row=>names[row.target.network]+' · '+row.post.title).join(', ') : '';
    return result;
  }
  function move(row) {
    selected=row;
    time.value=localInput(row.due);
    find('.move-detail').textContent=names[row.target.network]+' · '+row.post.title;
    error.textContent='';
    checkMove(true);
    dialog.showModal();
  }
  time.oninput=()=>checkMove(true);
  occurrence.onchange=()=>checkMove(false);
  find('form [type=button]').onclick=()=>dialog.close();
  form.onsubmit=async event=>{
    event.preventDefault();
    const {iso,warning}=checkMove(false);
    if (!iso || Date.parse(iso)<=Date.now()) {
      error.textContent=!iso ? warning : 'Choose a time in the future.';
      return;
    }
    const {post,target}=selected;
    find('form .primary').disabled=true;
    try {
      await api.postJson('/api/posts/'+post.id+'/'+target.network+'/edit',{
        version:target.version??0, due:iso, timeZone:zone,
      });
      input.value=dateKey(iso);
      dialog.close();
      api.notify('Moved to '+formatLocal(iso));
      await api.refresh();
    } catch (e) { error.textContent=e.message; }
    finally { find('form .primary').disabled=false; }
  };
  function card(row) {
    const {post,target,due}=row;
    const node=element('article',null,'calendar-card');
    const heading=element('div',null,'actions');
    heading.append(networkIcon(target.network),element('strong',names[target.network]));
    const time=element('time',new Date(due).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit',timeZoneName:'short'}));
    time.dateTime=due;
    const status=element('span',statuses[target.status],'status');
    status.dataset.status=target.status;
    node.append(heading, time, element('p',post.title),status);
    if (row.overlap) node.append(element('small','Same minute as '+row.overlap+' other'+(row.overlap===1?'':'s'),'overlap'));
    const actions=element('div',null,'actions');
    if (target.status==='scheduled') {
      const edit=element('button','Edit');
      edit.onclick=()=>api.editPost(post.id,target.network);
      const change=element('button','Move');
      change.onclick=()=>move(row);
      actions.append(edit,change);
    } else {
      const terminal=['published','canceled'].includes(target.status);
      const open=element('button',terminal?'History':'In queue');
      open.onclick=()=>api.navigate(terminal?'history':'queue',{postId:post.id});
      actions.append(open);
    }
    node.append(actions);
    return node;
  }
  function render() {
    if (root.hidden || !input.value) return;
    const rows=calendarDays(posts,input.value,mode,network.value);
    for (const button of root.querySelectorAll('[data-mode]')) button.setAttribute('aria-pressed',button.dataset.mode===mode);
    days.dataset.view=mode;
    days.replaceChildren();
    find('h2').textContent=mode==='day' ? shortDay(rows[0].day) :
      shortDay(rows[0].day)+' – '+shortDay(rows.at(-1).day);
    const count=rows.reduce((n,r)=>n+r.rows.length,0);
    find('.calendar-period small').textContent=count+(count===1?' delivery · ':' deliveries · ')+zone;
    for (const {day, rows: deliveries} of rows) {
      const group=element('section',null,'calendar-day');
      const heading=element('button',shortDay(day),'calendar-day-label');
      heading.onclick=()=>{input.value=dateKey(day);mode='day';render();};
      if (dateKey(day)===dateKey(new Date())) heading.setAttribute('aria-current','date');
      if (mode!=='day') group.append(heading);
      if (!deliveries.length) group.append(element('p',mode==='day'?'No deliveries for this day.':'No posts','muted'));
      for (const row of deliveries) group.append(card(row));
      days.append(group);
    }
  }
  return {
    refresh(state) {
      posts=state.posts;
      const next=JSON.stringify(posts);
      if (next!==signature) {signature=next;render();}
    },
    show(params={}) {
      if (params.date && /^\d{4}-\d\d-\d\d$/.test(params.date) && dateKey(params.date+'T12:00:00')===params.date) input.value=params.date;
      if (params.view==='day'||params.view==='week') mode=params.view;
      if (params.network in names) network.value=params.network;
      render();
    },
  };
}
