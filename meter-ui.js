'use strict';

const el = id => document.getElementById(id);
let pagePath;
let meterInitialized = false;

function showPage() {
  // Fragments reach the same home document even on a launcher started before
  // the tabs existed. Continue accepting bookmarks to the original paths.
  const name = location.hash.slice(1);
  const next = location.pathname === '/game-cost' ? '/game-cost' : ['setup', 'agentsview', 'round', 'sessions', 'investment'].includes(name) ? '/' + name
    : ['/setup', '/sessions'].includes(location.pathname) ? location.pathname : '/';
  if (next === pagePath) return;
  pagePath = next;
  const labels = {'/':'Workshop Home', '/setup':'Workspace setup', '/sessions':'Local sessions',
    '/game-cost':'Provide LLM costs', '/round':'Agent Cost Capture', '/investment':'Finals & tokens', '/agentsview':'AgentsView'};
  el('page-heading').textContent = labels[next];
  document.title = labels[next] + ' · Token Games';
  for (const panel of document.querySelectorAll('[data-page]')) panel.hidden = panel.dataset.page !== next;
  if (next === '/game-cost') { openGameCost(); return; }
  if (next === '/investment') refreshFinals();
  if (next === '/round' && !meterInitialized) {
    meterInitialized = true;
    initialize().finally(() => showSetup());
  } else showSetup();
}

const clock = value => new Date(value).toLocaleTimeString();
const dollars = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 4, maximumFractionDigits: 4,
});

const exactDollars = new Intl.NumberFormat('en-US', {minimumFractionDigits: 4, maximumFractionDigits: 9});

function money(row) {
  if (!row || row.microdollars === null) return 'Unavailable';
  const precise = Number.isSafeInteger(row.nanodollars);
  const value = precise ? row.nanodollars / 1e9 : row.microdollars / 1e6;
  const [whole, fraction] = (precise ? exactDollars : dollars).format(value).split('.');
  const amount = document.createElement('span');
  amount.className = 'usd';
  amount.style.setProperty('--usd', value);
  const integer = document.createElement('strong');
  integer.textContent = whole;
  amount.append('$', integer, '.', fraction);
  const result = document.createDocumentFragment();
  result.append(amount);
  if (row.status === 'partial') result.append(' (partial)');
  return result;
}

async function request(path, post = true, body = {}) {
  const options = post ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Request failed. Please retry.'), {status:response.status});
  return data;
}

const sessionValues = new Map();
const costCells = new Map();
let sessionRows = [];
let sessionOffset = 0;
let sessionObserver;

function renderSessionBatch() {
  const body = el('sessions').querySelector('tbody');
  const sentinel = body.querySelector('[data-session-more]');
  const fragment = document.createDocumentFragment();
  sessionRows.slice(sessionOffset, sessionOffset + 50).forEach(row => fragment.append(row));
  body.insertBefore(fragment, sentinel || null);
  sessionOffset += Math.min(50, sessionRows.length - sessionOffset);
  if (sessionOffset >= sessionRows.length) { sentinel?.remove(); sessionObserver?.disconnect(); }
}

function sessionUpdate(event) {
  if (event.type === 'error') throw new Error(event.error);
  if (event.type === 'sessions') {
    sessionObserver?.disconnect();
    sessionRows = [];
    sessionOffset = 0;
    costCells.clear();
    for (const session of event.rows) {
      const row = document.createElement('tr');
      for (const value of [session.title, session.agent, session.project || '—']) {
        row.insertCell().textContent = value;
      }
      row.cells[2].className = 'project';
      const cost = row.insertCell();
      cost.append(sessionValues.has(session.id) ? money(sessionValues.get(session.id)) : 'Reading…');
      costCells.set(session.id, cost);
      sessionRows.push(row);
    }
    for (const key of sessionValues.keys()) {
      if (!costCells.has(key)) sessionValues.delete(key);
    }
    const body = el('sessions').querySelector('tbody');
    body.replaceChildren();
    if (sessionRows.length > 50) {
      const sentinel = document.createElement('tr');
      sentinel.dataset.sessionMore = '';
      const cell = sentinel.insertCell(); cell.colSpan = 4;
      const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary';
      button.textContent = 'Load more sessions'; button.onclick = renderSessionBatch;
      cell.append(button); body.append(sentinel);
      const root = el('session-table-scroll');
      if ('IntersectionObserver' in window) {
        sessionObserver = new IntersectionObserver(entries => {
          if (entries.some(entry => entry.isIntersecting)) renderSessionBatch();
        }, {root, rootMargin:'160px'});
        sessionObserver.observe(sentinel);
      }
    }
    renderSessionBatch();
    el('sessions').hidden = !event.rows.length;
    el('session-status').textContent = 'Refreshing ' + event.rows.length + ' sessions…';
  } else if (event.type === 'costs') {
    for (const value of event.rows) {
      sessionValues.set(value.id, value);
      costCells.get(value.id).replaceChildren(money(value));
    }
  } else if (event.type === 'done') {
    el('session-status').textContent = costCells.size
      ? costCells.size + ' sessions · Updated ' + clock(event.updatedAt)
      : 'No sessions with activity in this date range.';
  }
}

let refreshing = false;
let rangeChanged = false;
const dates = SessionDates.mount(el('session-dates'), () => {
  if (refreshing) rangeChanged = true;
  else refresh();
});
async function refresh() {
  if (pagePath !== '/sessions' || refreshing) return;
  refreshing = true;
  el('refresh').disabled = true;
  el('session-status').textContent = 'Reading sessions and pricing from AgentsView…';
  try {
    const params = new URLSearchParams(dates.range() || {});
    const response = await fetch('/api/sessions/refresh?' + params, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: '{}',
    });
    if (!response.ok) throw new Error('Could not refresh session costs.');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = '';
    let complete = false;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const lines = (pending + chunk.value).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        sessionUpdate(event);
        if (event.type === 'done') complete = true;
      }
    }
    if (!complete) throw new Error('Session refresh was interrupted. Refresh to retry.');
    loadedRange = params.toString();
  } catch (error) {
    el('session-status').textContent = error.message;
  } finally {
    refreshing = false;
    el('refresh').disabled = false;
    if (rangeChanged) { rangeChanged = false; refresh(); }
  }
}

let capture;
let timer;
let generation = 0;
let roundBusy = false;
let review;
let roundEmail;
const roundSessions = new Map();
const roundDates = SessionDates.mount(el('round-dates'), refreshRoundPicker);
let pickerRequest = 0;

async function refreshRoundPicker() {
  if (!el('round-review').open || !el('round-extras').open) return;
  const current = ++pickerRequest;
  el('round-session-picker').replaceChildren();
  el('add-round-sessions').disabled = true;
  el('round-picker-status').textContent = 'Reading local sessions…';
  try {
    const params = new URLSearchParams(roundDates.range() || {});
    const { sessions } = await request('/api/sessions/refresh?' + params);
    if (current !== pickerRequest) return;
    for (const session of sessions) roundSessions.set(session.id, session.title);
    el('round-session-picker').replaceChildren(...sessions.map(session => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = session.id;
      label.append(input, session.title + ' · ', money(session));
      return label;
    }));
    el('add-round-sessions').disabled = !sessions.length;
    el('round-picker-status').textContent = sessions.length ? '' : 'No sessions with activity in this date range.';
    if (el('round-review').open && !roundBusy) renderReview();
  } catch (error) {
    if (current === pickerRequest) el('round-picker-status').textContent = error.message;
  }
}

el('round-extras').addEventListener('toggle', () => {
  if (el('round-extras').open) refreshRoundPicker();
});
el('add-round-sessions').addEventListener('click', () => {
  const selected = Array.from(el('round-session-picker').querySelectorAll('input:checked'), input => input.value);
  if (selected.length) updateRoundExtras([...review.extras.map(part => part.id), ...selected]);
});

function renderCapture(data) {
  capture = data;
  const active = data && !data.stoppedAt;
  const finishing = data?.stoppedAt && !data.finalized;
  el('capture-button').textContent = active ? 'Stop capture' : finishing ? 'Finalizing…' : 'Start capture';
  el('capture-button').disabled = !!finishing || roundBusy;
  const reviewButton = el('review-round');
  reviewButton.hidden = !data;
  reviewButton.disabled = roundBusy || !!review?.submitted;
  reviewButton.textContent = review?.submitted ? 'Round submitted' : 'Review and submit';
  el('round').hidden = !data;
  if (!data) return;
  el('capture-period').textContent = active ? 'Capturing since ' + clock(data.startedAt)
    : (finishing ? 'Finalizing' : 'Finished') + ' · ' + clock(data.startedAt) + ' – ' + clock(data.stoppedAt);
  el('capture-total').replaceChildren(data.result ? money(data.result) : 'Measuring…');
  const decisions = data.result?.decisions;
  const breakdown = el('capture-decisions');
  breakdown.hidden = !decisions?.requests;
  if (decisions?.requests) {
    const usd = nanos => nanos == null ? 'unknown' : '$' + exactDollars.format(nanos / 1e9);
    const agentSpend = data.result.agentsViewMicrodollars;
    const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's');
    el('decision-usage').textContent = count(decisions.count, 'decision') + ' · ' + count(decisions.requests, 'request') + ' · ' +
      (decisions.inputTokens ?? 'unknown') + ' input tokens · ' + (decisions.outputTokens ?? 'unknown') + ' output tokens' +
      (decisions.unknownRequests ? ' · incomplete usage for ' + count(decisions.unknownRequests, 'request') : '');
    el('decision-estimate').textContent = 'AgentsView ' + usd(agentSpend == null ? null : agentSpend * 1000) +
      ' · System One reference estimate ' + usd(decisions.nanodollars);
    el('decision-fee').textContent = 'Decision game fee (' + decisions.multiplier + '×) ' +
      usd(decisions.gameFeeNanodollars) + ' · excluded from submitted USD';
  }
  el('capture-asof').textContent = data.result ? 'Measured through ' + clock(data.result.asOf) : '';
}

async function sample(current) {
  try {
    const data = await request('/api/capture/sample');
    if (current !== generation) return;
    renderCapture(data);
    el('capture-status').textContent = '';
  } catch (error) {
    if (current !== generation) return;
    el('capture-status').textContent = error.message;
  }
  if (current === generation && capture && !capture.finalized) {
    timer = setTimeout(() => sample(current), 5000);
  }
}

async function changeCapture() {
  clearTimeout(timer);
  const current = ++generation;
  el('capture-button').disabled = true;
  const action = capture && !capture.stoppedAt ? 'stop' : 'start';
  try {
    const data = await request('/api/capture/' + action);
    if (action === 'start') {
      review = undefined;
      el('round-title').value = '';
    }
    renderCapture(data);
    await sample(current);
  } catch (error) {
    el('capture-status').textContent = error.message;
    el('capture-button').disabled = false;
  }
}

function renderReview() {
  const title = el('round-title');
  title.value = review.title || title.value || (gameTarget ? gameTarget.label : 'Round 1');
  title.readOnly = !!review.title;
  el('round-extras').hidden = !!review.title;
  const timestamp = gameTarget ? localGameTime : clock;
  el('round-review-period').textContent = review.capture.sessionsOnly
    ? 'Selected session spend through ' + localGameTime(review.capture.startedAt)
    : 'Capture window · ' + timestamp(review.capture.startedAt) + ' – ' + timestamp(review.capture.stoppedAt);
  const arithmetic = el('round-arithmetic');
  arithmetic.replaceChildren();
  const window = document.createElement('li');
  if (!review.capture.sessionsOnly) {
    window.append('Capture window · ', gameTarget ? gameAmount(review.capture.result) : money(review.capture.result));
    arithmetic.append(window);
  }
  for (const part of review.extras) {
    const item = document.createElement('li');
    const name = roundSessions.get(part.id) || part.id;
    item.append(name + (review.capture.sessionsOnly ? ' · ' : ' before Start · '), gameTarget ? gameAmount(part) : money(part));
    if (!review.title) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove ' + name);
      remove.addEventListener('click', () => updateRoundExtras(
        review.extras.filter(other => other.id !== part.id).map(other => other.id)));
      item.append(' ', remove);
    }
    arithmetic.append(item);
  }
  if (gameTarget) {
    const coverage = {available:'complete coverage', partial:'partial coverage', unavailable:'no measured cost'};
    const total = gameAmount(review.total) + ' · ' + coverage[review.total.status];
    el('round-review-total').textContent = 'Reviewed total · ' + total;
    el('session-cost-confirmation').hidden = review.capture.sessionsOnly && !review.extras.length;
    el('session-confirm-total').textContent = total;
    el('session-confirm-destination').textContent = el('round-destination').textContent;
  } else el('round-review-total').replaceChildren('Total · ', money(review.total));
  el('round-review-status').textContent = {
    partial: review.capture.sessionsOnly ? 'Only measured costs in your selection are counted. Unavailable sessions contribute no amount. Other game activity may be missing.'
      : 'The total includes the measured portion. Some activity is unpriced or missing.',
    unavailable: 'No metered amount is available to submit.',
  }[review.total.status] || '';
}

async function updateRoundExtras(ids) {
  if (roundBusy) return;
  roundBusy = true;
  renderRoundAccount();
  el('round-review-status').textContent = 'Reading session spend from before Start…';
  try {
    review = review.capture.sessionsOnly
      ? await request('/api/game-cost/sessions', true, {ids, key:review.key, run:gameTarget.run})
      : await request('/api/capture/review', true, {ids});
    renderReview();
    if (review.capture.sessionsOnly && review.extras.length) {
      el('round-extras').open = false;
      el('review-fields').focus({preventScroll:true});
      el('review-fields').scrollTop = 0;
    }
  } catch (error) {
    el('round-review-status').textContent = error.message;
  } finally {
    roundBusy = false;
    renderRoundAccount();
  }
}

const gameCostDollars = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD', maximumFractionDigits:9});
const localGameTime = value => new Date(value).toLocaleString(undefined, {
  year:'numeric', month:'short', day:'numeric', hour:'numeric', minute:'2-digit', second:'2-digit', timeZoneName:'short',
});
function gameAmount(total) {
  if (total.microdollars === null) return 'Unavailable';
  return gameCostDollars.format(total.nanodollars == null ? total.microdollars / 1e6 : total.nanodollars / 1e9);
}
let gameTarget;
let gameReceipt;
const gameStorageKey = 'token-games-postplay-receipt';

function gameDescription(target) {
  const stage = target.stage || (target.scenario.startsWith('practice-') ? 'Practice' : 'Final');
  const parts = [target.label, stage];
  if (Number.isInteger(target.attempt) && target.attempt > 0) parts.push('Attempt ' + target.attempt);
  return parts.join(' · ');
}

function statsLink(raw) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname)))
    throw new Error('Return to the arena tab to open your game stats.');
  return url.href;
}

function finishGameCost(url) {
  const link = el('game-cost-stats');
  if (url) {
    link.href = statsLink(url);
    link.hidden = false;
  }
  el('game-cost-status').textContent = 'Your reviewed LLM cost is attached to ' + gameDescription(gameTarget) + '.' + (url ? '' : ' Return to the arena to see your stats.');
  el('game-cost-review').hidden = el('game-cost-sessions').hidden = true;
  const back = el('game-cost-back');
  back.hidden = !!url || !gameTarget.game_url;
  back.textContent = 'Back to this game';
  sessionStorage.removeItem(gameStorageKey);
  gameReceipt = undefined;
}

async function openGameCost() {
  const status = el('game-cost-status');
  try {
    if (location.hash) {
      const receipt = new URLSearchParams(location.hash.slice(1)).get('receipt');
      history.replaceState(null, '', '/game-cost');
      sessionStorage.removeItem(gameStorageKey);
      if (receipt && receipt.length <= 4096) sessionStorage.setItem(gameStorageKey, receipt);
    }
    gameReceipt = sessionStorage.getItem(gameStorageKey);
    if (!gameReceipt) throw new Error('Open Provide LLM costs from the completed game’s stats page.');
    const account = await request('/api/uploads/status', false);
    if (!account.email) {
      status.textContent = 'Sign in to your workshop account to review costs for this game.';
      el('game-cost-login').hidden = false;
      return;
    }
    const target = await request('/api/uploads/game-cost', true, {receipt:gameReceipt});
    if (!target.run || !target.scenario) throw new Error('The game could not be identified. Open its stats again.');
    gameTarget = target;
    el('game-cost-target').textContent = gameDescription(target);
    el('game-cost-id').textContent = 'Game ID ' + target.run;
    if (target.game_url) {
      el('game-cost-back').href = statsLink(target.game_url);
      el('game-cost-back').hidden = false;
    }
    if (target.attached) {
      status.textContent = 'Your reviewed LLM cost is already attached to ' + gameDescription(target) + '.';
      el('game-cost-back').textContent = 'Back to this game';
      el('game-cost-reopen').hidden = false;
      return;
    }
    const [record, priorReview] = await Promise.all([
      request('/api/capture', false), request('/api/capture/review', false)]);
    const available = record && !priorReview?.submitted && (!priorReview?.run || priorReview.run === target.run);
    status.textContent = available
      ? (!record.stoppedAt ? 'Stop and review closes the current capture window. You can start a new capture later. '
        : 'Review the spend measured during your laptop capture. ') + 'To use only specific sessions, choose them below. Nothing is sent until you confirm.'
      : 'Choose the local sessions used for this game. You can inspect their measured spend before sending anything.';
    const reviewButton = el('game-cost-review');
    reviewButton.hidden = !available;
    reviewButton.textContent = record && !record.stoppedAt ? 'Stop and review capture' : 'Review laptop capture';
    el('game-cost-sessions').hidden = false;
    el('game-cost-sessions').classList.toggle('secondary', !!available);
  } catch (error) {
    status.textContent = error.message;
    el('game-cost-login').hidden = error.status !== 401;
  }
}
el('game-cost-reopen').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const target = await request('/api/uploads/game-cost', true, {receipt:gameReceipt, reopen:true});
    if (!target.attached || target.run !== gameTarget.run || !target.stats_url)
      throw new Error('Game stats could not be reopened. Return to your game and try again.');
    finishGameCost(target.stats_url);
    location.assign(statsLink(target.stats_url));
  } catch (error) {
    el('game-cost-status').textContent = error.message;
  } finally { button.disabled = false; }
});
el('game-cost-review').addEventListener('click', () => openRoundReview(false));
el('game-cost-sessions').addEventListener('click', () => openRoundReview(true));

const arenaOrigin = 'https://investment-game.exe.xyz';
const arenaFrame = el('arena-frame');
const market = el('capture-market');
for (const link of document.querySelectorAll('[data-play]')) {
  market.add(new Option(link.textContent, link.dataset.play));
}
let playCapture;
el('capture-play').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const capture = await request('/api/capture/start');
    if (capture.stoppedAt) throw new Error('Finish reviewing the previous capture first.');
    playCapture = capture.startedAt;
    const url = new URL('/', arenaOrigin);
    url.search = new URLSearchParams({play: market.value, mode: 'agent', workspace: location.origin});
    arenaFrame.src = url.href;
    arenaFrame.hidden = false;
    market.disabled = true;
  } catch (error) {
    el('investment-status').textContent = error.message;
    button.disabled = false;
  }
};
window.addEventListener('message', async event => {
  if (event.origin !== arenaOrigin || event.source !== arenaFrame.contentWindow ||
      event.data?.type !== 'investment-results' || typeof event.data.receipt !== 'string' ||
      !event.data.receipt || event.data.receipt.length > 4096 || !playCapture) return;
  try {
    const capture = await request('/api/capture', false);
    if (capture?.startedAt !== playCapture) throw new Error('The active capture has changed.');
    await request('/api/capture/stop');
    const sampled = await request('/api/capture/sample');
    if (!sampled.finalized) throw new Error('Capture is still finalizing. Choose To results again.');
    sessionStorage.setItem(gameStorageKey, event.data.receipt);
    history.pushState(null, '', '/game-cost');
    showPage();
  } catch (error) {
    el('investment-status').textContent = error.message;
    el('investment-status').scrollIntoView();
  }
});

let finalsRequest = 0;
async function refreshFinals() {
  const serial = ++finalsRequest;
  const boxes = [el('foundry-tokens'), el('orchard-tokens')];
  boxes.forEach(box => { box.value = ''; box.placeholder = 'Sign in to see your tokens'; });
  el('investment-status').textContent = '';
  try {
    const account = await request('/api/uploads/status', false);
    if (!account.email || serial !== finalsRequest) return;
    const data = await request('/api/uploads/investment');
    if (serial !== finalsRequest) return;
    for (const link of document.querySelectorAll('[data-play]')) {
      const url = new URL('/', data.base);
      url.searchParams.set('play', link.dataset.play);
      url.searchParams.set('mode', 'agent');
      link.href = url.href;
    }
    ['final-foundry', 'final-orchard'].forEach((scenario, index) => {
      boxes[index].value = data.assignments.filter(g => g.scenario === scenario).map(g => g.token).join('\n');
      boxes[index].placeholder = 'No tokens assigned';
    });
  } catch (error) {
    if (serial === finalsRequest) el('investment-status').textContent = error.message;
  }
}
window.addEventListener('focus', () => { if (pagePath === '/investment') refreshFinals(); });

function discloseCapture() {
  const bound = !!gameTarget || !!el('round-run').value;
  const steps = bound && review.steps;
  el('investment-disclosure').textContent = bound
    ? (gameTarget ? 'Attaching sends ' + gameAmount(review.total) + ', coverage and the capture ID'
      : 'The arena receives the chosen run, assignment, capture ID, ' +
        (review.total.microdollars === null ? 'total USD' : '$' + (review.total.microdollars / 1e6).toFixed(9)) + ', coverage') +
      (steps ? ' and ' + steps.length + ' cumulative UTC amounts' : '') +
      (gameTarget ? ' to this game. The reviewed amount replaces its LLM fees.' +
        (steps ? ' The UTC amounts show how spend accumulated during the run.' : '') : '.') +
      (review.capture.sessionsOnly ? ' Includes only the sessions you selected. Transcripts stay local.'
        : ' Spend includes metered laptop-wide activity and selected earlier spend. Partial coverage includes only known costs. Transcripts stay local.')
    : 'The hub receives the title, total USD and coverage.';
  if (gameTarget) el('investment-disclosure').append(' After attaching, you can return to this game’s stats.');
  el('investment-series').hidden = !steps;
  el('investment-series').querySelector('pre').textContent = steps ? steps.map(s => s.at + '  $' + s.amount_usd).join('\n') : '';
}
el('round-run').addEventListener('change', discloseCapture);

async function loadRunChoices() {
  if (gameTarget) {
    const select = el('round-run');
    select.replaceChildren(new Option(gameTarget.label + ' · ' + gameTarget.run, gameTarget.run));
    select.disabled = true;
    el('investment-runs-status').textContent = '';
    discloseCapture();
    return;
  }
  const select = el('round-run');
  select.replaceChildren(new Option('Hub round results only', ''));
  select.disabled = !!review.title;
  el('investment-runs-status').textContent = '';
  if (review.assignment) {
    select.add(new Option('Investment run ' + review.run + ' · assignment ' + review.assignment, review.run));
    select.value = review.run;
    select.selectedOptions[0].dataset.assignment = review.assignment;
  } else if (roundEmail && !review.title) {
    try {
      const data = await request('/api/uploads/investment');
      const available = data.runs.filter(r => !r.capture || r.capture === review.key);
      for (const r of available) {
        const option = new Option(r.final + ' · …' + r.token_hint + ' · ' + r.started_at + ' · ' + r.id, r.id);
        option.dataset.assignment = r.assignment;
        select.add(option);
      }
      el('investment-runs-status').textContent = data.notice || (available.length ? '' : 'No unclaimed completed investment runs for this account.');
    } catch (error) { el('investment-runs-status').textContent = error.message; }
  }
  discloseCapture();
}

function renderRoundAccount() {
  discloseCapture();
  const eligible = !review.email || review.email === roundEmail;
  el('round-account').textContent = !eligible ? 'This submission must be retried as ' + review.email + '.'
    : roundEmail ? 'Submitting as ' + roundEmail : 'Sign in to submit your total.';
  el('round-login').hidden = !!roundEmail && eligible;
  el('confirm-round').disabled = roundBusy || !roundEmail || !eligible || review.total.microdollars === null;
  el('cancel-round').disabled = roundBusy;
}

async function openRoundReview(sessionsOnly = false) {
  clearTimeout(timer);
  const current = ++generation;
  roundBusy = true;
  el('capture-button').disabled = el('review-round').disabled = true;
  el('capture-status').textContent = 'Preparing round review…';
  try {
    review = sessionsOnly === true
      ? await request('/api/game-cost/sessions', true, {run:gameTarget.run, ids:[]})
      : await request('/api/capture/review', false) || await request('/api/capture/review', true, {ids:[]});
    if (!review.capture.sessionsOnly) renderCapture(review.capture);
    el('capture-status').textContent = '';
    const account = await request('/api/uploads/status', false);
    roundEmail = account.email;
    await loadRunChoices();
    window.dispatchEvent(new Event('workspace-account-change'));
    if (review.submitted) {
      if (gameTarget) el('game-cost-status').textContent = 'This capture has already been submitted. Choose sessions for this game if needed.';
      return;
    }
    if (gameTarget && review.run && review.run !== gameTarget.run)
      throw new Error('This capture is reserved for another game. Choose local sessions instead.');
    el('round-review').classList.toggle('game-review', !!gameTarget);
    el('round-run-field').hidden = !!gameTarget;
    el('round-destination').hidden = !gameTarget;
    if (gameTarget) {
      el('round-destination').textContent = gameDescription(gameTarget) + ' · Game ID ' + gameTarget.run;
      el('review-fields').tabIndex = 0;
      el('review-fields').setAttribute('aria-label','Review details');
      el('review-fields').setAttribute('role','region');
    }
    document.querySelector('label[for=round-title]').textContent = gameTarget ? 'Title for hub results' : 'Round title';
    el('round-review-title').textContent = gameTarget ? 'Review game costs' : 'Review round submission';
    el('confirm-round').textContent = gameTarget ? 'Attach cost to this game' : 'Confirm submission';
    el('round-extras').querySelector('summary').textContent = review.capture.sessionsOnly ? 'Choose sessions' : 'Add session spend from before Start';
    el('round-extras').querySelector('p').textContent = review.capture.sessionsOnly
      ? 'Choose the sessions used for this game. Each includes its measured spend up to this review. Select workers separately.'
      : 'Add each session’s own earlier spend. Select workers separately.';
    renderReview();
    el('round-review').showModal();
    if (review.capture.sessionsOnly) {
      el('round-extras').open = true;
      refreshRoundPicker();
    }
  } catch (error) {
    el(gameTarget ? 'game-cost-status' : 'capture-status').textContent = error.message;
    try {
      renderCapture(await request('/api/capture', false));
      if (capture && !capture.finalized) timer = setTimeout(() => sample(current), 5000);
    } catch {}
  } finally {
    roundBusy = false;
    renderCapture(capture);
    if (el('round-review').open) renderRoundAccount();
  }
}

el('review-round').addEventListener('click', openRoundReview);
el('cancel-round').addEventListener('click', () => {
  el('round-review').close();
  if (gameTarget) el('game-cost-status').textContent = 'Review cancelled. Your cost stays on this laptop. You can review again or return to the arena.';
});
el('round-review').addEventListener('cancel', event => { if (roundBusy) event.preventDefault(); });
el('round-login').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.target.querySelector('button');
  button.disabled = true;
  roundBusy = true;
  renderRoundAccount();
  try {
    const account = await request('/api/uploads/login', true, {
      email: el('round-email').value, password: el('round-password').value,
    });
    roundEmail = account.email;
    await loadRunChoices();
    window.dispatchEvent(new Event('workspace-account-change'));
    renderReview();
  } catch (error) {
    el('round-review-status').textContent = error.message;
  } finally {
    button.disabled = false;
    el('round-password').value = '';
    roundBusy = false;
    renderRoundAccount();
  }
});

el('confirm-round').addEventListener('click', async () => {
  const title = el('round-title');
  if (!title.reportValidity()) return;
  roundBusy = true;
  renderRoundAccount();
  try {
    const endpoint = review.capture.sessionsOnly ? '/api/game-cost/sessions/submit' : '/api/capture/submit';
    review = await request(endpoint, true, { key: review.key, title: title.value, email: roundEmail,
      ...(gameTarget ? {receipt:gameReceipt, run:gameTarget.run, assignment:gameTarget.assignment}
        : el('round-run').value ? { run: el('round-run').value, assignment: el('round-run').selectedOptions[0].dataset.assignment } : {}) });
    el('round-review').close();
    el('capture-status').textContent = 'Round submitted to the hub.';
    if (gameTarget) finishGameCost(review.submitted.stats_url);
  } catch (error) {
    el('round-review-status').textContent = error.message;
    try {
      if (!review.capture.sessionsOnly) review = await request('/api/capture/review', false) || review;
      roundEmail = (await request('/api/uploads/status', false)).email;
      await loadRunChoices();
      if (review.title) {
        title.value = review.title;
        title.readOnly = true;
      }
    } catch {}
  } finally {
    roundBusy = false;
    renderRoundAccount();
    renderCapture(capture);
  }
});

async function initialize() {
  try {
    review = await request('/api/capture/review', false);
    renderCapture(await request('/api/capture', false));
    if (capture) await sample(generation);
  } catch (error) {
    el('capture-status').textContent = error.message;
  }
}
el('capture-button').addEventListener('click', changeCapture);
el('refresh').addEventListener('click', refresh);
let setupAction;
let loadedRange = null;
let statusTimer;

async function showSetup(endpoint = '/api/status', post = false) {
  clearTimeout(statusTimer);
  el('check-status').disabled = el('setup-action').disabled = true;
  try {
    const state = await request(endpoint, post);
    for (const [id, ok, message] of [
      ['node-check', state.nodeOK, state.node + (state.nodeOK ? '' : ' · install Node.js 22 or later')],
      ['cli-check', state.cliOK, state.cliMessage],
      ['server-check', state.serverOK, state.serverMessage],
    ]) {
      const mark = ok ? '✓' : state.busy || state.initializing || message.includes('Waiting') ? '…' : '✗';
      el(id).textContent = mark + ' ' + message;
      el(id).className = ok ? 'ok' : '';
    }
    el('setup-summary').textContent = state.ready ? 'Ready' : state.busy || state.initializing ? 'Checking…' : 'Needs attention';
    el('setup-notice').hidden = pagePath === '/setup' || state.ready || state.busy || state.initializing;
    el('agentsview-open').hidden = !state.uiUrl;
    if (state.uiUrl) el('agentsview-open').href = state.uiUrl;
    el('daemon-state').textContent = state.error || state.progress || (state.cliOK ? state.serverMessage : state.cliMessage);
    el('daemon-stop').hidden = !state.uiUrl;
    el('daemon-start').hidden = state.action !== 'start';
    el('daemon-start').disabled = el('daemon-stop').disabled = state.busy;
    setupAction = state.action;
    const labels = { install: 'Install AgentsView on this laptop', update: 'Update AgentsView', start: 'Retry start' };
    el('setup-action').hidden = !labels[state.action] || state.busy;
    el('setup-action').textContent = labels[state.action] || '';
    el('manual-command').textContent = state.manual;
    if (state.action === 'install' || state.action === 'update') el('install').open = true;
    el('readiness').textContent = state.error || state.progress || '';
    el('refresh').disabled = !state.ready || refreshing;

    if (state.busy || state.initializing) {
      statusTimer = setTimeout(() => showSetup('/api/status', !state.busy), state.busy ? 450 : 2000);
    } else {
      el('check-status').disabled = el('setup-action').disabled = false;
      if (pagePath === '/sessions' && state.ready && loadedRange !== new URLSearchParams(dates.range() || {}).toString()) refresh();
      if (!state.ready) loadedRange = null;
    }
  } catch {
    el('setup-notice').hidden = pagePath === '/setup';
    el('setup-summary').textContent = 'Check failed';
    el('readiness').textContent = 'Cannot check setup. Open the URL printed by npm and try again.';
    el('check-status').disabled = false;
  }
}
el('daemon-start').addEventListener('click', () => showSetup('/api/setup/start', true));
el('daemon-stop').addEventListener('click', () => showSetup('/api/setup/stop', true));
el('check-status').addEventListener('click', () => showSetup('/api/status', true));
el('setup-action').addEventListener('click', () =>
  showSetup(setupAction === 'start' ? '/api/setup/start' : '/api/setup/install', true));
document.querySelector('.skip').addEventListener('click', event => {
  event.preventDefault();
  el('page-heading').focus();
});
window.addEventListener('hashchange', showPage);
showPage();
