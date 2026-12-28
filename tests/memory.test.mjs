import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { saveDraft } from '../drafts.mjs';
import { buildMemory, route } from '../memory.mjs';

function fixture(state = {}) {
  let saves = 0;
  const ctx = {
    state, save() { saves++; },
    readJson: async req => req.body,
    fail(status, message) { throw Object.assign(new Error(message), { status }); },
    send(res, status, body) { assert.ok([200, 201].includes(status)); res.body = body; },
  };
  async function request(url, body) {
    const res = {};
    const req = { url, method: body ? 'POST' : 'GET', body };
    assert.equal(await route(req, res, url.split('?')[0], ctx), true);
    return res.body;
  }
  return {
    ctx, saves: () => saves,
    search: (query = '') => request('/api/memory?' + query),
    add: (content, format = 'text') => request('/api/memory/import', { content, format }),
    edit: input => request('/api/memory/asset', input),
    reuse: input => request('/api/memory/reuse', input),
  };
}

test('cross-post appears once, keeps each public link, and remains searchable under queued and published', async () => {
  const links = ['https://b.example/post/1', 'https://x.example/2'];
  const state = {
    posts: [{ id: 'p', title: 'Launch', assetId: 'clip', targets: [
      { network: 'bluesky', status: 'published', caption: 'Launch day', url: links[0], stagedObject: 'private' },
      { network: 'x', status: 'published', caption: 'Launch day', url: links[1] },
      { network: 'instagram', status: 'published', remoteId: '45' },
      { network: 'reddit', status: 'ready', redditTitle: 'First look', caption: 'Our teaser' },
    ] }],
    assets: { clip: { type: 'video/mp4', transcript: { text: 'Our backstage tour' } }, other: { type: 'video/mp4' } },
  };
  const before = structuredClone(state);
  const { search } = fixture(state);
  for (const source of ['published', 'queued']) {
    const { items, total, coverage } = await search('source=' + source + '&q=FIRST+teaser');
    assert.equal(total, 1);
    assert.equal(items[0].text, 'Launch day\nFirst look\nOur teaser');
    assert.deepEqual(items[0].links, links);
    assert.equal(items[0].url, links[0]);
    assert.equal(coverage.missingLinks, 1);
    assert.equal(coverage.missingTranscripts, 1);
    assert.equal(coverage.total, 2);
    assert.equal(JSON.stringify(items).includes('private'), false);
  }
  assert.deepEqual((await search('source=transcript&q=backstage')).items[0].links, links);
  assert.deepEqual(state, before);
  state.posts[0].targets.at(-1).status = 'published';
  assert.equal((await search('source=queued')).total, 0);
});

test('draft variants, saved transcripts, prior suggestions and rejected concepts are indexed', async () => {
  const { search } = fixture({
    drafts: [{ id: 'd', assetId: 'a', source: { briefId: 'b' }, fields: [
      ['title', 'Summer'], ['network', 'x'], ['caption', 'Rome'], ['x-caption', 'Colosseum'], ['alt', 'Cloudy sky'],
    ] }],
    transcripts: [{ assetId: 'a', text: 'Sound check' }],
    creative: { ideas: [
      { id: '1', title: 'Garden', status: 'new', premise: 'Grow herbs', hook: 'Spring' },
      { id: '2', title: 'Flowers', status: 'rejected', feedback: 'Too expensive', payoff: 'More pollinators' },
    ] },
  });
  assert.equal((await search('q=cloudy+colosseum&source=draft')).items[0].title, 'Summer');
  assert.equal((await search('q=sound')).items[0].briefId, 'b');
  assert.equal((await search('q=herbs&source=idea')).items[0].ideaId, '1');
  assert.equal((await search('q=expensive+pollinators&source=rejected')).items[0].id, 'idea:2');
  assert.equal((await search('limit=1&offset=2')).items.length, 1);
  for (const query of ['source=bogus', 'limit=0', 'offset=-1']) await assert.rejects(search(query), { status: 400 });
});

test('paste, CSV and JSON replay after serialization preserve one entry and all cross-post links', async () => {
  const { add, ctx, saves, search } = fixture();
  const paste = 'Old copy\r\nhttps://one.example/a\r\n---\r\nAnother post';
  const csv = 'title,caption,url,network\r\n"Old ""star""","Old   copy",https://two.example/b,x\r\nOther,"Hi,\r\nthere ☀️",,';
  const json = JSON.stringify([{ text: 'Old copy', links: ['https://three.example/c', 'https://four.example/d'] }]);
  assert.deepEqual(await add(paste), { added: 2, updated: 0, skipped: 0 });
  assert.deepEqual(await add(csv, 'csv'), { added: 1, updated: 1, skipped: 0 });
  assert.deepEqual(await add(json, 'json'), { added: 0, updated: 1, skipped: 0 });
  ctx.state = JSON.parse(JSON.stringify(ctx.state));
  assert.equal((await add(paste)).skipped, 2);
  assert.equal((await add(csv, 'csv')).skipped, 2);
  assert.equal((await add(json, 'json')).skipped, 1);
  assert.equal(saves(), 3);
  const { items, total } = await search('source=imported&q=old');
  assert.equal(total, 1);
  assert.deepEqual(items[0].links, ['https://one.example/a', 'https://two.example/b', 'https://three.example/c', 'https://four.example/d']);
  assert.equal((await search('q=there')).items[0].text, 'Hi,\nthere ☀️');
  const before = (await search()).coverage.missingLinks;
  await add('Another post\nhttps://five.example/');
  assert.equal((await search()).coverage.missingLinks, before - 1);
});

test('invalid batches and failed saves leave imported history unchanged', async () => {
  const { add, saves, ctx } = fixture();
  assert.deepEqual(buildMemory(ctx.state), []);
  await add('Original');
  const before = structuredClone(ctx.state);
  for (const [data, format] of [
    ['[{"text":"valid"},{"text":"bad","url":"javascript:alert(1)"}]', 'json'],
    ['text,url\n"unclosed', 'csv'], ['text\n' + 'row\n'.repeat(501), 'csv'], [' ', 'text'],
  ]) await assert.rejects(add(data, format), { status: 400 });
  assert.equal(saves(), 1);
  ctx.save = () => { throw new Error('storage unavailable'); };
  await assert.rejects(add('Original\nhttps://updated.example/'), /storage unavailable/);
  assert.deepEqual(ctx.state, before);
  assert.equal(await route({ method: 'GET' }, {}, '/unrelated', ctx), false);
});

function libraryFixture() {
  const assetId = randomUUID();
  const state = {
    posts: [{ id: 'post-1', title: 'Winter launch', assetId, source: { briefId: 'winter' }, targets: [
      { network: 'bluesky', caption: 'Snow day #hiking', status: 'published', url: 'https://b.example/one' },
      { network: 'x', caption: 'A trail through the woods', status: 'published', url: 'https://x.example/two' },
      { network: 'reddit', caption: 'Share your hike', status: 'scheduled', assetId: 'square' },
    ] }],
    assets: {
      [assetId]: { id: assetId, type: 'video/mp4', name: 'Older clip.mp4', createdAt: '2024-12-26T00:00:00Z',
        width: 1920, height: 1080, duration: 54, tags: ['evergreen'], transcript: { text: 'Deep in the cedar forest' } },
      square: { type: 'video/mp4', sourceId: assetId, name: 'Export.mp4' },
      unused: { type: 'image/png', name: 'Untitled.png', createdAt: '2026-01-01T00:00:00Z' },
    },
    creative: { briefs: [{ id: 'winter', name: 'December adventure' }], ideas: [] },
    drafts: [],
  };
  return { ...fixture(state), assetId, id: 'asset:' + assetId };
}

test('library groups clips by upload, includes unused assets and filters campaign, tag, transcript, format and network', async () => {
  const { search, id } = libraryFixture();
  const { items, total } = await search('view=library&limit=1');
  assert.equal(total, 3);
  assert.equal(items[0].title, 'Untitled.png');
  assert.equal(items[0].usages.length, 0);
  const result = await search('view=library&q=older+cedar+evergreen+adventure+hiking+trail&network=X&format=video');
  assert.equal(result.total, 1);
  const [clip] = result.items;
  assert.equal(clip.id, id);
  assert.equal(clip.asset.width, 1920);
  assert.deepEqual(clip.tags, ['evergreen', '#hiking']);
  assert.deepEqual(clip.usages[0].sources, ['published', 'queued']);
  assert.equal(clip.usages[0].campaign, 'December adventure');
  assert.equal((await search('view=library&network=x&format=image')).total, 0);
  assert.equal((await search('source=media&network=reddit')).total, 2);
  const [version] = (await search('id=asset:square')).items;
  assert.deepEqual(version.networks, ['reddit']);
  assert.equal(version.text, 'Share your hike');
  assert.equal((await search('source=published&format=video&network=bluesky')).total, 1);
  await assert.rejects(search('format=invalid'), { status: 400 });
});

test('media plus selected copy creates a new unscheduled draft with the original post and cross-post links', async () => {
  const { ctx, search, reuse, assetId, id } = libraryFixture();
  const before = structuredClone(ctx.state);
  const request = { id, mode: 'both', copyId: 'post:post-1', clientId: randomUUID(), title: 'New cut',
    network: 'x', caption: 'A trail through the woods' };
  const draft = await reuse(request);
  assert.equal(draft.id, request.clientId);
  assert.equal(draft.assetId, assetId);
  assert.equal(draft.mediaType, 'video/mp4');
  assert.deepEqual(draft.fields, [['title', 'New cut'], ['caption', request.caption]]);
  assert.equal(draft.source.briefId, 'winter');
  assert.equal(draft.source.postId, 'post-1');
  assert.equal(draft.source.intentionalReuse, true);
  assert.equal(draft.source.url, 'https://x.example/two');
  assert.deepEqual(draft.source.links, ['https://b.example/one', 'https://x.example/two']);
  assert.equal(draft.source.href, '#library?id=post%3Apost-1');
  assert.deepEqual(ctx.state.posts, before.posts);
  assert.deepEqual(ctx.state.assets, before.assets);
  await assert.rejects(reuse(request), { status: 409 });
  assert.equal(ctx.state.drafts.length, 1);
  const edited = saveDraft(ctx.state, { id: draft.id, version: 1, assetId, fields: [['caption', 'New copy']] });
  assert.deepEqual(edited.source, draft.source);
  ctx.state = JSON.parse(JSON.stringify(ctx.state));
  const [indexed] = (await search('source=draft')).items;
  assert.equal(indexed.originalId, 'post:post-1');
  assert.equal((await search(edited.source.href.split('?')[1])).items[0].postId, 'post-1');
});

test('media alone, imported copy alone and edited long copy keep the right origin', async () => {
  const { ctx, add, search, reuse, id, assetId } = libraryFixture();
  const media = await reuse({ id, mode: 'media' });
  assert.equal(media.assetId, assetId);
  assert.equal(media.source.libraryId, id);
  assert.equal(media.source.intentionalReuse, true);
  assert.equal(new Map(media.fields).has('caption'), false);
  await add('Outside PostCannon\nhttps://external.example/1');
  const [entry] = (await search('source=imported')).items;
  const draft = await reuse({ id: entry.id, mode: 'copy' });
  assert.equal(new Map(draft.fields).get('caption'), 'Outside PostCannon');
  assert.equal(draft.assetId, null);
  assert.equal(draft.source.url, 'https://external.example/1');
  assert.equal(draft.source.intentionalReuse, true);
  await assert.rejects(reuse({ id: entry.id, mode: 'both' }), { status: 400 });
  await add('long '.repeat(750));
  const [long] = (await search('source=imported&q=long')).items;
  await assert.rejects(reuse({ id: long.id, mode: 'copy' }), { status: 400 });
  const short = await reuse({ id: long.id, mode: 'copy', caption: 'Shortened' });
  assert.equal(short.source.libraryId, long.id);
  assert.equal(ctx.state.drafts.length, 3);
});

test('metadata edits are searchable, reject stale saves, and roll back alongside failed reuse', async () => {
  const { edit, ctx, search, assetId, reuse, id } = libraryFixture();
  const update = { assetId, tags: ['coast', 'coast'], transcript: 'Ocean waves', briefId: 'winter', revision: 0 };
  await edit(update);
  assert.equal(ctx.state.assets[assetId].transcript.text, 'Ocean waves');
  assert.deepEqual(ctx.state.assets[assetId].tags, ['coast']);
  assert.equal((await search('source=media&q=coast+waves')).total, 1);
  assert.equal((await search('source=transcript&q=cedar')).total, 0);
  await assert.rejects(edit(update), { status: 409 });
  await assert.rejects(edit({ ...update, revision: 1, tags: [true] }), { status: 400 });
  await assert.rejects(reuse({ id, copyId: 'post:missing', mode: 'both' }), { status: 409 });
  const before = structuredClone(ctx.state);
  ctx.save = () => { throw new Error('Disk full'); };
  await assert.rejects(edit({ ...update, revision: 1, transcript: 'Not saved' }), /Disk full/);
  await assert.rejects(reuse({ id, mode: 'media' }), /Disk full/);
  assert.deepEqual(ctx.state, before);
});
