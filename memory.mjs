import { createHash } from 'node:crypto';
import { saveDraft } from './drafts.mjs';

const sources = ['published', 'queued', 'draft', 'idea', 'rejected', 'transcript', 'imported', 'canceled'];
const clean = value => typeof value === 'string' ? value.trim() : '';
const unique = values => [...new Set(values.map(clean).filter(Boolean))];
const combine = values => unique(values).join('\n');

function safeUrl(value) {
  const url = clean(value);
  if (!/^https?:\/\//i.test(url) || /[\s\\]/.test(url)) return;
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return url;
  } catch { /* Older handoffs can contain an invalid URL. */ }
}

function targetSource({ status }) {
  if (status === 'published') return 'published';
  if (status === 'canceled') return 'canceled';
  return 'queued';
}

function transcriptText(value) {
  return clean(value) || clean(value?.text);
}

// Rebuild from current state so draft edits, publication and feedback never leave stale rows.
// A mixed delivery has one identity and can be found under each of its active sources.
export function buildMemory(state) {
  const items = [];
  const transcripts = new Map();
  function add(item) {
    const links = unique((item.targets ?? []).map(target => safeUrl(target.url)));
    items.push({ ...item, links, url: links[0] });
    return links;
  }
  function rememberTranscript(record, fallbackId, links = []) {
    const text = transcriptText(record.transcript);
    if (!text) return;
    const key = record.assetId || fallbackId;
    const existing = transcripts.get(key);
    if (existing) {
      existing.links = unique([...existing.links, ...links]);
      existing.url = existing.links[0];
      existing.text = combine([existing.text, text]);
    } else {
      transcripts.set(key, {
        id: `transcript:${key}`, source: 'transcript', text, links, url: links[0],
        title: clean(record.title) || 'Media transcript', assetId: record.assetId, briefId: record.briefId,
      });
    }
  }

  const assets = state.assets ?? {};
  const savedTranscripts = new Map(Object.entries(state.transcripts ?? {}).map(([key, value]) =>
    [value?.assetId || key, transcriptText(value)]));
  for (const [key, asset] of Object.entries(assets)) {
    const id = asset.id || key;
    const transcript = asset.transcript == null ? savedTranscripts.get(id) : transcriptText(asset.transcript);
    rememberTranscript({ ...asset, assetId: id, transcript }, id);
    savedTranscripts.delete(id);
  }
  for (const [assetId, transcript] of savedTranscripts) rememberTranscript({ assetId, transcript }, assetId);

  for (const post of state.posts ?? []) {
    const { id, assetId, briefId = post.source?.briefId, title, due } = post;
    const targets = (post.targets ?? []).map(target => ({
      network: target.network, status: target.status, assetId: target.assetId, url: safeUrl(target.url),
      remoteId: target.remoteId, caption: target.caption, redditTitle: target.redditTitle, alt: target.alt,
    }));
    const kinds = unique(targets.map(targetSource));
    const source = kinds.includes('published') ? 'published' : kinds.includes('queued') ? 'queued' : 'canceled';
    const links = add({
      id: `post:${id}`, postId: id, source, sources: kinds, title, assetId, briefId, due, targets,
      originalId: clean(post.source?.libraryId), previousDraftId: post.draftId,
      text: combine(targets.flatMap(target => [target.redditTitle, target.caption, target.alt])),
    });
    rememberTranscript(post, `post:${id}`, links);
  }
  for (const draft of state.drafts ?? []) {
    const fields = draft.fields ?? [];
    const values = new Map(fields);
    const title = clean(values.get('title')) || clean(draft.title) || 'Untitled draft';
    const targets = fields.filter(([key]) => key === 'network').map(([, network]) => ({
      network, caption: values.get(network + '-caption'),
    }));
    const copy = fields.filter(([key]) => /^(?:alt|reddit-title|(?:\w+-)?caption)$/.test(key));
    add({
      id: `draft:${draft.id}`, draftId: draft.id, source: 'draft', title, targets,
      originalId: clean(draft.source?.libraryId), caption: values.get('caption') || draft.caption,
      text: combine([draft.caption, ...copy.map(([, value]) => value)]),
      assetId: draft.assetId, briefId: draft.briefId ?? draft.source?.briefId,
    });
    rememberTranscript({ ...draft, title }, `draft:${draft.id}`);
  }
  for (const idea of state.creative?.ideas ?? []) {
    const { id, briefId, assetId, title, hook, angle, insight, cta, format, status, feedback,
      premise, problem, payoff, execution } = idea;
    add({
      id: `idea:${id}`, ideaId: id, source: status === 'rejected' ? 'rejected' : 'idea',
      title: clean(title) || 'Untitled idea', briefId, assetId, hook, angle, insight, cta, format, status,
      premise, problem, payoff, execution, feedback: clean(feedback),
      text: combine([hook, insight, angle, premise, problem, payoff, execution, cta]),
    });
  }
  for (const entry of state.memoryImports ?? []) {
    add({ ...entry, source: 'imported', title: combine(entry.targets.map(target => target.title)) || 'Imported post' });
  }
  for (const item of items) {
    const transcript = transcripts.get(item.assetId);
    if (!transcript) continue;
    transcript.briefId ??= item.briefId;
    if (transcript.title === 'Media transcript') transcript.title = item.title;
    transcript.links = unique([...transcript.links, ...item.links]);
    transcript.url = transcript.links[0];
  }
  return items.concat([...transcripts.values()]);
}

function coverage(state, items) {
  const counts = Object.fromEntries(sources.map(source => [source, 0]));
  const transcribed = new Set();
  let missingLinks = 0;
  let missingText = 0;
  for (const item of items) {
    for (const source of item.sources ?? [item.source]) counts[source]++;
    if (item.source === 'transcript') transcribed.add(item.assetId);
    if (!item.text) missingText++;
    for (const target of item.targets ?? []) {
      if ((target.status === 'published' || item.source === 'imported') && !target.url) missingLinks++;
    }
  }
  const videos = Object.entries(state.assets ?? {}).filter(([, asset]) => asset.type?.startsWith('video/'));
  const missingTranscripts = videos.filter(([key, asset]) => !transcribed.has(asset.id || key)).length;
  return { total: items.length, counts, missingLinks, missingText, videos: videos.length, missingTranscripts };
}

function libraryIndex(state) {
  const history = buildMemory(state);
  const campaigns = new Map((state.creative?.briefs ?? []).map(brief => [brief.id, brief.name]));
  const media = new Map();
  for (const [id, asset] of Object.entries(state.assets ?? {})) {
    const { type, name, size, width, height, duration, createdAt, sourceId, inspectionError, briefId } = asset;
    const format = type?.startsWith('video/') ? 'video' : 'image';
    const tags = Array.isArray(asset.tags) ? unique(asset.tags) : [];
    media.set(id, {
      id: 'asset:' + id, assetId: id, source: 'media', format, title: name || 'Untitled ' + format,
      asset: { name, type, size, width, height, duration, createdAt, sourceId, inspectionError,
        tags, briefId, revision: asset.libraryRevision ?? 0 },
      briefId, tags, usages: [], transcript: '', links: [],
    });
  }
  const networks = new Set();
  for (const item of history) {
    const upload = media.get(item.assetId);
    item.networks = unique((item.targets ?? []).map(target => clean(target.network).toLowerCase()));
    for (const network of item.networks) networks.add(network);
    item.format ||= upload?.format || 'text';
    item.briefId ||= upload?.briefId;
    item.campaign = campaigns.get(item.briefId);
    item.tags = unique([...(upload?.tags ?? []), ...(item.text.match(/#[\p{L}\p{N}_]+/gu) ?? [])]);
    if (upload) {
      item.asset = upload.asset;
      if (item.source === 'transcript') upload.transcript = item.text;
      else upload.usages.push(item);
    }
    // A network-specific export is also in use, alongside the master.
    const versions = unique((item.targets ?? []).map(target => target.assetId));
    for (const id of versions) {
      if (id === item.assetId || !media.has(id)) continue;
      const targets = item.targets.filter(target => target.assetId === id);
      const links = unique(targets.map(target => target.url));
      media.get(id).usages.push({ ...item, targets, links, url: links[0],
        networks: unique(targets.map(target => target.network)), text: combine(targets.map(target => target.caption)) });
    }
  }
  const uploads = [...media.values()].sort((a, b) => (b.asset.createdAt ?? '').localeCompare(a.asset.createdAt ?? ''));
  for (const upload of uploads) {
    const { usages } = upload;
    upload.networks = unique(usages.flatMap(item => item.networks));
    upload.links = unique(usages.flatMap(item => item.links));
    upload.url = upload.links[0];
    upload.tags = unique([...upload.tags, ...usages.flatMap(item => item.tags)]);
    upload.campaign = campaigns.get(upload.briefId);
    upload.text = usages.find(item => item.text)?.text || '';
  }
  return { history, uploads, networks: [...networks].sort() };
}

function searchMemory(state, params, fail) {
  const source = params.get('source');
  const format = params.get('format');
  const network = clean(params.get('network')).toLowerCase();
  const id = params.get('id');
  if (source && source !== 'media' && !sources.includes(source)) fail(400, 'Unknown content source.');
  if (format && !['image', 'video', 'text'].includes(format)) fail(400, 'Unknown format.');
  const offset = Number(params.get('offset') ?? 0);
  const limit = Number(params.get('limit') ?? 25);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    fail(400, 'Invalid page of results.');
  }
  const terms = unique(clean(params.get('q')).toLowerCase().split(/\s+/));
  if (terms.length > 50) fail(400, 'Search for up to 50 words.');
  const { history, uploads, networks } = libraryIndex(state);
  const grouped = params.get('view') === 'library' && !id && !source;
  const items = grouped ? uploads.concat(history.filter(item => !item.asset))
    : source === 'media' || id?.startsWith('asset:') ? uploads : history;
  const matches = items.filter(item => {
    if (source && !(item.sources ?? [item.source]).includes(source)) return false;
    if (id && id !== item.id && !(item.previousDraftId && id === 'draft:' + item.previousDraftId)) return false;
    if (format && item.format !== format) return false;
    if (network && !item.networks.includes(network)) return false;
    if (!terms.length) return true;
    const text = [
      item.asset?.name, item.format, item.transcript, ...item.tags, ...item.links, ...item.networks,
      ...[item, ...(item.usages ?? [])].flatMap(entry => [
        entry.title, entry.text, entry.feedback, entry.status, entry.campaign, ...(entry.sources ?? [entry.source]),
        ...(entry.targets ?? []).flatMap(target => [target.status, target.remoteId]),
      ]),
    ].join('\n').toLowerCase();
    return terms.every(term => text.includes(term));
  });
  const summary = coverage(state, history);
  summary.uploads = uploads.length;
  summary.grouped = uploads.length + history.filter(item => !item.asset).length;
  return { coverage: summary, networks, total: matches.length, items: matches.slice(offset, offset + limit) };
}

function editAsset(input, { state, save, fail }) {
  const { assetId, tags, transcript, briefId, revision } = input;
  if (typeof assetId !== 'string' || !Object.hasOwn(state.assets ?? {}, assetId)) fail(404, 'Upload not found.');
  const current = state.assets[assetId];
  if (revision !== (current.libraryRevision ?? 0)) fail(409, 'Upload details changed. Reopen to see the latest version.');
  if (!Array.isArray(tags) || tags.length > 40 || tags.some(tag => typeof tag !== 'string' || tag.length > 60)) {
    fail(400, 'Enter up to 40 tags of 60 characters each.');
  }
  if (briefId && !state.creative?.briefs?.some(brief => brief.id === briefId)) fail(400, 'Choose a saved campaign.');
  const updated = { ...current, tags: unique(tags), briefId: briefId || null, libraryRevision: revision + 1 };
  if (transcript !== undefined) {
    if (typeof transcript !== 'string' || transcript.length > 100000) fail(400, 'Use up to 100,000 transcript characters.');
    updated.transcript = { text: transcript.trim(), updatedAt: new Date().toISOString() };
  }
  state.assets[assetId] = updated;
  try { save(); }
  catch (error) {
    state.assets[assetId] = current;
    throw error;
  }
  return { revision: updated.libraryRevision };
}

function reuse(input, { state, save, fail }) {
  const { id, mode, copyId, clientId } = input;
  if (!['media', 'copy', 'both'].includes(mode)) fail(400, 'Choose media, copy or both.');
  const { history, uploads } = libraryIndex(state);
  const item = uploads.find(entry => entry.id === id) ?? history.find(entry => entry.id === id);
  if (!item) fail(404, 'This library entry is no longer available.');
  const original = copyId ? item.usages?.find(entry => entry.id === copyId) : item;
  if (!original) fail(409, 'The selected use changed. Reopen the entry.');
  const assetId = mode === 'copy' ? null : item.assetId;
  if (mode !== 'copy' && (!item.asset || item.asset.inspectionError)) fail(400, 'This media is unavailable.');
  const title = clean(input.title ?? original.title).slice(0, 120);
  const fields = [['title', title || 'Reused content']];
  const selectedTarget = input.network && original.targets?.find(target => target.network === input.network);
  if (mode !== 'media') {
    const caption = clean(input.caption ?? selectedTarget?.caption ?? original.caption ??
      original.targets?.find(t => t.caption)?.caption ?? original.text);
    if (!caption || caption.length > 3000) fail(400, 'Choose or edit the caption to fit 1–3,000 characters.');
    fields.push(['caption', caption]);
  }
  const source = {
    kind: 'library', libraryId: original.id, assetId: item.assetId, postId: original.postId,
    intentionalReuse: ['published', 'imported'].includes(original.source) ||
      (mode !== 'copy' && !!item.usages?.some(use => use.source === 'published')),
    draftId: original.draftId, ideaId: original.ideaId, briefId: original.briefId ?? item.briefId,
    href: '#library?id=' + encodeURIComponent(original.id), network: selectedTarget?.network,
    links: original.links, url: selectedTarget?.url || original.url,
  };
  const previous = state.drafts;
  const draft = saveDraft(state, { clientId, fields, assetId, source });
  try { save(); }
  catch (error) {
    state.drafts = previous;
    throw error;
  }
  return draft;
}

// Consume one field at a time. Quoted captions may contain newlines, commas and doubled quotes.
function csvRows(content, fail) {
  const field = /(?:"((?:[^"]|"")*)"|([^",\n]*))(,|\n|$)/y;
  const rows = [];
  let row = [];
  while (true) {
    const match = field.exec(content);
    if (!match) fail(400, `Invalid CSV near row ${rows.length + 1}. Check quotation marks.`);
    row.push(match[1]?.replaceAll('""', '"') ?? match[2]);
    if (row.length > 256) fail(400, 'Reduce the CSV to 256 columns or fewer.');
    if (match[3] === ',') continue;
    if (row.some(clean)) rows.push(row);
    if (rows.length > 501) fail(400, 'Import up to 500 posts at a time.');
    row = [];
    if (!match[3]) break;
  }
  const keys = (rows.shift() ?? []).map(value => value.toLowerCase().trim());
  if (!keys.includes('text') && !keys.includes('caption')) fail(400, 'CSV needs a text or caption column.');
  if (new Set(keys).size !== keys.length) fail(400, 'CSV column names must be distinct.');
  return rows.map((values, index) => {
    if (values.length !== keys.length) fail(400, `Check the column count on CSV row ${index + 2}.`);
    return Object.fromEntries(keys.map((key, i) => [key, values[i]]));
  });
}

function readImport({ format = 'text', content }, fail) {
  const input = clean(content).replace(/\r\n?/g, '\n');
  if (!input) fail(400, 'Paste content or select a file to import.');
  if (format === 'csv') return csvRows(input, fail);
  if (format === 'json') {
    let rows;
    try { rows = JSON.parse(input); }
    catch { fail(400, 'Check the JSON syntax. Use an array of posts.'); }
    if (!Array.isArray(rows)) fail(400, 'Use a JSON array of posts.');
    return rows;
  }
  if (format !== 'text') fail(400, 'Choose plain text, CSV or JSON.');
  return input.split(/^[ \t]*---[ \t]*$/m).map(clean).filter(Boolean).map(block => {
    const lines = block.split('\n');
    const isLink = line => /^https?:\/\//i.test(line.trim()) && !/\s/.test(line.trim());
    return { text: lines.filter(line => !isLink(line)).join('\n'), links: lines.filter(isLink) };
  });
}

function importPosts(input, { state, save, fail }) {
  const rows = readImport(input, fail);
  if (!rows.length || rows.length > 500) fail(400, 'Import between 1 and 500 posts at a time.');
  const previous = state.memoryImports;
  const entries = new Map((previous ?? []).map(item => [item.id, item]));
  const result = { added: 0, updated: 0, skipped: 0 };
  for (const [index, row] of rows.entries()) {
    const invalid = message => fail(400, `Post ${index + 1}. ${message}`);
    if (!row || typeof row !== 'object' || Array.isArray(row)) invalid('Expected a post object.');
    const text = clean(row.text) || clean(row.caption);
    if (!text || text.length > 30000) invalid('Provide text up to 30,000 characters.');
    if (['title', 'network', 'url'].some(key => row[key] != null && typeof row[key] !== 'string')) {
      invalid('Use strings for title, network and URL.');
    }
    const title = clean(row.title);
    const network = clean(row.network);
    if (title.length > 300 || network.length > 80) invalid('Shorten the title or network.');
    if (row.links != null && !Array.isArray(row.links)) invalid('Use an array of links.');
    const links = [...(row.links ?? [])];
    if (clean(row.url)) links.push(row.url);
    if (links.length > 50 || links.some(link => !safeUrl(link) || link.length > 2048)) {
      invalid('Use up to 50 valid HTTP or HTTPS source links.');
    }
    const key = text.normalize('NFC').replace(/\s+/g, ' ');
    const id = 'import:' + createHash('sha256').update(key).digest('hex');
    const old = entries.get(id);
    const targets = old?.targets ?? [];
    const sameOrigin = target => target.network === network && target.title === title;
    const known = new Set(targets.map(target => target.url));
    const added = unique(links).filter(url => !known.has(url)).map(url => ({ title, network, url }));
    if (!links.length && !targets.some(sameOrigin)) added.push({ title, network });
    if (!added.length) {
      result.skipped++;
      continue;
    }
    // A later export can fill a missing link without leaving a permanent coverage gap.
    const kept = targets.filter(target => target.url || !sameOrigin(target));
    entries.set(id, { id, text: old?.text ?? text, targets: kept.concat(added) });
    if (old) result.updated++;
    else result.added++;
  }
  if (result.added || result.updated) {
    state.memoryImports = [...entries.values()];
    try { save(); }
    catch (error) {
      if (previous === undefined) delete state.memoryImports;
      else state.memoryImports = previous;
      throw error;
    }
  }
  return result;
}

export async function route(req, res, path, ctx) {
  if (req.method === 'GET' && path === '/api/memory') {
    const params = new URL(req.url, 'http://localhost').searchParams;
    ctx.send(res, 200, searchMemory(ctx.state, params, ctx.fail));
  } else if (req.method === 'POST' && path === '/api/memory/import') {
    ctx.send(res, 200, importPosts(await ctx.readJson(req), ctx));
  } else if (req.method === 'POST' && path === '/api/memory/asset') {
    ctx.send(res, 200, editAsset(await ctx.readJson(req), ctx));
  } else if (req.method === 'POST' && path === '/api/memory/reuse') {
    ctx.send(res, 201, reuse(await ctx.readJson(req), ctx));
  } else return false;
  return true;
}
