import test from 'node:test';
import assert from 'node:assert/strict';
import { route } from '../schedule.mjs';
import { findDuplicates } from '../duplicates.mjs';

const due = '2042-04-28T05:00:00.000Z';
const moved = '2043-11-01T12:34:00.000Z';
function fixture() {
  const post = {
    id: 'example', title: 'Shared post', due, assetId: 'original', version: 7, timeZone: 'UTC',
    targets: [
      { network: 'instagram', status: 'published', remoteId: 'published', accountId: '42' },
      { network: 'bluesky', status: 'uploading', assetId: 'upload', due: moved },
      { network: 'x', status: 'scheduled', caption: 'Initial', version: 3, events: [{ status: 'scheduled' }] },
      { network: 'tiktok', status: 'scheduled', caption: 'Later' },
    ],
  };
  const state = { posts: [post], assets: { original: { sha256: 'aa' }, upload: { sha256: 'bb' },
    export: { sourceId: 'original', sha256: 'cc' }, new: { sha256: 'dd' } } };
  const ctx = {
    state, saves: 0, validated: [],
    save() { ctx.saves++; },
    fail(status, message) { throw Object.assign(Error(message), { status }); },
    createPost(input) {
      ctx.validated.push(structuredClone(input));
      const target = input.targets[0];
      assert.equal(input.targets.length, 1);
      assert.equal(input.mode, 'schedule');
      if (!target.caption && !input.assetId) ctx.fail(400, 'Add a caption.');
      return { ...input, targets: [{ ...target, status: 'scheduled' }] };
    },
  };
  async function edit(input, network = 'x', duringRead) {
    let response;
    ctx.readJson = async () => { duringRead?.(); return input; };
    ctx.send = (_, status, body) => { response = { status, body }; };
    assert.equal(await route({ method: 'POST' }, {}, '/api/posts/example/' + network + '/edit', ctx), true);
    return response;
  }
  return { ctx, post, edit };
}

test('calendar edits only a scheduled destination and preserves worker references and original defaults', async () => {
  const { ctx, post, edit } = fixture();
  const [sent, running, old, untouched] = post.targets;
  const original = structuredClone(post);
  const result = await edit({ version: 3, due: moved, timeZone: 'America/Chicago' });
  assert.equal(result.status, 200);
  assert.equal(result.body, post);
  assert.equal(ctx.saves, 1);
  assert.equal(post.version, 8);
  assert.equal(post.due, due);
  assert.equal(post.assetId, 'original');
  for (const item of [sent, running, untouched]) {
    assert.ok(post.targets.includes(item));
    assert.deepEqual(item, original.targets[post.targets.indexOf(item)]);
  }
  const changed = post.targets[2];
  assert.equal(changed.caption, old.caption);
  assert.equal(changed.version, 4);
  assert.equal(changed.due, moved);
  assert.equal(changed.timeZone, 'America/Chicago');
  assert.equal(changed.events.length, 2);
  assert.equal(ctx.validated[0].assetId, 'original');
  assert.equal(findDuplicates(ctx.state, { targets: [{ network: 'x', caption: 'Initial' }] })[0].due, moved);
  await assert.rejects(edit({ version: 3, due }), { status: 409 });
  assert.equal(ctx.saves, 1);
});

test('retains conversion and cover for timing edits, clears them on media removal, and validates replacement', async () => {
  const { ctx, post, edit } = fixture();
  Object.assign(post.targets[2], { assetId: 'export', coverId: 'cover' });
  await edit({ version: 3, due: moved });
  assert.equal(post.targets[2].assetId, 'export');
  assert.equal(post.targets[2].coverId, 'cover');
  await edit({ version: 4, network: 'reddit', caption: 'Replacement', assetId: null,
    subreddit: 'example', redditTitle: 'Topic', flair: 'Q' });
  const changed = post.targets[2];
  assert.equal(changed.assetId ?? post.assetId, '');
  assert.equal(changed.network, 'reddit');
  assert.equal(changed.coverId, undefined);
  assert.equal(changed.subreddit, 'example');
  assert.equal(changed.caption, 'Replacement');
  assert.equal(changed.due, moved);
  await edit({ version: changed.version, assetId: 'new' }, 'reddit');
  assert.equal(post.targets[2].assetId, 'new');
  assert.equal(ctx.validated.at(-1).assetId, 'new');
  assert.equal(post.targets[3].assetId ?? post.assetId, 'original');
});

test('intentional reuse can move in the calendar without granting blanket approval for new repeats', async () => {
  const { post, ctx, edit } = fixture();
  post.intentionalReuse = true;
  ctx.state.posts.push({ id: 'old', title: 'Earlier delivery', due, assetId: post.assetId,
    targets: [{ network: 'x', status: 'published', caption: 'Initial' }] });
  assert.equal((await edit({ version: 3, due: moved })).status, 200);
  assert.equal((await edit({ version: 4, caption: 'Changed the text' })).status, 409);
  assert.equal(post.targets[2].caption, 'Initial');
});

test('rejects completed, running, handoff and stale edits even if a worker starts during readJson', async () => {
  for (const status of ['published', 'submitting', 'uploading', 'ready', 'failed', 'verify', 'canceled']) {
    const { post, ctx, edit } = fixture();
    await assert.rejects(edit({ version: 3, network: 'reddit' }, 'x', () => {
      post.targets[2].status = status;
    }), { status: 409 });
    assert.equal(ctx.validated.length, 0);
    assert.equal(post.targets[2].status, status);
    assert.equal(ctx.saves, 0);
  }
  const { post, edit } = fixture();
  await assert.rejects(edit({ version: 3, network: 'instagram' }), { status: 409 });
  await assert.rejects(edit({ version: 3, network: 'bluesky' }), { status: 409 });
  await assert.rejects(edit({ version: 0 }, 'instagram'), { status: 409 });
  await assert.rejects(edit({ version: 0 }, 'bluesky'), { status: 409 });
  await assert.rejects(edit({}), { status: 409 });
  post.targets[2].accountId = 'other-account';
  await assert.rejects(edit({ version: 3 }), { status: 409 });
});

test('invalid timing, missing asset, validation errors, duplicate deliveries and save failures are atomic', async () => {
  const { post, edit, ctx } = fixture();
  const original = structuredClone(post);
  for (const patch of [{ due: '2020-01-01T00:00:00Z' }, { due: '' }, { timeZone: 'invalid' },
    { assetId: 'unknown' }, { caption: '', assetId: null }]) {
    await assert.rejects(edit({ version: 3, ...patch }), { status: 400 });
  }
  ctx.state.posts.push({ id: 'other', due, title: 'Previous',
    targets: [{ network: 'x', caption: 'Repeated', status: 'published' }] });
  const result = await edit({ version: 3, caption: 'repeated', allowDuplicate: true });
  assert.equal(result.status, 409);
  assert.equal(result.body.duplicates[0].postId, 'other');
  assert.equal(ctx.saves, 0);
  ctx.save = () => { throw Error('disk full'); };
  await assert.rejects(edit({ version: 3, due: moved }), /disk full/);
  assert.deepEqual(post, original);
  assert.equal(await route({ method: 'POST' }, {}, '/api/posts/example/x/confirm', {}), false);
});
