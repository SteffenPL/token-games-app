'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { runCapture } = require('./capture-cli');

function response(payload, ok = true) {
  return { ok, json: async () => payload };
}

test('capture start uses the registered local app, then samples without sending credentials', async () => {
  const calls = [];
  let stdout = '';
  const code = await runCapture(['start'], {
    readApp: () => 'http://127.0.0.1:4173',
    fetchRequest: async (url, options) => {
      calls.push({ url, options });
      return response({ startedAt: '2026-12-05T10:00:00.000Z' });
    },
    env: { HOME: '/tmp/test-home' },
    output: { write: text => { stdout += text; } },
    errors: { write: text => assert.fail(text) },
  });
  assert.equal(code, 0);
  assert.deepEqual(calls.map(call => call.url), [
    'http://127.0.0.1:4173/api/capture/start',
    'http://127.0.0.1:4173/api/capture/sample',
  ]);
  assert.equal(calls[0].options.headers.Origin, 'http://127.0.0.1:4173');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  assert.equal(Object.hasOwn(calls[0].options.headers, 'Authorization'), false);
  assert.match(stdout, /Capture started at 2026-12-05T10:00:00/);
});

test('capture stop finalizes the capture and reports the measured estimate', async () => {
  const calls = [];
  let stdout = '';
  const code = await runCapture(['stop'], {
    readApp: () => 'http://127.0.0.1:4173',
    fetchRequest: async (url, options) => {
      calls.push(url);
      return response({ stoppedAt: '2026-12-05T10:03:00.000Z', result: { microdollars: 123456, status: 'available' } });
    },
    output: { write: text => { stdout += text; } },
    errors: { write: text => assert.fail(text) },
  });
  assert.equal(code, 0);
  assert.deepEqual(calls, [
    'http://127.0.0.1:4173/api/capture/stop',
    'http://127.0.0.1:4173/api/capture/sample',
  ]);
  assert.match(stdout, /USD 0\.123456 · available/);
});

test('capture refuses non-loopback URLs and explains that the local app must be running', async () => {
  let stderr = '';
  const code = await runCapture(['start'], {
    env: { TOKEN_GAMES_APP_URL: 'https://example.com' },
    readApp: () => assert.fail('Explicit URLs are validated instead of using discovery'),
    fetchRequest: () => assert.fail('Invalid origins are never contacted'),
    output: { write: () => {} },
    errors: { write: text => { stderr += text; } },
  });
  assert.equal(code, 1);
  assert.match(stderr, /Start the Token Games app/);
});
