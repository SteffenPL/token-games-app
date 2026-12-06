const { randomUUID } = require('node:crypto');

class RoundError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function createRoundReview({ meter, submitRound, accountEmail }) {
  let review;
  let preparing = null;
  let sending = false;

  function start() {
    if ((preparing && preparing === meter.state()) || sending) throw new RoundError('Wait for the current round action.', 409);
    return meter.start();
  }

  function state() {
    if (review?.capture !== meter.state()) return null;
    return {
      key: review.key, capture: review.capture, extras: review.extras, total: review.total,
      assignment: review.attempt?.payload.assignment, run: review.attempt?.payload.run || review.capture.arenaRun,
      steps: review.extras.length ? undefined : review.capture.steps,
      title: review.attempt?.payload.title, email: review.attempt?.email, submitted: review.submitted,
    };
  }

  async function prepare(ids) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id || id.startsWith('-'))) {
      throw new RoundError('Select valid local sessions.');
    }
    if (!meter.state()) throw new RoundError('Start a capture first.');
    if ((preparing && preparing === meter.state()) || sending) throw new RoundError('Wait for the current round action.', 409);

    const selection = [...new Set(ids)].sort();
    if (state() && (review.attempt || JSON.stringify(review.ids) === JSON.stringify(selection))) return state();

    const capture = meter.stop();
    preparing = capture;
    try {
      await meter.sample();
      const extras = await meter.preStart(selection, capture.startedAt);
      if (capture !== meter.state()) throw new RoundError('The active capture changed. Review it again.', 409);

      const parts = capture.sessionsOnly ? extras : [capture.result, ...extras];
      const measured = parts.filter(part => part.microdollars !== null);
      const total = {
        microdollars: measured.length ? measured.reduce((sum, part) => sum + part.microdollars, 0) : null,
        status: !measured.length ? 'unavailable' : !capture.sessionsOnly && parts.every(part => part.status === 'available') ? 'available' : 'partial',
      };
      if (capture.result.decisions) {
        total.nanodollars = measured.length ? measured.reduce((sum, part) =>
          sum + (part.nanodollars ?? part.microdollars * 1000), 0) : null;
        if (total.nanodollars !== null) total.microdollars = total.nanodollars / 1000;
      }
      const amount = total.nanodollars ?? total.microdollars;
      if (amount !== null && (!Number.isSafeInteger(amount) || amount < 0)) {
        throw new RoundError('AgentsView returned an invalid round total.', 503);
      }
      review = { key: randomUUID(), capture, ids: selection, extras, total };
      return state();
    } finally {
      if (preparing === capture) preparing = null;
    }
  }

  async function submit({ key, title, email, assignment, run, receipt }) {
    if ((preparing && preparing === meter.state()) || sending) throw new RoundError('Wait for the current round action.', 409);
    if (!state() || review.key !== key) throw new RoundError('Review the current round before submitting.', 409);
    if (review.capture.arenaRun && run !== review.capture.arenaRun)
      throw new RoundError('This capture belongs to a different investment game.', 409);
    if (review.total.microdollars === null) throw new RoundError('There is no metered amount to submit.');
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 512) {
      throw new RoundError('Enter a round title of up to 512 characters.');
    }
    if (!accountEmail() || email !== accountEmail() || (review.attempt && review.attempt.email !== email)) {
      throw new RoundError('Sign in to the account shown in the round review and confirm again.', 401);
    }
    const nanos = review.total.nanodollars;
    const amountUsd = nanos != null && nanos % 1000 !== 0
      ? String(nanos).padStart(10, '0').replace(/(.{9})$/, '.$1')
      : String(review.total.microdollars).padStart(7, '0').replace(/(.{6})$/, '.$1');
    const payload = {
      key, title: title.trim(),
      amount_usd: amountUsd,
      coverage: review.total.status === 'available' ? 'complete' : 'partial',
    };
    const handoff = receipt !== undefined;
    if (handoff && (typeof receipt !== 'string' || !receipt || receipt.length > 4096 ||
        typeof run !== 'string' || !run)) throw new RoundError('Open this completed game from its stats page.');
    if (handoff && assignment == null) {
      payload.run = run;
      if (state().steps) payload.steps = state().steps;
    } else if (assignment !== undefined || run !== undefined) {
      if (typeof assignment !== 'string' || !assignment || typeof run !== 'string' || !run)
        throw new RoundError('Choose an assignment and completed run.');
      Object.assign(payload, {assignment, run});
      if (state().steps) payload.steps = state().steps;
    }
    if (review.attempt && (review.attempt.handoff !== handoff || JSON.stringify(payload) !== JSON.stringify(review.attempt.payload))) {
      throw new RoundError('Retry with the original title and run selection.', 409);
    }
    if (review.submitted) return state();
    const current = review;
    current.attempt ??= { email, payload, handoff };
    sending = true;
    try {
      current.submitted = await submitRound(handoff ? {...current.attempt.payload, receipt} : current.attempt.payload);
      return state();
    } finally {
      sending = false;
    }
  }

  return { state, start, prepare, submit };
}

// A participant who did not start the meter can explicitly select earlier sessions.
// Keep this review separate so it never stops or overwrites an active laptop capture.
function createSessionReview({preStart, submitRound, accountEmail, now = () => new Date()}) {
  const cutoff = now().toISOString();
  const capture = {sessionsOnly:true, startedAt:cutoff, stoppedAt:cutoff, finalized:true, result:{}};
  return createRoundReview({meter:{state:() => capture, stop:() => capture, sample:async () => {}, preStart},
    submitRound, accountEmail});
}

module.exports = { createRoundReview, createSessionReview, RoundError };
