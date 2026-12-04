const assert = require('node:assert/strict');
const { mkdtemp, readdir, readFile, rm, stat } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const decisionUsage = require('./decision-usage');
const { createMeter } = require('./meter');
const { createRoundReview } = require('./round');

async function receiptStore(t) {
  const directory = await mkdtemp(join(tmpdir(), 'token-games-receipts-'));
  const previousMultiplier = process.env.TOKEN_GAMES_DECISION_MULTIPLIER;
  process.env.TOKEN_GAMES_DECISION_MULTIPLIER = '3';
  t.after(async () => {
    if (previousMultiplier === undefined) delete process.env.TOKEN_GAMES_DECISION_MULTIPLIER;
    else process.env.TOKEN_GAMES_DECISION_MULTIPLIER = previousMultiplier;
    await rm(directory, { recursive: true, force: true });
  });
  const receipts = join(directory, 'receipts');
  return {
    directory: receipts,
    writeReceipt: receipt => decisionUsage.writeReceipt(receipt, receipts),
    readDecisionUsage: decisionUsage.createDecisionUsageReader(receipts),
  };
}

test('private receipts are atomic per ID, count the half-open window and preserve missing usage', async t => {
  const { directory, readDecisionUsage, writeReceipt } = await receiptStore(t);
  const start = '2026-01-01T00:00:01.000Z';
  const end = '2026-01-01T00:00:02.000Z';
  const first = {
    id: 'private request id', completedAt: start, model: 'clef-flash',
    decisions: 2, inputTokens: 2, outputTokens: 100, prompt: 'private prompt', apiKey: 'private key',
  };
  assert.deepEqual((await Promise.all([writeReceipt(first), writeReceipt(first)])).sort(), [false, true]);
  const [filename] = await readdir(directory);
  const path = join(directory, filename);
  const receipt = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(Object.keys(receipt).sort(), [
    'completedAt', 'decisions', 'inputTokens', 'model', 'nanodollars', 'outputTokens', 'rateVersion', 'requestId',
  ]);
  assert.notEqual(receipt.requestId, first.id);
  assert.equal(receipt.rateVersion, 1);
  if (process.platform !== 'win32') {
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  }

  await writeReceipt({ ...first, id: 'second', model: 'djev', decisions: 1, inputTokens: 3 });
  await writeReceipt({ ...first, id: 'missing', inputTokens: null, outputTokens: null });
  await writeReceipt({ ...first, id: 'missing output', inputTokens: 1, outputTokens: null });
  await writeReceipt({ ...first, id: 'excluded', completedAt: end });
  assert.deepEqual(await readDecisionUsage(start, end), {
    requests: 4, count: 7, inputTokens: 6, outputTokens: 200, unknownRequests: 2,
    multiplier: 3, nanodollars: 219, gameFeeNanodollars: 657,
  });
});

test('unpriced System One models preserve token usage without estimating a price', async t => {
  const { readDecisionUsage, writeReceipt } = await receiptStore(t);
  const start = '2026-01-01T00:00:01.000Z';
  const end = '2026-01-01T00:00:02.000Z';
  for (const model of ['clairic-flash', 'pplx-decider-v1.3']) {
    await writeReceipt({
      id: model, completedAt: start, model, decisions: 2, inputTokens: 10, outputTokens: 5,
    });
  }
  assert.deepEqual(await readDecisionUsage(start, end), {
    requests: 2, count: 4, inputTokens: 20, outputTokens: 10, unknownRequests: 2,
    multiplier: 3, nanodollars: null, gameFeeNanodollars: null,
  });
});

test('round submission retains nanodollar provider estimates while AgentsView is unavailable', async t => {
  const { readDecisionUsage, writeReceipt } = await receiptStore(t);
  let time = new Date('2026-01-01T00:00:00.100Z');
  const unavailable = async () => { throw new Error('AgentsView unavailable'); };
  const meter = createMeter(unavailable, () => time, unavailable, readDecisionUsage);
  const submitted = [];
  const rounds = createRoundReview({
    meter, accountEmail: () => 'owner@example.com',
    submitRound: async payload => submitted.push(payload),
  });
  rounds.start();
  await writeReceipt({
    id: 'sample', completedAt: '2026-01-01T00:00:00.200Z', model: 'clef-flash',
    decisions: 1, inputTokens: 1, outputTokens: 2,
  });
  time = new Date('2026-01-01T00:00:01.000Z');
  assert.equal((await meter.sample()).result.nanodollars, 38);
  assert.equal((await meter.sample()).result.decisions.requests, 1);
  const review = await rounds.prepare([]);
  assert.equal(review.capture.result.agentsViewMicrodollars, null);
  assert.equal(review.capture.result.decisions.gameFeeNanodollars, 114);
  assert.deepEqual(review.total, { microdollars: 0.038, nanodollars: 38, status: 'partial' });
  await rounds.submit({ key: review.key, title: 'Demo', email: 'owner@example.com' });
  assert.equal(submitted[0].amount_usd, '0.000000038');
});

test('adjacent captures keep the previous receipt cutoff when Stop rounds up', async t => {
  const { readDecisionUsage, writeReceipt } = await receiptStore(t);
  let time = new Date('2026-01-01T00:00:00.100Z');
  const meter = createMeter(async () => ({ totals: { cost: { microdollars: 0 }, sessions: 0 } }),
    () => time, async () => {}, readDecisionUsage);
  meter.start();
  await writeReceipt({
    id: 'first', completedAt: '2026-01-01T00:00:00.600Z', model: 'djev',
    decisions: 1, inputTokens: 1, outputTokens: 0,
  });
  await writeReceipt({
    id: 'at cutoff', completedAt: '2026-01-01T00:00:01.000Z', model: 'djev',
    decisions: 1, inputTokens: 2, outputTokens: 0,
  });
  time = new Date('2026-01-01T00:00:00.999Z');
  meter.stop();
  assert.equal((await meter.sample()).result.nanodollars, 35);
  meter.start();
  time = new Date('2026-01-01T00:00:02.000Z');
  assert.equal((await meter.sample()).result.nanodollars, 70);
});

test('a decision capture keeps an AgentsView subtotal when coverage checks fail', async t => {
  const { readDecisionUsage, writeReceipt } = await receiptStore(t);
  let time = new Date('2026-01-01T00:00:01.000Z');
  const meter = createMeter(async args => {
    if (args[0] === 'report') {
      return { totals: { cost: { microdollars: 500 }, sessions: 2 },
        by_session: [{ session_id: 'unmeasured', cost: { microdollars: 0 } }] };
    }
    if (args.includes('unmeasured')) throw new Error('Coverage check unavailable');
    return { results: [{ requested_id: 'extra', exit_code: 0, usage: {
      session_id: 'extra', breakdown: [
        { timestamp: '2026-01-01T00:00:00.500Z', source: 'message', has_cost: true, cost: { microdollars: 100 } },
        { timestamp: '2026-01-01T00:00:00.500Z', has_cost: true, cost: { microdollars: 200 } },
      ],
    } }] };
  }, () => time, async () => {}, readDecisionUsage);
  const rounds = createRoundReview({ meter });

  rounds.start();
  await writeReceipt({
    id: 'priced input', completedAt: '2026-01-01T00:00:01.500Z', model: 'djev',
    decisions: 1, inputTokens: 1,
  });
  time = new Date('2026-01-01T00:00:02.000Z');

  const review = await rounds.prepare(['extra']);
  assert.equal(review.capture.result.agentsViewMicrodollars, 500);
  assert.equal(review.capture.result.decisions.unknownRequests, 1);
  assert.deepEqual(review.extras, [{ id: 'extra', microdollars: 200, status: 'partial' }]);
  assert.deepEqual(review.total, { microdollars: 700.035, nanodollars: 700035, status: 'partial' });
});

test('an empty round can stop and restart when AgentsView is missing', async () => {
  let time = new Date('2026-01-01T00:00:00Z');
  const offline = async () => { throw Object.assign(new Error('offline'), {code:'AGENTSVIEW_OFFLINE'}); };
  const meter = createMeter(offline, () => time, offline, async () => null);
  meter.start();
  time = new Date('2026-01-01T00:00:01Z');
  meter.stop();
  assert.equal((await meter.sample()).result.status, 'unavailable');
  assert.equal(meter.state().finalized, true);
  assert.equal(meter.start().stoppedAt, null);
});
