import { buildHistory } from './history.mjs';

const fields = ['views', 'likes', 'comments', 'shares', 'saves', 'engagements'];
const definitions = {
  views: 'Views as reported by each network. Platforms may count plays differently and include repeat views.',
  likes: 'Reported likes or positive reactions.',
  comments: 'Reported comments or replies.',
  shares: 'Reported shares or reposts.',
  saves: 'Reported saves or bookmarks. Shown separately.',
  engagements: 'Reported engagements when supplied. Otherwise likes + comments + shares, only when all three are known.',
  engagementRate: 'Engagements ÷ views × 100. Group rates use summed counts from deliveries with both metrics and positive views.',
};
const windows = ['00:00–05:59', '06:00–11:59', '12:00–17:59', '18:00–23:59'];

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function metricsFor(snapshot) {
  const metrics = {};
  for (const key of fields) metrics[key] = snapshot?.metrics[key] ?? null;
  if (metrics.engagements == null && [metrics.likes, metrics.comments, metrics.shares].every(value => value != null)) {
    metrics.engagements = metrics.likes + metrics.comments + metrics.shares;
  }
  metrics.engagementRate = metrics.views > 0 && metrics.engagements != null ? metrics.engagements / metrics.views * 100 : null;
  return metrics;
}

function summary(rows) {
  const totals = {};
  const samples = {};
  for (const key of fields) {
    const values = rows.map(row => row.metrics[key]).filter(value => value != null);
    samples[key] = values.length;
    totals[key] = values.length ? values.reduce((sum, value) => sum + value, 0) : null;
  }
  const paired = rows.filter(row => row.metrics.engagementRate != null);
  samples.engagementRate = paired.length;
  const engagementRate = paired.length ? paired.reduce((sum, row) => sum + row.metrics.engagements, 0)
    / paired.reduce((sum, row) => sum + row.metrics.views, 0) * 100 : null;
  const times = rows.map(row => row.collectedAt).filter(Boolean).sort();
  return {
    published: rows.length, measured: times.length, totals, samples, engagementRate,
    averageViews: samples.views ? totals.views / samples.views : null,
    averageEngagements: samples.engagements ? totals.engagements / samples.engagements : null,
    oldest: times[0] ?? null, latest: times.at(-1) ?? null,
  };
}

function group(rows, key, describe) {
  const groups = new Map();
  for (const row of rows) {
    const id = key(row);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return Array.from(groups.values(), members => ({
    ...describe(members[0]), ...summary(members), deliveryIds: members.map(row => row.id),
  }));
}

// All counts are cumulative snapshots. Never add older exports to a newer
// report or fill a missing measurement with a value from a different date.
export function buildAnalytics(state, { timeZone, briefId, network } = {}) {
  let clock;
  try {
    clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  } catch { invalid('Choose a valid time zone.'); }
  const latest = new Map();
  for (const entry of state.performanceMetrics ?? []) {
    const old = latest.get(entry.deliveryId);
    if (!old || entry.collectedAt > old.collectedAt) latest.set(entry.deliveryId, entry);
  }
  const posts = new Map((state.posts ?? []).map(post => [post.id, post]));
  const concepts = new Map((state.creative?.ideas ?? []).map(idea => [idea.id, idea.title]));
  const published = buildHistory(state).filter(row => row.status === 'published');
  const deliveries = [];
  for (const row of published) {
    if ((briefId && briefId !== row.briefId) || (network && network !== row.network)) continue;
    const { id, postId, title, network: channel, handle, accountId, remoteId, url, publishedAt, handoff,
      campaign, ideaId, workshopId, intentionalReuse, assetId } = row;
    const source = posts.get(postId).source;
    const revisionId = source?.revisionId;
    const creativeId = revisionId ? 'revision:' + revisionId : ideaId ? 'idea:' + ideaId : 'post:' + postId;
    const snapshot = latest.get(id);
    const localTime = publishedAt ? clock.format(new Date(publishedAt)) : null;
    const metrics = metricsFor(snapshot);
    deliveries.push({
      id, postId, title, network: channel, handle, accountId, remoteId, url, publishedAt, handoff, assetId,
      campaign, briefId: row.briefId, ideaId, workshopId, revisionId, creativeId,
      intentionalReuse: Boolean(intentionalReuse || source?.intentionalReuse),
      concept: concepts.get(ideaId) || null, localTime,
      window: localTime ? windows[Math.floor(Number(localTime.slice(0, 2)) / 6)] : null,
      metrics, source: snapshot?.source ?? null, collectedAt: snapshot?.collectedAt ?? null,
      derivedEngagements: metrics.engagements != null && snapshot.metrics.engagements == null,
    });
  }
  const creatives = group(deliveries, row => row.creativeId, row => ({
    creativeId: row.creativeId, title: row.concept || row.title, ideaId: row.ideaId, revisionId: row.revisionId,
  }));
  const byNetwork = group(deliveries, row => row.network, row => ({ network: row.network }));
  const byWindow = group(deliveries.filter(row => row.window), row => row.network + ':' + row.window,
    row => ({ network: row.network, window: row.window }));
  byWindow.sort((a, b) => a.network.localeCompare(b.network) || a.window.localeCompare(b.window));
  return {
    timeZone: clock.resolvedOptions().timeZone, definitions, deliveries, creatives, networks: byNetwork, windows: byWindow,
    coverage: { ...summary(deliveries), creatives: creatives.length,
      missingTimes: deliveries.filter(row => !row.publishedAt).length,
      missingConcepts: deliveries.filter(row => !row.ideaId && !row.workshopId).length,
      intentionalReuse: deliveries.filter(row => row.intentionalReuse).length },
    availableNetworks: [...new Set(published.map(row => row.network))].sort(),
    availableCampaigns: [...new Map(published.filter(row => row.briefId)
      .map(row => [row.briefId, row.campaign || 'Archived campaign']))],
  };
}

const columns = ['postId', 'network', 'remoteId', 'deliveryId', 'source', 'collectedAt', ...fields];
function parseCsv(content) {
  const field = /(?:"((?:[^"]|"")*)"|([^",\n]*))(,|\n|$)/y;
  let cells = [];
  let keys;
  const rows = [];
  while (true) {
    const match = field.exec(content);
    if (!match) invalid(`Check CSV quotes near row ${rows.length + 2}.`);
    cells.push((match[1]?.replaceAll('""', '"') ?? match[2]).trim());
    if (cells.length > columns.length) invalid('Unexpected CSV columns. Use the metrics template.');
    if (match[3] === ',') continue;
    if (!keys) {
      keys = cells.map(cell => columns.find(key => key.toLowerCase() === cell.toLowerCase().replaceAll('_', '')));
      if (keys.includes(undefined) || new Set(keys).size !== keys.length) invalid('Unknown or duplicate column. Use the metrics template.');
    } else if (cells.some(Boolean)) {
      if (cells.length !== keys.length) invalid(`Check the number of fields in CSV row ${rows.length + 2}.`);
      rows.push(Object.fromEntries(keys.map((key, i) => [key, cells[i]])));
      if (rows.length > 1000) invalid('Import up to 1,000 deliveries per batch.');
    }
    if (!match[3]) return rows;
    cells = [];
  }
}

function parseRows({ rows, format, content }) {
  if (Array.isArray(rows)) return rows;
  if (typeof content !== 'string' || !content.trim()) invalid('Choose a CSV or JSON file, or paste the metrics.');
  const text = content.trim().replace(/\r\n?/g, '\n');
  if (format === 'csv') return parseCsv(text);
  if (format === 'json') {
    try { return JSON.parse(text); } catch { invalid('Check the JSON syntax. Use an array of metric rows.'); }
  }
  invalid('Choose CSV or JSON.');
}

function collectionTime(value) {
  // Require an offset, and reject calendar dates which Date.parse rolls over.
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return;
  const instant = Date.parse(value);
  if (!Number.isFinite(instant) || Number(value.slice(11, 13)) > 23) return;
  const day = value.slice(0, 10);
  if (new Date(day).toISOString().slice(0, 10) !== day) return;
  return new Date(instant).toISOString();
}

function importMetrics(input, { state, save }) {
  const rows = parseRows(input);
  if (!Array.isArray(rows) || !rows.length || rows.length > 1000) invalid('Import 1 to 1,000 metric rows.');
  const published = buildHistory(state).filter(row => row.status === 'published');
  const deliveries = new Map(published.map(row => [row.id, row]));
  const previous = state.performanceMetrics;
  const known = new Map((previous ?? []).map(row => [row.deliveryId + '/' + row.collectedAt, row]));
  const additions = [];
  for (const [index, row] of rows.entries()) {
    const reject = reason => invalid(`Row ${index + 1}. ${reason}`);
    if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).some(key => !columns.includes(key))) {
      reject('Use a metric row with the template fields.');
    }
    const { deliveryId, postId, remoteId } = row;
    if ([deliveryId, postId, remoteId, row.network].some(value => value != null && typeof value !== 'string')) {
      reject('Use text for IDs and network names to preserve the full identifier.');
    }
    const network = typeof row.network === 'string' ? row.network.trim().toLowerCase() : '';
    let delivery = deliveries.get(deliveryId || (postId && network ? postId + ':' + network : ''));
    if (!deliveryId && !postId && remoteId && network) {
      const matches = published.filter(item => item.network === network && item.remoteId === remoteId);
      if (matches.length === 1) delivery = matches[0];
    }
    if (!delivery || (network && delivery.network !== network) || (postId && delivery.postId !== postId) ||
        (remoteId && delivery.remoteId !== remoteId)) reject('Match exactly one published delivery using its post ID and network.');
    const source = typeof row.source === 'string' ? row.source.trim() : '';
    if (!source || source.length > 120) reject('Include a source name up to 120 characters.');
    const collectedAt = collectionTime(row.collectedAt);
    if (!collectedAt || Date.parse(collectedAt) > Date.now()) reject('Use a collection time in the past with a time zone, such as 2026-01-02T18:00:00Z.');
    if (delivery.publishedAt && Date.parse(collectedAt) < Date.parse(delivery.publishedAt)) {
      reject('Collection time precedes the recorded publication.');
    }
    const metrics = {};
    for (const key of fields) {
      const value = typeof row[key] === 'string' ? row[key].trim() : row[key];
      if (value == null || value === '') continue;
      const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
      if (!Number.isSafeInteger(number) || number < 0) reject(`Use a nonnegative whole number or blank for ${key}.`);
      metrics[key] = number;
    }
    if (!Object.keys(metrics).length) reject('Include at least one recorded metric.');
    const key = delivery.id + '/' + collectedAt;
    const old = known.get(key);
    if (old) {
      if (old.source !== source || fields.some(key => old.metrics[key] !== metrics[key])) {
        reject('This delivery has different data for the same collection time.');
      }
      continue;
    }
    const snapshot = { deliveryId: delivery.id, source, collectedAt, metrics };
    known.set(key, snapshot);
    additions.push(snapshot);
  }
  if (additions.length) {
    state.performanceMetrics = [...(previous ?? []), ...additions];
    try { save(); }
    catch (error) {
      if (previous === undefined) delete state.performanceMetrics;
      else state.performanceMetrics = previous;
      throw error;
    }
  }
  return { added: additions.length, skipped: rows.length - additions.length };
}

export async function route(req, res, path, ctx) {
  if (req.method === 'GET' && path === '/api/analytics') {
    const params = new URL(req.url, 'http://localhost').searchParams;
    const data = buildAnalytics(ctx.state, {
      timeZone: params.get('timeZone') || undefined, network: params.get('network'), briefId: params.get('briefId'),
    });
    ctx.send(res, 200, data);
  } else if (req.method === 'POST' && path === '/api/analytics/import') {
    ctx.send(res, 200, importMetrics(await ctx.readJson(req), ctx));
  } else return false;
  return true;
}
