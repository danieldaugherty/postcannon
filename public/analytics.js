import { formatLocal, localTime } from './time.js';

const metrics = { views: 'Views', likes: 'Likes', comments: 'Comments', shares: 'Shares', saves: 'Saves', engagements: 'Engagements' };
const labels = { ...metrics, engagementRate: 'Engagement rate' };
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const count = value => value == null ? '—' : value > 0 && value < 0.1 ? '<0.1' : number.format(value);
const percent = value => value == null ? '—' : value > 0 && value < 0.01 ? '<0.01%' : Number(value.toFixed(2)) + '%';
const pageSize = 10;

function freshness(iso) {
  const hours = Math.floor((Date.now() - Date.parse(iso)) / 3600000);
  if (hours < 0) return 'Check collection time';
  if (hours < 1) return 'Under an hour ago';
  if (hours < 24) return hours + (hours === 1 ? ' hour ago' : ' hours ago');
  const days = Math.floor(hours / 24);
  return days + (days === 1 ? ' day ago' : ' days ago');
}

export function mount(root, api) {
  const el = api.element;
  const networkName = key => api.names?.[key] || key;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const panel = el('section', null, 'panel analytics');
  const heading = el('div', null, 'analytics-heading');
  const filters = el('div', null, 'analytics-filters');
  const network = el('select');
  const campaign = el('select');
  const coverage = el('p', null, 'muted');
  const notice = el('p', null, 'error');
  notice.setAttribute('role', 'alert');
  const comparisons = el('div', null, 'analytics-comparisons');
  const examples = el('div', null, 'analytics-examples');
  const glossary = el('details');
  const dialog = el('dialog', null, 'analytics-dialog');
  const search = el('input');
  search.type = 'search';
  search.placeholder = 'Title, account, concept or post ID';
  const page = el('div', null, 'actions');
  let data;
  let offset = 0;
  let request = 0;

  function field(name, control) {
    const label = el('label', name);
    label.append(control);
    return label;
  }
  function button(label, handler, cls) {
    const node = el('button', label, cls);
    node.type = 'button';
    node.addEventListener('click', handler);
    return node;
  }
  function link(name, route, params) {
    const anchor = el('a', name);
    anchor.href = '#' + route + '?' + new URLSearchParams(params);
    return anchor;
  }
  function picker(control, label, choices, selected) {
    control.replaceChildren(new Option(label, ''), ...choices.map(([key, text]) => new Option(text, key)));
    control.value = selected || '';
  }
  function identity(row) {
    const account = row.handle ? '@' + row.handle.replace(/^@/, '') : row.accountId || 'Account unknown';
    return networkName(row.network) + ' · ' + account;
  }

  function openImport(title, controls, payload) {
    const form = el('form');
    const header = el('h2', title);
    header.id = 'analytics-modal-title';
    dialog.setAttribute('aria-labelledby', header.id);
    const submit = el('button', 'Save metrics', 'primary');
    submit.type = 'submit';
    const cancel = button('Cancel', () => dialog.close());
    const actions = el('div', null, 'actions');
    actions.append(cancel, submit);
    const error = el('p', null, 'error');
    error.setAttribute('role', 'alert');
    form.append(header, ...controls,
      el('p', 'Use cumulative counts. Leave unknown metrics blank. The newest snapshot replaces the previous one in comparisons, including blank fields.', 'muted'),
      error, actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = cancel.disabled = true;
      try {
        const body = await payload();
        if (new Blob([JSON.stringify(body)]).size > 2_000_000) throw new Error('Use a smaller batch to fit the 2 MB limit.');
        const result = await api.postJson('/api/analytics/import', body);
        dialog.close();
        api.notify(`${result.added} saved · ${result.skipped} duplicates skipped`);
        await load();
      } catch (problem) {
        error.textContent = problem.message;
      } finally {
        submit.disabled = cancel.disabled = false;
      }
    });
    dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
    dialog.replaceChildren(form);
    dialog.showModal();
  }

  function enter(row) {
    const source = el('input');
    source.required = true;
    source.maxLength = 120;
    source.value = 'Manual entry';
    const collected = el('input');
    collected.type = 'datetime-local';
    collected.step = '1';
    const inputs = el('div', null, 'analytics-inputs');
    const fields = {};
    for (const [key, name] of Object.entries(metrics)) {
      const control = el('input');
      control.inputMode = 'numeric';
      control.pattern = '[0-9]+';
      control.placeholder = 'Unknown';
      fields[key] = control;
      inputs.append(field(name, control));
    }
    openImport('Record a snapshot', [
      el('p', row.title + ' · ' + identity(row)),
      field('Source', source), field('Collected at · local time (leave blank to use current time)', collected), inputs,
      el('small', 'If engagements are blank, they can be calculated from likes, comments and shares when all three are present.'),
    ], () => {
      let collectedAt = new Date().toISOString();
      if (collected.value) {
        const local = localTime(collected.value);
        if (!local.iso) throw new Error(local.warning + ' For an ambiguous time, import a timestamp with its offset.');
        collectedAt = local.iso;
      }
      const values = Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.value]));
      return { rows: [{ deliveryId: row.id, source: source.value, collectedAt, ...values }] };
    });
  }

  function downloadTemplate() {
    const header = ['postId', 'network', 'source', 'collectedAt', ...Object.keys(metrics)];
    const rows = data.deliveries.slice(0, 1000).map(row => [row.postId, row.network, ...header.slice(2).map(() => '')]);
    const csv = [header, ...rows].map(row => row.join(',')).join('\r\n');
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'postcannon-metrics.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function bulkImport() {
    const file = el('input');
    file.type = 'file';
    file.accept = '.csv,.json';
    const format = el('select');
    format.append(new Option('CSV', 'csv'), new Option('JSON', 'json'));
    const content = el('textarea');
    content.rows = 5;
    content.placeholder = 'Paste rows here or choose a file above';
    file.addEventListener('change', () => {
      format.value = /\.json$/i.test(file.files[0]?.name) ? 'json' : 'csv';
    });
    openImport('Import metrics', [
      el('p', 'Use the CSV template or a JSON array with the same fields. Keep only the rows you measured. Up to 1,000 deliveries per batch.'),
      button('Download CSV template', downloadTemplate),
      el('small', 'Includes post IDs and networks for the first 1,000 deliveries in the current comparison.'),
      field('Metrics file', file), field('Format', format), field('Paste instead', content),
      el('small', 'Supply postId, network, source and collectedAt with a zone, such as 2025-03-10T10:00:00Z. Add views, likes, comments, shares, saves or engagements.'),
    ], async () => {
      const selected = file.files[0];
      if (selected && content.value.trim()) throw new Error('Choose either a file or pasted rows.');
      if (selected?.size > 2_000_000) throw new Error('Split the file into batches under 2 MB.');
      return { format: format.value, content: selected ? await selected.text() : content.value };
    });
  }

  function table(title, rows) {
    const section = el('section');
    const label = el('h3', title);
    const wrapper = el('div', null, 'analytics-table');
    wrapper.tabIndex = 0;
    wrapper.setAttribute('role', 'region');
    wrapper.setAttribute('aria-label', title);
    const table = el('table');
    table.setAttribute('aria-label', title);
    const head = table.createTHead().insertRow();
    const columns = ['Network', ...(rows === data.windows ? ['Local window'] : []),
      'Measured', 'Views', 'Avg. views', 'Engagements', 'Avg. engagements', 'Engagement rate'];
    for (const text of columns) {
      const th = el('th', text);
      th.scope = 'col';
      head.append(th);
    }
    const body = table.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      const name = el('th', networkName(row.network));
      name.scope = 'row';
      tr.append(name);
      if (row.window) tr.append(el('td', row.window));
      tr.append(el('td', row.measured + ' / ' + row.published));
      for (const [value, key] of [[row.totals.views, 'views'], [row.averageViews, 'views'],
        [row.totals.engagements, 'engagements'], [row.averageEngagements, 'engagements'], [row.engagementRate, 'engagementRate']]) {
        const cell = el('td', key === 'engagementRate' ? percent(value) : count(value));
        if (row.samples[key] && row.samples[key] !== row.published) cell.append(el('small', 'n = ' + row.samples[key]));
        tr.append(cell);
      }
    }
    wrapper.append(table);
    section.append(label, wrapper);
    return section;
  }

  function example(row) {
    const section = el('section', null, 'analytics-delivery');
    const top = el('div', null, 'analytics-heading');
    top.append(link(identity(row), 'history', { postId: row.postId, network: row.network }),
      button(row.collectedAt ? 'Add snapshot' : 'Add metrics', () => enter(row)));
    const meta = [row.title, row.intentionalReuse && 'Intentional reuse', row.publishedAt
      ? (row.handoff ? 'Confirmed ' : 'Published ') + formatLocal(row.publishedAt) : 'Publication time unknown'];
    section.append(top, el('p', meta.filter(Boolean).join(' · '), 'muted'));
    if (row.collectedAt) {
      const values = el('dl', null, 'analytics-values');
      for (const [key, label] of Object.entries(labels)) {
        const pair = el('div');
        const value = row.metrics[key];
        pair.append(el('dt', label), el('dd', key === 'engagementRate' ? percent(value) : count(value)));
        values.append(pair);
      }
      section.append(values, el('p', [row.source, 'Collected ' + formatLocal(row.collectedAt), freshness(row.collectedAt),
        row.derivedEngagements && 'Engagements calculated'].filter(Boolean).join(' · '), 'muted'));
    } else section.append(el('p', 'No metrics recorded.', 'muted'));
    const links = el('div', null, 'actions');
    if (row.url) {
      const anchor = el('a', 'View live post');
      anchor.href = row.url;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      links.append(anchor);
    }
    links.append(link('Library', 'library', { id: 'post:' + row.postId }));
    if (row.ideaId) links.append(link('Source idea', 'library', { id: 'idea:' + row.ideaId }));
    if (row.workshopId) links.append(link('Workshop', 'workshop', { workshopId: row.workshopId }));
    if (row.briefId) links.append(link(row.campaign || 'Campaign', 'ideas', { briefId: row.briefId }));
    section.append(links, el('small', 'Post ID · ' + row.postId));
    return section;
  }

  const previous = button('Previous', () => showExamples(offset - pageSize));
  const next = button('Next', () => showExamples(offset + pageSize));
  const results = el('p', null, 'muted');
  results.setAttribute('role', 'status');
  page.append(previous, next);
  page.hidden = true;
  function showExamples(start = 0) {
    if (!data) return;
    const deliveries = new Map(data.deliveries.map(row => [row.id, row]));
    const needle = search.value.trim().toLowerCase();
    const matches = data.creatives.filter(group => !needle || group.deliveryIds.some(id => {
      const row = deliveries.get(id);
      return [identity(row), row.title, row.postId, row.concept, row.campaign, row.source, row.remoteId].join(' ').toLowerCase().includes(needle);
    }));
    offset = start < matches.length ? start : 0;
    const shown = matches.slice(offset, offset + pageSize);
    examples.replaceChildren(...shown.map(group => {
      const article = el('article');
      const header = el('div', null, 'analytics-heading');
      header.append(el('h4', group.title), el('span', `${group.measured} of ${group.published} measured`, 'muted'));
      article.append(header);
      if (group.published > 1) {
        article.append(el('p', `${count(group.totals.views)} views · ${count(group.totals.engagements)} engagements · ${percent(group.engagementRate)} engagement rate`));
      }
      for (const id of group.deliveryIds) article.append(example(deliveries.get(id)));
      return article;
    }));
    results.textContent = matches.length ? `${offset + 1}–${offset + shown.length} of ${matches.length} creatives` : 'No matching creatives.';
    page.hidden = matches.length <= pageSize;
    previous.disabled = !offset;
    next.disabled = offset + pageSize >= matches.length;
  }
  search.addEventListener('input', () => showExamples());

  function render() {
    const c = data.coverage;
    coverage.textContent = c.published ? [
      `${c.measured} of ${c.published} published deliveries measured across ${c.creatives} creatives.`,
      c.latest && 'Latest collection ' + formatLocal(c.latest) + '.',
      c.oldest && c.oldest !== c.latest && 'Oldest included snapshot ' + formatLocal(c.oldest) + '.',
      c.measured < 2 && 'Too few observations to compare performance.',
      c.missingTimes && `${c.missingTimes} without a recorded publication time excluded from time comparisons.`,
      c.missingConcepts && `${c.missingConcepts} without a linked concept.`,
    ].filter(Boolean).join(' ') : 'No published deliveries in this selection. Confirm publication in History before importing metrics.';
    glossary.replaceChildren(el('summary', 'Metric definitions and coverage'));
    const definitions = el('dl');
    for (const [key, text] of Object.entries(data.definitions)) definitions.append(el('dt', labels[key]), el('dd', text));
    glossary.append(definitions, el('p', 'Averages include only deliveries reporting that metric. Creatives group by revision, then by idea, then by post. Combined counts may include the same viewer on different networks.'));
    comparisons.replaceChildren();
    if (c.published) {
      comparisons.append(table('Network comparison', data.networks));
      if (data.windows.length) comparisons.append(table('Local posting windows · ' + data.timeZone, data.windows));
      comparisons.append(el('p', '— means unknown or unavailable. Zero is a reported count. A smaller sample is marked with n. Handoffs use confirmation times. Different audiences, metric definitions and time since publication can affect these comparisons.', 'muted'));
    }
    exampleSection.hidden = !c.published;
    showExamples(offset);
  }

  const exampleSection = el('section', null, 'analytics-creative');
  exampleSection.append(el('h3', 'By creative'), field('Find a delivery', search), results, examples, page);
  heading.append(el('h2', 'Publishing performance'), button('Import metrics', bulkImport, 'primary'));
  filters.append(field('Network', network), field('Campaign', campaign));
  panel.append(heading, filters, coverage, notice, comparisons, glossary, exampleSection, dialog);
  root.replaceChildren(panel);

  async function load(params = {}) {
    const current = ++request;
    const selected = params.network ?? network.value;
    const briefId = params.briefId ?? campaign.value;
    const query = new URLSearchParams({ timeZone: zone, network: selected, briefId });
    try {
      const response = await api.call('/api/analytics?' + query);
      if (current !== request) return;
      data = response;
      notice.textContent = '';
      picker(network, 'All networks', data.availableNetworks.map(key => [key, networkName(key)]), selected);
      picker(campaign, 'All campaigns', data.availableCampaigns, briefId);
      render();
    } catch (error) {
      if (current !== request) return;
      notice.textContent = error.message;
    }
  }
  for (const filter of [network, campaign]) filter.addEventListener('change', () => {
    offset = 0;
    load();
  });
  let lastState;
  return {
    show(params = {}) {
      offset = 0;
      search.value = '';
      return load({ network: params.network || '', briefId: params.briefId || '' });
    },
    refresh(state) {
      if (root.closest('[hidden]')) return;
      const key = JSON.stringify([state.posts, state.creative?.briefs?.map(b => [b.id, b.name]),
        state.creative?.ideas?.map(i => [i.id, i.title]), state.performanceMetrics]);
      if (lastState === key) return;
      lastState = key;
      if (!data && request) return;
      return load();
    },
  };
}
