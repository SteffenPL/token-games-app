'use strict';

(() => {
  const element = id => document.getElementById(id);
  let review;
  let sampling = false;
  let offeredCapture;
  async function api(path, body) {
    const response = await fetch('/api/' + path, body ? {
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    } : {});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The local workspace could not complete the request.');
    return data;
  }
  async function reviewCost(run, receipt) {
    const account = await api('uploads/status');
    element('localReview').hidden = false;
    element('attachCost').disabled = true;
    element('loginCost').hidden = Boolean(account.email);
    if (!account.email) {
      element('reviewSummary').textContent = 'Sign in to review this capture.';
      const retry = () => reviewCost(run,receipt).catch(showError);
      window.addEventListener('focus',retry,{once:true});
      return;
    }
    const target = await api('uploads/game-cost',{receipt});
    const measured = await api('capture/review');
    if (target.run !== run || measured?.capture.arenaRun !== run || measured.extras.length)
      throw new Error('The current capture differs from this game.');
    if (target.attached) {
      element('localReview').hidden = true;
      await window.localArena.onCapture({type:'capture-attached',run});
      return;
    }
    const amount = measured.total.microdollars;
    element('reviewSummary').textContent = (amount == null ? 'Unmeasured' :
      new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:9}).format(amount / 1e6)) +
      ' · ' + measured.total.status + ' coverage · ' + target.label + ' · ' + account.email +
      '. Attaching shares the laptop-wide cost, coverage, capture ID and any timed amounts for this run.';
    element('reviewSteps').hidden = !measured.steps?.length;
    element('reviewSteps').querySelector('pre').textContent = (measured.steps || []).map(step => step.at + '  $' + step.amount_usd).join('\n');
    review = {run,receipt,key:measured.key,email:account.email,title:target.label,assignment:target.assignment};
    element('attachCost').disabled = amount == null;
  }
  function showError(error) {
    element('laptopStatus').textContent = error.message;
  }
  element('attachCost').onclick = async () => {
    if (!review || review.run !== element('gameId').value) return;
    const confirmed = review;
    element('attachCost').disabled = true;
    try {
      await api('capture/submit',confirmed);
      element('localReview').hidden = true;
      await window.localArena.onCapture({type:'capture-attached',run:confirmed.run});
    } catch (error) {
      showError(error);
      element('attachCost').disabled = false;
    }
  };
  window.localArena = {
    origin:'https://investment-game.exe.xyz',
    apiUrl: path => '/api/arena/player' + path,
    async detectCapture() {
      const current = await api('capture');
      offeredCapture = current && !current.stoppedAt && !current.arenaRun ? current.startedAt : null;
      return offeredCapture;
    },
    async capture(type,run,{cutoffs,receipt}) {
      const reply = (type,message) => this.onCapture({type,run,message});
      if (type === 'capture-start') {
        await api('arena/start',{run,startedAt:offeredCapture});
        offeredCapture = null;
        await reply('capture-active');
      } else if (type === 'capture-sample' && !sampling) {
        sampling = true;
        try { await reply('capture-reading',await api('arena/sample',{run,cutoffs})); }
        finally { sampling = false; }
      } else if (type === 'capture-finish') {
        await reply('capture-stopped',await api('arena/finish',{run,cutoffs}));
      } else if (type === 'capture-review') {
        await reviewCost(run,receipt);
      }
    },
  };
})();
