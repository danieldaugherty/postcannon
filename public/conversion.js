import { renderPreflight } from './media.js';

// Shared by the composer and the local worker. Accept preset names only, never
// filter strings or client dimensions. Every preset fits X web as well as Reels.
export const shapes = {
  portrait: [720, 1280], square: [1080, 1080], landscape: [1280, 720], feed: [864, 1080],
};
export const limits = { instagram: 900, bluesky: 600, tiktok: 600, reddit: 900, x: 140 };

export function mount(root, api) {
  // A single plain text control survives the composer's existing FormData
  // journal, form.reset(), autosave and restore. Editor controls are transient.
  root.innerHTML = `
    <input type="text" name="videoVersions" hidden>
    <details>
      <summary>Video versions</summary>
      <div class="version-editor">
        <p class="muted">Create a local MP4 for one destination. The original stays unchanged.</p>
        <label>Destination<select class="version-destination"></select></label>
        <div class="version-pair">
          <label>Frame<select class="version-frame">
            <option value="portrait">Portrait · 9:16</option>
            <option value="landscape">Landscape · 16:9</option>
            <option value="square">Square · 1:1</option>
            <option value="feed">Feed · 4:5</option>
          </select></label>
          <label>Fit<select class="version-fit">
            <option value="pad">Pad with black</option>
            <option value="crop">Center crop</option>
          </select></label>
        </div>
        <div class="version-screen">
          <video controls playsinline preload="metadata" aria-label="Preview frame and trim"></video>
          <span hidden>This format cannot play here. Preview the finished MP4 after export.</span>
        </div>
        <div class="version-pair">
          <label>Start (seconds)<input class="version-start" inputmode="decimal"></label>
          <label>End (seconds)<input class="version-end" inputmode="decimal"></label>
        </div>
        <p class="version-guide muted"></p>
        <button type="button" class="version-export">Create and use version</button>
        <p class="version-message" role="status"></p>
      </div>
    </details>
    <div class="version-assignments"></div>`;
  const find = selector => root.querySelector(selector);
  const field = find('[name=videoVersions]');
  const details = find('details');
  const destination = find('.version-destination');
  const shape = find('.version-frame');
  const fit = find('.version-fit');
  const from = find('.version-start');
  const to = find('.version-end');
  const preview = find('video');
  const create = find('.version-export');
  const message = find('.version-message');
  const rows = find('.version-assignments');
  const label = network => api.names?.[network] ?? network;
  const jobs = new Map();
  const polling = new Set();
  let source, targets, assets, checks, selected, submitting, playback, revision = 0;
  root.hidden = true;

  function choose(network, id) {
    if (id) selected[network] = id;
    else delete selected[network];
    field.value = Object.keys(selected).length > 1 ? JSON.stringify(selected) : '';
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  async function ready(id) {
    // Recheck duplicates and any dependent controls without marking this
    // draft dirty again. The persisted job ID is also the finished asset ID.
    try { await api.refresh(); } catch { /* Polling already returned the asset. */ }
    if (targets.some(t => selected[t.network] === id)) {
      root.dispatchEvent(new Event('versionsready', { bubbles: true }));
    }
  }

  function showPreview(output) {
    playback = output;
    const [width, height] = output ? [output.width, output.height] : shapes[shape.value];
    const box = preview.parentElement;
    box.style.aspectRatio = width + ' / ' + height;
    box.style.maxWidth = (15 * width / height) + 'rem';
    preview.style.objectFit = output || fit.value === 'pad' ? 'contain' : 'cover';
    const network = destination.value;
    const range = network === 'instagram' ? '3–900' : '0.5–' + limits[network];
    const length = Math.round((Number(to.value) - Number(from.value)) * 1000) / 1000;
    find('.version-guide').textContent = output ? 'Playing the finished MP4.' :
      width + ' × ' + height + ' · ' + (Number.isFinite(length) ? length + ' s' : 'Check trim') +
      ' · ' + label(network) + ' export range ' + range + ' s';
    if (!details.open || !source) return;
    const url = '/media/' + encodeURIComponent((output || source).id);
    if (preview.getAttribute('src') !== url) {
      preview.hidden = false;
      preview.nextElementSibling.hidden = true;
      preview.src = url;
    }
  }

  function cue() {
    if (!playback && source && preview.readyState && Number(from.value) >= 0 &&
        Number(from.value) < source.duration) preview.currentTime = Number(from.value);
  }

  function edit() {
    const network = destination.value;
    if (!network || !source) return;
    const id = selected[network];
    const saved = assets[id]?.conversion ?? jobs.get(id);
    shape.value = saved?.shape ?? (['instagram', 'tiktok'].includes(network) ? 'portrait' :
      source.aspectRatio < 1 ? 'portrait' : 'landscape');
    fit.value = saved?.fit ?? 'pad';
    from.value = saved?.start ?? 0;
    to.value = saved?.end ?? source.duration;
    message.textContent = '';
    showPreview();
    cue();
  }

  details.addEventListener('toggle', () => {
    if (details.open && source) showPreview(playback);
    else preview.pause();
  });
  preview.addEventListener('loadedmetadata', cue);
  preview.addEventListener('play', () => {
    if (!playback && (preview.currentTime < Number(from.value) || preview.currentTime >= Number(to.value))) cue();
  });
  preview.addEventListener('timeupdate', () => {
    if (!playback && !preview.paused && preview.currentTime >= Number(to.value)) preview.pause();
  });
  preview.addEventListener('error', () => {
    preview.hidden = true;
    preview.nextElementSibling.hidden = false;
  });
  find('.version-editor').addEventListener('input', event => {
    event.stopPropagation();
    if (event.target === destination) edit();
    else {
      showPreview();
      if (event.target === from) cue();
    }
  });
  find('.version-editor').addEventListener('keydown', event => {
    if (event.key === 'Enter' && [from, to].includes(event.target)) {
      event.preventDefault();
      cue();
    }
  });
  root.closest('form')?.addEventListener('reset', () => {
    revision++;
    submitting = null;
    source = null;
    details.open = false;
    preview.removeAttribute('src');
    preview.load();
  });

  create.addEventListener('click', async () => {
    if (submitting || !source) return;
    const network = destination.value;
    const start = Number(from.value), end = Number(to.value);
    if (!from.value.trim() || !to.value.trim() || ![start, end].every(Number.isFinite) ||
        start < 0 || start >= end || end > source.duration) {
      message.textContent = 'Choose a start and end between 0 and ' + source.duration + ' seconds.';
      return;
    }
    const current = revision;
    submitting = network;
    create.disabled = true;
    message.textContent = 'Checking for an existing version…';
    try {
      const job = await api.postJson('/api/conversions', {
        sourceId: source.id, network, shape: shape.value, fit: fit.value, start, end,
      });
      if (current !== revision) return;
      jobs.set(job.id, job);
      submitting = null;
      choose(network, job.id);
      message.textContent = (job.reused ? 'Reusing a matching version for ' : 'Assigned export to ') + label(network) + '.';
      if (job.asset) ready(job.id);
    } catch (error) {
      if (current === revision) message.textContent = error.message;
    } finally {
      if (current === revision) {
        submitting = null;
        create.disabled = false;
        draw();
      }
    }
  });

  function watch(id) {
    if (polling.has(id)) return;
    polling.add(id);
    setTimeout(async () => {
      if (!targets.some(t => selected[t.network] === id)) {
        polling.delete(id);
        return;
      }
      try {
        const job = await api.call('/api/conversions/' + encodeURIComponent(id));
        jobs.set(id, job);
        if (job.asset) ready(job.id);
      } catch (error) {
        jobs.set(id, error.status === 404 ? { status: 'failed', error: error.message } :
          { status: 'offline', error: 'Waiting for the local service…' });
      } finally {
        polling.delete(id);
        draw();
      }
    }, jobs.get(id)?.status === 'offline' ? 4000 : 850);
  }

  function assignment(network, job, output) {
    const { element } = api;
    const row = element('div', null, 'version-row');
    const info = output ? output.width + ' × ' + output.height + ' · ' + (output.conversion?.fit === 'crop' ? 'Cropped' : 'Padded')
      : job?.error || (job?.status === 'running' ? job.progress + '% exported' : 'Waiting for export');
    row.append(element('strong', label(network)), element('span', info));
    if (job?.status === 'running') {
      const progress = element('progress');
      progress.max = 100;
      progress.value = job.progress;
      progress.setAttribute('aria-label', label(network) + ' export');
      row.append(progress);
    }
    const actions = element('div', null, 'actions');
    if (output) {
      const play = element('button', 'Preview MP4');
      play.type = 'button';
      play.onclick = () => {
        destination.value = network;
        details.open = true;
        edit();
        showPreview(output);
        preview.focus();
      };
      actions.append(play);
    }
    const restore = element('button', 'Use original');
    restore.type = 'button';
    restore.setAttribute('aria-label', 'Use original for ' + label(network));
    restore.onclick = () => {
      choose(network, null);
      if (destination.value === network) edit();
    };
    actions.append(restore);
    row.append(actions);
    return row;
  }

  function draw() {
    rows.replaceChildren();
    if (root.hidden || (!submitting && !targets.some(t => selected[t.network]))) {
      return renderPreflight(checks, targets, source);
    }
    const groups = new Map();
    let ready = true;
    checks.replaceChildren();
    for (const target of targets) {
      const { network } = target;
      const id = selected[network];
      const job = jobs.get(id);
      const output = assets[id] ?? job?.asset;
      if (id) {
        target.assetId = id;
        rows.append(assignment(network, job, output));
        if (!output && job?.status !== 'failed') watch(id);
      }
      if (submitting === network || (id && output?.sourceId !== source.id)) {
        ready = false;
        const reason = job?.error || (output ? 'Choose a version of this master.' : 'Wait for the export or use the original.');
        checks.append(api.element('p', label(network) + ' · ' + reason, 'version-block'));
        continue;
      }
      const file = id ? output : source;
      if (!groups.has(file)) groups.set(file, []);
      groups.get(file).push(target);
    }
    for (const [file, group] of groups) {
      const part = api.element('div');
      if (!renderPreflight(part, group, file)) ready = false;
      checks.append(part);
    }
    return ready && targets.length > 0;
  }

  function preflight(container, selection, master, library = {}) {
    checks = container;
    targets = selection;
    for (const target of targets) delete target.assetId;
    assets = library;
    const changed = source?.id !== master?.id;
    source = master;
    selected = { sourceId: master?.id };
    if (field.value) {
      try {
        const saved = JSON.parse(field.value);
        if (saved.sourceId === master?.id && master?.id) selected = saved;
        else field.value = '';
      } catch { field.value = ''; }
    }
    if (changed) {
      revision++;
      submitting = null;
      create.disabled = false;
      preview.removeAttribute('src');
      preview.load();
      playback = undefined;
    }
    root.hidden = !master?.id || !master?.type?.startsWith('video/') || !master.duration || !targets.length;
    if (root.hidden) {
      details.open = false;
      return draw();
    }
    const previous = destination.value;
    const networks = targets.map(t => t.network);
    if (Array.from(destination.options, option => option.value).join() !== networks.join()) {
      destination.replaceChildren(...networks.map(name => new Option(label(name), name)));
      if (networks.includes(previous)) destination.value = previous;
    }
    if (changed || previous !== destination.value || !from.value && !to.value) edit();
    return draw();
  }

  return { preflight };
}
