'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {submitGame} = require('./submit-game');
const run = 'a'.repeat(32);
const capture = {startedAt:'start', stoppedAt:'stop', finalized:true};
async function rejected(review, expected, current = capture) {
  const api = async path => {
    if (path === 'capture') return current;
    if (path === 'uploads/status') return {email:'player@example.com'};
    if (path === 'capture/review') return {capture, extras:[], total:{microdollars:15}, ...review};
    assert.fail('Unexpected local request');
  };
  await assert.rejects(submitGame(run, {api, env:{}, fetchRequest:assert.fail}), expected);
}
test('submit requires a stopped capture and excludes session selection', async () => {
  await rejected({}, /capture stop/, {startedAt:'start'});
  await rejected({extras:[{id:'other'}]}, /without selected sessions/);
  await rejected({total:{microdollars:null}}, /No measured spend/);
});
test('a stopped capture cannot be attached to a second game', async () => {
  await rejected({run:'b'.repeat(32)}, /another game/);
});
