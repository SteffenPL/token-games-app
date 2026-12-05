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

for (const harness of ['claude', 'codex']) {
  test(`${harness} on routes one launch using the stored key without logging it`, async () => {
    const key = 'lr_private_test_key';
    const { calls, spawnProcess } = fakeLauncher(7);
    const messages = [];
    const code = await runRoute([harness, 'on', '--', '--resume'], {
      credentials: { load: async () => key },
      errors: { write: message => messages.push(message) },
      spawnProcess,
      env: { KEEP_ME: 'yes' },
    });

    assert.equal(code, 7);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].binary, harness);
    assert.deepEqual(calls[0].options.stdio, 'inherit');
    assert.equal(calls[0].options.env.KEEP_ME, 'yes');
    assert.equal(calls[0].options.env.LUNAROUTE_API_KEY, harness === 'codex' ? key : undefined);
    assert.equal(calls[0].options.env.ANTHROPIC_AUTH_TOKEN, harness === 'claude' ? key : undefined);
    assert.equal(messages.join(''), '');
    assert.equal(messages.join('').includes(key), false);

    if (harness === 'claude') {
      assert.deepEqual(calls[0].args, ['--resume']);
      assert.equal(calls[0].options.env.ANTHROPIC_BASE_URL, 'https://gw.lunaroute.com');
      assert.equal(calls[0].options.env.CLAUDE_CODE_GATEWAY_HINT_HEADERS, '1');
    } else {
      assert.deepEqual(calls[0].args.slice(-1), ['--resume']);
      assert.deepEqual(calls[0].args.slice(0, 2), ['-c', 'model_provider="lunaroute"']);
      assert.ok(calls[0].args.includes('model_providers.lunaroute.name="LunaRoute"'));
      assert.ok(calls[0].args.includes('-c'));
      assert.ok(calls[0].args.includes('model_providers.lunaroute.wire_api="responses"'));
      assert.ok(calls[0].args.includes('features.api_key_model_discovery=true'));
    }
  });

  test(`${harness} off launches normally without loading or forwarding the LunaRoute key`, async () => {
    const { calls, spawnProcess } = fakeLauncher();
    const messages = [];
    const code = await runRoute([harness, 'off', '--', '--resume'], {
      credentials: { load: async () => assert.fail('off must not read credentials') },
      errors: { write: message => messages.push(message) },
      spawnProcess,
      env: { ANTHROPIC_BASE_URL: 'https://existing.invalid', LUNAROUTE_API_KEY: 'existing-env' },
    });

    assert.equal(code, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].binary, harness);
    assert.deepEqual(calls[0].args, ['--resume']);
    assert.equal(calls[0].options.env.ANTHROPIC_BASE_URL, 'https://existing.invalid');
    assert.equal(calls[0].options.env.LUNAROUTE_API_KEY, 'existing-env');
    assert.deepEqual(messages, []);
  });
}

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
