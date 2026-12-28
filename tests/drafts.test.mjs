import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { saveDraft, consumeDraft } from '../drafts.mjs';

const fields = [['title', 'Draft'], ['network', 'reddit'], ['reddit-title', '  Preserve whitespace  ']];
const source = { briefId: 'brief-1', conversationId: 'thread-2', revision: 3 };

test('legacy drafts upgrade once and preserve original fields, media and source', () => {
  const old = { id: 'old', fields, source, assetId: 'picture', mediaType: 'image/jpeg' };
  const state = { drafts: [old], assets: { picture: { type: 'image/jpeg' } } };
  const draft = saveDraft(state, { id: old.id, fields, assetId: old.assetId });
  assert.deepEqual(draft.fields, fields);
  assert.deepEqual(draft.source, source);
  assert.equal(draft.mediaType, old.mediaType);
  assert.equal(draft.version, 1);
  assert.throws(() => saveDraft(state, { id: old.id, fields }), { status: 409 });
  assert.throws(() => consumeDraft(state, { draftId: old.id }), { status: 409 });
  assert.equal(state.drafts.length, 1);
  const recovered = saveDraft(state, { fields });
  assert.ok(recovered.id);
  assert.equal(recovered.version, 1);
  assert.equal(consumeDraft(state, {}), undefined);
  assert.equal(state.drafts.length, 2);
});

test('stale edits and queues cannot overwrite, consume or recreate the latest draft', () => {
  const state = { drafts: [], assets: {}, posts: [] };
  const create = { clientId: randomUUID(), saveId: randomUUID(), fields, source };
  const first = saveDraft(state, create);
  assert.equal(first.id, create.clientId);
  assert.equal(first.saveId, create.saveId);
  assert.throws(() => saveDraft(state, create), { status: 409 });
  const edit = { id: first.id, fields: [['title', 'Edited']], version: 1 };
  const latest = saveDraft(state, edit);
  assert.equal(latest.version, 2);
  assert.deepEqual(latest.source, source);
  assert.throws(() => saveDraft(state, edit), { status: 409 });
  assert.throws(() => consumeDraft(state, { draftId: first.id, draftVersion: 1 }), { status: 409 });
  assert.deepEqual(state.drafts, [latest]);
  const input = { draftId: first.id, draftVersion: 2 };
  assert.equal(consumeDraft(state, input), latest);
  state.posts.push(input);
  assert.throws(() => consumeDraft(state, input), { status: 409 });
  assert.throws(() => saveDraft(state, { ...edit, version: 2 }), { status: 409 });
  assert.throws(() => saveDraft(state, create), { status: 409 });
  assert.deepEqual(state.drafts, []);
});

test('bad fields and missing assets leave a saved draft untouched', () => {
  const state = { drafts: [], assets: {} };
  const saved = saveDraft(state, { fields });
  for (const invalid of [{ fields: [null] }, { fields: [['caption', 'x'.repeat(3001)]] },
    { assetId: 'missing' }, { assetId: 'toString' }]) {
    assert.throws(() => saveDraft(state, { ...saved, ...invalid }), { status: 400 });
    assert.deepEqual(state.drafts, [saved]);
  }
});
