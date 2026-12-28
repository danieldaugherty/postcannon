function time(ms) {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + '.' +
    String(ms % 1000).padStart(3, '0');
}

const mediaUrl = id => '/media/' + encodeURIComponent(id);
const isVideo = asset => asset?.id && asset.type?.startsWith('video/') && asset.duration > 0;

export function mount(root, api) {
  const { element } = api;
  const name = network => api.names?.[network] ?? network;
  root.hidden = true;
  root.innerHTML = `
    <input type="text" name="videoCovers" hidden>
    <details>
      <summary>Video cover</summary>
      <fieldset class="cover-editor">
        <label>Destination<select></select></label>
        <p class="cover-use muted"></p>
        <video muted playsinline preload="metadata" aria-label="Selected cover frame"></video>
        <p class="cover-fallback" hidden>Browser preview unavailable. Make an MP4 version for scrubbing or save a timestamp to see the JPEG.</p>
        <label>Choose a frame
          <input type="range" min="0" step="1" value="0" aria-label="Cover time">
        </label>
        <div class="cover-controls">
          <button type="button" data-step="-1" aria-label="Previous frame">−1 frame</button>
          <output></output>
          <button type="button" data-step="1" aria-label="Next frame">+1 frame</button>
        </div>
        <button type="button" class="cover-save">Save cover</button>
        <small>Saved locally as a JPEG up to 1920 pixels on the long edge. No credits used.</small>
      </fieldset>
      <p role="status" class="cover-status"></p>
    </details>
    <div class="cover-saved"></div>`;
  const find = selector => root.querySelector(selector);
  const form = root.closest('form');
  const field = find('[name=videoCovers]');
  const details = find('details');
  const editor = find('.cover-editor');
  const video = find('video');
  const slider = find('input[type=range]');
  const select = find('select');
  const status = find('.cover-status');
  const saved = find('.cover-saved');
  const local = new Map();
  let masterId, choices = {}, clips = new Map(), pending, timer, renderKey, queuedSeek;
  let instagramReview = false;
  const clip = () => clips.get(select.value);

  // One decoder for the open editor. Never seek once per pointer event while
  // a previous seek is still pending, especially with long GOPs or 4K sources.
  function seek() {
    clearTimeout(timer);
    timer = null;
    if (!details.open || !video.readyState || !clip()) return;
    queuedSeek = video.seeking;
    if (queuedSeek) return;
    const desired = slider.valueAsNumber / 1000;
    if (Math.abs(video.currentTime - desired) > 0.0005) video.currentTime = desired;
  }

  function updateTime() {
    const value = time(slider.valueAsNumber);
    find('output').value = value;
    slider.setAttribute('aria-valuetext', value);
    // Throttle instead of deferring the entire preview until dragging stops.
    timer ??= setTimeout(seek, 45);
  }

  function release() {
    clearTimeout(timer);
    timer = null;
    queuedSeek = false;
    if (video.hasAttribute('src')) {
      video.removeAttribute('src');
      video.load();
    }
  }

  function openClip() {
    const asset = clip();
    if (!asset || !details.open) return release();
    const network = select.value;
    find('.cover-use').textContent = network === 'instagram' && !instagramReview
      ? 'Instagram Reels uses the selected time in this video.'
      : network === 'bluesky' ? 'Download only. Bluesky chooses its own thumbnail.'
      : 'Download the JPEG for manual use where the destination allows custom covers.';
    slider.max = Math.ceil(asset.duration * 1000) - 1;
    slider.value = choices[network]?.coverMs ?? 0;
    updateTime();
    const url = mediaUrl(asset.id);
    if (video.getAttribute('src') !== url) {
      video.hidden = false;
      find('.cover-fallback').hidden = true;
      video.src = url;
    }
  }

  details.addEventListener('toggle', openClip);
  video.addEventListener('loadedmetadata', seek);
  video.addEventListener('seeked', () => { if (queuedSeek) seek(); });
  video.addEventListener('error', () => {
    video.hidden = true;
    find('.cover-fallback').hidden = false;
  });
  editor.addEventListener('input', event => {
    event.stopPropagation();
    status.textContent = '';
    if (event.target === select) openClip();
    else updateTime();
  });
  for (const button of editor.querySelectorAll('[data-step]')) {
    button.onclick = () => {
      if (!clip()) return;
      const frames = Math.floor(slider.valueAsNumber * clip().fps / 1000) + Number(button.dataset.step);
      slider.value = Math.ceil(frames * 1000 / clip().fps);
      updateTime();
      status.textContent = '';
    };
  }

  function remember() {
    field.value = Object.keys(choices).length ? JSON.stringify({ masterId, choices }) : '';
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  find('.cover-save').onclick = async () => {
    if (!clip() || pending) return;
    const network = select.value;
    const request = pending = { sourceId: clip().id, coverMs: slider.valueAsNumber };
    editor.disabled = true;
    status.textContent = 'Saving this frame…';
    try {
      const cover = await api.postJson('/api/covers', request);
      if (request !== pending) return;
      if (clips.get(network)?.id !== request.sourceId) {
        status.textContent = 'The selected video changed. Choose a frame from the new version.';
        return;
      }
      local.set(cover.id, cover);
      choices[network] = { ...request, coverId: cover.id };
      pending = null;
      remember();
      status.textContent = name(network) + ' cover saved at ' + time(cover.coverMs) + '.';
      await api.refresh().catch(() => {});
    } catch (error) {
      if (pending === request) status.textContent = error.message;
    } finally {
      if (pending === request) pending = null;
      if (!pending) editor.disabled = false;
    }
  };

  function reset() {
    pending = null;
    renderKey = null;
    editor.disabled = false;
    status.textContent = '';
    details.open = false;
    release();
  }
  form?.addEventListener('reset', reset);

  function draw(assignments) {
    const previous = select.value;
    const networks = [...clips.keys()];
    select.replaceChildren(...networks.map(network => new Option(name(network), network)));
    if (networks.includes(previous)) select.value = previous;
    root.hidden = !networks.length;
    if (root.hidden) details.open = false;
    openClip();
    saved.replaceChildren();

    // Keep the composer's existing crop estimate intact behind the real frame.
    for (const variant of form?.querySelectorAll('.composer-variant') ?? []) {
      const network = variant.dataset.network;
      const card = variant.querySelector('.composer-post');
      const prior = card?.querySelector('.cover-preview');
      const cover = assignments.get(network);
      if (!cover) {
        prior?.remove();
        continue;
      }
      if (!card || prior?.dataset.cover === cover.id) continue;
      prior?.remove();
      const figure = element('figure', null, 'cover-preview');
      figure.dataset.cover = cover.id;
      const image = element('img');
      image.alt = name(network) + ' saved frame at ' + time(cover.coverMs);
      image.src = mediaUrl(cover.id);
      figure.append(image, element('figcaption', network === 'instagram' && !instagramReview ? 'Reel cover' : 'Saved JPEG'));
      card.prepend(figure);
    }

    for (const [network, cover] of assignments) {
      const row = element('div', null, 'cover-row');
      const remove = element('button', 'Remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + name(network) + ' cover');
      remove.onclick = () => {
        if (pending && network === select.value) {
          pending = null;
          editor.disabled = false;
        }
        delete choices[network];
        status.textContent = '';
        remember();
      };
      row.append(element('strong', name(network) + (cover ? ' · ' + time(cover.coverMs) : ' · Remove or replace missing cover')));
      if (cover) {
        const download = element('a', 'Download JPEG');
        download.href = mediaUrl(cover.id);
        download.download = name(network) + '-cover.jpg';
        download.setAttribute('aria-label', 'Download ' + name(network) + ' cover JPEG');
        row.append(download);
      }
      row.append(remove);
      saved.append(row);
    }
  }

  function preflight(targets, master, assets = {}) {
    instagramReview = targets.some(target => target.network === 'instagram' && target.delivery === 'dia');
    if (masterId !== master?.id) reset();
    masterId = master?.id;
    choices = {};
    if (field.value) {
      try {
        const record = JSON.parse(field.value);
        if (masterId && record.masterId === masterId) choices = record.choices ?? {};
        else field.value = '';
      } catch { field.value = ''; }
    }

    clips = new Map();
    const assignments = new Map();
    for (const target of targets) {
      const { network, assetId } = target;
      delete target.coverId;
      const video = assetId ? assets[assetId] : master;
      if (!isVideo(video)) continue;
      clips.set(network, video);
      const choice = choices[network];
      if (!choice || choice.sourceId !== video.id) continue;
      const cover = assets[choice.coverId] ?? local.get(choice.coverId);
      if (cover?.sourceId === video.id && cover.type === 'image/jpeg' && !cover.inspectionError) {
        target.coverId = cover.id;
        assignments.set(network, cover);
      } else assignments.set(network, null);
    }
    const key = JSON.stringify([...clips].map(([network, video]) =>
      [network, video.id, instagramReview, assignments.has(network) ? assignments.get(network)?.id ?? 'missing' : '']));
    if (renderKey !== key) {
      renderKey = key;
      draw(assignments);
    }
    return !pending && ![...assignments.values()].includes(null);
  }
  return { preflight };
}

