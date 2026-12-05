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

test('Claude on routes one launch using the stored key without logging it', async () => {
  const key = 'lr_private_test_key';
  const { calls, spawnProcess } = fakeLauncher(7);
  const messages = [];
  const code = await runRoute(['claude', 'on', '--', '--model', 'glm-5.3-flash'], {
    credentials: { load: async () => key },
    errors: { write: message => messages.push(message) },
    spawnProcess,
    env: { KEEP_ME: 'yes' },
  });
  assert.equal(code, 7);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].binary, 'claude');
  assert.deepEqual(calls[0].args, ['--model', 'glm-5.3-flash']);
  assert.deepEqual(calls[0].options.stdio, 'inherit');
  assert.equal(calls[0].options.env.KEEP_ME, 'yes');
  assert.equal(calls[0].options.env.ANTHROPIC_AUTH_TOKEN, key);
  assert.equal(calls[0].options.env.ANTHROPIC_BASE_URL, 'https://gw.lunaroute.com');
  assert.equal(calls[0].options.env.CLAUDE_CODE_GATEWAY_HINT_HEADERS, '1');
  assert.equal(messages.join(''), '');
  assert.doesNotMatch(messages.join(''), /lr_private_test_key/);
});

test('Claude off launches normally without loading or forwarding the LunaRoute key', async () => {
  const { calls, spawnProcess } = fakeLauncher();
  const messages = [];
  const code = await runRoute(['claude', 'off', '--', '--resume'], {
    credentials: { load: async () => assert.fail('off must not read credentials') },
    errors: { write: message => messages.push(message) },
    spawnProcess,
    env: { ANTHROPIC_BASE_URL: 'https://existing.invalid', LUNAROUTE_API_KEY: 'existing-env' },
  });
  assert.equal(code, 0);
  assert.equal(calls[0].binary, 'claude');
  assert.deepEqual(calls[0].args, ['--resume']);
  assert.equal(calls[0].options.env.ANTHROPIC_BASE_URL, 'https://existing.invalid');
  assert.equal(calls[0].options.env.LUNAROUTE_API_KEY, 'existing-env');
  assert.deepEqual(messages, []);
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
