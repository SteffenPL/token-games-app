const test = require('node:test');
const assert = require('node:assert/strict');
const { createMeter, sessionCost, roundCost, listSessions } = require('./meter');

const price = microdollars => ({ microdollars });
const fixture = (microdollars, resolutions, sessions = 1) => ({
  totals: { cost: price(microdollars), sessions },
  pricing: { models: { fixture: { resolutions } } },
});
const unknown = { matched_pattern: null, cost_source: 'computed' };
const priced = { matched_pattern: 'synthetic-model', cost_source: 'computed' };

test('session estimates distinguish unpriced spend, measured zero and known fees', () => {
  const result = usage => sessionCost({ exit_code: 0, usage });
  assert.deepEqual(result({ has_cost: true, cost: price(0) }), { microdollars: 0, status: 'available' });
  assert.deepEqual(result({ breakdown: [{ has_cost: false, cost: price(0) }] }),
    { microdollars: null, status: 'unavailable' });
  assert.deepEqual(result({ breakdown: [{ has_cost: true, cost: price(8100) },
    { has_cost: false, cost: price(300) }] }), { microdollars: 8400, status: 'partial' });
  assert.equal(result({ has_cost: true, cost: price(0), capture_coverage: {uncaptured_turns: 1} }).status, 'partial');
});

test('round estimates use aggregate cost once, preserve known zero, and surface missing pricing', () => {
  assert.equal(roundCost(fixture(90000, [priced, unknown])).status, 'partial');
  assert.equal(roundCost(fixture(0, [unknown])).microdollars, null);
  assert.equal(roundCost(fixture(0, [{ matched_pattern: null, cost_source: 'reported' }])).status, 'available');
  assert.equal(roundCost(fixture(0, [], 0)).microdollars, 0);
  assert.equal(roundCost(fixture(0, [])).microdollars, null);
});

test('a capture includes LunaRoute Claude Code and Codex model usage from AgentsView', async () => {
  const start = new Date('2026-01-01T00:00:00.100Z');
  let time = new Date(start);
  const sessions = [
    { id: 'claude-lunaroute', agent: 'claude', model: 'glm-5.3-flash', cost: 1234 },
    { id: 'codex-lunaroute', agent: 'codex', model: 'glm-5.3', cost: 2345 },
  ];
  const observed = [];
  const total = sessions.reduce((sum, session) => sum + session.cost, 0);
  const read = async args => {
    if (args[0] === 'report') return {
      totals: { sessions: sessions.length, cost: price(total) },
      pricing: { models: { lunaroute: { resolutions: [
        { matched_pattern: 'glm-5.3-flash', cost_source: 'reported' },
        { matched_pattern: 'glm-5.3', cost_source: 'reported' },
      ] } } },
      by_session: sessions.map(({ id, agent, cost }) => ({ session_id: id, agent, cost: price(cost) })),
    };
    if (args[0] === 'session' && args[1] === 'usage-batch') {
      const ids = args.slice(args.indexOf('--json') + 1);
      observed.push(...ids);
      return { results: sessions.filter(session => ids.includes(session.id)).map(session => ({
        requested_id: session.id, exit_code: 0, usage: {
          session_id: session.id, agent: session.agent, has_cost: true, cost: price(session.cost),
          breakdown: [{ timestamp: '2026-01-01T00:00:01.000Z', source: 'model', model: session.model,
            provider: 'LunaRoute', has_cost: true, cost: price(session.cost) }],
        },
      })) };
    }
    assert.fail(`Unexpected AgentsView request: ${args.join(' ')}`);
  };
  const meter = createMeter(read, () => time, async () => {}, async () => null);
  meter.start();
  time = new Date('2026-01-01T00:00:02.000Z');
  meter.stop();
  const capture = await meter.sample();
  assert.deepEqual(observed.sort(), ['claude-lunaroute', 'codex-lunaroute']);
  assert.equal(capture.result.microdollars, total);
  assert.equal(capture.result.status, 'available');
});

test('discovery repeats local machine, worker, and background filters on every page', async () => {
  const calls = [];
  const rows = await listSessions(async args => {
    calls.push(args);
    return calls.length === 1 ? { sessions: [{id: 'a'}], total: 2, next_cursor: 'next' }
      : { sessions: [{id: 'b'}], total: 2 };
  });
  assert.equal(rows.length, 2);
  for (const args of calls) {
    assert.equal(args[args.indexOf('--machine') + 1], 'local');
    for (const flag of ['--include-one-shot', '--include-children', '--include-automated']) assert.ok(args.includes(flag));
  }
  assert.equal(calls[1].at(-1), 'next');
});

test('Stop fixes the end during a live read, retries failures, and freezes the final estimate', async () => {
  let completeLive;
  let activityReads = 0;
  const start = new Date('2026-01-01T00:00:00Z');
  let time = start.getTime();
  const ends = [];
  const meter = createMeter(async args => {
    if (args[0] === 'source') return;
    ends.push(args[args.indexOf('--to') + 1]);
    ++activityReads;
    if (activityReads === 1) return new Promise(resolve => { completeLive = resolve; });
    if (activityReads === 2) throw new Error('temporary failure');
    return fixture(90000, [priced]);
  }, () => new Date(time), async () => {});
  meter.start();
  time += 1000;
  const live = meter.sample();
  time += 1200;
  const end = meter.stop().stoppedAt;
  completeLive(fixture(2, [priced]));
  await live;
  assert.equal(meter.state().result, null);
  await assert.rejects(meter.sample());
  time += 50000;
  const final = await meter.sample();
  assert.equal(final.result.asOf, end);
  assert.equal(final.result.microdollars, 90000);
  assert.equal((await meter.sample()).result.microdollars, 90000);
  assert.equal(activityReads, 3);
  assert.equal(ends[1], ends[2]);
});

test('coverage finds an unmetered contributor beyond the first report page', async () => {
  let pageReads = 0;
  const zero = { session_id: 'free', cost: price(0) };
  const paidAndFree = { ...fixture(90000, [priced], 3), by_session: [zero], report_id: 'g1', sessions_next_cursor: 'p2' };
  const timeline = Date.parse('2026-01-01T00:00:00Z');
  let now = timeline;
  const meter = createMeter(async args => {
    if (args[0] === 'session') {
      const id = args.at(-1);
      return { results: [{ requested_id: id, usage: {breakdown: id === 'free'
        ? [{ has_cost: true, timestamp: '2026-01-01T00:00:01.123Z' }] : []} }] };
    }
    if (args.includes('--sessions-cursor')) {
      assert.ok(args.includes('g1'));
      pageReads++;
      return { by_session: [{session_id: 'unmetered', cost: price(0)}] };
    }
    return paidAndFree;
  }, () => new Date(now), async () => {});
  meter.start();
  now += 2000;
  meter.stop();
  const {result} = await meter.sample();
  assert.equal(pageReads, 1);
  assert.equal(result.microdollars, 90000);
  assert.equal(result.status, 'partial');
});

test('refresh streams the first batch before the last finishes and shares in-flight discovery', async () => {
  const keys = Array.from({length: 13}, (_, n) => 'id-' + n);
  let complete;
  let pending;
  const startedLast = new Promise(resolve => { pending = resolve; });
  const meter = createMeter(async args => {
    if (args[1] === 'list') return {sessions: keys.map(id => ({id})), total: keys.length};
    const ids = args.filter(arg => keys.includes(arg));
    if (ids.length === 1) {
      pending();
      await new Promise(resolve => {complete = resolve;});
    }
    return {results: ids.map(id => ({requested_id: id, exit_code: 0, usage: {has_cost: true, cost: price(2)}}))};
  }, () => new Date(), async () => {});
  const delivered = [];
  const first = meter.refresh(event => delivered.push([event.type, event.rows.length]));
  await startedLast;
  assert.deepEqual(delivered, [['sessions', 13], ['costs', 12]]);
  const catchup = [];
  const second = meter.refresh(event => catchup.push([event.type, event.rows.length]));
  assert.deepEqual(delivered, catchup);
  complete();
  await Promise.all([first, second]);
  assert.deepEqual(catchup.at(-1), ['costs', 1]);
});

test('cancel during final scan lets a new capture start before the scan returns', async () => {
  let time = 1000;
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const meter = createMeter(async () => fixture(0, [], 0), () => new Date(time), () => pending, async () => null);
  const first = meter.start();
  time = 2000;
  meter.stop();
  const finalScan = meter.sample();
  assert.throws(() => meter.cancel('stale', first.stoppedAt));
  meter.cancel(first.startedAt, first.stoppedAt);
  assert.equal(meter.state(), null);
  const next = meter.start();
  release();
  await finalScan;
  assert.equal(meter.state(), next);
  assert.equal(next.result, null);
  assert.equal(next.stoppedAt, null);
});
