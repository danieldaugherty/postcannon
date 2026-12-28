import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generate } from '../model.mjs';

// A disposable CLI exercises real child-process boundaries with no account or network.
function fakeCodex(t) {
  const root = mkdtempSync(join(tmpdir(), 'postcannon-fake-'));
  const cli = join(root, 'codex');
  const env = {
    POSTCANNON_CODEX: cli, POSTCANNON_MODEL: 'local-test', BLUESKY_PASSWORD: 'private',
    INSTAGRAM_ACCESS_TOKEN: 'private', OPENAI_API_KEY: 'private', OTHER_SECRET: 'private',
  };
  const previous = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (key in previous) process.env[key] = previous[key];
      else delete process.env[key];
    }
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(cli, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const output = args[args.indexOf('-o')+1];
const prompt = fs.readFileSync(0, 'utf8');
const data = JSON.parse(prompt.split('\\n\\nJSON data\\n\\n').pop());
if (data.error) {
  console.error('confidential diagnostic ' + data.error);
  process.exit(1);
}
const answer = {cwd:process.cwd(), args, data, leaked:Object.values(process.env).includes('private')};
fs.writeFileSync(output, data.raw ?? JSON.stringify(answer));
`, { mode: 0o700 });
}

const request = input => generate({ instructions: 'Write a caption.', input });

test('explicit model requests use a private directory, bounded process, stdin and a minimal environment', async t => {
  fakeCodex(t);
  const input = { copy: 'Prompt with quotes, $dollar and spaces' };
  const first = request(input);
  await assert.rejects(request(input), { status: 409 });
  const answer = await first;
  assert.deepEqual(answer.data, input);
  assert.equal(answer.leaked, false);
  assert.equal(existsSync(answer.cwd), false);
  assert.doesNotMatch(answer.args.join(' '), /Prompt with quotes/);
  assert.equal(answer.args.at(-1), '-');
  for (const flag of ['--ephemeral', '--ignore-user-config', '--no-subagents', '--no-read-memories']) {
    assert.ok(answer.args.includes(flag));
  }
  const flags = answer.args.join(' ');
  for (const key of ['--sandbox read-only', '--web-search disabled', '--model local-test',
    '--disable shell_tool', '--disable plugins', '--disable apps', '--disable hooks', '--disable browser_use']) {
    assert.ok(flags.includes(key), key);
  }
});

test('model errors hide CLI diagnostics, free the worker, and reject oversized and unstructured answers', async t => {
  fakeCodex(t);
  for (const [input, status] of [
    [{ error: 'quota hit' },429], [{ error: '401 login' },503], [{ error: 'offline' },503],
    [{ raw: '{' },502], [{ raw: '[]' },502], [{ copy:'x'.repeat(60000) },413],
  ]) {
    await assert.rejects(request(input), error => error.status === status && !error.message.includes('diagnostic'));
  }
  assert.deepEqual(await request({raw: '```json\n{"reply":"Ready"}\n```'}), {reply:'Ready'});
  process.env.POSTCANNON_CODEX += '-absent';
  await assert.rejects(request({}), {status:503, message:/Install Codex/});
});
