'use strict';

// Local wall-clock times are converted independently so ranges can cross a DST boundary.
const SessionDates = {
  mount(container, changed) {
    const key = 'token-games-activity-dates';
    const mode = document.createElement('select');
    for (const [value, label] of [['today','Today'], ['range','Date and time range'], ['all','All dates']]) {
      mode.add(new Option(label, value));
    }
    const from = document.createElement('input');
    const to = document.createElement('input');
    from.type = to.type = 'datetime-local';
    from.required = to.required = true;
    function field(title, input) {
      const label = document.createElement('label');
      const name = document.createElement('span');
      name.textContent = title;
      label.className = 'field-row';
      label.append(name, input);
      return label;
    }
    const start = field('From (local time)', from), end = field('Until (local time)', to);
    container.append(field('Session activity', mode), start, end);
    function localDay(date) {
      return [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
    }
    function todayWindow(startTime = '10:00', endTime = '18:00') {
      const today = localDay(new Date());
      from.value = today + 'T' + startTime;
      to.value = today + 'T' + endTime;
    }
    function apply(saved) {
      if (!saved || !['all','range','today'].includes(saved.mode)) return;
      mode.value = saved.mode;
      if (mode.value === 'today') {
        todayWindow(saved.from?.split('T')[1], saved.to?.split('T')[1]);
      } else if (saved.from && saved.to) {
        // Older workspaces stored dates only, with the last calendar day included.
        if (/^\d{4}-\d\d-\d\d$/.test(saved.to)) {
          const after = new Date(saved.to + 'T00:00');
          after.setDate(after.getDate() + 1);
          from.value = saved.from + 'T00:00';
          to.value = localDay(after) + 'T00:00';
        } else {
          from.value = saved.from;
          to.value = saved.to;
        }
      }
    }
    function update() {
      start.hidden = end.hidden = mode.value === 'all';
      to.setCustomValidity(mode.value !== 'all' && to.value && from.value && to.value <= from.value
        ? 'Choose an end time after the start time.' : '');
    }
    todayWindow();
    try { apply(JSON.parse(sessionStorage.getItem(key))); } catch {}
    update();
    window.addEventListener('session-date-change', event => {
      if (event.detail.source === container) return;
      apply(event.detail.selection);
      update();
      changed();
    });
    container.addEventListener('change', event => {
      if (event.target === mode && mode.value === 'today') todayWindow();
      if (mode.value === 'today' && [from, to].some(input => input.value.split('T')[0] !== localDay(new Date()))) {
        mode.value = 'range';
      }
      update();
      if (mode.value !== 'all' && (!from.reportValidity() || !to.reportValidity())) return;
      const selection = {mode:mode.value, from:from.value, to:to.value};
      try { sessionStorage.setItem(key, JSON.stringify(selection)); } catch {}
      window.dispatchEvent(new CustomEvent('session-date-change', {detail:{source:container, selection}}));
      changed();
    });
    return {
      range() {
        if (mode.value === 'all') return null;
        if (mode.value === 'today') todayWindow(from.value.split('T')[1], to.value.split('T')[1]);
        const first = new Date(from.value), last = new Date(to.value);
        if (!(first < last)) throw new Error('Choose a valid local date and time range.');
        return {from:first.toISOString(), to:last.toISOString()};
      }
    };
  }
};
