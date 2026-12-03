const test = require('node:test');
const assert = require('node:assert/strict');
const { createMeter } = require('./meter');
const { createRoundReview } = require('./round');

test('review freezes the same capture as Stop and adds unique own usage strictly before Start', async () => {
  let time = Date.parse('2026-01-01T00:00:01.100Z');
  let syncs = 0;
  const before = '2026-01-01T00:00:01.099Z';
  const row = (timestamp, microdollars, has_cost = true, subagent_session_id) => ({
    timestamp, cost: { microdollars }, has_cost, subagent_session_id,
  });
  const meter = createMeter(async args => {
    if (args[0] === 'report') {
      assert.equal(args[args.indexOf('--from') + 1], '2026-01-01T00:00:01.100Z');
      assert.equal(args[args.indexOf('--to') + 1], '2026-01-01T00:00:03.000Z');
      return { totals: { cost: { microdollars: 500 }, sessions: 2 } };
    }
    assert.deepEqual(args, ['session', 'usage-batch', '--own-only', '--no-sync', '--json', 'parent', 'worker']);
    return { results: [
      { requested_id: 'parent', exit_code: 0, usage: { session_id: 'parent', breakdown: [
        row(before, 100), row(before, 0, false), row(before, 200, true, 'worker'),
        row('2026-01-01T00:00:01.100Z', 500), row('2026-01-01T00:00:07.000Z', 900),
      ] } },
      { requested_id: 'worker', exit_code: 0, usage: { session_id: 'worker', breakdown: [row(before, 200)] } },
    ] };
  }, () => new Date(time), async () => { syncs++; });
  const outbound = [];
  let email = null;
  const rounds = createRoundReview({
    meter, accountEmail: () => email,
    submitRound: async value => {
      outbound.push(value);
      if (outbound.length === 1) throw new Error('Response lost');
      return { id: 8 };
    },
  });

  rounds.start();
  time += 1500;
  const preparing = rounds.prepare(['worker', 'parent', 'parent']);
  assert.equal(meter.stop().stoppedAt, '2026-01-01T00:00:03.000Z');
  time += 9000;
  const reviewed = await preparing;
  assert.equal(syncs, 1);
  assert.deepEqual(reviewed.extras, [
    { id: 'parent', microdollars: 100, status: 'partial' },
    { id: 'worker', microdollars: 200, status: 'available' },
  ]);
  assert.deepEqual(reviewed.total, { microdollars: 800, status: 'partial' });
  assert.deepEqual(await rounds.prepare(['parent', 'worker']), reviewed);
  assert.deepEqual(outbound, []);

  const attempt = { key: reviewed.key, title: '  Demo  ', email: 'owner@example.com' };
  await assert.rejects(rounds.submit(attempt), { status: 401 });
  email = attempt.email;
  await assert.rejects(rounds.submit(attempt), /Response lost/);
  await assert.rejects(rounds.submit({ ...attempt, title: 'Different title' }), { status: 409 });
  email = 'other@example.com';
  await assert.rejects(rounds.submit({ ...attempt, email }), { status: 401 });
  email = attempt.email;
  assert.deepEqual((await rounds.submit(attempt)).submitted, { id: 8 });
  assert.deepEqual((await rounds.submit(attempt)).submitted, { id: 8 });
  const payload = { key: reviewed.key, title: 'Demo', amount_usd: '0.000800', coverage: 'partial' };
  assert.deepEqual(outbound, [payload, payload]);
});

test('reviewing a stopped capture keeps its cutoff and blocks submission of an unavailable total', async () => {
  let time = new Date('2026-01-01T00:00:00Z');
  const meter = createMeter(async () => ({ totals: { cost: { microdollars: 0 }, sessions: 1 } }),
    () => time, async () => {});
  const rounds = createRoundReview({
    meter, accountEmail: () => 'owner@example.com',
    submitRound: () => assert.fail('Unavailable totals must not be sent'),
  });
  rounds.start();
  time = new Date('2026-01-01T00:00:01Z');
  const snapshot = meter.stop();
  time = new Date('2026-01-01T00:00:05Z');
  const review = await rounds.prepare([]);
  assert.equal(review.capture, snapshot);
  assert.equal(review.capture.result.asOf, '2026-01-01T00:00:01.000Z');
  assert.deepEqual(review.total, { microdollars: null, status: 'unavailable' });
  await assert.rejects(rounds.submit({ key: review.key, title: 'Demo' }), /no metered amount/);
  rounds.start();
  assert.equal(rounds.state(), null);
});

test('pre-Start extras count Claude echoes once and retain independent simultaneous requests', async () => {
  const timestamp = '2026-01-01T00:00:00Z';
  const usage = (id, count) => ({
    requested_id: id, exit_code: 0, usage: {
      session_id: id, agent: 'claude',
      breakdown: Array.from({length: count}, (_, ordinal) => ({
        timestamp, source: 'message', message_ordinal: ordinal, model: 'same-model',
        output_tokens: 123, cost: { microdollars: 100 }, has_cost: true,
      })),
    },
  });
  const message = (session_id, ordinal, source_uuid, claude_message_id, claude_request_id) =>
    ({ session_id, ordinal, source_uuid, claude_message_id, claude_request_id });
  const messages = {
    parent: [message('parent', 0, 'source-0', 'message-0', 'request-0'),
      message('parent', 1, 'source-1')],
    worker: [
      message('worker', 0, 'echo-source-0', 'message-0', 'request-0'),
      message('worker', 1, 'source-1'),
      message('worker', 2, 'source-2', 'message-0', 'request-2'),
    ],
    unknown: [message('unknown', 0, 'source-3'), message('unknown', 1)],
  };
  const meter = createMeter(async args => args[1] === 'usage-batch'
    ? { results: [usage('parent', 2), usage('worker', 3), usage('unknown', 2)] }
    : { messages: messages[args[2]] });
  assert.deepEqual(await meter.preStart(['parent', 'worker', 'unknown'], '2026-01-01T00:00:01Z'), [
    { id: 'parent', microdollars: 200, status: 'available' },
    { id: 'worker', microdollars: 100, status: 'available' },
    { id: 'unknown', microdollars: 100, status: 'partial' },
  ]);
});

test('a frozen capture counts worker echoes across Start once and preserves partial identity coverage', async t => {
  for (const missingIdentity of [false, true]) {
    await t.test(missingIdentity ? 'unidentified worker request' : 'identified worker request', async () => {
      let time = new Date('2026-01-01T00:00:01Z');
      let windowReads = 0;
      const before = '2026-01-01T00:00:00.999Z';
      const inside = '2026-01-01T00:00:01.000Z';
      const after = '2026-01-01T00:00:02.000Z';
      const cost = microdollars => ({ microdollars });
      const message = (ordinal, timestamp) => ({ timestamp, message_ordinal: ordinal, source: 'message',
        has_cost: true, cost: cost(100) });
      const usage = {
        worker: [message(0, inside), message(1, after)],
        parent: [message(0, before), message(1, before)],
      };
      const workerMessages = [{ session_id: 'worker', ordinal: 0, claude_message_id: 'm',
        claude_request_id: missingIdentity ? undefined : 'echo' }];
      const parentMessages = ['echo', 'independent'].map((request, ordinal) => ({
        session_id: 'parent', ordinal, claude_message_id: 'm', claude_request_id: request,
      }));
      const meter = createMeter(async args => {
        if (args[0] === 'report') {
          windowReads++;
          return { totals: { sessions: 1, cost: cost(100) },
            by_session: [{ session_id: 'worker', agent: 'claude', cost: cost(100) }] };
        }
        if (args[1] === 'messages') return { messages: args[2] === 'worker' ? workerMessages : parentMessages };
        const id = args.at(-1);
        return { results: [{ requested_id: id, exit_code: 0, usage: {
          session_id: id, agent: 'claude', breakdown: usage[id],
        } }] };
      }, () => time, async () => {});
      const rounds = createRoundReview({ meter });
      rounds.start();
      time = new Date(after);
      meter.stop();
      const frozen = await meter.sample();
      workerMessages[0].claude_request_id = 'changed-after-stop';

      const review = await rounds.prepare(['parent']);
      assert.deepEqual(review.total, missingIdentity ? { microdollars: 100, status: 'partial' }
        : { microdollars: 200, status: 'available' });
      assert.deepEqual(review.extras, [missingIdentity ? { id: 'parent', microdollars: null, status: 'unavailable' }
        : { id: 'parent', microdollars: 100, status: 'available' }]);
      assert.equal(review.capture, frozen);
      assert.equal(review.capture.result.microdollars, 100);
      assert.equal(windowReads, 1);
    });
  }
});
