'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {arenaReading} = require('./game-workspace');

test('settlement cutoffs split measured cost and assign the final tail only after stop', () => {
  const at = second => new Date(Date.UTC(2026,0,1,0,0,second)).toISOString();
  const capture = {result:{microdollars:5000,status:'available',asOf:at(2)}, steps:[
    {at:at(1),amount_usd:'0.002'}, {at:at(21),amount_usd:'0.005'},
  ]};
  const cutoffs = Array.from({length:20}, (_,i) => at(i+1));
  const live = arenaReading(capture,cutoffs);
  assert.deepEqual(live.roundUsd.slice(0,3), [0.002,0,null]);
  capture.finalized = true;
  const stopped = arenaReading(capture,cutoffs);
  assert.equal(stopped.roundUsd[19],0.003);
  assert.equal(stopped.roundUsd.reduce((a,b) => a+b,0),0.005);
  delete capture.steps;
  assert.equal(arenaReading(capture,cutoffs).roundUsd, undefined);
});
