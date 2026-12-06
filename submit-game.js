'use strict';

async function submitGame(run, {api, env, fetchRequest}) {
  if (!/^[a-f0-9]{32}$/.test(run)) throw new Error('Supply the Game ID from the agent prompt.');
  const capture = await api('capture');
  if (!capture?.stoppedAt || !capture.finalized) throw new Error('Finish tg capture stop first.');
  const {email} = await api('uploads/status');
  if (!email) throw new Error('Sign in on the local Token Games app.');
  const review = await api('capture/review', {ids: [], stoppedCapture: capture.startedAt});
  if (review.capture.startedAt !== capture.startedAt || review.extras.length || review.capture.sessionsOnly)
    throw new Error('This game requires a laptop-wide capture without selected sessions.');
  if (review.total.microdollars == null) throw new Error('No measured spend to submit.');
  if (review.run && review.run !== run) throw new Error('This capture belongs to another game.');
  if (review.submitted && review.email === email) return review.submitted;

  const practice = env.ARENA_PRACTICE_SCENARIO;
  if (practice && !['practice-harbor', 'practice-grid'].includes(practice))
    throw new Error('Use the practice scenario from the game prompt.');
  const token = practice ? env.ARENA_PRACTICE_SESSION : env.ARENA_SCENARIO_TOKEN;
  if (!token) throw new Error(practice ? 'Set ARENA_PRACTICE_SESSION from the game prompt.' :
    'Set ARENA_SCENARIO_TOKEN for a final, or ARENA_PRACTICE_SCENARIO and ARENA_PRACTICE_SESSION for practice.');
  const attempt = Number(env.ARENA_PRACTICE_ATTEMPT || 1);
  if (practice && (!Number.isSafeInteger(attempt) || attempt < 1 || attempt > 10000))
    throw new Error('Use the practice attempt number from the game prompt.');
  const path = (practice ? '/practice/' + practice : '') + '/runs/' + run + '/cost-handoff';
  const response = await fetchRequest('https://investment-game.exe.xyz' + path, {
    method: 'POST', redirect: 'error',
    headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
    body: JSON.stringify(practice ? {attempt} : {}),
  });
  if (!response.ok) throw new Error('Arena declined the completed game handoff (HTTP ' + response.status + ').');
  const handoff = await response.json();
  if (handoff.run !== run || !handoff.receipt) throw new Error('Arena returned an invalid game receipt.');
  const target = await api('uploads/game-cost', {receipt: handoff.receipt});
  if (target.run !== run) throw new Error('The signed receipt identifies another game.');
  const result = await api('capture/submit', {key: review.key, email, run, assignment: target.assignment,
    title: review.title || target.label, receipt: handoff.receipt});
  return result.submitted;
}

module.exports = {submitGame};
