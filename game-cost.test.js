const test = require('node:test');
const assert = require('node:assert/strict');
const {createSessionReview} = require('./round');

test('selected session review stays local until confirmation and binds the cost to the reviewed attempt', async () => {
  const owner = 'participant@example.test';
  let email = owner;
  const sent = [];
  const rounds = createSessionReview({
    accountEmail:() => email,
    now:() => new Date('2026-01-05T00:00:00Z'),
    preStart:async (ids, until) => {
      assert.equal(until, '2026-01-05T00:00:00.000Z');
      return ids.map(id => ({id, microdollars:1500, status:'available'}));
    },
    submitRound:async body => {
      sent.push(body);
      if (sent.length === 1) throw new Error('Handoff expired');
      return {id:10, stats_url:'https://arena.example/stats'};
    },
  });
  const empty = await rounds.prepare([]);
  assert.equal(empty.total.microdollars, null);
  const reviewed = await rounds.prepare(['private-session', 'private-session']);
  assert.equal(reviewed.capture.sessionsOnly, true);
  assert.deepEqual(reviewed.total, {microdollars:1500, status:'partial'});
  assert.equal(sent.length, 0);
  const intent = {key:reviewed.key, title:'Reviewed practice', run:'second-practice', email};
  await assert.rejects(rounds.submit({...intent, receipt:'receipt-one'}), /Handoff expired/);
  assert.deepEqual(sent[0], {key:reviewed.key, title:'Reviewed practice', run:'second-practice',
    amount_usd:'0.001500', coverage:'partial', receipt:'receipt-one'});
  assert.ok(!JSON.stringify(rounds.state()).includes('receipt-one'));
  await assert.rejects(rounds.submit({...intent, run:'first-practice', receipt:'new-receipt'}), {status:409});
  email = 'different@example.test';
  await assert.rejects(rounds.submit({...intent, receipt:'new-receipt'}), {status:401});
  email = owner;
  const result = await rounds.submit({...intent, receipt:'new-receipt'});
  assert.equal(result.submitted.id, 10);
  assert.deepEqual(sent[1], {...sent[0], receipt:'new-receipt'});
  assert.equal((await rounds.submit({...intent, receipt:'new-receipt'})).submitted.id, 10);
  assert.equal(sent.length, 2);
});
