const test = require('node:test');
const assert = require('node:assert/strict');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { checkStatus } = require('./status');

test('status distinguishes a missing AgentsView executable from an incompatible executable', async t => {
  const original = process.env.AGENTSVIEW_BIN;
  t.after(() => {
    if (original === undefined) delete process.env.AGENTSVIEW_BIN;
    else process.env.AGENTSVIEW_BIN = original;
  });
  process.env.AGENTSVIEW_BIN = path.join(tmpdir(), randomUUID());
  const missing = await checkStatus();
  assert.equal(missing.ready, false);
  assert.match(missing.message, /Install the AgentsView CLI/);
  process.env.AGENTSVIEW_BIN = process.execPath;
  const invalid = await checkStatus();
  assert.equal(invalid.ready, false);
  assert.match(invalid.message, /AgentsView could not run/);
});

const { createSetup } = require('./status');
const { setTimeout: delay } = require('node:timers/promises');

test('startup skips installation; one confirmed installation starts the daemon and rechecks', async () => {
  let action = 'install';
  const calls = [];
  const setup = createSetup(
    async () => ({ action, ready: action === null }),
    async () => { calls.push('start'); action = null; },
    async () => { calls.push('install'); action = 'start'; },
  );
  async function finish() {
    while (setup.snapshot().busy) await delay(1);
  }
  setup.begin('start');
  await finish();
  assert.deepEqual(calls, []);
  setup.begin('install');
  setup.begin('install');
  await finish();
  assert.deepEqual(calls, ['install', 'start']);
  assert.equal(setup.snapshot().ready, true);
  setup.begin('install');
  await finish();
  assert.deepEqual(calls, ['install', 'start']);
});

test('installer failure leaves manual recovery available without starting the daemon', async () => {
  const setup = createSetup(async () => ({ action: 'update' }), assert.fail, async () => { throw Error(); });
  setup.begin('install');
  while (setup.snapshot().busy) await delay(1);
  assert.match(setup.snapshot().error, /Run the command/);
  assert.equal(setup.snapshot().action, 'update');
});

test('stopping AgentsView keeps it paused through checks until an explicit start', async () => {
  let running = true;
  const check = async () => ({ready: running, action: running ? null : 'start'});
  const setup = createSetup(check, async () => { running = true; }, assert.fail, async () => { running = false; });
  async function perform(action) {
    setup.begin(action);
    while (setup.snapshot().busy) await delay(1);
  }
  await perform('stop');
  await perform('check');
  assert.equal(running, false);
  assert.equal(setup.paused(), true);
  await perform('start');
  assert.equal(setup.snapshot().ready, true);
  assert.equal(setup.paused(), false);
});


test('a configured URL must agree with the CLI daemon before its API is used', t => {
  const {daemonConnection} = require('./meter');
  const key = 'TOKEN_GAMES_AGENTSVIEW_URL';
  const saved = process.env[key];
  t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
  process.env[key] = 'http://127.0.0.1:8082';
  assert.throws(() => daemonConnection('running at http://127.0.0.1:8081'), /differs from the CLI daemon/);
  assert.equal(daemonConnection('running at http://127.0.0.1:8082').url.origin, process.env[key]);
});
