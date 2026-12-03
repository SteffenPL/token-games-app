'use strict';

// Keep the selected calendar days when navigating between the two local pages.
const SessionDates = {
  mount(container, changed) {
    const key = 'token-games-activity-dates';
    const mode = document.createElement('select');
    for (const [value, title] of [['today','Today'], ['range','Date range'], ['all','All dates']]) {
      mode.add(new Option(title, value));
    }
    const from = document.createElement('input');
    const to = document.createElement('input');
    from.type = to.type = 'date';
    function label(title, input) {
      const field = document.createElement('label');
      field.append(title, input);
      return field;
    }
    const start = label('From', from), end = label('Through', to);
    container.append(label('Session activity', mode), start, end);
    const now = new Date();
    const date = [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
    from.value = to.value = date;
    function apply(saved) {
      if (saved && ['today','range','all'].includes(saved.mode) && saved.from && saved.to) {
        mode.value = saved.mode; from.value = saved.from; to.value = saved.to;
      }
    }
    try { apply(JSON.parse(sessionStorage.getItem(key))); } catch {}
    window.addEventListener('session-date-change', event => {
      if (event.detail.source === container) return;
      apply(event.detail.selection);
      update();
      changed();
    });
    function update() {
      start.hidden = end.hidden = mode.value !== 'range';
      from.max = to.value; to.min = from.value;
    }
    update();
    container.addEventListener('change', () => {
      update();
      if (mode.value === 'range' && (!from.value || !to.value || !from.reportValidity() || !to.reportValidity())) return;
      const selection = {mode: mode.value, from: from.value, to: to.value};
      try { sessionStorage.setItem(key, JSON.stringify(selection)); } catch {}
      window.dispatchEvent(new CustomEvent('session-date-change', {detail: {source:container, selection}}));
      changed();
    });
    return {
      range() {
        if (mode.value === 'all') return null;
        const today = mode.value === 'today';
        const first = today ? new Date() : new Date(from.value + 'T00:00:00');
        const last = today ? new Date(first) : new Date(to.value + 'T00:00:00');
        first.setHours(0,0,0,0); last.setHours(0,0,0,0);
        last.setDate(last.getDate()+1);
        return { from: first.toISOString(), to: last.toISOString() };
      }
    };
  }
};
