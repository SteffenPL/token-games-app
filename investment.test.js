const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtemp, rm} = require('node:fs/promises');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {createMeter} = require('./meter');
const {writeReceipt, createDecisionUsageReader} = require('./decision-usage');
const {createRoundReview} = require('./round');
const {runInvestment} = require('./investment-cli');
const {Readable} = require('node:stream');

for (const mixed of [false, true]) test('reconciled UTC series with ' + (mixed ? 'both meters' : 'only System One spend'), async t => {
  const dir = await mkdtemp(join(tmpdir(), 'investment-receipts-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const at = '2026-01-01T00:00:01.000Z';
  const later = '2026-01-01T00:00:02.000Z';
  const model = require('./systemone-models.json').find(m => m.inputNanodollars > 0);
  for (const [id, completedAt] of [['1', at], ['2', later]]) {
    await writeReceipt({id, completedAt, model:model.id, decisions:1, inputTokens:1, outputTokens:1}, dir);
  }
  const cost = {microdollars: mixed ? 2 : 0};
  const read = async args => args[0] === 'report'
    ? {totals:{sessions: mixed ? 1 : 0, cost}, by_session: mixed ? [{session_id:'one', cost}] : []}
    : {results:[{requested_id:'one', exit_code:0, usage:{session_id:'one', breakdown:[{timestamp:at, cost, has_cost:true}]}}]};
  let now = new Date('2026-01-01T00:00:00Z');
  const meter = createMeter(read, () => now, async () => {}, createDecisionUsageReader(dir));
  const outbound = [];
  const rounds = createRoundReview({meter, accountEmail: () => 'owner', submitRound: async p => { outbound.push(p); return {id:1}; }});
  rounds.start();
  now = new Date('2026-01-01T00:00:03Z');
  const review = await rounds.prepare([]);
  const request = {key:review.key, email:'owner', assignment:'grant', run:'run', title:'Final'};
  await rounds.submit(request);
  await assert.rejects(rounds.submit({...request, run:'other'}), {status:409});
  const n = model.inputNanodollars;
  const usd = nanos => '0.' + String(nanos).padStart(9, '0');
  assert.deepEqual(outbound[0].steps, [{at, amount_usd:usd(cost.microdollars * 1000 + n)},
    {at:later, amount_usd:usd(cost.microdollars * 1000 + 2*n)}]);
  assert.equal(Number(outbound[0].steps.at(-1).amount_usd), Number(outbound[0].amount_usd));
});

test('orchestrator review is read-only and confirm verifies the reviewed aggregate', async () => {
  let sent;
  const replies = {'uploads/status':{email:'alice'}, 'uploads/investment':{runs:[{assignment:'a',id:'r'}]},
    'capture/review':{key:'k',capture:{startedAt:'start',stoppedAt:'stop'},extras:[],total:{microdollars:10,status:'partial'}},
    'capture/submit':{submitted:{id:1}}};
  let output = '';
  const deps = {output:{write:s => {output+=s;}}, errors:{write() {}}, fetchRequest:async (url, options) => {
    const path = url.split('/api/')[1];
    if (path === 'capture/submit') sent = JSON.parse(options.body);
    return {ok:true, json:async () => replies[path]};
  }};
  assert.equal(await runInvestment(['review','a','r','Demo'],deps),0);
  assert.equal(sent, undefined);
  const reviewed = JSON.parse(output);
  assert.equal(await runInvestment(['submit','--confirm'],{...deps,input:Readable.from([JSON.stringify({...reviewed, amount_usd:'0'})])}),1);
  assert.equal(sent, undefined);
  assert.equal(await runInvestment(['submit','--confirm'],{...deps,input:Readable.from([output])}),0);
  assert.deepEqual(sent,{key:'k',email:'alice',assignment:'a',run:'r',title:'Demo'});
});
