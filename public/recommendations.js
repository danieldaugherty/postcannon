const names = { instagram: 'Instagram', tiktok: 'TikTok', x: 'X', reddit: 'Reddit', bluesky: 'Bluesky' };
const headings = { angle: 'New angle to test', timing: 'Posting time', repurpose: 'Intentional reuse' };
const count = number => number.toLocaleString();
const date = iso => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export function mount(root, api) {
  const { element } = api;
  const panel = element('details', null, 'panel campaign-results');
  const summary = element('summary');
  const body = element('div', null, 'cr-body');
  panel.append(summary, body);
  panel.hidden = true;
  const generator = root.querySelector(':scope > .idea-generator');
  if (generator) generator.before(panel);
  else root.prepend(panel);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let state;
  let pending = 0;
  let lastKey;

  function link(label, view, params) {
    const a = element('a', label);
    a.href = '#' + view + '?' + new URLSearchParams(params);
    return a;
  }

  function example(row) {
    const box = element('div', null, 'cr-example');
    const { postId, network, metrics } = row;
    const values = [];
    if (metrics.views != null) values.push(count(metrics.views) + ' views');
    if (metrics.engagements != null) values.push(count(metrics.engagements) + ' engagements');
    if (metrics.engagementRate != null) values.push(Number(metrics.engagementRate.toPrecision(3)) + '%');
    if (!values.length) {
      for (const key of ['likes', 'shares', 'comments', 'saves']) {
        if (metrics[key] != null) values.push(count(metrics[key]) + ' ' + key);
      }
    }
    box.append(link(row.title, 'history', { postId, network }),
      element('span', [names[network], row.format, ...values].filter(Boolean).join(' · ')),
      element('small', (row.handoff ? 'Confirmed ' : 'Published ') + date(row.publishedAt) +
        ' · ' + (row.source || 'Imported') + ' measured ' + date(row.collectedAt)));
    return box;
  }

  function render({ briefId, campaign, coverage, priorReuse, recommendations, timeZone }) {
    const { published, measured, recent, reused, creatives, sparse } = coverage;
    const label = !published ? 'No publications' : !measured ? 'No metrics yet' : !recent ? 'No recent results'
      : sparse ? 'Limited evidence' : creatives + ' recent creatives';
    summary.replaceChildren(element('strong', 'Campaign insights'), ' · ' + campaign + ' · ', element('span', label, 'muted'));
    const line = element('div', null, 'cr-line');
    line.append(element('span', measured + ' of ' + published + ' published deliveries measured · ' +
      recent + ' recent · ' + reused + ' marked as reuse'),
      link('Review or import metrics', 'analytics', { briefId }));
    body.replaceChildren(line);
    if (sparse || !recommendations.length) {
      body.append(element('p', !recent
        ? 'No current evidence for this campaign. Import recent results with a recorded publication time to see suggestions.'
        : sparse ? 'Too few comparable creatives on one network to establish a pattern. Treat any suggestions as experiments.'
          : 'No positive result supports an experiment yet. Add views or engagements for comparable posts.', 'muted'));
    }
    if (recommendations.length) {
      const grid = element('div', null, 'cr-cards');
      for (const card of recommendations) {
        const article = element('article');
        article.append(element('h3', headings[card.kind]),
          element('strong', names[card.network] + ' · ' + card.confidence + ' confidence', 'cr-confidence'),
          element('p', card.suggestion), element('p', card.evidence, 'muted'));
        for (const row of card.examples) article.append(example(row));
        grid.append(article);
      }
      body.append(grid);
    }
    if (priorReuse) {
      const reuse = element('div', null, 'cr-prior');
      reuse.append(element('strong', 'Prior intentional reuse · excluded from comparisons'), example(priorReuse));
      body.append(reuse);
    }
    const method = element('details', null, 'cr-method');
    method.append(element('summary', 'How to read these results'),
      element('p', 'Published in the last 90 days and measured in the last 30. Each creative counts once per network. ' +
        'Local windows use ' + timeZone + '. Manual confirmations cannot establish a posting time. ' +
        'Opening styles come from the first line of each caption. Engagement rate is engagements divided by views.'),
      element('p', 'Comparisons need two creatives on each side. Moderate confidence requires at least three per side, ' +
        '100 views each and a median engagement rate gap of at least half a percentage point. Other tests have low confidence. ' +
        'Audience, exposure time and format may explain differences. Results cannot establish cause.'));
    body.append(method);
  }

  async function load(force = false) {
    const briefId = state?.creative?.activeBriefId;
    if (!briefId || root.closest('[hidden]')) {
      pending++;
      lastKey = null;
      panel.hidden = true;
      return;
    }
    const key = JSON.stringify([briefId, state.performanceMetrics, state.posts?.length,
      state.creative.briefs?.find(b => b.id === briefId)?.updatedAt,
      state.posts?.filter(p => (p.briefId ?? p.source?.briefId) === briefId)
        .map(p => p.targets?.map(t => [t.status, t.publishedAt])), Math.floor(Date.now() / 3600000)]);
    if (!force && key === lastKey) return;
    lastKey = key;
    panel.hidden = true;
    body.replaceChildren();
    const request = ++pending;
    try {
      const data = await api.call('/api/recommendations?' + new URLSearchParams({ briefId, timeZone }));
      if (request !== pending || data.briefId !== briefId) return;
      render(data);
    } catch {
      if (request !== pending) return;
      lastKey = null;
      summary.textContent = 'Campaign insights unavailable';
      const retry = element('button', 'Try again');
      retry.type = 'button';
      retry.onclick = () => load(true);
      body.replaceChildren(retry);
    }
    panel.hidden = false;
  }

  return {
    refresh(next) { state = next; return load(); },
    // Selection and unsaved-change prompts belong to the host view.
    show() { return load(true); },
  };
}
