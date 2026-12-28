const labels = {
  media: 'Uploads', published: 'Published', queued: 'Queued', draft: 'Drafts', idea: 'Ideas',
  rejected: 'Rejected ideas', transcript: 'Transcripts', imported: 'Imported', canceled: 'Canceled',
};
const networks = { x: 'X', instagram: 'Instagram', bluesky: 'Bluesky', reddit: 'Reddit', tiktok: 'TikTok' };
const networkName = key => Object.hasOwn(networks, key) ? networks[key] : key;
const pageSize = 18;

export function mount(root, api) {
  const el = api.element;
  function field(label, control) {
    const wrapper = el('label', label);
    wrapper.append(control);
    return wrapper;
  }
  function button(label, action, className) {
    const control = el('button', label, className);
    control.type = 'button';
    control.addEventListener('click', action);
    return control;
  }
  function link(label, href, external = false) {
    const node = el('a', label);
    node.href = href;
    if (external) {
      node.target = '_blank';
      node.rel = 'noopener noreferrer';
    }
    return node;
  }
  const panel = el('section', undefined, 'panel memory');
  const coverage = el('p', undefined, 'muted');
  const gaps = el('p', undefined, 'muted memory-gaps');
  const filters = el('div', undefined, 'memory-filters');
  const query = el('input');
  query.type = 'search';
  query.placeholder = 'Files, captions, tags, campaigns or transcripts';
  const source = el('select');
  for (const [key, label] of Object.entries({ '': 'All work', ...labels })) source.append(new Option(label, key));
  const kind = el('select');
  kind.append(new Option('All formats', ''), new Option('Video', 'video'), new Option('Image', 'image'), new Option('Text', 'text'));
  const network = el('select');
  function setNetworks(keys, current) {
    const names = new Set([...Object.keys(networks), ...keys, current].filter(Boolean));
    network.replaceChildren(new Option('All networks', ''), ...[...names].map(key => new Option(networkName(key), key)));
    network.value = current;
  }
  setNetworks([], '');
  filters.append(field('Search library', query), field('Source', source), field('Format', kind), field('Network', network));
  const count = el('p', undefined, 'muted');
  count.setAttribute('role', 'status');
  const toolbar = el('div', undefined, 'memory-heading');
  const clear = button('Clear filters', () => {
    reset();
    load();
    query.focus();
  }, 'memory-toggle');
  toolbar.append(count, clear);
  const results = el('div', undefined, 'memory-results');
  const pages = el('div', undefined, 'actions');
  const previous = el('button', 'Previous');
  const next = el('button', 'Next');
  previous.type = next.type = 'button';
  pages.append(previous, next);
  const dialog = el('dialog', undefined, 'memory-dialog');

  const importer = el('details', undefined, 'memory-import');
  const summary = el('summary', 'Import past posts');
  const form = el('form');
  const file = el('input');
  file.type = 'file';
  file.accept = '.txt,.csv,.json';
  const format = el('select');
  format.append(new Option('Plain text', 'text'), new Option('CSV', 'csv'), new Option('JSON', 'json'));
  const content = el('textarea');
  content.rows = 5;
  content.required = true;
  const hint = el('small');
  function guide() {
    hint.textContent = {
      text: 'Separate posts with --- on its own line. Put each source URL on a separate line with its post.',
      csv: 'Include a text or caption column. Optional columns are title, network and url. Quote multiline captions.',
      json: 'Use an array of objects with text and optional title, network, url or links (an array of URLs).',
    }[format.value];
  }
  guide();
  format.addEventListener('change', guide);
  const upload = el('div', undefined, 'memory-filters');
  upload.append(field('Open a file to review', file), field('Import format', format));
  const submit = el('button', 'Import posts', 'primary');
  submit.type = 'submit';
  const feedback = el('p', undefined, 'muted');
  feedback.setAttribute('role', 'status');
  const actions = el('div', undefined, 'actions');
  actions.append(submit, feedback);
  form.append(el('p', 'Add published work from other accounts. Matching text shares one entry and keeps each source link. Up to 500 posts and 2 MB per batch.', 'muted'),
    upload, field('Paste or review posts', content), hint, actions);
  importer.append(summary, form);
  const heading = el('div', undefined, 'memory-heading');
  heading.append(el('h2', 'Media and content history'), coverage);
  panel.append(heading, gaps, importer, filters, toolbar, results, pages, dialog);
  root.replaceChildren(panel);

  function showCoverage(data) {
    const { counts, missingTranscripts, missingLinks, missingText, videos, uploads, grouped } = data;
    for (const option of source.options) {
      const key = option.value;
      const total = key === 'media' ? uploads : counts[key];
      option.textContent = key ? `${labels[key]} (${total})` : `All work (${grouped})`;
    }
    coverage.textContent = `${uploads} ${uploads === 1 ? 'upload' : 'uploads'} · ${counts.published} published · ${counts.imported} imported · ${counts.transcript} ${counts.transcript === 1 ? 'transcript' : 'transcripts'}`;
    const notes = [];
    if (missingTranscripts) notes.push(`${missingTranscripts} of ${videos} ${videos === 1 ? 'video' : 'videos'} without transcripts`);
    if (missingLinks) notes.push(`${missingLinks} missing source ${missingLinks === 1 ? 'link' : 'links'}`);
    if (missingText) notes.push(`${missingText} without body text`);
    gaps.textContent = (notes.length ? notes.join(' · ') + '. ' : '') +
      'Only workspace content and imports are included.';
  }

  let briefs = [];
  function openForm(title, controls, action, onSubmit) {
    const heading = el('h2', title);
    heading.id = 'memory-dialog-heading';
    dialog.setAttribute('aria-labelledby', heading.id);
    const form = el('form');
    const actions = el('div', undefined, 'actions');
    const submit = el('button', action, 'primary');
    submit.type = 'submit';
    const problem = el('p', undefined, 'error');
    problem.setAttribute('role', 'alert');
    const cancel = button('Cancel', () => dialog.close());
    actions.append(cancel, submit);
    form.append(heading, ...controls, problem, actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      submit.disabled = cancel.disabled = true;
      try {
        await onSubmit();
      } catch (error) {
        problem.textContent = error.message;
      } finally {
        submit.disabled = cancel.disabled = false;
      }
    });
    dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
    dialog.replaceChildren(form);
    dialog.showModal();
  }

  function edit(item) {
    const tags = el('input');
    tags.value = item.asset.tags.join(', ');
    const campaign = el('select');
    campaign.append(new Option('No assigned campaign', ''), ...briefs.map(brief => new Option(brief.name, brief.id)));
    campaign.value = item.asset.briefId || '';
    const transcript = el('textarea');
    transcript.rows = 7;
    transcript.value = item.transcript;
    const inputs = [el('p', item.title, 'muted'), field('Tags, separated by commas', tags), field('Campaign', campaign)];
    if (item.format === 'video') inputs.push(field('Transcript', transcript));
    openForm('Edit media details', inputs, 'Save details', async () => {
      await api.postJson('/api/memory/asset', {
        assetId: item.assetId, revision: item.asset.revision, briefId: campaign.value,
        tags: tags.value.split(',').map(tag => tag.trim()).filter(Boolean),
        transcript: transcript.value === item.transcript ? undefined : transcript.value,
      });
      dialog.close();
      await api.refresh();
    });
  }

  function reuse(item) {
    const hasMedia = Boolean(item.asset && !item.asset.inspectionError);
    const choices = [];
    for (const entry of item.usages ?? [item]) {
      const add = (caption, network) => {
        if (!caption || choices.some(choice => choice.entry === entry && choice.caption === caption)) return;
        choices.push({ entry, caption, network, label: [entry.title, networkName(network)].filter(Boolean).join(' · ') });
      };
      add(entry.caption);
      for (const target of entry.targets ?? []) add(target.caption, target.network);
      if (!choices.some(choice => choice.entry === entry)) {
        add(entry.ideaId ? [entry.hook, entry.cta].filter(Boolean).join('\n') : entry.text);
      }
    }
    if (item.transcript) choices.push({ entry: item, caption: item.transcript, label: 'Transcript' });
    const mode = el('select');
    if (hasMedia && choices.length) mode.append(new Option('Media and copy', 'both'));
    if (hasMedia) mode.append(new Option('Media only', 'media'));
    if (choices.length) mode.append(new Option('Copy only', 'copy'));
    const origin = el('select');
    origin.append(...choices.map((choice, i) => new Option(choice.label, String(i))));
    const selected = choices.findIndex(choice => network.value && choice.network === network.value);
    if (selected >= 0) origin.selectedIndex = selected;
    const title = el('input');
    title.maxLength = 120;
    const caption = el('textarea');
    caption.rows = 6;
    const captionField = field('Shared caption', caption);
    const originField = field('Copy from', origin);
    const length = el('small');
    captionField.append(length);
    function checkLength() {
      length.textContent = `${caption.value.length.toLocaleString()} / 3,000 characters`;
      caption.setCustomValidity(caption.value.length > 3000 ? 'Shorten the caption to 3,000 characters.' : '');
    }
    function selectOrigin() {
      const chosen = choices[origin.selectedIndex];
      title.value = (chosen?.entry.title || item.title || 'Reused content').slice(0, 120);
      caption.value = chosen?.caption || '';
      checkLength();
    }
    function changeMode() {
      caption.disabled = captionField.hidden = mode.value === 'media';
      originField.hidden = caption.disabled || choices.length < 2;
      caption.required = !caption.disabled;
    }
    selectOrigin();
    changeMode();
    origin.addEventListener('change', selectOrigin);
    mode.addEventListener('change', changeMode);
    caption.addEventListener('input', checkLength);
    const clientId = crypto.randomUUID();
    openForm('Reuse in a new draft', [el('p', 'Review the copy before opening Compose. Choose destinations and timing there.', 'muted'),
      field('Reuse', mode), originField, field('Draft name', title), captionField], 'Create draft', async () => {
      const chosen = choices[origin.selectedIndex];
      const draft = await api.postJson('/api/memory/reuse', {
        id: item.id, clientId, mode: mode.value, title: title.value, caption: caption.value,
        copyId: !caption.disabled && chosen?.entry !== item ? chosen?.entry.id : undefined,
        network: caption.disabled ? undefined : chosen?.network,
      });
      dialog.close();
      try { await api.refresh(); }
      catch { api.notify('Draft saved. Refresh to see the latest changes.'); }
      api.navigate('compose', { draftId: draft.id });
    });
  }

  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && target.isConnected) {
        if (!target.hasAttribute('src')) target.src = target.dataset.src;
      } else if (target.hasAttribute('src')) {
        target.removeAttribute('src');
        target.load();
      }
    }
  });
  function thumbnail(item) {
    const path = '/media/' + encodeURIComponent(item.assetId);
    const frame = link('', path, true);
    frame.className = 'memory-frame';
    frame.setAttribute('aria-label', 'Open original media for ' + item.title);
    const video = item.format === 'video';
    const preview = el(video ? 'video' : 'img');
    preview.addEventListener('error', () => {
      if (preview.hasAttribute('src')) frame.replaceChildren(el('span', 'Open media'));
    });
    if (video) {
      preview.muted = preview.playsInline = true;
      preview.preload = 'metadata';
      preview.dataset.src = path + '#t=0.05';
      observer.observe(preview);
      if (item.asset.duration) {
        const seconds = Math.ceil(item.asset.duration);
        frame.append(el('span', Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')));
      }
    } else {
      preview.alt = '';
      preview.loading = 'lazy';
      preview.src = path;
    }
    frame.append(preview);
    return frame;
  }
  function showCopy(text) {
    const body = el('p', text, 'memory-copy');
    if (text.length <= 320 && text.split('\n').length <= 5) return body;
    const wrapper = el('div');
    const toggle = button('Show full text', () => {
      const collapsed = body.classList.toggle('memory-short');
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.textContent = collapsed ? 'Show full text' : 'Show less';
    }, 'memory-toggle');
    toggle.setAttribute('aria-expanded', 'false');
    body.classList.add('memory-short');
    wrapper.append(body, toggle);
    return wrapper;
  }

  function origins(item) {
    const links = el('div', undefined, 'memory-origins');
    const kinds = item.sources ?? [item.source];
    if (item.postId) {
      if (kinds.includes('published') || kinds.includes('canceled')) links.append(link('History', '#history?postId=' + encodeURIComponent(item.postId)));
      if (kinds.includes('queued')) links.append(link('Queue', '#queue?postId=' + encodeURIComponent(item.postId)));
    }
    if (item.draftId) links.append(link('Open draft', '#compose?draftId=' + encodeURIComponent(item.draftId)));
    if (item.briefId) links.append(link(item.campaign || 'Campaign', '#ideas?briefId=' + encodeURIComponent(item.briefId)));
    if (item.originalId) links.append(link('Original in Library', '#library?id=' + encodeURIComponent(item.originalId)));
    if (item.asset?.sourceId) links.append(link('Master file', '#library?id=' + encodeURIComponent('asset:' + item.asset.sourceId)));
    for (const target of item.targets ?? []) {
      const label = [networkName(target.network), target.status].filter(Boolean).join(' · ');
      if (target.url) links.append(link(label || new URL(target.url).hostname, target.url, true));
      else if (target.status === 'published' || item.source === 'imported') {
        links.append(el('span', [label, 'No source link'].filter(Boolean).join(' · ')));
      } else if (label) links.append(el('span', label));
    }
    if (item.source === 'transcript') {
      for (const url of item.links) links.append(link(new URL(url).hostname, url, true));
    }
    return links;
  }

  function renderItem(item) {
    const article = el('article');
    if (item.asset) article.append(thumbnail(item));
    const body = el('div', undefined, 'memory-body');
    const header = el('div', undefined, 'memory-heading');
    const singular = { draft: 'Draft', idea: 'Idea', rejected: 'Rejected idea', transcript: 'Transcript' };
    const kinds = (item.sources ?? [item.source]).map(key => singular[key] || labels[key]);
    const name = item.source === 'media' ? item.format : kinds.join(' · ');
    const meta = [name, item.status];
    if (item.asset) {
      const { width, height, createdAt, size } = item.asset;
      if (width && height) meta.push(width + ' × ' + height);
      if (size) meta.push(size < 1048576 ? Math.ceil(size / 1024) + ' KB' : (size / 1048576).toFixed(1) + ' MB');
      if (createdAt) meta.push(new Date(createdAt).toLocaleDateString());
    }
    header.append(el('h3', item.title), el('span', meta.filter(Boolean).join(' · '), 'muted'));
    body.append(header);
    if (item.source === 'media') {
      const summary = [item.usages.length === 1 ? '1 use' : item.usages.length + ' uses', ...item.networks.map(networkName)];
      const campaigns = new Set(item.usages.map(entry => entry.campaign).filter(Boolean));
      body.append(el('p', [...summary, ...campaigns].join(' · '), 'muted'));
    }
    if (item.text) body.append(showCopy(item.text));
    if (item.feedback) body.append(el('p', 'Feedback — ' + item.feedback, 'muted'));
    if (item.tags.length) {
      const tags = el('div', undefined, 'memory-tags');
      for (const tag of item.tags) tags.append(button(tag, () => {
        query.value = tag;
        focusId = '';
        load();
      }));
      body.append(tags);
    }
    body.append(origins(item));
    if (item.usages?.length) {
      const uses = el('details');
      uses.append(el('summary', 'Past usage and captions'));
      for (const entry of item.usages) {
        const row = el('div', undefined, 'memory-use');
        row.append(el('strong', entry.title));
        if (entry.text) row.append(showCopy(entry.text));
        row.append(origins(entry));
        uses.append(row);
      }
      body.append(uses);
    }
    if (item.transcript) {
      const transcript = el('details');
      transcript.append(el('summary', 'Transcript'), el('p', item.transcript, 'memory-copy'));
      body.append(transcript);
    }
    if (item.asset?.inspectionError) body.append(el('p', item.asset.inspectionError, 'error'));
    const controls = el('div', undefined, 'actions');
    if (item.text || item.transcript || (item.asset && !item.asset.inspectionError)) {
      controls.append(button('Reuse in draft', () => reuse(item), 'primary'));
    }
    if (item.source === 'media') controls.append(button('Edit details', () => edit(item)));
    else if (item.asset) controls.append(link('Media details', '#library?id=' + encodeURIComponent('asset:' + item.assetId)));
    body.append(controls);
    article.append(body);
    return article;
  }

  let offset = 0;
  let request = 0;
  let timer;
  let snapshot;
  let focusId = '';
  function reset() {
    query.value = source.value = kind.value = network.value = focusId = '';
  }
  async function load(start = 0) {
    clearTimeout(timer);
    const current = ++request;
    const params = new URLSearchParams({ view: 'library', q: query.value.trim(), source: source.value,
      format: kind.value, network: network.value, offset: start, limit: pageSize });
    if (focusId) params.set('id', focusId);
    clear.hidden = ![focusId, query.value, source.value, kind.value, network.value].some(Boolean);
    try {
      const data = await api.call('/api/memory?' + params);
      if (current !== request) return;
      if (start && !data.items.length) return load();
      offset = start;
      showCoverage(data.coverage);
      setNetworks(data.networks, network.value);
      observer.disconnect();
      results.replaceChildren(...data.items.map(renderItem));
      count.textContent = data.total ? `${offset + 1}–${offset + data.items.length} of ${data.total}` :
        data.coverage.grouped ? 'No matches. Try another word or filter.' : 'Upload media in Compose or import past posts here.';
      pages.hidden = data.total <= pageSize;
      previous.disabled = offset === 0;
      next.disabled = offset + pageSize >= data.total;
    } catch (error) {
      if (current !== request) return;
      count.textContent = error.message;
      observer.disconnect();
      results.replaceChildren();
      pages.hidden = true;
    }
  }
  pages.hidden = true;
  query.addEventListener('input', () => {
    focusId = '';
    clearTimeout(timer);
    request++;
    timer = setTimeout(load, 180);
  });
  for (const control of [source, kind, network]) control.addEventListener('change', () => {
    focusId = '';
    load();
  });
  async function changePage(start) {
    await load(start);
    toolbar.scrollIntoView({ block: 'start' });
  }
  previous.addEventListener('click', () => changePage(offset - pageSize));
  next.addEventListener('click', () => changePage(offset + pageSize));

  file.addEventListener('change', async () => {
    const selected = file.files[0];
    if (!selected) return;
    feedback.textContent = '';
    content.disabled = submit.disabled = true;
    try {
      if (selected.size > 2_000_000) throw new Error('Split the file into batches under 2 MB.');
      const text = await selected.text();
      if (selected !== file.files[0]) return;
      content.value = text;
      format.value = /\.csv$/i.test(selected.name) ? 'csv' : /\.json$/i.test(selected.name) ? 'json' : 'text';
      guide();
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      content.disabled = submit.disabled = false;
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = content.disabled = file.disabled = format.disabled = true;
    try {
      const body = { content: content.value, format: format.value };
      if (new Blob([JSON.stringify(body)]).size > 2_000_000) throw new Error('Split this batch into smaller parts to fit 2 MB including formatting.');
      const { added, updated, skipped } = await api.postJson('/api/memory/import', body);
      feedback.textContent = `${added} added · ${updated} updated · ${skipped} duplicates skipped`;
      content.value = file.value = '';
      reset();
      source.value = 'imported';
      await load();
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      submit.disabled = content.disabled = file.disabled = format.disabled = false;
    }
  });

  return {
    show(params = {}) {
      reset();
      focusId = params.id ?? (params.assetId ? 'asset:' + params.assetId : '');
      if (params.format) kind.value = params.format;
      if (params.network) setNetworks([], params.network);
      if (params.q != null) query.value = params.q;
      if (params.source != null) source.value = params.source;
      return load();
    },
    refresh(state) {
      briefs = state.creative?.briefs ?? [];
      if (root.closest('[hidden]')) return;
      const version = JSON.stringify([state.posts, state.drafts, state.creative?.ideas, briefs, state.assets, state.memoryImports]);
      if (version === snapshot) return;
      snapshot = version;
      return load(offset);
    },
  };
}
