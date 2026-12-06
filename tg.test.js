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
    'tg lunaroute codex run', 'tg systemone models', 'tg uninstall',
  ]) assert.ok(stdout.includes(item), item);
  assert.doesNotMatch(stdout, /codex run\|off/);
});

test('tg lunaroute models prints featured names, makers, and selectable IDs', async () => {
  let stdout = '';
  const code = await run(['lunaroute', 'models'], { output: { write: text => { stdout += text; } } });
  assert.equal(code, 0);
  for (const item of ['glm-5.3', 'glm-5.3-flash', 'deepseek-flash', 'muse-spark-1.3',
    'Z.ai (Zhipu AI)', 'DeepSeek', 'Meta Superintelligence Labs']) assert.ok(stdout.includes(item), item);
});

test('tg delegates Codex run with its arguments and key', async () => {
  const code = await run(['lunaroute', 'codex', 'run', '--', '--version'], {
    credentials: {load: async () => 'fixture'},
    spawnProcess(binary, args, options) {
      assert.equal(binary, 'codex');
      assert.equal(args.at(-1), '--version');
      assert.equal(options.env.LUNAROUTE_API_KEY, 'fixture');
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    },
  });
  assert.equal(code, 0);
});

test('tg rejects the obsolete Codex off command', async () => {
  let errors = '';
  const code = await run(['lunaroute', 'codex', 'off'], {
    errors: { write: text => { errors += text; } },
    spawnProcess: () => assert.fail('Codex off must not launch a process'),
  });
  assert.equal(code, 1);
  assert.match(errors, /tg lunaroute codex run/);
});

test('tg systemone dispatches requests to the System One CLI', async () => {
  let stdout = '';
  const code = await run(['systemone', 'models'], { output: { write: text => { stdout += text; } } });
  assert.equal(code, 0);
  assert.match(stdout, /clef-flash \(questions\)/);
  assert.match(stdout, /clairic-flash \(fields\)/);
});
