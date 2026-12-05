'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { run } = require('./tg');

test('tg help lists capture, LunaRoute, System One, and uninstall commands', async () => {
  let stdout = '';
  const code = await run(['help'], { output: { write: text => { stdout += text; } } });
  assert.equal(code, 0);
  for (const item of [
    'tg capture start|stop', 'tg lunaroute login', 'tg lunaroute claude on|off',
    'tg lunaroute codex run|off', 'tg systemone models', 'tg uninstall',
  ]) assert.ok(stdout.includes(item), item);
});

test('tg lunaroute models prints featured names, makers, and selectable IDs', async () => {
  let stdout = '';
  const code = await run(['lunaroute', 'models'], { output: { write: text => { stdout += text; } } });
  assert.equal(code, 0);
  for (const item of ['glm-5.3', 'glm-5.3-flash', 'deepseek-flash', 'muse-spark-1.3',
    'Z.ai (Zhipu AI)', 'DeepSeek', 'Meta Superintelligence Labs']) assert.ok(stdout.includes(item), item);
});

test('tg lunaroute Claude and Codex commands use the shared key and the requested on or off mode', async () => {
  const calls = [];
  for (const harness of ['claude', 'codex']) {
    for (const mode of harness === 'codex' ? ['run', 'off'] : ['on', 'off']) {
      const child = new EventEmitter();
      const code = await run(['lunaroute', harness, mode, '--', '--version'], {
        credentials: { load: async () => 'lr_test_value' },
        errors: { write: text => assert.fail(text) },
        spawnProcess: (binary, args, options) => {
          calls.push({ binary, args, options });
          queueMicrotask(() => child.emit('close', 0, null));
          return child;
        },
      });
      assert.equal(code, 0);
    }
  }
  assert.deepEqual(calls.map(({ binary, args }) => [binary, args.at(-1)]), [
    ['claude', '--version'], ['claude', '--version'],
    ['codex', '--version'], ['codex', '--version'],
  ]);
  assert.equal(calls[0].options.env.ANTHROPIC_AUTH_TOKEN, 'lr_test_value');
  assert.equal(calls[1].options.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(calls[2].options.env.LUNAROUTE_API_KEY, 'lr_test_value');
  assert.equal(calls[3].options.env.LUNAROUTE_API_KEY, undefined);
});

test('tg systemone dispatches requests to the System One CLI', async () => {
  let stdout = '';
  const code = await run(['systemone', 'models'], { output: { write: text => { stdout += text; } } });
  assert.equal(code, 0);
  assert.match(stdout, /clef-flash \(questions\)/);
  assert.match(stdout, /clairic-flash \(fields\)/);
});
