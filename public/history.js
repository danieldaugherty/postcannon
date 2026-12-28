import { formatLocal } from './time.js';

const names = { instagram: 'Instagram', tiktok: 'TikTok', x: 'X', bluesky: 'Bluesky', reddit: 'Reddit' };
const labels = {
  published: 'Published', awaiting: 'Awaiting confirmation', failed: 'Failed', canceled: 'Canceled',
  sending: 'Sending', scheduled: 'Scheduled',
};
const events = {
  ...labels, ready: 'Ready for manual review', verify: 'Check on platform',
  uploading: 'Uploading', submitting: 'Submitting', details: 'Publication details added',
};
const pageSize = 20;

export function mount(root, api) {
  const el = api.element;
  function field(name, control) {
    const label = el('label', name);
    label.append(control);
    return label;
  }
  function select(title, entries) {
    const picker = el('select');
    picker.append(new Option(title, ''));
    for (const [value, name] of Object.entries(entries)) picker.append(new Option(name, value));
    return picker;
  }
  function button(text, click, className) {
    const control = el('button', text, className);
    control.type = 'button';
    control.addEventListener('click', click);
    return control;
  }
  function link(name, href, external = false) {
    const anchor = el('a', name);
    anchor.href = href;
    if (external) {
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
    }
    return anchor;
  }

  const panel = el('div', undefined, 'panel publication-history');
  const heading = el('div', undefined, 'history-heading');
  const title = el('h2', 'Delivery history');
  const all = link('All history', '#history');
  heading.append(title, all);
  const coverage = el('p', undefined, 'muted');
  const gaps = el('p', undefined, 'muted history-gaps');
  const filters = el('div', undefined, 'history-filters');
  const query = el('input');
  query.type = 'search';
  query.maxLength = 300;
  query.placeholder = 'Caption, campaign, account, ID or URL';
  const status = select('All results', labels);
  const network = select('All networks', names);
  filters.append(field('Search deliveries', query), field('Result', status), field('Network', network));
  const count = el('p', undefined, 'muted');
  count.setAttribute('role', 'status');
  const results = el('div');
  const dialog = el('dialog', undefined, 'history-dialog');
  const pages = el('div', undefined, 'actions');
  pages.hidden = true;
  const previous = button('Previous', () => changePage(offset - pageSize));
  const next = button('Next', () => changePage(offset + pageSize));
  pages.append(previous, next);
  panel.append(heading, coverage, gaps, filters, count, results, pages);
  document.body.append(dialog);
  dialog.onclose = () => dialog.replaceChildren();
  root.replaceChildren(panel);

  function renderCoverage(summary) {
    coverage.textContent = `${summary.total} ${summary.total === 1 ? 'delivery' : 'deliveries'} · ${summary.published} published`;
    const missing = [
      [summary.missingTimes, 'publication time'], [summary.missingAccounts, 'account'],
      [summary.missingIds, 'remote ID'], [summary.missingLinks, 'post link'],
    ].filter(([n]) => n).map(([n, what]) => `${n} without a recorded ${what}`);
    const notes = [];
    if (missing.length) notes.push('Published deliveries · ' + missing.join(' · ') + '.');
    if (summary.missingEvents) notes.push(`${summary.missingEvents} ${summary.missingEvents === 1 ? 'delivery has' : 'deliveries have'} no recorded status events.`);
    notes.push('History covers PostCannon deliveries only.');
    gaps.textContent = notes.join(' ');
  }

  function capture(row) {
    const confirming = row.result === 'awaiting';
    const form = el('form');
    const title = el('h2', confirming ? 'Confirm publication' : 'Add publication details');
    title.id = 'history-capture-title';
    dialog.setAttribute('aria-labelledby', title.id);
    form.append(title, el('p', names[row.network] + ' · ' + row.title));
    const url = el('input');
    url.type = 'url';
    url.placeholder = 'https://';
    url.maxLength = 2048;
    const handle = el('input');
    handle.maxLength = 64;
    handle.placeholder = '@username';
    const canAddAccount = row.handoff && (!row.handle || confirming);
    if (!row.url) {
      url.required = !confirming && !canAddAccount;
      form.append(field(url.required ? 'Live post URL' : 'Live post URL (optional)', url));
    }
    if (canAddAccount) {
      handle.value = row.handle || '';
      handle.required = !confirming && Boolean(row.url);
      form.append(field(handle.required ? 'Active account handle' : 'Active account handle (optional)', handle));
    }
    if (confirming) {
      for (const step of row.policy?.steps ?? []) form.append(el('small',step));
      const checked = el('input');
      checked.type = 'checkbox';
      checked.required = true;
      const label = el('label', undefined, 'history-check');
      label.append(checked, el('span', 'I checked the destination and saw this post on the intended account.'));
      form.append(label);
    }
    form.append(el('p', confirming ? 'This records your confirmation in PostCannon. It will not send a post.'
      : 'This keeps the original publication time. PostCannon checks the URL format locally.', 'muted'));
    const problem = el('p', undefined, 'error');
    problem.setAttribute('role', 'alert');
    const actions = el('div', undefined, 'actions');
    const submit = el('button', confirming ? 'Mark published' : 'Save details', 'primary');
    submit.type = 'submit';
    const cancel = button('Cancel', () => dialog.close());
    actions.append(cancel, submit);
    form.append(problem, actions);
    dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const id = encodeURIComponent(row.postId) + '/' + row.network;
      const path = confirming ? '/api/posts/' + id + '/confirm' : '/api/history/' + id + '/link';
      submit.disabled = cancel.disabled = true;
      try {
        await api.postJson(path, { version: row.version, url: url.value.trim(), handle: handle.value.trim() });
      } catch (error) {
        problem.textContent = error.message;
        if (error.status === 409) await Promise.resolve(api.refresh()).catch(() => {});
        return;
      } finally {
        submit.disabled = cancel.disabled = false;
      }
      dialog.close();
      api.notify(confirming ? 'Publication confirmed.' : 'Publication details saved.');
      const before = request;
      try { await api.refresh(); }
      catch { api.notify('Saved. Refresh to see the latest status.'); }
      if (before === request && !root.closest('[hidden]')) await load(offset);
    });
    dialog.replaceChildren(form);
    dialog.showModal();
  }

  function timeline(row) {
    const details = el('details');
    details.append(el('summary', 'Delivery events'));
    if (row.policy) {
      const {promotion,ai,checkedAt,revision,steps} = row.policy;
      const relationships = {none:'No promotion',own:'Own brand',partner:'Paid, gifted or affiliate'};
      const usage = {none:'No AI or minor edits',text:'Generated text',art:'Stylized AI media',realistic:'Realistic AI media'};
      details.append(el('p',['Ads & AI',relationships[promotion],usage[ai],formatLocal(checkedAt),'Rules '+revision].join(' · ')));
      for (const step of steps ?? []) details.append(el('p',step,'muted'));
    }
    if (!row.events.length) details.append(el('p', 'No earlier status events were recorded.', 'muted'));
    const entries = el('ol');
    for (const event of row.events) {
      const data = [event.at ? formatLocal(event.at) : 'Time unavailable',
        events[event.status] || 'Update', event.previousNetwork, event.network,
        event.handle && '@' + event.handle, event.accountId, event.remoteId, event.message];
      const line = el('li', data.filter(Boolean).join(' · '));
      if (event.url) line.append(' ', link('Post link', event.url, true));
      entries.append(line);
    }
    details.append(entries);
    return details;
  }

  function renderRow(row) {
    const card = el('article');
    const header = el('div', undefined, 'history-heading');
    const identity = el('div', undefined, 'history-identity');
    if (api.networkIcon && names[row.network]) identity.append(api.networkIcon(row.network));
    identity.append(el('strong', names[row.network] || row.network));
    const handle = row.handle && '@' + row.handle.replace(/^@/, '');
    const account = [handle, row.accountId !== row.handle && row.accountId].filter(Boolean).join(' · ');
    identity.append(el('span', account || 'Account not recorded', 'muted'));
    const badge = el('span', labels[row.result] || 'Unknown', 'history-result');
    badge.dataset.result = row.result;
    header.append(identity, badge);
    card.append(header, el('h3', row.title));
    const copy = [row.subreddit && 'r/' + row.subreddit, row.redditTitle, row.caption].filter(Boolean);
    if (copy.length) card.append(el('p', copy.join('\n'), 'history-copy'));
    const meta = el('div', undefined, 'history-meta');
    if (row.result === 'published') {
      const label = row.handoff ? 'Confirmed' : 'Published';
      meta.append(el('span', row.publishedAt ? label + ' · ' + formatLocal(row.publishedAt) : 'Publication time not recorded'));
    } else if (row.at) meta.append(el('span', (events[row.status] || 'Updated') + ' · ' + formatLocal(row.at)));
    else if (row.result !== 'scheduled') meta.append(el('span', 'Result time not recorded'));
    if (row.due) meta.append(el('span', 'Due · ' + formatLocal(row.due)));
    if (row.remoteId) meta.append(el('span', 'Remote ID · ' + row.remoteId));
    else if (row.result === 'published') meta.append(el('span', 'Remote ID not recorded'));
    if (row.shortcode) meta.append(el('span', 'Shortcode · ' + row.shortcode));
    if (row.intentionalReuse) meta.append(el('span', 'Intentional reuse'));
    card.append(meta);
    if (row.message) card.append(el('p', row.message, row.result === 'failed' ? 'error' : 'muted'));
    if (row.result === 'awaiting' && !row.message) card.append(el('p', row.status === 'verify'
      ? 'Submission is uncertain. Check the platform before confirming.' : 'Manual review is pending.', 'muted'));
    const actions = el('div', undefined, 'actions');
    if (row.result === 'published') {
      if (row.url) actions.append(link('View live post', row.url, true));
      else card.append(el('p', row.invalidLink ? 'The saved URL is invalid for this network.' : 'Live post link not recorded.', 'muted'));
      if (!row.url || (row.handoff && !row.handle)) {
        actions.append(button(row.url ? 'Add account handle' : 'Add post link', () => capture(row)));
      }
    }
    if (row.result === 'awaiting') actions.append(button('Confirm publication', () => capture(row)));
    if (!['published', 'canceled'].includes(row.result)) actions.append(link('Open Queue', '#queue?postId=' + encodeURIComponent(row.postId)));
    actions.append(link('View in Library', '#library?id=' + encodeURIComponent('post:' + row.postId)));
    if (row.assetId) actions.append(link('Delivery media', '#library?assetId=' + encodeURIComponent(row.assetId)));
    if (row.libraryId) actions.append(link('Original creative', '#library?id=' + encodeURIComponent(row.libraryId)));
    if (row.briefId) actions.append(link(row.campaign || 'Campaign', '#ideas?briefId=' + encodeURIComponent(row.briefId)));
    if (row.workshopId) actions.append(link('Workshop', '#workshop?workshopId=' + encodeURIComponent(row.workshopId)));
    if (row.ideaId) actions.append(link('Source idea', '#library?id=' + encodeURIComponent('idea:' + row.ideaId)));
    card.append(actions, timeline(row));
    return card;
  }

  let postId = '';
  let offset = 0;
  let request = 0;
  let timer;
  let snapshot;
  async function load(start = 0) {
    clearTimeout(timer);
    const current = ++request;
    const params = new URLSearchParams({ q: query.value.trim(), network: network.value, status: status.value,
      postId, offset: start, limit: pageSize });
    try {
      const data = await api.call('/api/history?' + params);
      if (request !== current) return;
      if (start && !data.items.length) return load();
      offset = start;
      renderCoverage(data.coverage);
      count.textContent = data.total ? `${start + 1}–${start + data.items.length} of ${data.total}` :
        data.coverage.total ? 'No matching deliveries. Try another search or filter.' :
          postId ? 'This post is no longer in the history.' : 'No deliveries yet.';
      results.replaceChildren(...data.items.map(renderRow));
      pages.hidden = data.total <= pageSize;
      previous.disabled = !offset;
      next.disabled = start + data.items.length >= data.total;
    } catch (error) {
      if (request !== current) return;
      count.textContent = error.message;
      results.replaceChildren();
      pages.hidden = true;
    }
  }
  async function changePage(start) {
    await load(start);
    heading.scrollIntoView({ block: 'start' });
  }
  for (const picker of [status, network]) picker.addEventListener('change', () => load());
  query.addEventListener('input', () => {
    clearTimeout(timer);
    request++;
    timer = setTimeout(load, 180);
  });

  return {
    confirm(post, target) {
      capture({ policy: target.policy, result: 'awaiting', postId: post.id, title: post.title, network: target.network,
        handoff: target.delivery === 'dia' || ['x', 'reddit', 'tiktok'].includes(target.network), handle: target.handle, version: target.version ?? 0 });
    },
    show(params = {}) {
      results.replaceChildren();
      pages.hidden = true;
      coverage.textContent = gaps.textContent = '';
      count.textContent = 'Loading deliveries…';
      postId = params.postId || '';
      all.hidden = !postId;
      title.textContent = postId ? 'Post deliveries' : 'Delivery history';
      network.value = params.network || '';
      status.value = params.status || '';
      query.value = params.q || '';
      offset = 0;
      return load();
    },
    refresh(state) {
      if (root.closest('[hidden]')) return;
      const version = JSON.stringify([state.posts, state.creative?.briefs?.map(brief => [brief.id, brief.name])]);
      if (snapshot === version) return;
      snapshot = version;
      return load(offset);
    },
  };
}
