const test = require('node:test');
const assert = require('node:assert/strict');
const { bounds, activeInRange } = require('./activity-dates');

test('inclusive local start and exclusive next midnight across daylight saving time', async () => {
  const range = bounds({from:'2026-03-08T00:00:00-05:00',to:'2026-03-09T00:00:00-04:00'});
  assert.equal(range.to - range.from, 23 * 3600000);
  const row = {started_at:'2026-03-06T18:00:00Z', ended_at:'2026-03-08T05:00:00Z'};
  assert.equal(await activeInRange(row, range), true);
  row.started_at = row.ended_at = '2026-03-09T04:00:00Z';
  assert.equal(await activeInRange(row, range), false);
});

test('a resumed session matches an intermediate day only when activity was recorded', async () => {
  const range = bounds({from:'2026-02-02T00:00:00Z',to:'2026-02-03T00:00:00Z'});
  const row = {id:'test',started_at:'2026-02-01',ended_at:'2026-02-05',message_count:2};
  const read = timestamp => async () => ({messages:[{timestamp}, {timestamp:row.ended_at}]});
  assert.equal(await activeInRange(row, range, read(row.started_at)), false);
  assert.equal(await activeInRange(row, range, read('2026-02-02T14:00Z')), true);
  assert.throws(()=>bounds({from:'bad', to:'bad'}));
});
