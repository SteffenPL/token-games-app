const { randomUUID } = require('node:crypto');

class RoundError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function createRoundReview({ meter, submitRound, accountEmail }) {
  let review;
  let preparing = false;
  let sending = false;

  function start() {
    if (preparing || sending) throw new RoundError('Wait for the current round action.', 409);
    return meter.start();
  }

  function state() {
    if (review?.capture !== meter.state()) return null;
    return {
      key: review.key, capture: review.capture, extras: review.extras, total: review.total,
      title: review.attempt?.payload.title, email: review.attempt?.email, submitted: review.submitted,
    };
  }

  async function prepare(ids) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id || id.startsWith('-'))) {
      throw new RoundError('Select valid local sessions.');
    }
    if (!meter.state()) throw new RoundError('Start a capture first.');
    if (preparing || sending) throw new RoundError('Wait for the current round action.', 409);

    const selection = [...new Set(ids)].sort();
    if (state() && (review.attempt || JSON.stringify(review.ids) === JSON.stringify(selection))) return state();

    const capture = meter.stop();
    preparing = true;
    try {
      await meter.sample();
      const extras = await meter.preStart(selection, capture.startedAt);
      if (capture !== meter.state()) throw new RoundError('The active capture changed. Review it again.', 409);

      const parts = [capture.result, ...extras];
      const measured = parts.filter(part => part.microdollars !== null);
      const total = {
        microdollars: measured.length ? measured.reduce((sum, part) => sum + part.microdollars, 0) : null,
        status: !measured.length ? 'unavailable' : parts.every(part => part.status === 'available') ? 'available' : 'partial',
      };
      if (total.microdollars !== null && (!Number.isSafeInteger(total.microdollars) || total.microdollars < 0)) {
        throw new RoundError('AgentsView returned an invalid round total.', 503);
      }
      review = { key: randomUUID(), capture, ids: selection, extras, total };
      return state();
    } finally {
      preparing = false;
    }
  }

  async function submit({ key, title, email }) {
    if (preparing || sending) throw new RoundError('Wait for the current round action.', 409);
    if (!state() || review.key !== key) throw new RoundError('Review the current round before submitting.', 409);
    if (review.submitted) return state();
    if (review.total.microdollars === null) throw new RoundError('There is no metered amount to submit.');
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 512) {
      throw new RoundError('Enter a round title of up to 512 characters.');
    }
    if (!accountEmail() || email !== accountEmail() || (review.attempt && review.attempt.email !== email)) {
      throw new RoundError('Sign in to the account shown in the round review and confirm again.', 401);
    }
    const payload = {
      key, title: title.trim(),
      amount_usd: String(review.total.microdollars).padStart(7, '0').replace(/(.{6})$/, '.$1'),
      coverage: review.total.status === 'available' ? 'complete' : 'partial',
    };
    if (review.attempt && payload.title !== review.attempt.payload.title) {
      throw new RoundError('Use the original title when retrying this submission.', 409);
    }
    const current = review;
    current.attempt ??= { email, payload };
    sending = true;
    try {
      current.submitted = await submitRound(current.attempt.payload);
      return state();
    } finally {
      sending = false;
    }
  }

  return { state, start, prepare, submit };
}

module.exports = { createRoundReview, RoundError };
