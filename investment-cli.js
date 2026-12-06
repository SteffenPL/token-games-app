'use strict';

const {changeCapture} = require('./capture-cli');

const usage = `tg capture start | stop
tg investment runs
tg capture submit --game GAME_ID
tg investment review ASSIGNMENT RUN TITLE
tg investment submit --confirm < reviewed.json

Review and confirm from the same signed-in laptop app. Set TOKEN_GAMES_APP_URL to its printed loopback address (default http://127.0.0.1:4173).`;

async function runInvestment(args, {input = process.stdin, output = process.stdout, errors = process.stderr,
  env = process.env, fetchRequest = fetch} = {}) {
  try {
    let address = env.TOKEN_GAMES_APP_URL;
    if (!address) {
      try { address = require('./local-runtime').readLocalApp(); } catch {}
    }
    const origin = new URL(address || 'http://127.0.0.1:4173');
    if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(origin.hostname) ||
        origin.href !== origin.origin + '/') throw new Error('Choose the local Token Games app address.');
    async function api(path, body) {
      const response = await fetchRequest(origin.origin + '/api/' + path, {
        method: body ? 'POST' : 'GET', redirect: 'error',
        headers: {'Content-Type': 'application/json', Origin: origin.origin},
        body: body && JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Request failed.');
      return result;
    }
    async function preview(assignment, run, title) {
      const {email} = await api('uploads/status');
      if (!email) throw new Error('Sign in on the local Token Games app.');
      const choices = await api('uploads/investment', {});
      const choice = choices.runs.find(r => r.assignment === assignment && r.id === run);
      if (!choice)
        throw new Error(choices.notice || 'Choose a completed run from tg investment runs.');
      const review = await api('capture/review') || await api('capture/review', {ids: []});
      if (choice.capture && choice.capture !== review.key) throw new Error('This run already has a capture.');
      if (review.total.microdollars === null) throw new Error('No measured spend to submit.');
      if (review.title && (review.title !== title || review.email !== email ||
          review.assignment !== assignment || review.run !== run)) throw new Error('Use the original reviewed selection.');
      return {key: review.key, email, assignment, run, title, started_at: review.capture.startedAt,
        stopped_at: review.capture.stoppedAt, scope: 'Laptop-wide metered activity and selected earlier spend; partial coverage includes only known costs. No transcript.',
        earlier_sessions: review.extras.map(({id, microdollars, status}) => ({id, microdollars, status})), amount_usd: (BigInt(review.total.nanodollars ??
          review.total.microdollars * 1000)).toString().padStart(10, '0').replace(/(.{9})$/, '.$1'),
        coverage: review.total.status === 'available' ? 'complete' : 'partial', steps: review.steps};
    }
    const [command, assignment, run, title] = args;
    let result;
    if (args.length === 3 && command === 'submit' && assignment === '--game') {
      result = await require('./submit-game').submitGame(run, {api, env, fetchRequest});
    } else if (args.length === 1 && ['start', 'stop'].includes(command)) {
      // Older agents consume the JSON response from these compatibility aliases.
      const {sampled: capture} = await changeCapture(command, route => api(route, {}));
      result = {started_at: capture.startedAt, stopped_at: capture.stoppedAt, result: capture.result};
    } else if (args.length === 1 && command === 'runs') {
      const choices = await api('uploads/investment', {});
      if (choices.notice) throw new Error(choices.notice);
      result = choices.runs;
    } else if (args.length === 4 && command === 'review' && title.trim() && title.trim().length <= 512) {
      result = await preview(assignment, run, title.trim());
    } else if (args.length === 2 && command === 'submit' && assignment === '--confirm') {
      let raw = '';
      for await (const chunk of input) {
        raw += chunk;
        if (raw.length > 3 * 1024 * 1024) throw new Error('Review document too large.');
      }
      const confirmed = JSON.parse(raw);
      const actual = await preview(confirmed.assignment, confirmed.run, confirmed.title);
      if (!require('node:util').isDeepStrictEqual(JSON.parse(JSON.stringify(actual)), confirmed))
        throw new Error('The review changed. Review the current capture again.');
      const {key, email, assignment: grant, run: id, title: label} = actual;
      result = (await api('capture/submit', {key, email, assignment: grant, run: id, title: label})).submitted;
    } else {
      output.write(usage + '\n');
      return ['help', '--help'].includes(command) ? 0 : 1;
    }
    output.write(JSON.stringify(result, null, 2) + '\n');
    return 0;
  } catch (error) {
    errors.write(error.message + '\n');
    return 1;
  }
}

module.exports = {runInvestment, usage};
