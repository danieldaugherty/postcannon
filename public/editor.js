import { mountReddit } from './reddit.js';
import { mountPolicy, policyAsset } from './policy.js';
import { localInput, localTime, formatLocal } from './time.js';
import { renderPreflight } from './media.js';

export function mount(root, api) {
  const { element, names } = api;
  const dialog = root.matches('dialog') ? root : root.appendChild(element('dialog'));
  dialog.classList.add('schedule-editor');
  dialog.setAttribute('aria-labelledby', 'editor-heading');
  dialog.innerHTML = `
    <form autocomplete="off">
      <header>
        <h2 id="editor-heading">Edit scheduled delivery</h2>
        <p class="muted editor-title"></p>
      </header>
      <fieldset>
        <label hidden>Editing<select name="original"></select></label>
        <div class="editor-pair">
          <label>Destination<select name="network"></select></label>
          <label>Local date and time<input name="due" type="datetime-local" required aria-describedby="editor-time"></label>
        </div>
        <small id="editor-time" role="status"></small>
        <label hidden>Time occurrence<select name="occurrence"></select></label>
        <label>Caption<textarea name="caption" rows="3" maxlength="3000"></textarea></label>
        <div class="editor-reddit" hidden>
          <div class="editor-pair">
            <label>Subreddit<input name="subreddit" maxlength="21" placeholder="Without r/"></label>
            <label>Flair<input name="flair" maxlength="100"></label>
          </div>
          <label>Reddit title<input name="redditTitle" maxlength="300"></label>
        </div>
        <label hidden>Alt text<input name="alt" maxlength="1000"></label>
        <div class="editor-media"></div>
        <div class="actions">
          <input name="media" hidden type="file" accept="image/jpeg,image/png,video/mp4,video/quicktime,video/webm">
          <button type="button" class="editor-browse">Choose media</button>
          <button type="button" class="editor-remove">Remove media</button>
          <button type="button" class="editor-restore">Restore original</button>
        </div>
        <div class="editor-checks"></div><section class="editor-policy"></section><section class="editor-community" hidden></section>
      </fieldset>
      <p role="alert" class="error"></p>
      <div class="actions">
        <button type="button" class="editor-cancel">Cancel</button>
        <button type="submit" class="primary">Save changes</button>
      </div>
    </form>`;
  const find = selector => dialog.querySelector(selector);
  const form = find('form');
  const community = mountReddit(find('.editor-community'),api);
  const policy = mountPolicy(find('.editor-policy'), api, (_,key,next) => {
    const field = form.elements[key];
    if (next.length > field.maxLength) return api.notify('Shorten the copy before adding a disclosure.');
    field.value = next;
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  function reviewItems() {
    const entry = values();
    if (!entry.redditTitle) entry.redditTitle = post.title;
    return [{target:entry,asset:policyAsset(state.assets,asset)}];
  }
  const { original, network, due, occurrence, media, alt, subreddit } = form.elements;
  const submit = find('[type=submit]');
  const cancel = find('.editor-cancel');
  const error = find('[role=alert]');
  const preview = find('.editor-media');
  const time = find('#editor-time');
  let state;
  let post;
  let target;
  let initialDue;
  let initialChoice;
  let initialAsset;
  let asset;
  let url;
  let busy = false;
  let stale = false;
  let dirty = false;

  function showTime(choice) {
    const result = localTime(due.value, choice);
    occurrence.parentElement.hidden = !result.choices.length;
    occurrence.replaceChildren(new Option('Choose a time', ''),
      ...result.choices.map(item => new Option(item.label, item.value)));
    if (choice) occurrence.value = choice;
    // Preserve the exact timestamp for edits that did not touch the time,
    // including sub-minute precision and the correct side of a DST fold.
    if (due.value === localInput(initialDue) && choice === initialChoice) result.iso = initialDue;
    const past = result.iso && Date.parse(result.iso) <= Date.now();
    time.textContent = [result.zone, result.iso && formatLocal(result.iso), result.warning,
      past && 'Choose a future time.'].filter(Boolean).join(' · ');
    time.classList.toggle('error', !result.iso || !!past);
    return past ? null : result.iso;
  }

  function values() {
    const value = name => form.elements[name].value.trim();
    return {
      ...(network.value === 'instagram' && (state.accounts?.instagram?.delivery === 'dia' || target?.delivery === 'dia')
        ? { delivery:'dia' } : {}),
      network: network.value, caption: value('caption'), alt: value('alt'),
      subreddit: value('subreddit'), redditTitle: value('redditTitle'), flair: value('flair'),
    };
  }

  function check() {
    const reddit = network.value === 'reddit';
    find('.editor-reddit').hidden = !reddit;
    subreddit.required = reddit;
    alt.parentElement.hidden = network.value !== 'bluesky';
    const items = reviewItems();
    policy.render(items);
    community(items[0].target, policy.read(), Date.parse(localTime(due.value,occurrence.value).iso),post.id);
    return renderPreflight(find('.editor-checks'), [values()], asset);
  }

  function clearPreview() {
    if (url) URL.revokeObjectURL(url);
    url = null;
    preview.replaceChildren();
  }

  function setAsset(next) {
    clearPreview();
    asset = next;
    find('.editor-browse').textContent = asset ? 'Replace media' : 'Choose media';
    find('.editor-remove').hidden = !asset;
    find('.editor-restore').hidden = initialAsset === asset;
    if (asset) {
      if (asset instanceof File) url = URL.createObjectURL(asset);
      const video = asset.type?.startsWith('video/');
      const node = element(video ? 'video' : 'img');
      if (video) Object.assign(node, { controls: true, preload: 'metadata', playsInline: true });
      else node.alt = 'Delivery image preview';
      node.src = url ?? '/media/' + encodeURIComponent(asset.id);
      preview.append(node, element('small', asset.name || 'Attached media'));
    }
    check();
  }

  function populate(item) {
    target = item;
    policy.reset(item.policy);
    original.value = target.network;
    const choices = Object.entries(names).filter(([key]) =>
      !post.targets.some(other => other !== target && other.network === key));
    network.replaceChildren(...choices.map(([key, name]) => {
      const handle = key === target.network ? target.handle : state.health?.[key]?.handle;
      const review = key === 'instagram' && (state.accounts?.instagram?.delivery === 'dia' || target.delivery === 'dia');
      return new Option(name + (review ? ' · Review in Dia' : handle ? ' @' + handle.replace(/^@/, '') : ''), key);
    }));
    network.value = target.network;
    find('.editor-title').textContent = post.title + ' · Only the ' + names[target.network] + ' delivery will change.';
    for (const key of ['caption', 'alt', 'subreddit', 'redditTitle', 'flair']) form.elements[key].value = target[key] ?? '';
    initialDue = target.due ?? post.due;
    due.value = localInput(initialDue);
    initialChoice = localTime(due.value).choices.find(option => {
      const difference = Date.parse(initialDue) - Date.parse(localTime(due.value, option.value).iso);
      return difference >= 0 && difference < 60000;
    })?.value ?? '';
    showTime(initialChoice);
    const id = target.assetId ?? post.assetId;
    initialAsset = id ? state.assets[id] ?? { id, name: 'Media unavailable. Replace or remove the file.' } : null;
    setAsset(initialAsset);
    error.textContent = '';
    dirty = stale = false;
    submit.disabled = false;
  }

  function show({ postId, network: requested } = {}) {
    if (busy || dialog.open) return;
    post = state?.posts.find(item => item.id === postId);
    const eligible = post?.targets.filter(item => item.status === 'scheduled') ?? [];
    const item = requested ? eligible.find(item => item.network === requested) : eligible[0];
    if (!item) return api.notify('Only scheduled deliveries can be edited.');
    original.parentElement.hidden = !!requested || eligible.length < 2;
    original.replaceChildren(...eligible.map(item => new Option(names[item.network], item.network)));
    populate(item);
    dialog.showModal();
  }

  function refresh(next) {
    state = next;
    if (!dialog.open || busy) return;
    const current = state.posts.find(item => item.id === post.id)?.targets.find(item => item.network === target.network);
    if (current?.status !== 'scheduled' || (current.version ?? 0) !== (target.version ?? 0)) {
      stale = submit.disabled = true;
      error.textContent = 'This delivery changed. Close and reopen the editor to see its current status.';
    }
  }

  original.addEventListener('change', () => {
    if (dirty && !window.confirm('Discard the unsaved changes to this delivery?')) {
      original.value = target.network;
      return;
    }
    populate(post.targets.find(item => item.network === original.value));
    refresh(state);
  });
  form.addEventListener('input', event => {
    if (event.target === original || event.target === media) return;
    dirty = true;
    if (!stale) error.textContent = '';
    if (event.target === due) showTime('');
    else if (event.target === occurrence) showTime(occurrence.value);
    check();
  });
  find('.editor-browse').onclick = () => media.click();
  media.onchange = () => {
    const file = media.files[0];
    if (!file) return;
    media.value = '';
    dirty = true;
    setAsset(file);
  };
  find('.editor-remove').onclick = () => { dirty = true; setAsset(null); };
  find('.editor-restore').onclick = () => { dirty = true; setAsset(initialAsset); };
  cancel.onclick = () => dialog.close();
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', clearPreview);

  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || stale) return;
    const instant = showTime(occurrence.value);
    if (!instant) {
      error.textContent = 'Resolve the scheduled time before saving.';
      return;
    }
    busy = submit.disabled = cancel.disabled = find('fieldset').disabled = true;
    error.textContent = '';
    try {
      if (asset instanceof File) {
        submit.textContent = 'Uploading…';
        const uploaded = await api.call('/api/media', {
          method: 'POST', body: asset,
          headers: { 'Content-Type': asset.type, 'X-File-Name': encodeURIComponent(asset.name) },
        });
        setAsset(uploaded);
      }
      if (!check()) {
        error.textContent = 'Fix the highlighted destination before saving.';
        return;
      }
      if (!policy.confirm(reviewItems())) {
        error.textContent = 'Review Ads & AI before saving.';
        return;
      }
      submit.textContent = 'Saving…';
      await api.postJson('/api/posts/' + encodeURIComponent(post.id) + '/' + target.network + '/edit', {
        ...values(), policy:policy.read(), version: target.version ?? 0, due: instant,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, assetId: asset?.id ?? null,
      });
      dialog.close();
      api.notify('Scheduled delivery updated.');
      await api.refresh();
    } catch (problem) {
      const duplicates = problem.data?.duplicates ?? [];
      const details = duplicates.map(match => [match.title, match.reason, formatLocal(match.due)].join(' · '));
      if (dialog.open) error.textContent = [problem.message, ...details].join('\n');
      else api.notify(problem.message);
    } finally {
      busy = cancel.disabled = find('fieldset').disabled = false;
      submit.disabled = stale;
      submit.textContent = 'Save changes';
      refresh(state);
    }
  };

  return { refresh, show };
}
