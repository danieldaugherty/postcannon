import test from 'node:test';
import assert from 'node:assert/strict';
import { findDuplicates } from '../duplicates.mjs';
import { consumeDraft } from '../drafts.mjs';

const assets = {
  master: { sha256: 'aa' }, reupload: { sha256: 'AA' }, different: { sha256: 'bb' },
  small: { sha256: 'cc', sourceId: 'master' }, portrait: { sha256: 'dd', sourceId: 'reupload' },
  sameExport: { sha256: 'cc' },
};
const prior = { id: 'old', title: 'Launch', due: '2027-08-02T04:01:00Z' };
function compare(first, second, priorAsset, nextAsset) {
  const post = { ...prior, targets: [{ network: 'x', status: 'scheduled', ...first }], assetId: priorAsset };
  return findDuplicates({ posts: [post], assets }, {
    id: 'new', assetId: nextAsset, targets: [{ network: 'x', ...second }],
  });
}

test('normalize copy and account handles, preserve distinct identities and networks', () => {
  const first = { network: 'bluesky', accountId: '@Demo.Example', caption: '  Café\n   over ＴＥＡ? ' };
  const second = { network: 'bluesky', accountId: 'demo.example', caption: 'CAFE\u0301 over tea?' };
  const [match] = compare(first, second);
  assert.equal(match.title, 'Launch');
  assert.equal(match.postId, 'old');
  assert.equal(match.due, prior.due);
  assert.equal(match.reason, 'Same copy');
  assert.equal(compare(first, { ...second, accountId: 'other.example' }, 'master', 'master').length, 0);
  assert.equal(compare(first, { ...second, network: 'instagram' }, 'master', 'master').length, 0);
  assert.equal(compare({ network: 'instagram', accountId: '123', handle: 'before' },
    { network: 'instagram', accountId: 123, handle: 'after' }, 'master', 'master').length, 1);
  assert.equal(compare({ network: 'instagram', accountId: '123', handle: 'same' },
    { network: 'instagram', accountId: '222', handle: 'same' }, 'master', 'master').length, 0);
  assert.equal(compare({ handle: '@Alex' }, { handle: 'alex' }, 'master', 'master').length, 1);
  assert.equal(compare({ handle: '@Alex' }, { handle: 'other' }, 'master', 'master').length, 0);
  assert.equal(compare({ handle: '@Alex', status: 'published' }, {}, 'master', 'master').length, 1);
  assert.equal(compare({}, { handle: '@Alex' }, 'master', 'master').length, 1);
  assert.equal(compare({}, {}, 'master', 'master').length, 1);
  assert.equal(compare({ caption: '  ' }, { caption: '' }).length, 0);
});

test('use effective asset, export and source fingerprints and report each prior delivery once', () => {
  const [match] = compare({ assetId: 'small' }, { assetId: 'portrait' }, 'different', null);
  assert.equal(match.reason, 'Same media');
  assert.equal(compare({ assetId: 'small' }, {}, 'different', 'different').length, 0);
  assert.equal(compare({ assetId: 'small' }, {}, 'master', 'sameExport').length, 1);
  const results = compare({ caption: 'Hello', assetId: 'small' }, { caption: 'hello', assetId: 'small' });
  assert.equal(results.length, 1);
  assert.equal(results[0].reason, 'Same copy and media');
  assert.equal(compare({}, {}, 'missing', 'missing').length, 0);
  assert.equal(compare({ network: 'reddit', redditTitle: 'New ad' },
    { network: 'reddit', redditTitle: 'NEW AD' }).length, 1);
});

test('ignore failed retries, canceled targets, the same post and cross-network copies', () => {
  const publishedAt = '2027-08-05T12:00:00Z';
  const post = { ...prior, targets: [
    { network: 'x', caption: 'same', status: 'failed' },
    { network: 'reddit', redditTitle: 'same', status: 'canceled' },
    { network: 'tiktok', caption: 'same', status: 'published', publishedAt },
  ] };
  const state = { posts: [post], assets };
  const candidate = { targets: [
    { network: 'x', caption: 'same' }, { network: 'reddit', redditTitle: 'same' },
    { network: 'bluesky', caption: 'same' },
  ] };
  assert.deepEqual(findDuplicates(state, candidate), []);
  candidate.targets.push({ network: 'tiktok', caption: 'same' });
  const [match] = findDuplicates(state, candidate);
  assert.equal(match.due, publishedAt);
  assert.deepEqual(findDuplicates(state, post), []);
  for (const status of ['scheduled', 'ready', 'submitting', 'uploading', 'verify', 'published']) {
    assert.equal(compare({ status, caption: 'same' }, { caption: 'same' }).length, 1);
  }
});

test('a replay of an already consumed draft goes directly to the version guard', () => {
  const target = { network: 'x', status: 'scheduled', caption: 'same' };
  const state = { drafts: [], posts: [{ ...prior, targets: [target], draftId: 'used' }] };
  const request = { draftId: 'used', draftVersion: 2, targets: [target], allowDuplicate: true };
  assert.deepEqual(findDuplicates(state, request), []);
  assert.throws(() => consumeDraft(state, request), { status: 409 });
});
