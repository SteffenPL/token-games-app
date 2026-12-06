const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { registerLocalApp, unregisterLocalApp } = require('./local-runtime');
const { createMeter, daemonConnection, listSessions, run, syncLocal } = require('./meter');
const { createUploadHandler, readBody } = require('./upload');
const { createRoundReview, createSessionReview } = require('./round');

const {arenaReading, gameWorkspace} = require('./game-workspace');
const { renderLocalPage } = require('./navigation-shell');
const { createSetup } = require('./status');
const setup = createSetup();

const host = '127.0.0.1';
const requestedPort = process.env.PORT;
const port = Number(requestedPort || 4173);
async function readAgentsView(args) {
  if (setup.paused()) throw Object.assign(new Error('AgentsView is stopped. Start it from the AgentsView tab.'),
    { code: 'AGENTSVIEW_OFFLINE' });
  if (process.env.TOKEN_GAMES_AGENTSVIEW_URL) daemonConnection(await run(['daemon', 'status']));
  return run(args);
}
const meter = createMeter(readAgentsView);
const hubOrigin = process.env.TOKEN_GAMES_HUB_URL || 'https://token-games.exe.xyz';
const uploads = createUploadHandler({ run: readAgentsView, hubOrigin, listSessions: async range => {
  await syncLocal(readAgentsView);
  return listSessions(readAgentsView, range);
} });
const rounds = createRoundReview({
  meter, submitRound: payload => uploads.submitRound(payload), accountEmail: () => uploads.accountEmail(),
});
let earlierSessions;
let earlierRun;
const sessionCosts = createMeter(readAgentsView);
let registeredPort;

function json(response, code, value) {
  response.writeHead(code, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
}

const files = { '/arena-capture': 'arena-capture.html', '/shell.css': 'shell.css', '/navigation.js': 'navigation.js', '/': 'index.html', '/index.html': 'index.html', '/game-cost': 'index.html', '/setup': 'index.html', '/sessions': 'index.html', '/meter-ui.js': 'meter-ui.js', '/session-dates.js': 'session-dates.js' };
const actions = new Map([
  ['/api/status', () => setup.begin('check')], ['/api/setup/start', () => setup.begin('start')],
  ['/api/setup/stop', () => setup.begin('stop')], ['/api/setup/install', () => setup.begin('install')], ['/api/sessions/refresh', meter.refresh], ['/api/capture/start', rounds.start],
  ['/api/capture/stop', meter.stop], ['/api/capture/sample', meter.sample],
]);

const server = http.createServer(async (request, response) => {
  const authority = request.headers.host;
  if (![host, 'localhost'].some(name => authority === name + ':' + server.address().port) ||
      (request.headers.origin && request.headers.origin !== 'http://' + authority)) {
    return json(response, 403, { error: 'Open the workspace on localhost.' });
  }
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  if (request.method === 'POST' && (request.headers.origin !== 'http://' + authority ||
      request.headers['content-type']?.split(';')[0] !== 'application/json')) {
    return json(response, 403, { error: 'Use the workspace to perform this action.' });
  }
  try {
    if (await gameWorkspace(request,response)) return;
    if (request.method === 'GET' && Object.hasOwn(files, request.url)) {
      const file = files[request.url];
      const content = await fs.promises.readFile(path.join(__dirname, file));
      response.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8' });
      return response.end(file.endsWith('.html') ? await renderLocalPage(content, uploads.configuredOrigin()) : content);
    }
    if (request.method === 'GET' && request.url === '/api/status') return json(response, 200, setup.snapshot());
    if (request.method === 'POST' && ['/api/arena/start', '/api/arena/sample', '/api/arena/finish'].includes(request.url)) {
      const {run,cutoffs,startedAt} = await readBody(request);
      if (typeof run !== 'string' || !/^[0-9a-f]{32}$/.test(run)) return json(response, 400, {error:'Invalid game ID.'});
      const current = meter.state();
      if (request.url.endsWith('/start')) {
        if (current?.arenaRun === run) return json(response, 200, {startedAt:current.startedAt});
        if (current && !current.arenaRun && !current.stoppedAt && startedAt === current.startedAt) {
          current.arenaRun = run;
          return json(response, 200, {startedAt:current.startedAt});
        }
        if (current && (!current.finalized || (current.arenaRun && !rounds.state()?.submitted)))
          return json(response, 409, {error:'Finish the current laptop capture before starting another game.'});
        const capture = rounds.start();
        capture.arenaRun = run;
        return json(response, 200, {startedAt:capture.startedAt});
      }
      if (current?.arenaRun !== run) return json(response, 409, {error:'This game does not own the current capture.'});
      if (request.url.endsWith('/sample')) {
        const sampled = await meter.sample();
        if (sampled !== current || meter.state() !== current) return json(response, 409, {error:'The capture changed.'});
        return json(response, 200, arenaReading(sampled, cutoffs));
      }
      const review = await rounds.prepare([]);
      return json(response, 200, {key:review.key, ...arenaReading(current, cutoffs)});
    }
    if (request.method === 'POST' && request.url === '/api/capture/cancel') {
      const {startedAt, stoppedAt} = await readBody(request);
      return json(response, 200, meter.cancel(startedAt, stoppedAt));
    }
    if (request.method === 'GET' && request.url === '/api/capture') return json(response, 200, meter.state());
    if (request.method === 'GET' && request.url === '/api/capture/review') return json(response, 200, rounds.state());
    if (request.method === 'POST' && request.url === '/api/capture/review') {
      const body = await readBody(request);
      if (body?.stoppedCapture !== undefined && (!meter.state()?.finalized || meter.state().startedAt !== body.stoppedCapture))
        return json(response, 409, {error: 'The stopped capture changed. Check the current capture.'});
      return json(response, 200, await rounds.prepare(body.ids));
    }
    if (request.method === 'POST' && request.url === '/api/game-cost/sessions') {
      const {run, key, ids} = await readBody(request);
      if (typeof run !== 'string' || !run || run.length > 200) return json(response, 400, {error:'Open game stats again.'});
      if (key && (run !== earlierRun || key !== earlierSessions?.state()?.key))
        return json(response, 409, {error:'The selected-session review changed. Reopen the review.'});
      if (run !== earlierRun) {
        earlierRun = run;
        earlierSessions = createSessionReview({preStart:sessionCosts.preStart,
          submitRound:payload => uploads.submitRound(payload), accountEmail:() => uploads.accountEmail()});
      }
      return json(response, 200, await earlierSessions.prepare(ids));
    }
    if (request.method === 'POST' && request.url === '/api/game-cost/sessions/submit') {
      const body = await readBody(request);
      if (!earlierSessions || !body.receipt || body.run !== earlierRun)
        return json(response, 409, {error:'Review the sessions for this game again.'});
      return json(response, 200, await earlierSessions.submit(body));
    }
    if (request.method === 'POST' && request.url === '/api/capture/submit') {
      return json(response, 200, await rounds.submit(await readBody(request)));
    }
    const [route, query] = request.url.split('?');
    if (request.method === 'POST' && actions.has(route)) {
      request.resume();
      const params = new URLSearchParams(query);
      const range = params.size ? {from: params.get('from'), to: params.get('to')} : null;
      if (route === '/api/sessions/refresh' && request.headers.accept === 'application/x-ndjson') {
        response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        const emit = event => { if (!response.destroyed) response.write(JSON.stringify(event) + '\n'); };
        try {
          const result = await meter.refresh(emit, range);
          emit({ type: 'done', updatedAt: result.updatedAt });
        } catch (error) {
          emit({ type: 'error', error: error.message });
        }
        return response.end();
      }
      return json(response, 200, await (route === '/api/sessions/refresh' ? meter.refresh(undefined, range) : actions.get(route)()));
    }
    if (await uploads(request, response)) return;
    json(response, 404, { error: 'Route unavailable.' });
  } catch (error) {
    json(response, error.status || 503, { error: error.message });
  }
});
server.once('error', error => {
  if (error.code !== 'EADDRINUSE') throw error;
  if (requestedPort) {
    console.error('Port ' + port + ' is already in use. Choose a free PORT or unset PORT for automatic selection.');
    process.exitCode = 1;
    return;
  }
  server.listen(0, host);
});
server.once('listening', () => {
  try {
    registeredPort = server.address().port;
    registerLocalApp(registeredPort);
  } catch {
    console.error('Could not register the local app endpoint for tg capture commands.');
  }
  console.log('Token Games is running at http://' + host + ':' + server.address().port);
  setup.begin('start');
});
server.once('close', () => unregisterLocalApp(registeredPort));
process.once('exit', () => unregisterLocalApp(registeredPort));
server.listen(port, host);
