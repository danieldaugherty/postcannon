import { buildAnalytics } from './analytics.mjs';

const day = 86400000;
const networks = new Set(['instagram', 'bluesky', 'tiktok', 'reddit', 'x']);
const angles = {
  question: 'Ask a different customer question. Show a surprising consequence and test a new solution.',
  demonstration: 'Demonstrate a different customer task. Show the obstacle first and finish with a verifiable outcome.',
  list: 'Try a short checklist for a new audience problem. Give each step a visible result.',
  comparison: 'Compare two approaches to a different buying decision. Explain who benefits from each trade-off.',
  statement: 'Open with a specific customer constraint. Test a new claim by showing how it holds up under that constraint.',
};
const adaptations = {
  video: 'Adapt the clip into an annotated still that explains one step. Credit the original clip.',
  image: 'Turn the image into a narrated walkthrough. Keep the original claim and link back.',
  text: 'Turn the post into a short demonstration of the same premise. Credit the original.',
};

function opening(caption) {
  const line = caption?.trim().split(/[.!\n]/, 1)[0]?.slice(0, 160);
  if (!line) return null;
  if (line.includes('?')) return 'question';
  if (/^(?:\d+\b|first\b|one\b|two\b|three\b)/i.test(line)) return 'list';
  if (/\b(?:how to|watch|demo|walkthrough|here.s how)\b/i.test(line)) return 'demonstration';
  if (/\b(?:versus|vs|instead of|before and after|compared to)\b/i.test(line)) return 'comparison';
  return 'statement';
}

function sample(rows, metric) {
  const sorted = rows.slice().sort((a, b) => a.metrics[metric] - b.metrics[metric]);
  const i = Math.floor(sorted.length / 2);
  const representative = sorted[i];
  const median = (representative.metrics[metric] + sorted[Math.floor((sorted.length - 1) / 2)].metrics[metric]) / 2;
  return { median, representative, count: sorted.length };
}

function outranks(a, b) {
  if (!b) return true;
  for (const key of ['moderate', 'paired', 'smallerGroup', 'size']) {
    if (a[key] !== b[key]) return a[key] > b[key];
  }
  return a.metric === b.metric && a.gap > b.gap;
}

// Compare like-for-like observations. Rates are preferred when both groups
// have enough paired counts. Never pool engagement or reach across networks.
function contrast(groups, field) {
  let best;
  for (const rows of groups.values()) {
    for (const metric of ['engagementRate', 'views', 'engagements']) {
      const usable = rows.filter(r => r[field] && Number.isFinite(r.metrics[metric]) && (field !== 'window' || !r.handoff));
      for (const value of new Set(usable.map(r => r[field]))) {
        const selected = usable.filter(r => r[field] === value);
        const rest = usable.filter(r => r[field] !== value);
        if (Math.min(selected.length, rest.length) < 2) continue;
        const a = sample(selected, metric);
        const b = sample(rest, metric);
        if (Number(a.median.toPrecision(3)) <= Number(b.median.toPrecision(3))) continue;
        const smallerGroup = Math.min(a.count, b.count);
        const gap = a.median - b.median;
        const paired = metric === 'engagementRate';
        const moderate = smallerGroup >= 3 && paired && usable.every(r => r.metrics.views >= 100) && gap >= 0.5;
        const candidate = { metric, value, a, b, moderate, paired, smallerGroup, size: usable.length, gap };
        if (outranks(candidate, best)) best = candidate;
      }
    }
  }
  return best;
}

function example(row) {
  const { postId, network, title, publishedAt, collectedAt, source, metrics, intentionalReuse, format, handoff } = row;
  return { postId, network, title, publishedAt, collectedAt, source, metrics, intentionalReuse, format, handoff };
}

function comparison(kind, { value, a, b, metric, moderate }) {
  const label = kind === 'angle' ? value + ' opening' : value;
  const other = kind === 'angle' ? 'other openings' : 'other windows';
  const unit = metric === 'engagementRate' ? '% engagement' : ' ' + metric;
  const show = g => Number(g.median.toPrecision(3)) + unit + ' (' + g.count + ' creatives)';
  return {
    kind, confidence: moderate ? 'moderate' : 'low', network: a.representative.network, intentionalReuse: false,
    suggestion: kind === 'angle' ? angles[value] : 'Test ' + value + ' against a different local window with comparable posts.',
    evidence: 'Median for ' + label + ' was ' + show(a) + ' versus ' + show(b) + ' for ' + other + '.',
    examples: [example(a.representative), example(b.representative)],
  };
}

function exploratory(kind, row, suggestion, evidence) {
  return { kind, confidence: 'low', network: row.network, intentionalReuse: kind === 'repurpose',
    suggestion, evidence, examples: [example(row)] };
}

export function buildRecommendations(state, briefId, { now = Date.now(), timeZone } = {}) {
  const brief = briefId && state.creative?.briefs?.find(item => item.id === briefId);
  const coverage = { published: 0, measured: 0, recent: 0, reused: 0, creatives: 0, sparse: true };
  const result = { briefId: brief?.id ?? null, campaign: brief?.name ?? '', coverage, recommendations: [] };
  // An omitted filter in analytics means all campaigns. Never default to that here.
  if (!brief) return result;
  const data = buildAnalytics(state, { briefId, timeZone });
  result.timeZone = data.timeZone;
  const posts = new Map((state.posts ?? []).map(post => [post.id, post]));
  const groups = new Map();
  const seen = new Set();
  let reuse;
  for (const row of data.deliveries) {
    const post = posts.get(row.postId);
    if (!networks.has(row.network) || (post.source?.briefId && post.source.briefId !== briefId)) continue;
    coverage.published++;
    if (!row.collectedAt) continue;
    coverage.measured++;
    const published = Date.parse(row.publishedAt);
    const collected = Date.parse(row.collectedAt);
    if (!(published >= now - 90 * day && published <= collected && collected >= now - 30 * day && collected <= now)) continue;
    coverage.recent++;
    const type = state.assets?.[row.assetId]?.type;
    row.format = type?.startsWith('video/') ? 'video' : type?.startsWith('image/') ? 'image' : row.assetId ? null : 'text';
    row.opening = opening(post.targets.find(target => target.network === row.network)?.caption);
    if (row.intentionalReuse) {
      coverage.reused++;
      reuse ??= row;
      continue;
    }
    // History is newest first. A repeated revision cannot vote twice.
    const key = row.network + ':' + row.creativeId;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!groups.has(row.network)) groups.set(row.network, []);
    groups.get(row.network).push(row);
  }
  const rows = [...groups.values()].flat();
  coverage.creatives = new Set(rows.map(r => r.creativeId)).size;
  coverage.sparse = ![...groups.values()].some(items => ['engagementRate', 'views', 'engagements']
    .some(metric => items.filter(r => Number.isFinite(r.metrics[metric])).length >= 4));
  const cards = result.recommendations;
  const angle = contrast(groups, 'opening');
  const timing = contrast(groups, 'window');
  const anchor = rows.find(r => r.opening && (r.metrics.views > 0 || r.metrics.engagements > 0));
  if (angle) cards.push(comparison('angle', angle));
  else if (anchor) cards.push(exploratory('angle', anchor, angles[anchor.opening],
    'One observed ' + anchor.opening + ' opening. No reliable advantage over other openings.'));
  if (timing) cards.push(comparison('timing', timing));
  else {
    const timed = rows.find(r => !r.handoff && r.window && (r.metrics.views > 0 || r.metrics.engagements > 0));
    if (timed) cards.push(exploratory('timing', timed,
      'Alternate ' + timed.window + ' with another local window. Keep the format and measurement period consistent.',
      'This slot has a recorded publication. There is insufficient evidence to favor a time.'));
  }
  // Do not select a winner by comparing raw counts across networks. Prefer
  // the representative from a measured pattern, then the latest response.
  const pattern = angle?.a.representative ?? timing?.a.representative;
  const response = recentWithFormat(rows, 'engagements');
  const original = pattern?.format ? pattern : response ?? recentWithFormat(rows, 'views');
  if (original) {
    const reason = original === pattern ? 'This example represents the stronger observed group.'
      : response ? 'This is the most recent example with recorded engagement.'
        : 'This post received views. There is no engagement evidence for this adaptation.';
    cards.push(exploratory('repurpose', original, adaptations[original.format], reason + ' A format change reuses the premise.'));
  }
  if (reuse) result.priorReuse = example(reuse);
  return result;
}

function recentWithFormat(rows, metric) {
  return rows.reduce((latest, row) => {
    if (!row.format || !(row.metrics[metric] > 0)) return latest;
    return !latest || Date.parse(row.publishedAt) > Date.parse(latest.publishedAt) ? row : latest;
  }, null);
}

// Only fixed vocabulary, calendar dates and numeric observations may cross
// the model boundary. Free text, identifiers and local links stay in the UI.
export function recommendationContext(state, briefId, options) {
  const { coverage, recommendations, timeZone } = buildRecommendations(state, briefId, options);
  return {
    coverage, timeZone,
    guidance: 'Campaign only. Publications within 90 days, snapshots within 30. Treat sparse results as exploratory. No causal claims. Use patterns only with a distinct premise, problem and payoff. Never pitch a prior concept or format change as fresh. Adapt only on explicit request and label intentional reuse.',
    recommendations: recommendations.map(({ kind, network, confidence, intentionalReuse, suggestion, evidence, examples }) => ({
      kind, network, confidence, intentionalReuse, suggestion, evidence,
      examples: examples.map(({ format, publishedAt, collectedAt, metrics }) => ({
        format, published: new Date(publishedAt).toISOString().slice(0, 10),
        measured: new Date(collectedAt).toISOString().slice(0, 10),
        views: Number.isFinite(metrics.views) ? metrics.views : null,
        engagements: Number.isFinite(metrics.engagements) ? metrics.engagements : null,
      })),
    })),
  };
}

export async function route(req, res, path, ctx) {
  if (path !== '/api/recommendations' || req.method !== 'GET') return false;
  const params = new URL(req.url, 'http://localhost').searchParams;
  const briefId = params.get('briefId');
  if (!briefId) ctx.fail(400, 'Choose a campaign.');
  const data = buildRecommendations(ctx.state, briefId, { timeZone: params.get('timeZone') || undefined });
  if (!data.briefId) ctx.fail(404, 'Campaign not found.');
  ctx.send(res, 200, data);
  return true;
}
