const savedText = asset => typeof asset?.transcript === 'string' ? asset.transcript : asset?.transcript?.text ?? '';

export function mount(root, api) {
  const form = root.closest('form');
  const { names, element } = api;
  root.innerHTML = `
    <details>
      <summary>Transcript &amp; captions</summary>
      <p class="transcript-hint muted"></p>
      <div class="transcript-tools" hidden>
        <input type="file" hidden accept=".txt,.vtt,.srt" aria-label="Transcript file">
        <label>Transcript<textarea rows="5" maxlength="100000" placeholder="Paste the spoken words here or import a file"></textarea></label>
        <div class="actions">
          <button type="button" class="transcript-import">Import file</button>
          <button type="button" class="transcript-save">Save transcript</button>
          <button type="button" class="transcript-latest" hidden>Load latest</button>
        </div>
        <label>Campaign voice<select class="transcript-brief"></select></label>
        <label>Caption suggestions for<select class="transcript-destinations"></select></label>
        <small>Generate sends the saved text and selected brief to Codex. Long transcripts use excerpts. Your captions stay unchanged until you apply a suggestion.</small>
        <button type="button" class="transcript-generate">Generate captions</button>
        <p role="status"></p>
        <div class="transcript-results"></div>
      </div>
    </details>`;
  const find = selector => root.querySelector(selector);
  const text = find('textarea');
  const file = find('input[type=file]');
  const save = find('.transcript-save');
  const load = find('.transcript-latest');
  const browse = find('.transcript-import');
  const brief = find('.transcript-brief');
  const destinations = find('.transcript-destinations');
  const generate = find('.transcript-generate');
  const results = find('.transcript-results');
  const message = find('[role=status]');
  const hint = find('.transcript-hint');
  const tools = find('.transcript-tools');
  const field = network => form.elements.namedItem(network + '-caption');
  // Corrections belong to the media library, never to the draft's small fields.
  const corrections = new Map();
  let current;
  let remote;
  let draft;
  let briefs = [];
  let channels = [];
  let preferred;
  let operation;
  const suggestions = new Map();

  function say(value, error = false) {
    message.textContent = value;
    message.classList.toggle('error', error);
  }

  function resetSuggestions() {
    suggestions.clear();
    results.replaceChildren();
    say('');
  }

  function controls() {
    if (!current) return;
    const stale = remote.revision > current.revision;
    const dirty = text.value.trim() !== current.text;
    const busy = !!operation;
    load.hidden = !stale;
    save.disabled = stale || busy || !dirty || !text.value.trim();
    browse.disabled = busy || stale;
    generate.disabled = busy || stale || dirty || !current.text || !channels.length;
    destinations.disabled = !channels.length || busy;
    brief.disabled = busy;
    for (const button of results.querySelectorAll('button')) button.disabled = busy || dirty || stale;
    if (stale) hint.textContent = 'Library details changed. Copy your edits before loading the latest transcript.';
    else if (!text.value.trim()) hint.textContent = 'No transcript yet. Import TXT, VTT or SRT, paste the spoken words, or write captions manually.';
    else if (dirty) hint.textContent = 'Review the transcript and save corrections to this video before generating.';
    else if (!channels.length) hint.textContent = 'Choose a destination to generate captions.';
    else hint.textContent = 'Saved with this video. Edit the text below to correct it.';
  }

  function edit() {
    if (text.value !== current.text) corrections.set(current.id, { ...current, edit: text.value });
    else corrections.delete(current.id);
    resetSuggestions();
    controls();
  }

  function loadText() {
    corrections.delete(remote.id);
    current = remote;
    text.value = current.text;
    operation = null;
    resetSuggestions();
    controls();
  }

  // Changing the active draft/video invalidates every outstanding response.
  // A second guard in generateFor covers edits while the model is running.
  async function run(label, action) {
    if (operation || !current) return;
    const token = operation = {};
    const valid = () => token === operation;
    say(label);
    controls();
    try {
      await action(valid);
    } catch (error) {
      if (valid()) say(error.message + ' You can still write captions manually.', true);
    } finally {
      if (valid()) {
        operation = null;
        controls();
      }
    }
  }

  root.addEventListener('input', event => event.stopPropagation());
  form.addEventListener('reset', () => { draft = undefined; operation = null; });
  text.oninput = edit;
  load.onclick = loadText;
  browse.onclick = () => file.click();
  file.onchange = () => {
    const selected = file.files[0];
    if (!selected) return;
    file.value = '';
    if (selected.size > 1000000) return say('Choose a transcript up to 1 MB or paste an excerpt.', true);
    if (text.value.trim() && !window.confirm('Replace the transcript in the editor? The saved copy stays until you save again.')) return;
    const before = text.value;
    run('Reading transcript…', async valid => {
      const raw = await selected.text();
      if (!valid()) return;
      const data = await api.postJson('/api/transcripts/parse', { filename: selected.name, text: raw });
      if (!valid() || before !== text.value) return;
      text.value = data.text;
      edit();
      text.focus();
    });
  };
  save.onclick = () => run('Saving transcript…', async valid => {
    const submitted = text.value;
    const data = await api.postJson('/api/transcripts/save', {
      assetId: current.id, revision: current.revision, text: submitted,
    });
    if (valid()) {
      current = remote = { id: current.id, revision: data.revision, text: data.transcript.text };
      if (text.value === submitted) text.value = current.text;
      edit();
      say('Transcript saved.');
    }
    await api.refresh();
  });

  function showSuggestions() {
    results.replaceChildren();
    for (const [network, caption] of suggestions) {
      const row = element('article');
      const actions = element('div', null, 'actions');
      const apply = element('button', field(network).value ? 'Replace ' + names[network] + ' override' : 'Use ' + names[network] + ' caption');
      apply.dataset.apply = network;
      const again = element('button', 'Regenerate ' + names[network]);
      apply.type = again.type = 'button';
      apply.onclick = () => {
        const input = field(network);
        input.value = caption;
        // Carry known provenance into Compose while preserving stronger media declarations.
        const ai = form.elements.namedItem('ai');
        if (ai && (!ai.value || ai.value === 'none')) ai.value = 'text';
        suggestions.delete(network);
        row.remove();
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      };
      again.onclick = () => generateFor([network]);
      actions.append(apply, again);
      row.append(element('strong', names[network]), element('p', caption), actions);
      results.append(row);
    }
  }

  function generateFor(networks) {
    const campaign = briefs.find(item => item.id === brief.value);
    const prior = new Map(networks.map(network => [network, field(network).value]));
    const snapshot = text.value;
    run('Drafting captions…', async valid => {
      const data = await api.postJson('/api/transcripts/captions', {
        assetId: current.id, revision: current.revision, networks,
        briefId: campaign?.id, briefUpdatedAt: campaign?.updatedAt,
      });
      if (!valid() || snapshot !== text.value) return;
      let skipped = false;
      for (const network of networks) {
        if (prior.get(network) !== field(network).value || !channels.includes(network)) {
          skipped = true;
          continue;
        }
        suggestions.set(network, data.captions[network]);
      }
      showSuggestions();
      say(skipped ? 'Kept your recent edits. Generate again for any changed destination.'
        : data.excerpted ? 'Suggestions use excerpts from the beginning, middle and end.' : 'Review the suggestions below.');
    });
  }
  generate.onclick = () => generateFor(destinations.value ? [destinations.value] : [...channels]);
  brief.onchange = () => {
    if (operation) operation = null;
    resetSuggestions();
    controls();
  };

  function sync({ draftId, source, asset, networks, creative }) {
    const id = asset?.type?.startsWith('video/') ? asset.id ?? null : null;
    const changed = draft !== draftId || (current?.id ?? null) !== id;
    if (changed) {
      operation = null;
      resetSuggestions();
      draft = draftId;
      remote = current = null;
      text.value = '';
      find('details').open = source?.type === 'watch';
    }
    tools.hidden = !id;
    if (!id) {
      hint.textContent = asset?.type?.startsWith('video/') ? 'Finish uploading this video to import a transcript.'
        : 'Attach a video to import its transcript, or enter captions directly in the composer.';
      return;
    }
    const revision = asset.libraryRevision ?? 0;
    if (!current || revision > remote.revision) {
      remote = { id, revision, text: savedText(asset) };
      current = corrections.get(id) ?? remote;
      text.value = current.edit ?? current.text;
      operation = null;
      resetSuggestions();
    }
    const preferredId = source?.briefId || asset.briefId || creative?.activeBriefId;
    const nextBriefs = creative?.briefs ?? [];
    const key = list => list.map(item => [item.id, item.updatedAt, item.name]);
    if (changed || preferred !== preferredId || JSON.stringify(key(briefs)) !== JSON.stringify(key(nextBriefs))) {
      const choice = changed || preferred !== preferredId ? preferredId : brief.value;
      preferred = preferredId;
      briefs = nextBriefs;
      brief.replaceChildren(new Option('Use the speaker’s voice', ''), ...briefs.map(item => new Option(item.name, item.id)));
      if (briefs.some(item => item.id === choice)) brief.value = choice;
      resetSuggestions();
      operation = null;
    }
    if (changed || channels.join() !== networks.join()) {
      channels = networks;
      destinations.replaceChildren(new Option('All selected destinations', ''),
        ...channels.map(network => new Option(names[network], network)));
      for (const key of suggestions.keys()) if (!channels.includes(key)) suggestions.delete(key);
      showSuggestions();
    }
    for (const button of results.querySelectorAll('[data-apply]')) {
      const network = button.dataset.apply;
      button.textContent = field(network).value ? 'Replace ' + names[network] + ' override' : 'Use ' + names[network] + ' caption';
    }
    controls();
  }
  return { sync };
}
