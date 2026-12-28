import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

const schema = 1;
const collections = new Set(['posts', 'drafts', 'assets']);

function migrateSource(directory) {
  const source = resolve(directory, 'posts.json');
  if (!existsSync(source)) return { posts: [], drafts: [], assets: {} };
  const bytes = readFileSync(source);
  const state = JSON.parse(bytes.toString('utf8'));
  const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  const backup = resolve(directory, 'posts.pre-sqlite-' + digest + '.json');
  if (!existsSync(backup)) {
    const temp = backup + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx', flush: true });
      linkSync(temp, backup);
    } finally {
      unlinkSync(temp);
    }
  }
  if (!readFileSync(backup).equals(bytes)) throw new Error('Could not verify the pre-migration backup.');
  return state;
}

function rows(state) {
  if (!Array.isArray(state.posts) || !Array.isArray(state.drafts) || !state.assets ||
      typeof state.assets !== 'object' || Array.isArray(state.assets)) throw new Error('Invalid PostCannon data.');
  const next = new Map();
  const add = (kind, id, data) => {
    const key = JSON.stringify([kind, id]);
    if (typeof id !== 'string' || !id || next.has(key)) throw new Error('Duplicate or invalid ID in ' + kind);
    next.set(key, { kind, id, value: JSON.stringify(data) });
  };
  for (const [kind, value] of Object.entries(state)) {
    if (!collections.has(kind)) {
      if (value !== undefined) add('settings', kind, value);
    } else if (kind === 'assets') {
      for (const [id, asset] of Object.entries(value)) {
        if (id !== asset.id || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid asset reference.');
        add(kind, id, asset);
      }
    } else {
      for (const record of value) add(kind, record.id, record);
      add('order', kind, value.map(record => record.id));
    }
  }
  return next;
}

function readState(db) {
  const data = { posts: new Map(), drafts: new Map() };
  const state = { assets: {} };
  const order = {};
  for (const row of db.prepare('SELECT kind, id, value FROM documents').iterate()) {
    const value = JSON.parse(row.value);
    if (row.kind === 'settings') Object.defineProperty(state, row.id, { value, enumerable: true, writable: true, configurable: true });
    else if (row.kind === 'order') order[row.id] = value;
    else if (row.kind === 'assets') state.assets[row.id] = value;
    else data[row.kind].set(row.id, value);
  }
  for (const kind of ['posts', 'drafts']) {
    if (order[kind]?.length !== data[kind].size) throw new Error('Incomplete ' + kind + ' collection.');
    state[kind] = order[kind].map(id => data[kind].get(id));
  }
  return state;
}

export function openStore(directory, { beforeMigrationCommit } = {}) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = resolve(directory, 'postcannon.sqlite');
  const db = new DatabaseSync(path);
  let previous = new Map();
  let state;
  try {
    chmodSync(path, 0o600);
    // One local service owns the queue. The OS drops the lock even on a crash.
    db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; BEGIN EXCLUSIVE');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version !== 0 && version !== schema) throw new Error('Unsupported PostCannon database version.');
    db.exec(`CREATE TABLE IF NOT EXISTS documents(
      kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)),
      PRIMARY KEY(kind,id)
    ) WITHOUT ROWID`);
    const put = db.prepare('INSERT OR REPLACE INTO documents (kind,id,value) VALUES (?,?,?)');
    const remove = db.prepare('DELETE FROM documents WHERE kind=? AND id=?');
    function persist(first = false) {
      const next = rows(state);
      try {
        if (!first) db.exec('BEGIN EXCLUSIVE');
        for (const [key, row] of next) {
          if (previous.get(key)?.value !== row.value) put.run(row.kind, row.id, row.value);
        }
        for (const [key, row] of previous) if (!next.has(key)) remove.run(row.kind, row.id);
        if (first) {
          db.exec('PRAGMA user_version=' + schema);
          beforeMigrationCommit?.();
        }
        db.exec('COMMIT');
        previous = next;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* SQLite may have rolled back already. */ }
        throw error;
      }
    }
    if (version === 0) {
      state = migrateSource(directory);
      state.drafts ??= [];
      persist(true);
    } else {
      state = readState(db);
      previous = rows(state);
      db.exec('COMMIT');
    }
    return { state, save: () => persist(), close: () => db.close() };
  } catch (error) {
    db.close();
    if (/database is locked/.test(error.message)) throw new Error('PostCannon is already running on this data directory.');
    throw error;
  }
}
