import { labels, lists, completeFields, differences, claimWarnings, draftCopy } from './workshop-fields.js';

const base = '/api/creative/workshops/';

export function mount(root, api) {
  const { element } = api;
  const view = element('div', undefined, 'workshop');
  view.innerHTML = `
    <div class="panel ws-picker">
      <label>Campaign<select name="campaign"></select></label>
      <label>Conversation or idea<select name="conversation"></select></label>
      <button type="button" class="ws-new">New concept</button>
    </div>
    <p class="ws-alert" role="alert"></p>
    <form class="panel ws-start" hidden>
      <h2>Start a conversation</h2>
      <label>New campaign name<input name="campaignName" maxlength="120" placeholder="First campaign"></label>
      <label>Rough concept<textarea name="concept" rows="4" maxlength="3000" required
        placeholder="Describe the moment, message or question you want to explore."></textarea></label>
      <p class="muted">Starting saves a local conversation. The model runs when you send a message or request a revision.</p>
      <div class="actions">
        <button class="primary">Start conversation</button>
        <button type="button">Cancel</button>
      </div>
    </form>
    <section class="panel ws-production" hidden>
      <header>
        <h2></h2>
        <div class="actions">
          <select aria-label="Compare with earlier version"></select>
          <button type="button" class="ws-linked" hidden>Open linked draft</button>
          <button type="button" class="ws-draft">Create draft</button>
        </div>
      </header>
      <form class="ws-request">
        <label>Rewrite instructions (optional)
          <textarea rows="2" maxlength="5000" placeholder="Keep the offer. Open with a close-up and make the ending quieter."></textarea>
        </label>
        <button class="primary" aria-describedby="ws-rewrite-info"></button>
      </form>
      <p class="muted" id="ws-rewrite-info">Codex uses your brief, outline, recent messages, history excerpts and campaign performance. Review changes before applying them.</p>
      <p class="ws-progress" aria-live="polite"></p>
      <div class="ws-review" hidden></div>
    </section>
    <div class="ws-layout" hidden>
      <section class="panel ws-chat">
        <header><h2 tabindex="-1"></h2><button type="button" class="ws-jump">Outline</button></header>
        <p class="ws-origin"></p>
        <details class="ws-context"><summary>Campaign brief</summary><dl></dl></details>
        <div class="ws-log" role="log" aria-label="Conversation" tabindex="0"></div>
        <form class="ws-compose">
          <div class="actions ws-prompts"></div>
          <label>Message<textarea name="message" maxlength="5000" rows="3" required
            placeholder="Ask a question or describe the edits you want."></textarea></label>
          <p class="muted" id="ws-disclosure">Sending shares your brief, outline, recent messages, history excerpts and campaign performance with Codex. Replies can edit unlocked fields.</p>
          <div class="ws-bottom"><span role="status"></span><button class="primary" aria-describedby="ws-disclosure">Send message</button></div>
        </form>
      </section>
      <form class="panel ws-outline">
        <header><h2 tabindex="-1">Working outline</h2><button type="button" class="ws-jump">Conversation</button></header>
        <p class="muted">Lock approved details and save before sending. Locks apply only to this conversation.</p>
        <div class="ws-fields"></div>
        <div class="ws-manual-review"></div>
        <div class="ws-bottom">
          <button type="button" class="ws-revert" hidden>Discard edits</button>
          <button class="primary">Save outline</button>
        </div>
      </form>
    </div>`;
  root.append(view);
  const find = selector => view.querySelector(selector);
  const campaign = find('[name=campaign]');
  const picker = find('[name=conversation]');
  const start = find('.ws-start');
  const concept = start.elements.concept;
  const campaignName = start.elements.campaignName;
  const newButton = find('.ws-new');
  const cancel = start.querySelector('[type=button]');
  const layout = find('.ws-layout');
  const production = find('.ws-production');
  const handoff = mountHandoff(view, api);
  const compare = production.querySelector('select');
  const review = find('.ws-review');
  const request = find('.ws-request');
  const instruction = request.querySelector('textarea');
  const rewrite = request.querySelector('button');
  const requests = new Map();
  const manualReview = find('.ws-manual-review');
  const alert = find('[role=alert]');
  const status = find('[role=status]');
  const log = find('.ws-log');
  const compose = find('.ws-compose');
  const message = compose.elements.message;
  const send = compose.querySelector('.primary');
  const outline = find('.ws-outline');
  const save = outline.querySelector('.primary');
  const revert = find('.ws-revert');
  const controls = {};
  const drafts = new Map();
  const unsent = new Map();
  let state;
  let active;
  let starting = false;
  let opening = false;
  let saving;
  let generating;
  let revising;
  let brief;
  let reviewKey;
  let manualKey;
  let applyChanges;

  for (const [key, title] of Object.entries(labels)) {
    const row = element('div', undefined, 'ws-field');
    const label = element('label', title);
    const input = element(key === 'format' ? 'select' : 'textarea');
    input.name = key;
    input.id = 'ws-' + key;
    label.htmlFor = input.id;
    if (key === 'format') {
      for (const value of ['video', 'image', 'text']) input.add(new Option(value[0].toUpperCase() + value.slice(1), value));
    } else {
      input.rows = lists.includes(key) || key === 'copy' ? 4 : 2;
      input.maxLength = lists.includes(key) ? 20019 : 3000;
    }
    const lockLabel = element('label', undefined, 'ws-lock');
    const lock = element('input');
    lock.type = 'checkbox';
    lock.setAttribute('aria-label', 'Lock ' + title.toLowerCase());
    lockLabel.append(lock, 'Lock');
    row.append(label, lockLabel, input);
    if (lists.includes(key)) row.append(element('small', 'One per line, up to 20 entries of 1,000 characters each.'));
    find('.ws-fields').append(row);
    controls[key] = { input, lock, row };
  }

  for (const [title, prompt] of [
    ['Clarify', 'What do we need to clarify before developing this idea? Ask me one focused question.'],
    ['Challenge', 'Challenge the weakest assumption here. What would make the pitch more credible?'],
    ['Alternatives', 'Give me two different approaches that avoid earlier pitches. Keep the outline as it is for now.'],
  ]) {
    const button = element('button', title);
    button.type = 'button';
    button.addEventListener('click', () => {
      message.value = [message.value.trim(), prompt].filter(Boolean).join('\n').slice(0, message.maxLength);
      message.dispatchEvent(new Event('input'));
      message.focus();
    });
    find('.ws-prompts').append(button);
  }
  find('.ws-chat .ws-jump').onclick = () => find('.ws-outline h2').focus();
  find('.ws-outline .ws-jump').onclick = () => find('.ws-chat h2').focus();

  function updateControls() {
    const busy = opening || Boolean(saving);
    campaign.disabled = busy || !state?.briefs.length;
    picker.disabled = busy || picker.options.length < 2 && !active;
    newButton.disabled = busy || !start.hidden;
    cancel.disabled = opening;
    start.querySelector('.primary').disabled = opening || !concept.value.trim();
    if (!active) return;
    const draft = drafts.get(active.id);
    const waiting = generating === active.id;
    const format = controls.format.input.value;
    for (const [key, { input, lock, row }] of Object.entries(controls)) {
      row.hidden = (['beats', 'shots'].includes(key) && format !== 'video') ||
        (['imageBrief', 'alt'].includes(key) && format !== 'image') || (key === 'onScreen' && format === 'text');
      lock.disabled = busy || waiting;
      input.disabled = lock.checked || lock.disabled;
    }
    const stale = draft && draft.updatedAt !== active.updatedAt;
    const warnings = draft ? claimWarnings(draft.fields, differences(active.fields, draft.fields), brief) : [];
    const signature = JSON.stringify([active.id, warnings, brief.evidence]);
    if (signature !== manualKey) {
      manualKey = signature;
      manualReview.replaceChildren();
      if (warnings.length) showWarnings(manualReview, warnings);
    }
    save.disabled = busy || waiting || !draft || stale || !acknowledged(manualReview);
    revert.hidden = !draft;
    revert.disabled = busy;
    send.disabled = busy || Boolean(generating || draft || active.proposal) || !message.value.trim();
    send.textContent = waiting && !revising ? 'Generating…' : 'Send message';
    const blocked = busy || Boolean(generating || draft);
    handoff.update(active, blocked || Boolean(active.proposal));
    rewrite.disabled = blocked;
    instruction.disabled = busy || waiting;
    compare.disabled = blocked || !!active.proposal || !compare.options[1];
    rewrite.textContent = revising === active.id ? 'Developing…' : {
      video: 'Develop script', image: 'Develop image brief', text: 'Develop text post',
    }[active.fields.format];
    find('.ws-progress').textContent = revising === active.id ? 'Preparing a revision for review…'
      : draft ? 'Save or discard your outline edits first.' : '';
    for (const control of review.querySelectorAll('button, input')) control.disabled = blocked;
    if (applyChanges) {
      applyChanges.disabled = blocked || !acknowledged(review) ||
        (!!active.proposal && !review.querySelector('[name=change]:checked'));
    }
    message.disabled = busy || waiting;
    for (const button of find('.ws-prompts').children) button.disabled = message.disabled;
    const text = waiting ? 'Waiting for a reply… You can switch conversations.'
      : stale ? 'This outline changed elsewhere. Copy your edits before discarding them.'
      : draft ? 'Save your outline edits before sending.'
      : active.proposal ? 'Review the pending revision above before sending.'
      : generating ? 'Another conversation is waiting for a reply.' : '';
    if (status.textContent !== text) status.textContent = text;
  }

  function acknowledged(container) {
    return !container.querySelector('[name=acknowledge]:not(:checked)');
  }

  function showWarnings(container, warnings) {
    const box = element('div', undefined, 'ws-warning');
    box.append(element('strong', 'Check unsupported claims'));
    const list = element('ul');
    for (const warning of warnings) {
      list.append(element('li', labels[warning.field] + ' — ' + warning.text));
    }
    box.append(list, element('p', 'Brief evidence — ' + (brief.evidence || 'None provided.')));
    if (brief.offer) box.append(element('p', 'Brief offer — ' + brief.offer));
    const label = element('label');
    const check = element('input');
    check.type = 'checkbox';
    check.name = 'acknowledge';
    check.addEventListener('change', updateControls);
    label.append(check, 'I reviewed these claims and want to keep them.');
    box.append(label);
    container.append(box);
  }

  function renderVersions() {
    const versions = active.revisions ?? [];
    const key = JSON.stringify([active.id, active.updatedAt, brief.evidence, brief.offer]);
    if (key === reviewKey) return;
    reviewKey = key;
    const type = { video: 'Video script', image: 'Image brief', text: 'Text post' }[active.fields.format];
    production.querySelector('h2').textContent = type + ' · Version ' + (versions.length || 1);
    compare.replaceChildren(new Option(versions.length > 1 ? 'Compare with earlier version' : 'No earlier versions', ''));
    for (let i = versions.length - 2; i >= 0; i--) {
      compare.add(new Option('Version ' + (i + 1) + ' · ' + versions[i].source, versions[i].id));
    }
    showComparison();
  }

  function showComparison() {
    const proposed = active.proposal;
    const target = proposed ?? active.revisions?.find(item => item.id === compare.value);
    request.hidden = !!target;
    find('#ws-rewrite-info').hidden = !!target;
    compare.hidden = !!proposed;
    review.hidden = !target;
    review.replaceChildren();
    applyChanges = null;
    if (!target) return;
    const source = completeFields(target.fields);
    const keys = differences(active.fields, source).filter(key => !proposed || proposed.changed.includes(key));
    const available = keys.filter(key => !active.locked.includes(key));
    const title = proposed ? 'Proposed revision' : compare.selectedOptions[0].textContent;
    review.append(element('h3', title));
    if (proposed?.summary) review.append(element('p', proposed.summary));
    const kept = [...(proposed?.protectedFields ?? []), ...keys.filter(key => active.locked.includes(key))];
    if (kept.length) review.append(element('p', 'Protected fields kept — ' + kept.map(key => labels[key]).join(', '), 'muted'));
    if (brief.evidence) review.append(element('p', 'Brief evidence — ' + brief.evidence, 'muted'));
    if (!available.length) review.append(element('p', 'No unlocked changes in this version.'));
    for (const key of available) {
      const row = element('section', undefined, 'ws-diff');
      const label = element('label');
      if (proposed) {
        const check = element('input');
        check.name = 'change';
        check.type = 'checkbox';
        check.value = key;
        check.checked = true;
        check.addEventListener('change', checkClaims);
        label.append(check, 'Use ' + labels[key].toLowerCase());
      } else label.append(labels[key]);
      row.append(label);
      for (const [heading, value] of [['Current', active.fields[key]], [proposed ? 'Proposed' : 'Earlier', source[key]]]) {
        const side = element('div');
        const text = lists.includes(key) ? value.map((line, i) => (i + 1) + '. ' + line).join('\n') : value;
        side.append(element('small', heading), element('p', text || 'Empty'));
        row.append(side);
      }
      review.append(row);
    }
    const warnings = element('div');
    const actions = element('div', undefined, 'actions');
    review.append(warnings, actions);
    const close = element('button', proposed ? 'Discard proposal' : 'Close comparison');
    close.type = 'button';
    close.addEventListener('click', () => {
      if (proposed) submit('discard', { proposalId: proposed.id });
      else {
        compare.value = '';
        showComparison();
        updateControls();
      }
    });
    actions.append(close);
    const selection = () => [...review.querySelectorAll('[name=change]:checked')].map(node => node.value);
    function checkClaims() {
      warnings.replaceChildren();
      const flagged = claimWarnings(source, proposed ? selection() : available, brief, target.claims);
      if (flagged.length) showWarnings(warnings, flagged);
      updateControls();
    }
    if (available.length) {
      applyChanges = element('button', proposed ? 'Accept selected edits' : 'Restore earlier version', 'primary');
      applyChanges.type = 'button';
      applyChanges.addEventListener('click', () => {
        const acknowledgeClaims = !!warnings.querySelector(':checked');
        if (proposed) submit('accept', { proposalId: proposed.id, selected: selection(), acknowledgeClaims });
        else submit('restore', { revisionId: target.id, acknowledgeClaims });
      });
      actions.append(applyChanges);
      review.append(element('small', proposed
        ? 'Only selected sections will change. Unselected suggestions will be discarded.'
        : 'Restoring creates a new version and keeps current locks.'));
      checkClaims();
    }
  }

  compare.addEventListener('change', () => { showComparison(); updateControls(); });
  instruction.addEventListener('input', () => requests.set(active.id, instruction.value));
  request.addEventListener('submit', event => {
    event.preventDefault();
    if (!rewrite.disabled) submit('revise', { instruction: instruction.value.trim() });
  });

  function fillOutline() {
    const values = drafts.get(active.id) ?? active;
    for (const [key, { input, lock }] of Object.entries(controls)) {
      const value = values.fields[key];
      input.value = lists.includes(key) ? value.join('\n') : value;
      lock.checked = values.locked.includes(key);
    }
  }

  function showMessages() {
    log.replaceChildren();
    if (!active.messages.length) {
      log.append(element('p', 'Ask for a critique, test another angle or request a specific edit.', 'muted'));
    }
    for (const entry of active.messages) {
      const assistant = entry.role === 'assistant';
      const item = element('article', undefined, assistant ? 'ws-reply' : 'ws-user');
      item.append(element('strong', assistant ? 'Assistant' : 'You'), element('p', entry.content));
      if (entry.protectedFields?.length) {
        item.append(element('small', 'Kept locked — ' + entry.protectedFields.map(key => labels[key]).join(', ')));
      }
      if (entry.historyCount) item.append(element('small', `${entry.historyCount} history excerpt${entry.historyCount === 1 ? '' : 's'} in context`));
      log.append(item);
    }
    log.scrollTop = log.scrollHeight;
  }

  const roughs = new Map();
  let previousBrief;
  let pickerKey;
  function render() {
    if (!state) return;
    brief = state.briefs.find(item => item.id === state.activeBriefId);
    const threads = state.workshops.filter(item => item.briefId === brief?.id);
    const current = threads[0];
    const changed = active?.id !== current?.id;
    if (previousBrief !== brief?.id) {
      starting = false;
      previousBrief = brief?.id;
      concept.value = roughs.get(previousBrief) ?? '';
    }
    const key = JSON.stringify([brief?.id, state.briefs.map(item => [item.id, item.updatedAt]),
      threads.map(item => item.id), state.ideas.map(item => item.id)]);
    if (key !== pickerKey) {
      pickerKey = key;
      campaign.replaceChildren(...state.briefs.map(item => new Option(item.name, item.id)));
      if (brief) campaign.value = brief.id;
      else campaign.add(new Option('No campaign yet', ''));
      picker.replaceChildren(new Option('Choose an idea or start a concept', ''));
      const used = new Set(threads.map(item => item.ideaId));
      const unused = state.ideas.filter(item => item.briefId === brief?.id && !used.has(item.id));
      for (const [title, prefix, items] of [['Resume conversation', 'workshopId', threads], ['Start from idea', 'ideaId', unused]]) {
        if (!items.length) continue;
        const group = element('optgroup');
        group.label = title;
        const counts = new Map();
        for (const item of items) counts.set(item.title, (counts.get(item.title) ?? 0) + 1);
        for (const item of items) {
          const title = counts.get(item.title) > 1 ? `${item.title} · ${item.id.slice(0, 6)}` : item.title;
          group.append(new Option(title, prefix + '=' + item.id));
        }
        picker.append(group);
      }
      const summary = find('.ws-context dl');
      summary.replaceChildren();
      for (const name of ['product', 'audience', 'problem', 'offer', 'goal', 'voice', 'evidence', 'constraints']) {
        if (brief?.[name]) summary.append(element('dt', name), element('dd', brief[name]));
      }
      if (!summary.childElementCount) summary.append(element('dd', 'This campaign only has a name.'));
    }
    const updated = changed || current?.updatedAt !== active?.updatedAt;
    active = current && { ...current, fields: completeFields(current.fields) };
    layout.hidden = starting || !active;
    production.hidden = layout.hidden;
    start.hidden = !layout.hidden;
    cancel.hidden = !active;
    campaignName.parentElement.hidden = Boolean(brief);
    start.querySelector('.primary').textContent = brief ? 'Start conversation' : 'Create campaign and start';
    picker.value = layout.hidden ? '' : 'workshopId=' + active.id;
    if (active && updated) {
      find('.ws-chat h2').textContent = active.title;
      find('.ws-origin').textContent = active.concept;
      if (changed) {
        find('.ws-context').open = false;
        message.value = unsent.get(active.id) ?? '';
        instruction.value = requests.get(active.id) ?? '';
      }
      fillOutline();
      showMessages();
    }
    if (active) renderVersions();
    updateControls();
  }

  function refresh({ creative, assets, drafts: linkedDrafts }) {
    if (!creative) return;
    handoff.refresh(creative, assets, linkedDrafts);
    state = creative;
    render();
  }

  async function open(params) {
    if (opening || saving) return;
    alert.textContent = '';
    opening = true;
    updateControls();
    try {
      if (params.concept && !params.briefId) {
        const created = await api.postJson('/api/creative/briefs', { name: campaignName.value.trim() || 'First campaign' });
        params.briefId = created.activeBriefId;
        state = { ...state, ...created };
      }
      if (params.ideaId || params.workshopId || params.concept) {
        const { workshop } = await api.postJson(base + 'open', params);
        if (state) state = {
          ...state, activeBriefId: workshop.briefId,
          workshops: [workshop, ...state.workshops.filter(item => item.id !== workshop.id)],
        };
        if (params.concept) {
          roughs.delete(previousBrief);
          concept.value = '';
          campaignName.value = '';
        }
      } else {
        const selected = await api.postJson('/api/creative/briefs/select', { id: params.briefId });
        if (state) state = { ...state, ...selected };
      }
      starting = false;
      render();
      await api.refresh();
      log.scrollTop = log.scrollHeight;
    } catch (error) {
      alert.textContent = error.message;
    } finally {
      opening = false;
      render();
    }
  }

  function show({ workshopId, ideaId, briefId } = {}) {
    if (workshopId) return open({ workshopId });
    if (ideaId) return open({ ideaId });
    if (briefId) return open({ briefId });
    render();
    log.scrollTop = log.scrollHeight;
  }

  campaign.addEventListener('change', () => api.navigate('workshop', { briefId: campaign.value }));
  picker.addEventListener('change', () => {
    if (!picker.value) {
      newButton.click();
      return;
    }
    const [key, id] = picker.value.split('=');
    api.navigate('workshop', { [key]: id });
  });
  newButton.addEventListener('click', () => {
    starting = true;
    alert.textContent = '';
    render();
    concept.focus();
  });
  cancel.addEventListener('click', () => {
    starting = false;
    render();
    log.scrollTop = log.scrollHeight;
  });
  concept.addEventListener('input', () => {
    roughs.set(previousBrief, concept.value);
    updateControls();
  });
  start.addEventListener('submit', async event => {
    event.preventDefault();
    if (!concept.value.trim() || opening) return;
    await open({ briefId: state.activeBriefId, concept: concept.value.trim() });
    if (!alert.textContent) api.navigate('workshop');
  });

  outline.addEventListener('input', () => {
    const fields = {};
    const locked = [];
    for (const [key, { input, lock }] of Object.entries(controls)) {
      fields[key] = lists.includes(key) ? input.value.split('\n').map(line => line.trim()).filter(Boolean) : input.value;
      if (lock.checked) locked.push(key);
    }
    const updatedAt = drafts.get(active.id)?.updatedAt ?? active.updatedAt;
    if (JSON.stringify(fields) === JSON.stringify(active.fields) &&
        Object.keys(controls).every(key => locked.includes(key) === active.locked.includes(key))) drafts.delete(active.id);
    else drafts.set(active.id, { fields, locked, updatedAt });
    updateControls();
  });
  revert.addEventListener('click', () => {
    drafts.delete(active.id);
    fillOutline();
    updateControls();
  });
  message.addEventListener('input', () => {
    if (active) unsent.set(active.id, message.value);
    updateControls();
  });

  async function submit(action, data) {
    const { id, updatedAt } = active;
    const chat = action === 'message';
    if (chat || action === 'revise') generating = id;
    else saving = id;
    if (action === 'revise') revising = id;
    alert.textContent = '';
    updateControls();
    try {
      const timeZone = chat || action === 'revise' ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined;
      const { workshop } = await api.postJson(base + action, { workshopId: id, updatedAt, timeZone, ...data });
      if (chat) {
        unsent.delete(id);
        if (active?.id === id) message.value = '';
      } else if (action === 'update') drafts.delete(id);
      else if (action === 'revise') {
        requests.delete(id);
        if (active?.id === id) instruction.value = '';
      }
      state = { ...state, workshops: state.workshops.map(item => item.id === id ? workshop : item) };
      render();
      if (active?.id === id && !production.hidden && (workshop.proposal || ['accept', 'restore', 'discard'].includes(action))) {
        production.scrollIntoView({ block: 'start' });
      }
      api.notify(chat ? `Reply saved in “${workshop.title}”.` : {
        update: 'Outline saved.', revise: 'Revision ready to review.', accept: 'Selected changes applied.',
        discard: 'Proposal discarded.', restore: 'Earlier version restored. Locks kept.',
      }[action]);
      try { await api.refresh(); } catch { api.notify('Saved. Dashboard refresh failed.'); }
    } catch (error) {
      if (active?.id === id) alert.textContent = error.message;
      api.notify(error.message);
    } finally {
      if (chat || action === 'revise') generating = null;
      else saving = null;
      if (action === 'revise') revising = null;
      updateControls();
    }
  }
  outline.addEventListener('submit', event => {
    event.preventDefault();
    if (!save.disabled) submit('update', { ...drafts.get(active.id), acknowledgeClaims: !!manualReview.querySelector(':checked') });
  });
  compose.addEventListener('submit', event => {
    event.preventDefault();
    if (!send.disabled) submit('message', { message: message.value.trim() });
  });

  updateControls();
  return { refresh, show };
}

function mountHandoff(view, api) {
  const { element } = api;
  const launch = view.querySelector('.ws-draft');
  const linked = view.querySelector('.ws-linked');
  const dialog = element('dialog', null, 'ws-handoff');
  dialog.setAttribute('aria-labelledby', 'ws-handoff-title');
  dialog.innerHTML = `
    <form>
      <header><h2 id="ws-handoff-title">Prepare a draft</h2><button type="button" class="ws-cancel">Cancel</button></header>
      <p class="muted">Only saved versions are available. Nothing will be posted or scheduled.</p>
      <label>Saved version<select name="revision"></select></label>
      <div class="ws-existing"></div>
      <fieldset>
        <label>Shared caption<textarea name="caption" rows="4" maxlength="3000" required></textarea></label>
        <label>Library media<select name="media"></select></label>
        <details class="ws-transcript" hidden><summary>Video transcript</summary><p></p></details>
        <div>
          <strong>Destinations and channel copy</strong>
          <p class="muted">Optional. Leave a channel’s copy blank to use the shared caption.</p>
          <div class="ws-channels"></div>
        </div>
        <div class="ws-overrides"></div>
        <div class="ws-checks"></div>
        <div class="ws-bottom"><span role="status"></span><button class="primary">Check originality</button></div>
      </fieldset>
    </form>`;
  view.append(dialog);
  const form = dialog.querySelector('form');
  const select = form.elements.revision;
  const copy = form.elements.caption;
  const media = form.elements.media;
  const transcript = form.querySelector('.ws-transcript');
  const editor = form.querySelector('fieldset');
  const existing = form.querySelector('.ws-existing');
  const checks = form.querySelector('.ws-checks');
  const submit = form.querySelector('.primary');
  const status = form.querySelector('[role=status]');
  const cancel = form.querySelector('.ws-cancel');
  const variants = new Map();
  const edits = new Map();
  const names = api.names ?? { instagram: 'Instagram', tiktok: 'TikTok', x: 'X', bluesky: 'Bluesky', reddit: 'Reddit' };
  let active;
  let creative;
  let assets = {};
  let drafts = [];
  let versions;
  let selected;
  let clientId;
  let review;
  let busy = false;
  let separate = false;

  for (const [network, name] of Object.entries(names)) {
    const option = element('label');
    const check = element('input');
    check.type = 'checkbox';
    option.append(check, name);
    form.querySelector('.ws-channels').append(option);
    const label = element('label', name + ' caption');
    const input = element('textarea');
    input.rows = 2;
    input.maxLength = 3000;
    input.placeholder = 'Use shared caption';
    label.append(input);
    label.hidden = true;
    form.querySelector('.ws-overrides').append(label);
    check.onchange = () => { label.hidden = !check.checked; };
    variants.set(network, { check, input });
  }

  function navigate(draft) {
    dialog.close();
    api.navigate('compose', { draftId: draft.id });
  }

  function updateButton() {
    submit.textContent = review ? 'Create draft' : 'Check originality';
    submit.disabled = busy || !copy.value.trim() || !!checks.querySelector('[name=confirm]:not(:checked)');
  }

  function resetReview() {
    review = null;
    checks.replaceChildren();
    status.textContent = '';
    updateButton();
  }

  function showTranscript() {
    const value = assets[media.value]?.transcript;
    const text = typeof value === 'string' ? value : value?.text;
    transcript.hidden = !text;
    transcript.open = false;
    transcript.querySelector('p').textContent = text ?? '';
  }

  function loadVersion() {
    selected = versions.find(item => item.id === select.value);
    const saved = edits.get(selected.id);
    clientId = saved?.clientId ?? crypto.randomUUID();
    separate = saved?.separate ?? false;
    const previous = drafts.filter(item => item.source?.workshopId === active.id && item.source.revisionId === selected.id);
    existing.replaceChildren();
    editor.hidden = !!previous.length && !separate;
    if (editor.hidden) {
      existing.append(element('p', 'Reopen a draft to keep your composer edits, or start a separate copy from this version.'));
      for (const draft of previous) {
        const title = new Map(draft.fields).get('title') || 'Untitled draft';
        const open = element('button', 'Open ' + title + (previous.length > 1 ? ' · ' + new Date(draft.updatedAt).toLocaleString() : ''));
        open.type = 'button';
        open.onclick = () => navigate(draft);
        existing.append(open);
      }
      const another = element('button', 'Create a separate draft');
      another.type = 'button';
      another.onclick = () => {
        separate = true;
        existing.replaceChildren();
        editor.hidden = false;
        copy.focus();
      };
      existing.append(another);
    }
    copy.value = saved?.copy ?? draftCopy(selected.fields, active.concept);
    for (const [network, { check, input }] of variants) {
      const entry = saved?.channels.get(network);
      check.checked = entry?.checked ?? false;
      input.value = entry?.value ?? '';
      input.parentElement.hidden = !check.checked;
    }
    const idea = creative.ideas.find(item => item.id === active.ideaId);
    const preferred = saved?.media ?? selected.assetId ?? active.assetId ?? idea?.assetId ?? previous[0]?.assetId;
    media.value = preferred && assets[preferred] ? preferred : '';
    if (media.selectedIndex < 0) media.value = '';
    showTranscript();
    resetReview();
  }

  launch.onclick = () => {
    edits.clear();
    versions = active.revisions ?? [{ id: active.id, fields: active.fields, source: 'Original' }];
    const compared = view.querySelector('.ws-production select').value;
    select.replaceChildren(...versions.map((version, index) =>
      new Option(`Version ${index + 1} · ${version.source} · ${version.fields.format}`, version.id)).reverse());
    select.value = compared || versions.at(-1).id;
    media.replaceChildren(new Option('No media', ''));
    for (const [id, asset] of Object.entries(assets)) {
      if (asset.inspectionError || !/^(video|image)\//.test(asset.type)) continue;
      const title = asset.name || asset.type + ' · ' + id.slice(0, 8);
      media.add(new Option(title + (asset.briefId === active.briefId ? ' · This campaign' : ''), id));
    }
    loadVersion();
    dialog.showModal();
  };
  select.onchange = () => {
    const channels = new Map();
    for (const [network, { check, input }] of variants) channels.set(network, { checked: check.checked, value: input.value });
    edits.set(selected.id, { clientId, separate, copy: copy.value, media: media.value, channels });
    loadVersion();
  };
  media.onchange = showTranscript;
  cancel.onclick = () => dialog.close();
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  editor.addEventListener('input', event => {
    if (!checks.contains(event.target)) resetReview();
    else updateButton();
  });

  function showReview(result) {
    review = result;
    checks.replaceChildren();
    const overlaps = result.originality.checks;
    if (!overlaps.length) checks.append(element('p', 'No close match found in content history.'));
    for (const { section, status, matches } of overlaps) {
      const group = element('details');
      group.open = true;
      group.append(element('summary', (names[section] || section) + ' · ' + status));
      for (const match of matches) {
        group.append(element('strong', match.source + ' · ' + match.title), element('p', match.text));
      }
      checks.append(group);
    }
    if (result.warnings.length) {
      checks.append(element('strong', 'Check unsupported claims'));
      for (const warning of result.warnings) checks.append(element('p',
        (labels[warning.field] || names[warning.field]) + ' — ' + warning.text));
      const brief = creative.briefs.find(item => item.id === active.briefId);
      checks.append(element('p', 'Brief evidence — ' + (brief?.evidence || 'None provided.')));
    }
    function checkbox(name, text) {
      const label = element('label');
      const input = element('input');
      input.type = 'checkbox';
      input.name = name;
      label.append(input, text);
      checks.append(label);
    }
    if (overlaps.length) checkbox('reuse', 'Mark as intentional reuse');
    if (overlaps.length || result.warnings.length) checkbox('confirm', 'I reviewed the flagged content.');
    checks.scrollIntoView({ block: 'nearest' });
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || submit.disabled || editor.hidden) return;
    const channelCopy = {};
    for (const [network, { check, input }] of variants) {
      if (check.checked) channelCopy[network] = input.value;
    }
    const data = { workshopId: active.id, updatedAt: active.updatedAt, revisionId: selected.id,
      clientId, separate, copy: copy.value, channelCopy, assetId: media.value || null };
    busy = editor.disabled = select.disabled = cancel.disabled = true;
    status.textContent = review ? 'Saving draft…' : 'Checking history…';
    try {
      if (!review) {
        const result = await api.postJson(base + 'draft-check', data);
        if (dialog.open) showReview(result);
        status.textContent = '';
      } else {
        const result = await api.postJson(base + 'draft', { ...data, reviewId: review.reviewId,
          acknowledged: !!checks.querySelector('[name=confirm]:checked'),
          intentionalReuse: !!checks.querySelector('[name=reuse]:checked') });
        await api.refresh();
        navigate(result.draft);
        api.notify(result.reused ? 'Reopened your existing draft.' : 'Draft saved. Nothing scheduled.');
      }
    } catch (error) {
      resetReview();
      status.textContent = error.message;
    } finally {
      busy = editor.disabled = select.disabled = cancel.disabled = false;
      updateButton();
    }
  });

  return {
    refresh(next, library = {}, records = []) {
      creative = next;
      assets = library;
      drafts = records;
      const current = next.workshops.find(item => item.briefId === next.activeBriefId);
      if (dialog.open && (current?.id !== active.id || current.updatedAt !== active.updatedAt)) {
        dialog.close();
        api.notify('The workshop changed. Reopen draft setup to use the latest version.');
      }
    },
    update(current, blocked) {
      active = current;
      launch.disabled = blocked;
      const previous = drafts.find(item => item.source?.workshopId === current.id);
      linked.hidden = !previous;
      linked.onclick = previous ? () => navigate(previous) : null;
    },
  };
}
