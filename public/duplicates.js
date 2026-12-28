import { formatLocal } from './time.js';

const live = new Set(['scheduled', 'queued', 'ready', 'uploading', 'submitting', 'verify', 'published']);

function normalize(text) {
  return String(text ?? '').normalize('NFKC').replace(/[\u200b\ufeff]/g, '').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function identity(target) {
  const { network, accountId, handle } = target;
  const account = network === 'instagram' || network === 'bluesky' ? accountId || handle : handle;
  return network + ':' + normalize(account).replace(/^@/, '');
}

function copy(post, target) {
  const caption = normalize(target.caption);
  if (target.network !== 'reddit') return caption;
  const title = normalize(target.redditTitle || post.title);
  return title || caption ? JSON.stringify([title, caption]) : '';
}

function fingerprints(assets, id) {
  const seen = new Set();
  const hashes = new Set();
  while (id && !seen.has(id)) {
    seen.add(id);
    const asset = assets[id];
    if (asset?.sha256) hashes.add(asset.sha256.toLowerCase());
    id = asset?.sourceId;
  }
  return hashes;
}

// Build once per state refresh so typing never scans or normalizes old posts.
// New uploads can supply a fresher assets map than the last state response.
export function indexDeliveries(posts = [], assets = {}) {
  const accounts = new Map();
  const manual = target => target.delivery === 'dia' || ['x', 'reddit', 'tiktok'].includes(target.network);
  function index(key) {
    if (!accounts.has(key)) accounts.set(key, new Map());
    return accounts.get(key);
  }
  for (const post of posts) {
    for (const target of post.targets) {
      if (!live.has(target.status)) continue;
      const locations = [index(identity(target))];
      // A manual confirmation may add a handle after the fact. A future
      // Dia session with no known handle should still flag a possible repeat.
      if (manual(target) || target.network === 'instagram') locations.push(index(target.network));
      const record = { post, target };
      const add = token => {
        for (const account of locations) {
          if (!account.has(token)) account.set(token, []);
          account.get(token).push(record);
        }
      };
      const text = copy(post, target);
      if (text) add('copy:' + text);
      for (const hash of fingerprints(assets, target.assetId ?? post.assetId)) add('media:' + hash);
    }
  }

  return (candidate, latestAssets = assets) => {
    const matches = new Map();
    for (const target of candidate.targets) {
      const key = identity(target);
      const possible = manual(target)
        ? (!target.handle ? [target.network] : [key, target.network + ':']) : [key];
      const sources = possible.map(name => accounts.get(name)).filter(Boolean);
      if (!sources.length) continue;
      const collect = (token, reason) => {
        for (const account of sources) for (const record of account.get(token) ?? []) {
          if (candidate.id && candidate.id === record.post.id) continue;
          if (!matches.has(record)) matches.set(record, new Set());
          matches.get(record).add(reason);
        }
      };
      const text = copy(candidate, target);
      if (text) collect('copy:' + text, 'copy');
      for (const hash of fingerprints(latestAssets, target.assetId ?? candidate.assetId)) collect('media:' + hash, 'media');
    }
    return Array.from(matches, ([{ post, target }, reasons]) => ({
      postId: post.id, title: post.title, network: target.network, handle: target.handle,
      status: target.status, due: target.publishedAt || target.due || post.due,
      reason: 'Same ' + [...reasons].join(' and '), caption: target.caption?.slice(0, 240),
    })).sort((a, b) => Date.parse(b.due) - Date.parse(a.due));
  };
}

export function mountDuplicates(root, api) {
  const { element, names } = api;
  const notice = element('details', null, 'composer-duplicates');
  const summary = element('summary');
  const earlier = element('div');
  notice.append(summary, earlier);
  notice.hidden = true;
  root.append(notice);
  const dialog = element('dialog', null, 'composer-reuse');
  const heading = element('h2', 'Possible duplicate post');
  heading.id = 'duplicate-heading';
  dialog.setAttribute('aria-labelledby', heading.id);
  const list = element('div');
  const cancel = element('button', 'Keep editing');
  const confirm = element('button', '', 'primary');
  cancel.type = confirm.type = 'button';
  cancel.autofocus = true;
  cancel.onclick = () => dialog.close('cancel');
  confirm.onclick = () => dialog.close('reuse');
  const actions = element('div', null, 'actions');
  actions.append(cancel, confirm);
  dialog.append(heading, element('p', 'An earlier delivery matches. Check its account and content before reusing it.'),
    list, actions);
  document.body.append(dialog);

  function render(container, matches) {
    container.replaceChildren();
    for (const match of matches) {
      const item = element('article');
      const handle = match.handle ? ' @' + match.handle.replace(/^@/, '') : '';
      const date = Number.isFinite(Date.parse(match.due)) ? formatLocal(match.due) : 'Date unavailable';
      const status = match.status === 'published' ? 'Published' : match.status === 'verify' ? 'Verify on platform' : 'Queued';
      item.append(element('strong', match.title || 'Untitled post'),
        element('p', names[match.network] + handle + ' · ' + match.reason),
        element('small', status + ' · ' + date));
      if (match.caption) item.append(element('p', match.caption, 'muted'));
      container.append(item);
    }
  }

  let lookup;
  let state;
  let previous;
  return {
    refresh(next) {
      state = next;
      lookup = indexDeliveries(state.posts, state.assets);
    },
    preview(candidate, assets) {
      const targets = candidate.targets.map(target => {
        const { network } = target;
        const account = state.accounts?.[network];
        const accountId = network === 'instagram' ? account?.id : account?.handle;
        return { ...target, accountId, handle: state.health?.[network]?.handle || account?.handle };
      });
      const matches = lookup({ ...candidate, targets }, assets);
      const key = JSON.stringify(matches);
      if (previous === key) return;
      previous = key;
      notice.hidden = !matches.length;
      summary.textContent = matches.length === 1 ? '1 earlier delivery matches' : matches.length + ' earlier deliveries match';
      render(earlier, matches);
    },
    confirm(matches, mode, manual = false) {
      render(list, matches);
      confirm.textContent = mode === 'schedule' ? 'Schedule again' : manual ? 'Queue for review' : 'Publish again';
      dialog.returnValue = '';
      const answer = new Promise(resolve => {
        dialog.addEventListener('close', () => resolve(dialog.returnValue === 'reuse'), { once: true });
      });
      dialog.showModal();
      return answer;
    },
  };
}
