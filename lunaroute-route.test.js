'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { runRoute } = require('./lunaroute-route');

function fakeLauncher(status = 0) {
  const calls = [];
  const spawnProcess = (binary, args, options) => {
    calls.push({ binary, args, options });
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('close', status, null));
    return child;
  };
  return { calls, spawnProcess };
}

test('Claude switches restore previous routing and preserve other settings edits', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tg-route-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'settings.json');
  const original = {ANTHROPIC_AUTH_TOKEN: 'previous', OTHER: 'keep'};
  fs.writeFileSync(file, JSON.stringify({env: original, modelPicker: {options: []}}));
  const options = {env: {CLAUDE_CONFIG_DIR: dir}, credentials: {load: async () => 'fixture'},
    spawnProcess: () => assert.fail('switch launched a process')};
  for (const mode of ['on', 'on']) assert.equal(await runRoute(['claude', mode], options), 0);
  const config = JSON.parse(fs.readFileSync(file));
  assert.equal(config.modelPicker.replaceBuiltInOptions, true);
  assert.equal(config.modelPicker.options.length, 10);
  assert.equal(config.modelPicker.options[0].model, 'deepseek-4.1-flash');
  assert.equal(config.modelPicker.options.at(-1).model, 'muse-spark-open-background');
  assert.equal(config.env.ANTHROPIC_AUTH_TOKEN, 'fixture');
  assert.equal(config.env.ANTHROPIC_BASE_URL, 'https://gw.lunaroute.com');
  fs.writeFileSync(file, JSON.stringify({...config, theme: 'dark'}));
  for (const mode of ['off', 'off']) assert.equal(await runRoute(['claude', mode], options), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {env: original, modelPicker: {options: []}, theme: 'dark'});
});

test('Codex run routes one launch using the stored key and provider overrides', async () => {
  const key = 'lr_private_test_key';
  const { calls, spawnProcess } = fakeLauncher();
  const messages = [];
  const code = await runRoute(['codex', 'run', '--', 'exec', '--resume'], {
    credentials: { load: async () => key }, errors: { write: message => messages.push(message) },
    spawnProcess,
  });
  assert.equal(code, 0);
  assert.equal(calls[0].binary, 'codex');
  assert.equal(calls[0].options.env.LUNAROUTE_API_KEY, key);
  assert.ok(calls[0].args.includes('model_providers.lunaroute.name="LunaRoute"'));
  assert.deepEqual(calls[0].args.slice(-2), ['exec', '--resume']);
  assert.deepEqual(messages, []);
});

test('Codex on and off modes are rejected; run is the one-session option', async () => {
  for (const mode of ['on', 'off']) {
    const { spawnProcess } = fakeLauncher();
    let message = '';
    const code = await runRoute(['codex', mode], {
      credentials: { load: async () => assert.fail(`${mode} is not a Codex mode`) },
      errors: { write: value => { message += value; } }, spawnProcess,
    });
    assert.equal(code, 1);
    assert.match(message, /tg lunaroute codex run/);
  }
});

test('on refuses a missing key without starting a harness', async () => {
  const { calls, spawnProcess } = fakeLauncher();
  const messages = [];
  const code = await runRoute(['claude', 'on'], {
    credentials: { load: async () => null },
    errors: { write: message => messages.push(message) },
    spawnProcess,
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, []);
  assert.match(messages.join(''), /tg lunaroute login/);
});

test('Claude off removes settings introduced on a fresh install without loading a key', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tg-clean-'));
  t.after(() => fs.rmSync(home, {recursive: true, force: true}));
  const options = {home, env: {}, credentials: {load: async () => 'fixture'}};
  assert.equal(await runRoute(['claude', 'on'], options), 0);
  assert.ok(fs.existsSync(path.join(home, '.claude', 'settings.json')));
  assert.equal(await runRoute(['claude', 'off'], {home, env: {}}), 0);
  assert.deepEqual(fs.readdirSync(path.join(home, '.claude')), []);
});
