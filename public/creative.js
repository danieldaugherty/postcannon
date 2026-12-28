const endpoint = '/api/creative/briefs';
const details = [
  ['product', 'Product or service', 'What are you promoting?'],
  ['audience', 'Target audience', 'Who needs it, and when?'],
  ['problem', 'Customer problem', 'What gets in their way today?'],
  ['offer', 'Offer', 'What do they get and on what terms?'],
  ['goal', 'Campaign goal', 'What should someone do next?'],
  ['voice', 'Brand voice', 'How should the ad sound?'],
  ['evidence', 'Evidence', 'Approved claims, results or quotes'],
  ['constraints', 'Constraints', 'Required wording, limits or topics to avoid'],
];

export function mount(root, api) {
  const panel = api.element('section', undefined, 'panel creative-brief');
  panel.setAttribute('aria-labelledby', 'brief-title');
  panel.innerHTML = `
    <div class="brief-header">
      <div>
        <h2 id="brief-title">Campaign brief</h2>
        <p class="muted">Save what you know now. You can fill in the rest later.</p>
      </div>
      <div class="actions brief-switch" hidden>
        <select aria-label="Switch campaign"></select>
        <button type="button">New campaign</button>
        <button type="button" class="brief-edit" aria-controls="campaign-form">Edit brief</button>
      </div>
    </div>
    <form id="campaign-form">
      <label>Campaign name
        <input name="name" maxlength="120" placeholder="Defaults to the product name">
      </label>
      <div class="brief-fields"></div>
      <div class="brief-footer">
        <span class="muted" role="status"></span>
        <div class="actions">
          <button type="button" class="brief-delete" hidden>Delete campaign</button>
          <button type="button" class="brief-reset" hidden>Reset</button>
          <button type="submit" class="primary">Save brief</button>
        </div>
      </div>
    </form>`;

  const form = panel.querySelector('form');
  const fields = form.querySelector('.brief-fields');
  for (const [key, label, placeholder] of details) {
    const wrapper = api.element('label', label);
    const input = api.element('textarea');
    input.name = key;
    input.maxLength = 3000;
    input.rows = 2;
    input.placeholder = placeholder;
    wrapper.append(input);
    fields.append(wrapper);
  }
  root.append(panel);
  const updateGenerator = mountGenerator(root, api);
  const picker = panel.querySelector('select');
  const edit = panel.querySelector('.brief-edit');
  const add = panel.querySelector('.brief-switch button');
  const remove = form.querySelector('.brief-delete');
  const reset = form.querySelector('.brief-reset');
  const save = form.querySelector('[type=submit]');
  const status = form.querySelector('[role=status]');
  const inputs = [...form.querySelectorAll('input, textarea')];
  let collection = { briefs: [], activeBriefId: null, ideas: [] };
  let loaded = null;
  let busy = false;
  let dirty = false;
  let creating = false;

  function updateStatus() {
    dirty = inputs.some(input => input.value !== (loaded?.[input.name] ?? ''));
    reset.hidden = !dirty && (loaded !== null || !collection.briefs.length);
    reset.textContent = loaded || !collection.briefs.length ? 'Reset' : 'Cancel';
    save.disabled = busy || !dirty;
    edit.disabled = dirty;
    status.classList.remove('brief-error');
    status.textContent = dirty ? 'Unsaved changes' : loaded ? 'Saved' : 'New campaign';
    updateGenerator(loaded, dirty || busy);
  }

  function expand(expanded) {
    form.hidden = !expanded;
    edit.textContent = expanded ? 'Hide brief' : 'Edit brief';
    edit.setAttribute('aria-expanded', String(expanded));
  }

  function load(id, newCampaign = false) {
    const { briefs } = collection;
    creating = newCampaign;
    loaded = briefs.find(brief => brief.id === id) ?? null;
    picker.parentElement.hidden = !briefs.length;
    picker.replaceChildren();
    if (!loaded) picker.add(new Option('New campaign', ''));
    const counts = new Map();
    for (const { name, id } of briefs) {
      const count = (counts.get(name) ?? 0) + 1;
      counts.set(name, count);
      picker.add(new Option(count === 1 ? name : `${name} (${count})`, id));
    }
    picker.value = loaded?.id ?? '';
    add.hidden = remove.hidden = edit.hidden = !loaded;
    expand(!loaded);
    panel.querySelector('.brief-header p').textContent = loaded
      ? [loaded.product, loaded.audience].filter(Boolean).join(' · ') || loaded.name
      : 'Save what you know now. You can fill in the rest later.';
    for (const input of inputs) input.value = loaded?.[input.name] ?? '';
    updateStatus();
    updateGenerator(loaded, false, collection.ideas);
  }

  function refresh({ creative }) {
    if (!creative || busy) return;
    const changed = (loaded?.id ?? null) !== creative.activeBriefId ||
      collection.briefs.length !== creative.briefs.length ||
      creative.briefs.some((item, i) => item.id !== collection.briefs[i].id ||
        item.updatedAt !== collection.briefs[i].updatedAt ||
        (loaded?.id === item.id && item.updatedAt !== loaded.updatedAt));
    collection = creative;
    if (changed && !dirty && !creating) load(creative.activeBriefId);
    else updateGenerator(loaded, dirty, creative.ideas);
  }

  async function write(action, data) {
    if (busy) return;
    busy = true;
    updateGenerator(loaded, true);
    const controls = panel.querySelectorAll('select, button, input, textarea');
    for (const control of controls) control.disabled = true;
    status.textContent = action === '/select' ? 'Loading…' : 'Saving…';
    let error;
    try {
      collection = { ...collection, ...await api.postJson(endpoint + action, data) };
    } catch (cause) {
      error = cause;
    } finally {
      busy = false;
      for (const control of controls) control.disabled = false;
    }
    if (error) {
      updateStatus();
      status.classList.add('brief-error');
      status.textContent = error.message;
      if (form.hidden) api.notify(error.message);
      // Keep the edits visible, but let Reset recover an externally changed brief.
      if (dirty) {
        try { await api.refresh(); } catch { /* Keep the original error visible. */ }
      }
      return;
    }
    load(collection.activeBriefId);
    if (action === '/select') picker.focus();
    if (action === '/delete') api.notify('Campaign deleted.');
    if (!action) api.notify('Brief saved.');
    try {
      await api.refresh();
    } catch {
      api.notify('Campaign updated. Could not refresh the dashboard.');
    }
  }

  function canLeave() {
    return !dirty || window.confirm('Discard unsaved changes to this brief?');
  }

  function show({ briefId } = {}) {
    if (busy || !briefId || briefId === loaded?.id || !canLeave()) return;
    return write('/select', { id: briefId });
  }

  picker.addEventListener('change', () => {
    const briefId = picker.value;
    picker.value = loaded?.id ?? '';
    show({ briefId });
  });
  add.addEventListener('click', () => {
    if (!canLeave()) return;
    load(null, true);
    inputs[0].focus();
  });
  edit.addEventListener('click', () => expand(form.hidden));
  reset.addEventListener('click', () => {
    if (canLeave()) load(collection.activeBriefId);
  });
  remove.addEventListener('click', () => {
    if (loaded && window.confirm(`Permanently delete the brief for “${loaded.name}” and any unsaved changes?`)) {
      write('/delete', { id: loaded.id, updatedAt: loaded.updatedAt });
    }
  });
  form.addEventListener('input', updateStatus);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!dirty || busy) return;
    const data = Object.fromEntries(new FormData(form));
    if (loaded) Object.assign(data, { id: loaded.id, updatedAt: loaded.updatedAt });
    write('', data);
  });
  load(null);
  return { refresh, show };
}

function ideaCard(idea, { element, navigate }, decide, dismiss) {
  const card = element('article', undefined, 'concept-card');
  card.dataset.ideaId = idea.id;
  card.setAttribute('aria-label', idea.title);
  const plan = idea.format === 'text' && idea.hook && idea.execution?.startsWith(idea.hook)
    ? idea.execution.slice(idea.hook.length).trimStart() : idea.execution;
  card.append(element('span', idea.format, 'concept-format'), element('h3', idea.title),
    element('p', idea.hook, 'concept-hook'), element('p', plan, 'concept-plan'));
  const more = element('details');
  more.append(element('summary', 'Pitch details'));
  const details = element('dl');
  for (const [key, label] of [
    ['insight', 'Audience insight'], ['angle', 'Angle'], ['payoff', 'Payoff'],
    ['cta', 'Call to action'], ['freshness', 'What’s different'],
  ]) {
    details.append(element('dt', label), element('dd', idea[key]));
  }
  more.append(details);
  card.append(more);
  if (idea.originality?.status === 'uncertain') {
    const review = element('details', undefined, 'concept-review');
    review.append(element('summary', 'Possible overlap · compare examples'));
    for (const match of idea.originality.matches) {
      const source = element('p', `${match.source} · ${match.title}`);
      review.append(source, element('p', match.text, 'muted'));
      for (const url of new Set([match.url, ...(match.links ?? [])])) {
        if (!/^https?:\/\//i.test(url)) continue;
        const link = element('a', 'View original');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        review.append(link);
      }
    }
    card.append(review);
  }
  if (idea.status === 'rejected' && idea.feedback) {
    const feedback = element('div', undefined, 'concept-feedback');
    feedback.append(element('strong', 'Dismissal feedback'), element('p', idea.feedback));
    card.append(feedback);
  }

  const actions = element('div', undefined, 'actions concept-actions');
  function button(label, action, className) {
    const control = element('button', label, className);
    control.type = 'button';
    control.addEventListener('click', action);
    actions.append(control);
  }
  if (idea.status === 'rejected') {
    button('Restore', () => decide(idea, 'new'));
    button('Edit feedback', () => dismiss(idea));
  } else {
    if (idea.status === 'saved') button('Unsave', () => decide(idea, 'new'));
    else button('Save', () => decide(idea, 'saved'));
    button('Dismiss', () => dismiss(idea));
  }
  button('Open in workshop', () => navigate('workshop', { ideaId: idea.id }), 'concept-open');
  card.append(actions);
  return card;
}

function batchSummary({ ideas, requested, suppressed, missingFormats, invalid, historyCount, memorySize }) {
  const lines = [`${ideas.length} of ${requested} ideas added.`];
  if (suppressed) lines.push(`${suppressed} repeat${suppressed === 1 ? '' : 's'} filtered out.`);
  if (invalid) lines.push(`${invalid} incomplete or off-format.`);
  if (missingFormats.length) {
    lines.push(`No more distinct ${[...new Set(missingFormats)].join(', ')} pitches in this batch. Try a new audience detail or proof point.`);
  }
  lines.push(memorySize ? `Used ${historyCount} of ${memorySize} history entries for context.` : 'No prior history to compare.');
  return lines.join(' ');
}

function mountGenerator(root, api) {
  const { element } = api;
  const panel = element('section', undefined, 'panel idea-generator');
  panel.setAttribute('aria-labelledby', 'generate-title');
  panel.innerHTML = `
    <div class="generate-header">
      <h2 id="generate-title">Content ideas</h2>
      <div class="actions">
        <select aria-label="Idea format">
          <option value="mixed">Video, image and text</option>
          <option value="video">Video only</option>
          <option value="image">Image only</option>
          <option value="text">Text only</option>
        </select>
        <button type="button" class="primary" aria-describedby="generate-disclosure">Generate ideas</button>
      </div>
    </div>
    <p id="generate-disclosure" class="muted">Codex uses your brief, history excerpts, feedback and campaign performance to suggest up to three ideas.</p>
    <p role="status"></p>
    <div class="concept-list"></div>`;
  root.append(panel);
  const format = panel.querySelector('select');
  const generate = panel.querySelector('button');
  const status = panel.querySelector('[role=status]');
  const inbox = mountInbox(panel.querySelector('.concept-list'), api);
  const messages = new Map();
  let brief;
  let editing;
  let pending;

  function controls() {
    generate.disabled = Boolean(pending || editing || !brief);
    format.disabled = Boolean(pending);
    generate.textContent = pending ? 'Generating…' : 'Generate ideas';
    const message = pending && pending === brief?.id ? 'Checking suggestions against content history…'
      : !brief || editing ? 'Save the brief to generate ideas.'
      : messages.get(brief.id) ?? '';
    if (status.textContent !== message) status.textContent = message;
  }

  generate.addEventListener('click', async () => {
    if (generate.disabled) return;
    const { id: briefId, updatedAt } = brief;
    pending = briefId;
    controls();
    try {
      const result = await api.postJson('/api/creative/ideas/generate', {
        briefId, updatedAt, format: format.value, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      messages.set(briefId, batchSummary(result));
      inbox.addBatch(result);
      try { await api.refresh(); } catch { api.notify('Generation completed. Dashboard refresh failed.'); }
    } catch (error) {
      messages.set(briefId, error.message);
    } finally {
      pending = null;
      controls();
    }
  });

  return function update(current, disabled, ideas) {
    brief = current;
    editing = disabled;
    controls();
    if (ideas) inbox.refresh(current?.id, ideas);
  };
}

function mountInbox(root, api) {
  const { element } = api;
  root.innerHTML = `
    <div class="actions concept-filters" role="group" aria-label="Filter ideas"></div>
    <div class="concept-grid"></div>
    <dialog aria-labelledby="dismiss-title">
      <form>
        <h3 id="dismiss-title"></h3>
        <p class="muted">Future batches will avoid this pitch. You can restore it from Dismissed.</p>
        <label>Feedback (optional)
          <textarea rows="3" maxlength="500" placeholder="What should future ideas avoid?"></textarea>
        </label>
        <p role="alert"></p>
        <div class="actions">
          <button type="button">Cancel</button>
          <button type="submit" class="primary">Dismiss idea</button>
        </div>
      </form>
    </dialog>`;
  const filters = root.querySelector('.concept-filters');
  const grid = root.querySelector('.concept-grid');
  const dialog = root.querySelector('dialog');
  const feedback = dialog.querySelector('textarea');
  const error = dialog.querySelector('[role=alert]');
  const submit = dialog.querySelector('[type=submit]');
  const labels = { new: 'New', saved: 'Saved', rejected: 'Dismissed' };
  let briefId;
  let ideas = [];
  let selected = 'new';
  let limit = 9;
  let rendered;
  let reviewing;
  let writing = false;

  for (const value of Object.keys(labels)) {
    const button = element('button');
    button.type = 'button';
    button.value = value;
    button.addEventListener('click', () => {
      selected = value;
      limit = 9;
      render();
    });
    filters.append(button);
  }

  function render() {
    const scoped = briefId ? ideas.filter(idea => idea.briefId === briefId) : [];
    const key = [briefId, selected, limit, ...scoped.map(i => i.id + i.status + i.updatedAt)].join('|');
    if (rendered === key) return;
    rendered = key;
    root.hidden = !scoped.length;
    for (const button of filters.children) {
      const count = scoped.filter(i => i.status === button.value).length;
      button.textContent = `${labels[button.value]} (${count})`;
      button.setAttribute('aria-pressed', String(button.value === selected));
    }
    grid.replaceChildren();
    const visible = scoped.filter(idea => idea.status === selected);
    if (!visible.length) {
      grid.append(element('p', {
        new: 'You’ve reviewed every idea. Generate another batch or revisit your decisions.',
        saved: 'Save ideas from New to shortlist them here.',
        rejected: 'Dismissed ideas and your feedback will appear here.',
      }[selected], 'muted'));
    }
    for (const idea of visible.slice(0, limit)) grid.append(ideaCard(idea, api, decide, dismiss));
    if (visible.length > limit) {
      const more = element('button', 'Show more ideas', 'concept-more');
      more.type = 'button';
      more.addEventListener('click', () => {
        const next = limit;
        limit += 9;
        render();
        grid.children[next].querySelector('summary').focus();
      });
      grid.append(more);
    }
  }

  function dismiss(idea) {
    reviewing = idea;
    dialog.querySelector('h3').textContent = idea.title;
    feedback.value = idea.feedback ?? '';
    error.textContent = '';
    submit.textContent = idea.status === 'rejected' ? 'Save feedback' : 'Dismiss idea';
    dialog.showModal();
    feedback.focus();
  }

  dialog.querySelector('[type=button]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (writing) event.preventDefault(); });
  dialog.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    decide(reviewing, 'rejected', feedback.value);
  });

  async function decide(idea, status, reason = '') {
    if (writing || idea.briefId !== briefId) return;
    writing = true;
    const controls = root.querySelectorAll('button, textarea');
    for (const control of controls) control.disabled = true;
    try {
      const { idea: updated } = await api.postJson('/api/creative/ideas/decision', {
        briefId, ideaId: idea.id, status, feedback: reason, updatedAt: idea.updatedAt ?? idea.createdAt,
      });
      ideas = ideas.map(item => item.id === updated.id ? updated : item);
      if (dialog.open) dialog.close();
      render();
      api.notify(status === idea.status ? 'Feedback updated.' : `Moved to ${labels[status]}.`);
    } catch (cause) {
      if (dialog.open) error.textContent = cause.message;
      else api.notify(cause.message);
      return;
    } finally {
      writing = false;
      for (const control of controls) control.disabled = false;
    }
    if (briefId === idea.briefId) filters.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
    try { await api.refresh(); } catch { api.notify('Decision saved. Dashboard refresh failed.'); }
  }

  return {
    refresh(currentId, allIdeas) {
      if (currentId !== briefId) {
        if (dialog.open) dialog.close();
        briefId = currentId;
        selected = 'new';
        limit = 9;
      }
      ideas = allIdeas;
      render();
    },
    addBatch(result) {
      if (result.briefId !== briefId || !result.ideas.length) return;
      selected = 'new';
      limit = 9;
      // The regular dashboard poll may already have delivered the new ideas.
      ideas = [...result.ideas, ...ideas.filter(item => item.batchId !== result.batchId)];
      render();
    },
  };
}
