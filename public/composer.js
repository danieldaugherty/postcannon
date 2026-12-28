import { mountReddit } from './reddit.js';
import { mountPolicy, policyAsset } from './policy.js';
import { mount as mountConversion } from './conversion.js';
import { mount as mountCover } from './cover.js';
import { mount as mountTranscript } from './transcript.js';
import { mountDuplicates } from './duplicates.js';
import { formatLocal, localTime } from './time.js';

const types = ['video/mp4', 'video/quicktime', 'video/webm', 'image/jpeg', 'image/png'];
const readiness = { ready: 'Ready', review: 'Review', error: 'Needs attention', setup: 'Setup needed', unchecked: 'Untested' };
const crops = { instagram: [4, 5], tiktok: [9, 16], x: [16, 9], bluesky: [4, 3], reddit: [16, 9] };
const recoveryKey = 'postcannon.composer.v1';
const preflightError = 'Fix the highlighted destinations or deselect them.';

// Synchronous text journal per tab, plus the most recent session for a browser
// restart. The server is authoritative for clean drafts and consumed IDs.
function recovery() {
  try {
    return JSON.parse(sessionStorage.getItem(recoveryKey) ?? localStorage.getItem(recoveryKey));
  } catch {
    return null;
  }
}

async function mediaCache(operation, key, file) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('postcannon-composer', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('uploads');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('uploads', operation === 'get' ? 'readonly' : 'readwrite');
      const store = tx.objectStore('uploads');
      const request = operation === 'put' ? store.put(file, key) : store[operation](key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function forgetFile(pending) {
  if (pending) mediaCache('delete', pending.key).catch(() => {});
}

function fromServer(draft) {
  return { ...draft, version: draft.version ?? 0, dirty: false };
}

export function mount(root, api) {
  const { element, names, networkIcon, icon } = api;
  const list = document.querySelector('#drafts');
  root.innerHTML = `
    <form id="composer" autocomplete="off" inert>
      <div class="composer-columns">
        <div class="composer-section panel">
          <div class="composer-name">
            <label for="draft-title">Draft name</label>
            <div class="actions">
              <button id="back-to-workshop" type="button" hidden>Back to workshop</button>
              <button id="back-to-batch" type="button" hidden>Back to batch</button>
              <button id="back-to-library" type="button" hidden>Original in Library</button>
            </div>
            <input id="draft-title" name="title" required maxlength="120" placeholder="Weekend recap">
          </div>
          <label id="draft-campaign" hidden>Campaign
            <select aria-label="Draft campaign"></select>
          </label>
          <div class="composer-drop" id="media-drop">
            <input id="file" type="file" hidden accept="${types.join(',')}" aria-label="Choose media">
            <div id="preview"></div>
            <button type="button" id="browse-media">
              <span class="composer-art" aria-hidden="true"></span>
              <strong>Drop an image or video here</strong>
              <span class="composer-browse">Browse files</span>
              <small>MP4, MOV, WebM, JPEG or PNG · up to 2 GiB</small>
            </button>
          </div>
          <div class="composer-media-actions">
            <span class="muted" id="media-status" role="status"></span>
            <button type="button" id="replace-media">Replace</button>
            <button type="button" id="remove-media" hidden>Remove media</button>
          </div>
          <div id="video-versions"></div>
          <div id="cover-picker"></div>
          <div id="transcript-tools"></div>
          <label>Shared caption<textarea name="caption" maxlength="3000" rows="4" placeholder="Write a caption to reuse across networks"></textarea></label>
          <label>Bluesky alt text<input name="alt" maxlength="1000" placeholder="Describe the media for accessibility"></label>
        </div>
        <div class="composer-section panel">
          <fieldset>
            <legend>Destinations</legend>
            <div class="composer-presets">
              <select id="preset" aria-label="Destination preset"></select>
              <button type="button" id="save-preset">Save preset</button>
            </div>
            <div id="choices"></div>
          </fieldset>
          <fieldset class="composer-timing">
            <legend id="timing-label">When to publish</legend>
            <div class="composer-modes">
              <label><input type="radio" name="mode" value="now" checked><span id="now-label">Publish now</span></label>
              <label><input type="radio" name="mode" value="schedule">Schedule</label>
            </div>
            <div id="schedule-options" hidden>
              <label>Local date and time<input name="due" type="datetime-local" aria-describedby="due-zone due-warning"></label>
              <input type="hidden" name="timeZone">
              <small id="due-zone"></small>
              <small id="due-warning" role="status"></small>
              <label hidden>Time occurrence<select name="occurrence"></select></label>
              <button id="confirm-zone" type="button" hidden>Use this time zone</button>
            </div>
          </fieldset>
          <div id="variants"></div>
          <div id="preflight"></div>
          <section id="disclosures"></section>
          <section id="reddit-review" hidden></section>
          <div id="duplicate-check"></div>
        </div>
      </div>
      <div class="composer-footer panel">
        <div class="composer-summary">
          <p id="watch-review" hidden>Review each preview and resolve any issues before publishing. Generate captions only when you choose.</p>
          <p id="delivery-summary"></p>
          <p id="notice" role="status" class="muted"></p>
        </div>
        <div class="actions" id="draft-conflict" hidden>
          <button type="button" id="reload-draft">Load latest</button>
          <button type="button" id="copy-draft">Save as new draft</button>
        </div>
        <div class="actions">
          <button id="new-draft" type="button" hidden>New draft</button>
          <button type="button" id="save-draft">Save draft</button>
          <button class="primary" type="submit">Publish now</button>
        </div>
      </div>
    </form>
    <dialog id="preset-editor" aria-labelledby="preset-heading">
      <form>
        <h2 id="preset-heading">Save destination preset</h2>
        <p class="muted"></p>
        <label>Save as<select name="preset"></select></label>
        <label>Preset name<input name="presetName" maxlength="64" required autocomplete="off"></label>
        <small role="alert" class="error"></small>
        <div class="actions">
          <button type="button">Cancel</button>
          <button class="primary" type="submit">Save preset</button>
        </div>
      </form>
    </dialog>`;
  const find = (selector) => root.querySelector(selector);
  const form = find('#composer');
  const community = mountReddit(find('#reddit-review'),api);
  const policy = mountPolicy(find('#disclosures'), api, (target,key,next) => {
    const field = form.elements.namedItem(key === 'redditTitle' ? 'reddit-title' : target.network + '-caption');
    if (next.length > field.maxLength) return status('Shorten the copy before adding a disclosure.',true);
    field.value = next;
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  function reviewItems(targets) {
    return targets.map(target => ({
      target: target.network === 'reddit' && !target.redditTitle ? {...target,redditTitle:form.elements.namedItem('title').value.trim()} : target,
      asset: policyAsset(assets,assets[target.assetId] ?? currentAsset()),
    }));
  }
  const versions = mountConversion(find('#video-versions'), api);
  const covers = mountCover(find('#cover-picker'), api);
  const transcript = mountTranscript(find('#transcript-tools'), api);
  const duplicates = mountDuplicates(find('#duplicate-check'), api);
  const file = find('#file');
  const preview = find('#preview');
  const mediaStatus = find('#media-status');
  const removeMedia = find('#remove-media');
  const newButton = find('#new-draft');
  const workshopButton = find('#back-to-workshop');
  const batchButton = find('#back-to-batch');
  const originalButton = find('#back-to-library');
  originalButton.onclick = () => api.navigate('library', { id: active.source.libraryId });
  const campaign = find('#draft-campaign select');
  let campaignKey;
  function updateCampaign() {
    const briefs = creative?.briefs ?? [];
    const id = active.source?.briefId ?? '';
    const missing = id && !briefs.some(brief => brief.id === id);
    const key = JSON.stringify([briefs.map(brief => [brief.id, brief.name]), missing && id]);
    if (campaignKey !== key) {
      campaignKey = key;
      campaign.replaceChildren(new Option('No campaign', ''), ...briefs.map(b => new Option(b.name, b.id)));
      if (missing) campaign.add(new Option('Archived campaign', id));
    }
    campaign.parentElement.hidden = !briefs.length && !id;
    campaign.disabled = Boolean(active.source?.workshopId);
    campaign.value = id;
  }
  function updateSource() {
    updateCampaign();
    workshopButton.hidden = !active.source?.workshopId;
    originalButton.hidden = !active.source?.libraryId;
    batchButton.hidden = active.source?.type !== 'batch' || !active.source.batchId;
    find('#watch-review').hidden = active.source?.type !== 'watch';
  }
  batchButton.addEventListener('click', () => {
    if (!batchButton.hidden) api.navigate('imports', { batchId: active.source.batchId });
  });
  workshopButton.addEventListener('click', () => {
    const workshopId = active?.source?.workshopId;
    if (workshopId) api.navigate('workshop', { workshopId });
  });
  const saveButton = find('#save-draft');
  const submit = find('[type=submit]');
  const notice = find('#notice');
  const conflictActions = find('#draft-conflict');
  const drop = find('#media-drop');
  find('.composer-art').append(icon('photo'), icon('video'));
  for (const button of [find('#browse-media'), find('#replace-media')]) {
    button.addEventListener('click', () => file.click());
  }
  const variants = new Map();

  function field(label, name, placeholder, length = 3000) {
    const wrapper = element('label', label);
    const input = element(name.endsWith('caption') ? 'textarea' : 'input');
    Object.assign(input, { name, placeholder, maxLength: length });
    wrapper.append(input);
    return wrapper;
  }

  for (const [network, name] of Object.entries(names)) {
    const direct = ['instagram', 'bluesky'].includes(network);
    const row = element('div', undefined, 'composer-choice');
    const label = element('label');
    const checkbox = element('input');
    Object.assign(checkbox, { type: 'checkbox', name: 'network', value: network });
    checkbox.setAttribute('aria-label', name);
    const identity = element('span', undefined, 'composer-identity');
    const handle = element('small');
    identity.append(element('strong', name), handle);
    const delivery = element('span', undefined, 'composer-delivery');
    const badge = element('strong');
    const method = element('small', direct ? 'Direct' : 'Review in Dia');
    delivery.append(badge, method);
    label.append(checkbox, networkIcon(network), identity, delivery);
    row.append(label);
    const setup = element('button');
    setup.type = 'button';
    if (!direct) setup.append(icon('chevron-right'));
    setup.addEventListener('click', () => variants.get(network).direct ? api.openAccount(network) : api.navigate('accounts'));
    row.append(setup);
    const message = element('small', undefined, 'composer-health');
    message.id = 'health-' + network;
    checkbox.setAttribute('aria-describedby', message.id);
    row.append(message);
    find('#choices').append(row);

    const variant = element('fieldset', undefined, 'composer-variant');
    variant.dataset.network = network;
    const legend = element('legend', name + ' preview');
    const card = element('div', undefined, 'composer-post');
    const frame = element('figure');
    const crop = element('canvas');
    crop.setAttribute('role', 'img');
    const ratio = element('figcaption');
    frame.append(crop, ratio);
    const copy = element('div');
    const byline = element('strong');
    const title = element('p', '', 'composer-reddit');
    const caption = element('p', '', 'composer-caption');
    const alt = element('small');
    copy.append(byline, title, caption, alt);
    card.append(frame, copy);
    variant.append(legend, card, field('Caption override', network + '-caption', 'Use shared caption'));
    if (network === 'reddit') {
      const details = element('div', undefined, 'composer-reddit-fields');
      details.append(field('Subreddit', 'reddit-subreddit', 'subreddit', 21),
        field('Flair', 'reddit-flair', 'Optional', 100));
      variant.append(details, field('Post title', 'reddit-title', 'Use draft name', 300));
    }
    // Hidden fields remain in FormData so toggling a channel never loses a variant.
    variants.set(network, { checkbox, variant, direct, method, handle, badge, setup, message,
      frame, crop, ratio, byline, title, caption, alt });
    find('#variants').append(variant);
  }

  function updateAccounts(state) {
    for (const [network, row] of variants) {
      if (network === 'instagram') {
        row.direct = state.accounts?.instagram?.delivery !== 'dia';
        row.method.textContent = row.direct ? 'Direct' : 'Review in Dia';
      }
      const health = state.health?.[network];
      const handle = health?.handle || state.accounts?.[network]?.handle;
      const connected = state.configured?.[network];
      const needsSetup = row.direct && !connected;
      const status = needsSetup ? 'setup' : health?.status || 'unchecked';
      row.handle.textContent = handle ? '@' + handle.replace(/^@/, '') : row.direct && !connected ? 'No account' :
        network === 'instagram' && !row.direct ? 'Check profile in Dia' : 'Account unverified';
      row.badge.dataset.status = status;
      row.badge.hidden = needsSetup;
      row.badge.textContent = readiness[status] ?? 'Untested';
      row.message.textContent = health?.message ?? '';
      const action = row.direct ? (connected ? 'Settings' : 'Set up') : 'View account for';
      if ((row.direct || network === 'instagram') && row.setup.dataset.action !== action) {
        row.setup.dataset.action = action;
        row.setup.replaceChildren(needsSetup ? 'Set up' : icon('settings'));
      }
      row.setup.title = action + ' ' + names[network];
      row.setup.setAttribute('aria-label', row.setup.title);
      row.byline.textContent = handle ? row.handle.textContent : names[network];
    }
  }

  const presetSelect = find('#preset');
  const savePreset = find('#save-preset');
  const editor = find('#preset-editor');
  const editorForm = editor.querySelector('form');
  const replace = editorForm.elements.preset;
  const presetName = editorForm.elements.presetName;
  let presets = [];
  let editing = [];

  function selectedNetworks() {
    return [...variants.keys()].filter(network => variants.get(network).checkbox.checked);
  }

  function syncPreset(channels) {
    const matching = presets.find(preset => preset.networks.length === channels.length &&
      preset.networks.every(network => channels.includes(network)));
    presetSelect.value = matching?.id ?? '';
    savePreset.disabled = !channels.length;
  }

  function updatePresets(list) {
    if (presetSelect.options.length && JSON.stringify(list) === JSON.stringify(presets)) return;
    presets = list;
    presetSelect.replaceChildren(new Option('Choose a preset', ''), ...list.map(p => new Option(p.name, p.id)));
    syncPreset(selectedNetworks());
  }

  savePreset.addEventListener('click', () => {
    editing = presets;
    replace.replaceChildren(new Option('New preset', ''), ...editing.map(p => new Option('Update ' + p.name, p.id)));
    editor.querySelector('p').textContent = selectedNetworks().map(network => names[network]).join(', ');
    editor.querySelector('[role=alert]').textContent = '';
    presetName.value = '';
    editorForm.querySelector('[type=submit]').textContent = 'Save preset';
    editor.showModal();
    presetName.focus();
  });
  replace.addEventListener('change', () => {
    presetName.value = editing.find(p => p.id === replace.value)?.name ?? '';
    editorForm.querySelector('[type=submit]').textContent = replace.value ? 'Update preset' : 'Save preset';
  });
  editorForm.querySelector('[type=button]').addEventListener('click', () => editor.close());
  editorForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = editorForm.querySelector('[type=submit]');
    const existing = editing.find(p => p.id === replace.value);
    button.disabled = true;
    try {
      const saved = await api.postJson('/api/presets', {
        id: existing?.id, version: existing?.version, name: presetName.value, networks: selectedNetworks(),
      });
      updatePresets([...presets.filter(p => p.id !== saved.id), saved]);
      editor.close();
      api.notify('Preset saved.');
      await api.refresh();
    } catch (error) {
      if (editor.open) editor.querySelector('[role=alert]').textContent = error.message;
      else api.notify(error.message);
    } finally {
      button.disabled = false;
    }
  });

  const { mode, due, occurrence, timeZone } = form.elements;
  const confirmZone = find('#confirm-zone');

  function scheduleInfo(choice = occurrence.value) {
    const scheduling = mode.value === 'schedule';
    const result = localTime(due.value, choice);
    const mismatch = scheduling && due.value && timeZone.value && timeZone.value !== result.zone;
    find('#schedule-options').hidden = !scheduling;
    due.required = scheduling;
    if (!timeZone.value) timeZone.value = result.zone;
    confirmZone.hidden = !mismatch;
    occurrence.parentElement.hidden = !result.choices.length;
    occurrence.replaceChildren(new Option('Choose a time', ''),
      ...result.choices.map(option => new Option(option.label, option.value)));
    if (result.choices.length) occurrence.value = choice;
    let problem = '';
    if (mismatch) problem = 'This draft used ' + timeZone.value + '. Confirm the change to ' + result.zone + '.';
    else if (!result.iso) problem = result.warning;
    else if (Date.parse(result.iso) <= Date.now()) problem = 'Choose a future date and time.';
    find('#due-zone').textContent = [result.zone, result.iso && formatLocal(result.iso)].filter(Boolean).join(' · ');
    find('#due-warning').textContent = due.value ? (problem || result.warning) : '';
    due.setAttribute('aria-invalid', String(!!(scheduling && due.value && problem)));
    return { mode: mode.value, timeZone: result.zone, due: scheduling ? result.iso : '', problem: scheduling ? problem : '' };
  }

  confirmZone.addEventListener('click', () => {
    timeZone.value = '';
    scheduleInfo('');
    changed();
  });

  function targetsFor(fields) {
    return fields.getAll('network').map((network) => ({
      ...(network === 'instagram' && !variants.get(network).direct ? { delivery:'dia' } : {}),
      network, caption: fields.get(network + '-caption').trim() || fields.get('caption').trim(),
      alt: fields.get('alt').trim(), subreddit: fields.get('reddit-subreddit').trim(),
      redditTitle: fields.get('reddit-title').trim(), flair: network === 'reddit' ? fields.get('reddit-flair').trim() : '',
    }));
  }

  function currentAsset() {
    if (selected) return selected;
    if (!active.assetId) return null;
    return assets[active.assetId] ?? { id: active.assetId, type: active.mediaType };
  }

  function preflight(targets) {
    const ready = versions.preflight(find('#preflight'), targets, currentAsset(), assets);
    const coverReady = covers.preflight(targets, currentAsset(), assets);
    return ready && coverReady;
  }

  function updateVariants(fields = new FormData(form)) {
    const targets = targetsFor(fields);
    const channels = targets.map(target => target.network);
    transcript.sync({
      draftId: active.id, source: active.source, asset: currentAsset(), networks: channels, creative,
    });
    syncPreset(channels);
    const direct = channels.filter(network => variants.get(network).direct).map(network => names[network]);
    const review = channels.filter(network => !variants.get(network).direct).map(network => names[network]);
    const manual = review.length > 0 && !direct.length;
    find('#timing-label').textContent = manual ? 'When to review' : 'When to publish';
    find('#now-label').textContent = manual ? 'Review now' : 'Publish now';
    submit.textContent = mode.value === 'schedule' ? 'Schedule' : manual ? 'Queue for review' : 'Publish now';
    find('#delivery-summary').textContent = [
      direct.length && 'Direct · ' + direct.join(', '),
      review.length && 'Review in Dia · ' + review.join(', '),
    ].filter(Boolean).join('  /  ');
    for (const row of variants.values()) row.variant.hidden = !row.checkbox.checked;
    for (const target of targets) {
      const row = variants.get(target.network);
      const reddit = target.network === 'reddit';
      row.title.textContent = reddit ? [target.subreddit && 'r/' + target.subreddit,
        target.redditTitle || fields.get('title'), target.flair].filter(Boolean).join(' · ') : '';
      row.caption.textContent = target.caption || 'No caption';
      row.alt.textContent = target.network === 'bluesky' && target.alt ? 'Alt text · ' + target.alt : '';
    }
    const ready = preflight(targets);
    const items = reviewItems(targets);
    policy.render(items);
    community(items.find(item=>item.target.network==='reddit')?.target,policy.read(),
      mode.value==='schedule' ? Date.parse(localTime(due.value,occurrence.value).iso) : Date.now());
    duplicates.preview({ title: fields.get('title'), targets, assetId: selected ? null : active.assetId }, assets);
    return ready;
  }

  let assets = {};
  let creative;
  let active;
  let drafts;
  let requested;
  let previewUrl;
  let timer;
  let writing;
  let uploading;
  let uploadController;
  let selected;
  let busy = false;
  let conflict = false;
  let cached = true;
  let fileCached = false;
  let saveError = '';
  let uploadError = '';

  function status(message, failed = false) {
    notice.textContent = message;
    notice.dataset.failed = String(failed);
  }

  function updateStatus() {
    newButton.hidden = active.version == null && !active.dirty && !active.pending;
    conflictActions.hidden = !conflict;
    saveButton.disabled = submit.disabled = conflict;
    removeMedia.hidden = !active.pending && !active.assetId;
    if (saveError || uploadError) return status('Save failed. ' + (saveError || uploadError), true);
    if (!cached && (active.dirty || active.pending)) return status('Browser recovery unavailable. Keep this tab open.', true);
    if (active.dirty || active.pending) return status('Saving…');
    status(active.version == null ? '' : 'Draft saved.');
  }

  function journal() {
    const record = JSON.stringify(active);
    try {
      sessionStorage.setItem(recoveryKey, record);
      localStorage.setItem(recoveryKey, record);
      cached = true;
    } catch {
      cached = false;
    }
  }

  // Draw small center-crop estimates from the same decoded frame. This
  // avoids five additional downloads and video decoders for a large master.
  function drawCrops(media, video) {
    if (media !== preview.firstChild) return;
    const width = video ? media.videoWidth : media.naturalWidth;
    const height = video ? media.videoHeight : media.naturalHeight;
    if (!width || !height) return;
    for (const [network, row] of variants) {
      const [x, y] = video && network === 'instagram' ? [9, 16] : crops[network];
      const w = Math.min(width, height * x / y);
      const h = Math.min(height, width * y / x);
      const scale = 288 / Math.max(x, y);
      row.crop.width = x * scale;
      row.crop.height = y * scale;
      row.crop.getContext('2d').drawImage(media, (width - w) / 2, (height - h) / 2, w, h,
        0, 0, row.crop.width, row.crop.height);
      row.crop.setAttribute('aria-label', names[network] + ' estimated center crop');
      row.ratio.textContent = x + ':' + y + ' estimate';
      row.frame.hidden = false;
    }
  }

  function renderPreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    preview.replaceChildren();
    for (const row of variants.values()) row.frame.hidden = true;
    if (!selected && !active.assetId) return;
    previewUrl = selected ? URL.createObjectURL(selected) : null;
    const video = currentAsset().type?.startsWith('video/');
    const media = element(video ? 'video' : 'img');
    if (video) {
      media.controls = true;
      media.preload = 'metadata';
      media.playsInline = true;
    } else media.alt = 'Selected image preview';
    media.addEventListener(video ? 'loadeddata' : 'load', () => drawCrops(media, video), { once: true });
    media.addEventListener('error', () => {
      if (media === preview.firstChild) preview.replaceChildren(element('p', 'Preview unavailable for this file.', 'muted'));
    });
    preview.append(media);
    media.src = previewUrl ?? '/media/' + encodeURIComponent(active.assetId);
  }

  function failSave(error) {
    saveError = error.message;
    if ([404, 409].includes(error.status)) {
      conflict = true;
      clearTimeout(timer);
    }
    updateStatus();
  }

  // Serialize revisions. A response only acknowledges the snapshot it sent.
  async function writeChanges() {
    while (active.dirty && !conflict) {
      const { id, version, fields, assetId, source } = active;
      const saveId = active.saveId = crypto.randomUUID();
      journal();
      const saved = await api.postJson('/api/drafts', {
        ...(version == null ? { clientId: id } : { id, version }), fields, assetId, source, saveId,
      });
      active.version = saved.version;
      active.dirty = fields !== active.fields || assetId !== active.assetId;
      journal();
      drafts = [saved, ...drafts.filter((draft) => draft.id !== id)];
      renderList();
      updateStatus();
    }
  }

  function flush() {
    clearTimeout(timer);
    if (!writing && !conflict) {
      saveError = '';
      writing = writeChanges().catch(failSave).finally(() => { writing = null; });
    }
    return writing;
  }

  function changed() {
    active.fields = [...new FormData(form)].filter(([, value]) => typeof value === 'string');
    active.dirty = true;
    journal();
    if (!conflict) {
      saveError = '';
      clearTimeout(timer);
      timer = setTimeout(flush, 450);
    }
    updateStatus();
  }

  // Text can continue saving during a long upload. Keep the previous asset
  // until the replacement succeeds and ignore responses for superseded files.
  async function upload(pending, blob, signal) {
    const { key, name } = pending;
    let local = true;
    mediaStatus.textContent = 'Preparing ' + name + '…';
    try {
      if (blob) {
        // The recovery cache and local media folder often use the same drive.
        // Leave room for the actual upload first. Offline drafts still use IndexedDB.
        const space = await api.call('/api/media/storage', { signal }).catch(() => null);
        if (signal.aborted) return forgetFile(pending);
        if (space && space.available < blob.size) throw new Error('Free up disk space before saving this media.');
        if (space && space.available < 2 * blob.size) local = false;
        else await mediaCache('put', key, blob).catch(() => { local = false; });
      } else {
        blob = await mediaCache('get', key);
        if (!blob) throw new Error('Select ' + name + ' again to resume the upload.');
      }
      if (signal.aborted) return forgetFile(pending);
      fileCached = local;
      if (selected !== blob) {
        selected = blob;
        renderPreview();
        updateVariants();
      }
      mediaStatus.textContent = 'Uploading ' + name + '…' + (local ? '' : ' Keep this tab open.');
      const asset = await api.call('/api/media', {
        method: 'POST', headers: {
          'Content-Type': blob.type, 'X-File-Name': encodeURIComponent(blob.name || name),
        }, body: blob, signal,
      });
      if (active.pending !== pending) return;
      assets = { ...assets, [asset.id]: asset };
      active.assetId = asset.id;
      active.mediaType = asset.type;
      delete active.pending;
      selected = null;
      file.value = '';
      mediaStatus.textContent = name + ' uploaded.';
      renderPreview();
      updateVariants();
      changed();
      forgetFile(pending);
      await flush();
    } catch (error) {
      if (active.pending !== pending) return;
      uploadError = error.message;
      mediaStatus.textContent = 'Upload interrupted. Retry with Save draft or choose the file again.';
      updateStatus();
    }
  }

  function startUpload(blob) {
    uploadController?.abort();
    uploadController = new AbortController();
    uploadError = '';
    fileCached = false;
    const pending = active.pending;
    const task = upload(pending, blob, uploadController.signal).finally(() => {
      if (uploading === task) uploading = null;
    });
    uploading = task;
    updateStatus();
  }

  function load(record) {
    clearTimeout(timer);
    uploadController?.abort();
    const previousId = active?.id;
    active = record ?? { id: crypto.randomUUID(), fields: [], version: null, assetId: null };
    conflict = false;
    saveError = uploadError = mediaStatus.textContent = '';
    selected = null;
    uploading = null;
    form.reset();
    updateSource();
    for (const [key, value] of active.fields) {
      if (key === 'network') {
        const row = variants.get(value);
        if (row) row.checkbox.checked = true;
      } else {
        const control = form.elements.namedItem(key);
        if (control?.name === key && ['text', 'textarea', 'datetime-local'].includes(control.type)) {
          control.value = value;
        }
      }
    }
    const values = new Map(active.fields);
    policy.reset(Object.fromEntries(values));
    mode.value = values.get('mode') === 'now' ? 'now' : values.get('mode') === 'schedule' || due.value ? 'schedule' : 'now';
    timeZone.value = values.get('timeZone') ?? '';
    scheduleInfo(values.get('occurrence') ?? '');
    updateVariants();
    renderPreview();
    updateStatus();
    if (record) journal();
    else {
      try {
        sessionStorage.setItem(recoveryKey, 'null');
        const latest = JSON.parse(localStorage.getItem(recoveryKey));
        if (latest?.id === previousId) localStorage.removeItem(recoveryKey);
      } catch { /* Server drafts remain available. */ }
    }
  }

  function restore(state) {
    const saved = recovery();
    // A link to a different draft may be opened immediately after a crash.
    // Restore outstanding edits first, then use the usual guarded switch.
    if (requested && saved?.id && saved.id !== requested && (saved.dirty || saved.pending)) {
      const draftId = requested;
      requested = undefined;
      restore(state);
      return show({ draftId });
    }
    const id = requested ?? saved?.id;
    requested = undefined;
    const remote = drafts.find((draft) => draft.id === id);
    const local = saved?.id === id && (saved?.pending || saved?.dirty) ? saved : null;
    if (!id) return load();
    const queued = state.posts?.some((post) => post.draftId === id);
    if (!remote && (!local || local.version != null || queued)) {
      if (saved?.id === id) forgetFile(saved?.pending);
      load();
      status('This draft was queued or removed.');
      return;
    }
    if (!local) return load(fromServer(remote));
    // Recover a committed request even if the browser lost its response.
    if (remote?.saveId && remote.saveId === local.saveId) local.version = remote.version;
    load(local);
    if (remote && (remote.version ?? 0) !== local.version) {
      failSave({ status: 409, message: 'Another tab saved a newer version of this draft.' });
      return;
    }
    if (active.dirty) flush();
    if (active.pending) startUpload();
  }

  async function finishSaving() {
    if (conflict) return false;
    if (active.pending && !uploading) startUpload(selected);
    await flush();
    await uploading;
    return !active.dirty && !active.pending && !conflict;
  }

  async function exclusive(action) {
    if (busy) return;
    busy = form.inert = newButton.disabled = true;
    try {
      await action();
    } catch (error) {
      status(error.message, true);
    } finally {
      busy = form.inert = newButton.disabled = false;
    }
  }

  const draftTools = element('div', null, 'draft-tools');
  const search = element('input');
  Object.assign(search, { type: 'search', placeholder: 'Search names, captions or networks', maxLength: 300 });
  search.setAttribute('aria-label', 'Search drafts');
  const addDraft = element('button', null, 'primary');
  addDraft.type = 'button';
  addDraft.append(icon('plus'), 'New draft');
  addDraft.addEventListener('click', startNew);
  search.addEventListener('input', renderList);
  draftTools.append(search, addDraft);
  const resultCount = element('p', null, 'muted draft-count');
  resultCount.setAttribute('role', 'status');
  const results = element('div', null, 'draft-results');
  list.replaceChildren(draftTools, resultCount, results);
  const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  function renderList() {
    const rows = document.createDocumentFragment();
    const terms = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const focusId = results.contains(document.activeElement) && document.activeElement.dataset.draft;
    let focusRow;
    let count = 0;
    for (const draft of drafts ?? []) {
      const fields = new Map(draft.fields);
      const title = fields.get('title')?.trim() || 'Untitled draft';
      const channels = draft.fields.filter(([key, name]) => key === 'network' && variants.has(name)).map(([, name]) => name);
      const captions = [fields.get('caption'), ...channels.map(name => fields.get(name + '-caption'))]
        .map(text => text?.trim()).filter(Boolean);
      const asset = assets[draft.assetId];
      const type = draft.mediaType || asset?.type || '';
      const format = type.startsWith('video/') ? 'Video' : type.startsWith('image/') ? 'Image' : 'Text';
      const origin = draft.source?.workshopId ? 'Workshop' : draft.source?.type === 'watch' ? 'Watched folder'
        : draft.source?.type === 'batch' ? 'Batch' : draft.source?.libraryId ? 'Library' : '';
      const campaignName = creative?.briefs?.find(b => b.id === draft.source?.briefId)?.name;
      const networkNames = channels.map(name => names[name]).join(', ');
      if (terms.length) {
        const text = [title, ...captions, fields.get('reddit-title'), fields.get('reddit-subreddit'),
          asset?.name, origin, campaignName, format, networkNames].join(' ').toLowerCase();
        if (!terms.every(term => text.includes(term))) continue;
      }
      const button = element('button', null, 'composer-draft');
      button.type = 'button';
      button.dataset.draft = draft.id;
      if (draft.id === focusId) focusRow = button;
      const media = element('span', null, 'draft-medium');
      media.append(icon(format === 'Video' ? 'video' : format === 'Image' ? 'photo' : 'file-text'));
      const detail = element('span', null, 'draft-details');
      detail.append(element('strong', title));
      const caption = captions[0] || fields.get('reddit-title') || asset?.name;
      if (caption) detail.append(element('span', caption.slice(0, 240), 'draft-excerpt'));
      const when = Date.parse(draft.updatedAt);
      detail.append(element('small', [format, origin, campaignName, Number.isFinite(when) && dateLabel.format(when)].filter(Boolean).join(' · ')));
      const destinations = element('span', null, 'draft-networks');
      if (channels.length) {
        destinations.append(...channels.map(name => networkIcon(name)));
        destinations.setAttribute('role', 'img');
        destinations.setAttribute('aria-label', networkNames);
      } else destinations.append(element('small', 'No destinations'));
      button.append(media, detail, destinations, icon('chevron-right'));
      button.addEventListener('click', () => api.navigate('compose', { draftId: draft.id }));
      rows.append(button);
      count++;
    }
    search.hidden = !drafts?.length;
    resultCount.hidden = !drafts?.length;
    resultCount.textContent = terms.length ? count + ' of ' + (drafts?.length ?? 0) + ' drafts'
      : count + (count === 1 ? ' saved draft' : ' saved drafts');
    if (!count) {
      const empty = element('div', null, 'panel empty');
      empty.append(icon(drafts?.length ? 'search' : 'files'),
        element('h2', drafts?.length ? 'No matching drafts' : 'No drafts yet'),
        element('p', drafts?.length ? 'Try a different name, caption or network.' : 'Start a draft in Compose. Your work saves automatically.', 'muted'));
      rows.append(empty);
    }
    results.replaceChildren(rows);
    focusRow?.focus({ preventScroll: true });
  }

  function refresh(state) {
    updateAccounts(state);
    updatePresets(state.presets ?? []);
    assets = state.assets ?? assets;
    const campaignNames = data => JSON.stringify(data?.briefs?.map(b => [b.id, b.name]));
    const campaignsChanged = campaignNames(creative) !== campaignNames(state.creative);
    creative = state.creative;
    duplicates.refresh(state);
    if (campaignsChanged || JSON.stringify(drafts) !== JSON.stringify(state.drafts)) {
      drafts = state.drafts;
      const current = active && drafts.find(item => item.id === active.id);
      if (current?.source && !active.dirty && (current.version ?? 0) === active.version) {
        active.source = current.source;
        updateSource();
      }
      renderList();
    }
    if (active && campaignsChanged) updateCampaign();
    if (active) updateVariants();
    if (!active) {
      form.inert = false;
      restore(state);
    } else if (!busy && !active.pending && !active.dirty && active.version != null &&
        state.posts?.some((post) => post.draftId === active.id)) {
      load();
      status('This draft was queued in another tab.');
    }
  }

  function show({ draftId } = {}) {
    if (!active) {
      requested = draftId;
      return;
    }
    if (!draftId || active.id === draftId) return;
    return exclusive(async () => {
      if (!await finishSaving()) return;
      let draft = drafts.find(({ id }) => id === draftId);
      if (!draft) {
        await api.refresh();
        draft = drafts.find(({ id }) => id === draftId);
      }
      if (draft) load(fromServer(draft));
      else status('This draft was queued or removed.', true);
    });
  }

  find('#video-versions').addEventListener('versionsready', () => {
    if (active && updateVariants() && notice.textContent === preflightError) updateStatus();
  });
  form.addEventListener('input', (event) => {
    if (event.target === file || event.target === policy.box) return;
    if (event.target === campaign && !campaign.disabled) {
      active.source = { ...active.source, briefId: campaign.value || null };
    }
    if (event.target === presetSelect) {
      const preset = presets.find(item => item.id === presetSelect.value);
      for (const [network, row] of variants) row.checkbox.checked = preset?.networks.includes(network) ?? false;
    }
    if (event.target === due) {
      timeZone.value = '';
      scheduleInfo('');
    } else if (event.target.name === 'mode' || event.target === occurrence) scheduleInfo();
    updateVariants();
    changed();
  });
  function selectFile(blob) {
    if (!blob || busy || !active) return;
    file.value = '';
    if (!types.includes(blob.type) || !blob.size || blob.size > 2 * 1024 ** 3) {
      status('Choose an MP4, MOV, WebM, JPEG or PNG up to 2 GiB.', true);
      return;
    }
    forgetFile(active.pending);
    active.pending = { key: crypto.randomUUID(), name: blob.name };
    selected = blob;
    renderPreview();
    updateVariants();
    changed();
    startUpload(blob);
  }

  file.addEventListener('change', () => selectFile(file.files[0]));
  drop.addEventListener('dragover', (event) => {
    event.preventDefault();
    drop.classList.add('is-over');
  });
  drop.addEventListener('dragleave', (event) => {
    if (!drop.contains(event.relatedTarget)) drop.classList.remove('is-over');
  });
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('is-over');
    if (event.dataTransfer.files.length !== 1) return status('Drop one file at a time.', true);
    selectFile(event.dataTransfer.files[0]);
  });
  removeMedia.addEventListener('click', () => {
    uploadController?.abort();
    forgetFile(active.pending);
    delete active.pending;
    active.assetId = active.mediaType = selected = uploading = null;
    file.value = mediaStatus.textContent = uploadError = '';
    renderPreview();
    updateVariants();
    changed();
  });

  function startNew() {
    return exclusive(async () => {
      if (!active) return;
      if (await finishSaving()) load();
      api.navigate('compose');
    });
  }
  newButton.addEventListener('click', startNew);
  saveButton.addEventListener('click', () => exclusive(async () => {
    if (!active.dirty) changed();
    if (await finishSaving()) {
      updateStatus();
      await api.refresh();
    }
  }));
  find('#reload-draft').addEventListener('click', () => exclusive(async () => {
    const state = await api.call('/api/state');
    const draft = state.drafts.find(({ id }) => id === active.id);
    forgetFile(active.pending);
    load(draft && fromServer(draft));
    if (!draft) status('This draft was queued or removed.');
  }));
  find('#copy-draft').addEventListener('click', () => exclusive(async () => {
    active.id = crypto.randomUUID();
    active.version = null;
    conflict = false;
    changed();
    await finishSaving();
  }));

  async function queue(request) {
    try {
      return await api.postJson('/api/posts', request);
    } catch (error) {
      const matches = error.data?.duplicates;
      if (error.status !== 409 || !Array.isArray(matches) || !matches.length) throw error;
      if (!await duplicates.confirm(matches, request.mode, request.targets.every(t => !variants.get(t.network).direct))) {
        status('Draft saved. No post was added.');
        return;
      }
      // Consent applies only to this exact draft revision and submission.
      return api.postJson('/api/posts', { ...request, allowDuplicate: true });
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    exclusive(async () => {
      const fields = new FormData(form);
      const targets = targetsFor(fields);
      if (!targets.length) return status('Choose at least one destination.', true);
      if (!await finishSaving()) return;
      if (!preflight(targets)) {
        return status(preflightError, true);
      }
      if (!policy.confirm(reviewItems(targets))) return status('Review Ads & AI before queueing. Your draft is saved.', true);
      const { mode, due, problem, timeZone } = scheduleInfo();
      if (problem) return status(problem, true);
      if (active.source?.type === 'watch') {
        const action = mode === 'schedule' ? 'Schedule for ' + formatLocal(due) : submit.textContent;
        const summary = find('#delivery-summary').textContent;
        if (!window.confirm('Review complete? ' + action + '?\n\n' + summary)) {
          return status('Draft saved. No post was added.');
        }
      }
      status(mode === 'schedule' ? 'Scheduling…' : 'Adding to queue…');
      let post;
      let message = 'Added to the queue.';
      try {
        post = await queue({
          draftId: active.id, draftVersion: active.version,
          title: fields.get('title'), assetId: active.assetId, mode, due, timeZone,
          targets, policy:policy.read(),
        });
      } catch (error) {
        if (error.status !== 409 || error.data?.duplicates?.length) return status(error.message, true);
        // A previous request could have committed before its response was lost.
        const state = await api.call('/api/state');
        post = state.posts.find(item => item.draftId === active.id);
        if (!post) return failSave(error);
        message = 'This draft was already queued.';
      }
      if (!post) return;
      drafts = drafts.filter(({ id }) => id !== active.id);
      renderList();
      load();
      api.navigate('queue', { postId: post.id });
      api.notify(message);
      await api.refresh();
    });
  });
  window.addEventListener('online', () => {
    if (active && !busy && !conflict && (active.dirty || active.pending)) finishSaving();
  });
  window.addEventListener('beforeunload', (event) => {
    if ((!cached && active?.dirty) || (active?.pending && (!cached || !fileCached))) event.preventDefault();
  });

  return { refresh, show };
}
