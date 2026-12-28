import assert from 'node:assert/strict';
import test from 'node:test';
import { presetsFor, presetFields, route } from '../presets.mjs';
import { localInput, localTime, formatLocal } from '../public/time.js';

async function save(state, input, persist = () => {}) {
  let response;
  assert.ok(await route({ method: 'POST' }, {}, '/api/presets', {
    state, save: persist, readJson: async () => input,
    send: (_, status, body) => { response = { status, body }; },
    fail: (status, message) => { throw Object.assign(Error(message), { status }); },
  }));
  return response;
}

test('server presets are reusable in batch or watch drafts without sharing post overrides', async () => {
  const state = {};
  const defaults = presetsFor(state);
  assert.deepEqual(defaults.map(x => x.name), ['All platforms', 'Short-form video', 'Text only']);
  const { body, status } = await save(state, { name: ' Two accounts ', networks: ['reddit', 'x'] });
  assert.equal(body.name, 'Two accounts');
  assert.equal(status, 201);
  const restarted = JSON.parse(JSON.stringify(state));
  const preset = presetsFor(restarted).find(p => p.id === body.id);
  const fields = presetFields(preset);
  fields.pop();
  fields.push(['caption', 'This post only']);
  assert.deepEqual(presetFields(preset), [['network', 'reddit'], ['network', 'x']]);
  const edited = await save(restarted, { ...defaults[0], name: 'Everywhere', networks: ['bluesky'] });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.version, 2);
  assert.deepEqual(presetFields(presetsFor(restarted)[0]), [['network', 'bluesky']]);
  assert.deepEqual(presetsFor({}), defaults);
  await assert.rejects(save(restarted, defaults[0]), { status: 409 });
  assert.equal(presetsFor(restarted)[0].name, 'Everywhere');
});

test('bad edits, duplicate names and persistence failures do not change presets', async () => {
  const state = {};
  const preset = { name: 'Example', networks: ['x'] };
  for (const patch of [{ name: ' ' }, { networks: [] }, { networks: ['x', 'x'] }, { networks: ['bogus'] }]) {
    await assert.rejects(save(state, { ...preset, ...patch }), { status: 400 });
  }
  await assert.rejects(save(state, { ...preset, name: 'text ONLY' }), { status: 409 });
  await assert.rejects(save(state, { ...preset, id: 'missing' }), { status: 404 });
  await assert.rejects(save(state, preset, () => { throw Error('disk full'); }), /disk full/);
  assert.deepEqual(state, {});
  assert.equal(await route({ method: 'GET' }, {}, '/api/presets', {}), false);
  assert.equal(await route({ method: 'POST' }, {}, '/api/posts', {}), false);
});

test('wall time round trips and requires explicit disambiguation during a clock change', t => {
  const previous = process.env.TZ;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  process.env.TZ = 'America/Chicago';
  const ordinary = localTime('2027-07-12T13:47');
  assert.equal(ordinary.zone, 'America/Chicago');
  assert.equal(ordinary.iso, '2027-07-12T18:47:00.000Z');
  assert.ok(formatLocal(ordinary.iso).length > 10);
  assert.equal(localInput(ordinary.iso), '2027-07-12T13:47');
  assert.equal(localTime('2027-02-31T12:30').iso, null);
  const gap = localTime('2027-03-14T02:30');
  assert.match(gap.warning, /does not exist/);
  assert.equal(gap.iso, null);
  const fold = '2027-11-07T01:30';
  assert.equal(localTime(fold).iso, null);
  assert.equal(localTime(fold).choices.length, 2);
  assert.equal(localTime(fold, 'earlier').iso, '2027-11-07T06:30:00.000Z');
  assert.equal(localTime(fold, 'later').iso, '2027-11-07T07:30:00.000Z');
  process.env.TZ = 'Australia/Lord_Howe';
  const halfHour = '2027-04-04T01:45';
  assert.equal(Date.parse(localTime(halfHour, 'later').iso) - Date.parse(localTime(halfHour, 'earlier').iso), 1800000);
});
