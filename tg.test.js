const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PassThrough, Readable } = require('node:stream');
const { test } = require('node:test');
const { createCredentialStore, promptForKey } = require('./lunaroute-login');
const { run } = require('./tg');

const key = 'mock-private-key';
const image = 'data:image/png;base64,YWJj';
const decision = {
  model: 'djev',
  state: { note: 'private request state' },
  images: [image],
  questions: {
    private_question: { type: 'noul', instructions: { image, text: 'Is this a screenshot?' } },
  },
};
const answers = { private_question: { type: 'noul', noul: 0.7 } };

async function runDecision({ body = decision, response, overrides } = {}) {
  let stdout = '';
  let stderr = '';
  const calls = [];
  const receipts = [];
  const code = await run(['decide'], {
    input: Readable.from([JSON.stringify(body)]),
    output: { write: (text) => { stdout += text; } },
    errors: { write: (text) => { stderr += text; } },
    credentials: { load: async () => key },
    fetchDecision: async (...args) => {
      calls.push(args);
      return response();
    },
    writeReceipt: async (receipt) => { receipts.push(receipt); },
    ...overrides,
  });
  return { code, stdout, stderr, calls, receipts };
}

test('decide sends native input and writes only aggregate receipt fields', async () => {
  const result = await runDecision({
    response: () => Response.json({ answers, usage: { input_tokens: 50 } }),
  });
  assert.equal(result.code, 0);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), answers);
  assert.equal(result.calls.length, 1);

  const [url, options] = result.calls[0];
  assert.equal(url, 'https://gw.lunaroute.com/v1/systemone');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers['LUNAROUTE-API-KEY'], key);
  assert.deepEqual(JSON.parse(options.body), decision);

  assert.equal(result.receipts.length, 1);
  const [{ id, completedAt, ...metrics }] = result.receipts;
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert.equal(new Date(completedAt).toISOString(), completedAt);
  assert.deepEqual(metrics, { model: 'djev', decisions: 1, inputTokens: 50, outputTokens: null });
});

test('decide never passes disallowed models to the gateway', async () => {
  const result = await runDecision({ body: { ...decision, model: key } });
  assert.equal(result.code, 1);
  assert.equal(result.calls.length, 0);
  assert.deepEqual(result.receipts, []);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /mock-private-key/);
});

test('decide sanitizes definitive rejections without recording usage', async () => {
  const result = await runDecision({ response: () => new Response(key, { status: 401 }) });
  assert.equal(result.code, 1);
  assert.equal(result.calls.length, 1);
  assert.deepEqual(result.receipts, []);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /HTTP 401/);
  assert.doesNotMatch(result.stderr, /mock-private-key/);
});

test('decide records ambiguous outcomes once without retrying', async () => {
  for (const response of [
    () => { throw new DOMException(key, 'TimeoutError'); },
    () => new Response(key, { status: 502 }),
    () => new Response(key),
    () => Response.json({ answers: {} }),
  ]) {
    const result = await runDecision({ response });
    assert.equal(result.code, 1);
    assert.equal(result.calls.length, 1);
    assert.equal(result.receipts.length, 1);
    const [{ id, completedAt, ...metrics }] = result.receipts;
    assert.match(id, /^[a-f0-9-]{36}$/);
    assert.equal(new Date(completedAt).toISOString(), completedAt);
    assert.deepEqual(metrics, { model: 'djev', decisions: 0, inputTokens: null, outputTokens: null });
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /outcome is unknown/);
    assert.doesNotMatch(result.stderr, /mock-private-key/);
  }
});

test('decide preserves valid answers and any known token count when usage is incomplete', async () => {
  for (const [usage, outputTokens] of [[null, null], [{ input_tokens: key, output_tokens: 0 }, 0]]) {
    const result = await runDecision({ response: () => Response.json({ answers, usage }) });
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.stdout), answers);
    assert.equal(result.stderr, '');
    assert.equal(result.receipts.length, 1);
    const [{ decisions, inputTokens, outputTokens: reportedOutput }] = result.receipts;
    assert.equal(decisions, 1);
    assert.equal(inputTokens, null);
    assert.equal(reportedOutput, outputTokens);
  }
});

test('decide accepts a UTF-8 byte order mark at the start of stdin', async () => {
  const result = await runDecision({
    response: () => Response.json({ answers }),
    overrides: { input: Readable.from([Buffer.from('\uFEFF' + JSON.stringify(decision))]) },
  });
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), answers);
});

test('credential storage writes owner-only POSIX files and rejects exposed copies', {
  skip: process.platform === 'win32',
}, async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-login-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const store = createCredentialStore({ home });

  assert.equal(await store.load(), null);
  await store.save(key);
  await store.save('new-private-key');
  assert.equal(await store.load(), 'new-private-key');
  const directory = path.join(home, '.token-games', 'lunaroute');
  const file = path.join(directory, 'lunaroute.key');
  assert.equal((await fs.stat(directory)).mode & 0o777, 0o700);
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  await fs.chmod(file, 0o644);
  await assert.rejects(store.load(), /must be private/);
});

test('Windows credential store keeps only protected bytes on disk', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-login-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const protectedBytes = Buffer.from('mock protected credential');
  const store = createCredentialStore({
    home,
    platform: 'win32',
    protect: async (value, operation) => {
      if (operation === 'Protect') {
        assert.equal(value.toString(), key);
        return protectedBytes;
      }
      assert.equal(operation, 'Unprotect');
      assert.deepEqual(value, protectedBytes);
      return Buffer.from(key);
    },
  });

  await store.save(key);
  const file = path.join(home, '.token-games', 'lunaroute', 'lunaroute.dpapi');
  assert.deepEqual(await fs.readFile(file), protectedBytes);
  assert.equal(await store.load(), key);
});

test('hidden TTY prompt restores terminal mode and suppresses the key', async () => {
  const input = new PassThrough();
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (value) => { input.isRaw = value; };
  let terminal = '';
  const output = { isTTY: true, write: (text) => { terminal += text; } };

  const reading = promptForKey(input, output);
  assert.equal(input.isRaw, true);
  input.write(key + '\r');
  assert.equal(await reading, key);
  assert.equal(input.isRaw, false);
  assert.equal(terminal, 'LunaRoute API key: \n');
});
