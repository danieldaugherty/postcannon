import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { openStore } from '../storage.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'postcannon-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const assetId = randomUUID();
  const state = {
    assets: { [assetId]: { id: assetId, type: 'image/jpeg' } },
    drafts: [{ id: randomUUID(), fields: [['title','Original']], assetId, source: { ideaId: randomUUID() } }],
    posts: [{ id: randomUUID(), targets: [{ network:'instagram', status:'published', remoteId:'a1' }] }],
    creative: { briefs: [{ id: randomUUID() }], ideas: [] },
  };
  const json = JSON.stringify(state);
  writeFileSync(join(dir, 'posts.json'), json);
  return { dir, state, json };
}
test('legacy backup, migration, queue transaction and restarts preserve identity and history', t => {
  const { dir, state, json } = fixture(t);
  let db = openStore(dir);
  assert.deepEqual(db.state, state);
  assert.throws(() => openStore(dir), /already running/);
  const draft = db.state.drafts.shift();
  db.state.posts.unshift({id: randomUUID(), draftId:draft.id, assetId:draft.assetId, targets:[{network:'x',status:'ready'}]});
  db.state.memoryImports = [{ text:'old post' }];
  db.save();
  const expected = structuredClone(db.state);
  db.close();
  for (let i=0; i<2; i++) {
    db = openStore(dir);
    assert.deepEqual(db.state, expected);
    db.close();
  }
  const backups = readdirSync(dir).filter(f => f.includes('.pre-sqlite-'));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(dir, backups[0]),'utf8'), json);
  assert.equal(readFileSync(join(dir, 'posts.json'),'utf8'), json);
});
test('kill during uncommitted migration leaves one recoverable copy and no duplicate delivery', t => {
  const { dir, state } = fixture(t);
  const script = 'import {openStore} from "./storage.mjs"; openStore(process.argv[1], {beforeMigrationCommit(){process.kill(process.pid, "SIGKILL")}})';
  const crashed = spawnSync(process.execPath, ['--input-type=module', '-e', script, dir], { timeout: 8000 });
  assert.equal(crashed.signal, 'SIGKILL', String(crashed.stderr));
  const db = openStore(dir);
  assert.deepEqual(db.state, state);
  assert.equal(readdirSync(dir).filter(f => f.includes('.pre-sqlite-')).length, 1);
  db.close();
});
test('invalid legacy state fails closed and can be repaired', t => {
  const { dir, state, json } = fixture(t);
  state.drafts.push(state.drafts[0]);
  writeFileSync(join(dir, 'posts.json'), JSON.stringify(state));
  assert.throws(() => openStore(dir), /Duplicate/);
  writeFileSync(join(dir, 'posts.json'), json);
  const db = openStore(dir);
  assert.equal(db.state.drafts.length, 1);
  db.close();
});
