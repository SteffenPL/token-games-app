'use strict';

const { readLocalApp } = require('./local-runtime');

const help = `Usage: tg capture <start|stop>

Start or stop a laptop-wide Token Games usage capture. The Token Games app must be running.`;

function localOrigin(env, readApp) {
  if (env.TOKEN_GAMES_APP_URL) {
    let parsed;
    try { parsed = new URL(env.TOKEN_GAMES_APP_URL); } catch { throw new Error('invalid'); }
    if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname) ||
        parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new Error('invalid');
    }
    return parsed.origin;
  }
  return readApp();
}

async function request(origin, route, { method = 'GET', fetchRequest = fetch, body } = {}) {
  let response;
  try {
    response = await fetchRequest(origin + route, {
      method,
      redirect: 'error',
      headers: method === 'POST'
        ? { Origin: origin, 'Content-Type': 'application/json' }
        : {},
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    });
  } catch {
    throw new Error('The Token Games app is not responding. Start or restart it, then try again.');
  }
  let payload;
  try { payload = await response.json(); } catch { throw new Error('The Token Games app returned an unreadable response.'); }
  if (!response.ok) {
    const message = typeof payload?.error === 'string' ? payload.error : 'The capture command failed.';
    throw new Error(message);
  }
  return payload;
}

function formatUsage(capture) {
  const result = capture?.result;
  if (!result) return 'Capture stopped; no usage estimate is available yet.';
  const status = result.status || 'unavailable';
  if (Number.isFinite(result.microdollars)) {
    return `Capture stopped · USD ${(result.microdollars / 1_000_000).toFixed(6)} · ${status}`;
  }
  return `Capture stopped · estimate ${status}`;
}

async function runCapture(argv, {
  output = process.stdout,
  errors = process.stderr,
  env = process.env,
  readApp = readLocalApp,
  fetchRequest = fetch,
} = {}) {
  if (argv.length === 1 && ['-h', '--help', 'help'].includes(argv[0])) {
    output.write(help + '\n');
    return 0;
  }
  if (argv.length !== 1 || !['start', 'stop'].includes(argv[0])) {
    errors.write(help + '\n');
    return 1;
  }
  let origin;
  try {
    origin = localOrigin(env, readApp);
  } catch {
    errors.write('Start the Token Games app on this computer before using capture.\n');
    return 1;
  }
  try {
    if (argv[0] === 'start') {
      const capture = await request(origin, '/api/capture/start', { method: 'POST', fetchRequest });
      await request(origin, '/api/capture/sample', { method: 'POST', fetchRequest });
      output.write(`Capture started at ${capture.startedAt}.\n`);
      return 0;
    }
    await request(origin, '/api/capture/stop', { method: 'POST', fetchRequest });
    const capture = await request(origin, '/api/capture/sample', { method: 'POST', fetchRequest });
    output.write(formatUsage(capture) + '\n');
    return 0;
  } catch (error) {
    errors.write(error.message + '\n');
    return 1;
  }
}

module.exports = { formatUsage, help, runCapture };
