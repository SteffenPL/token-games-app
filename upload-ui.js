'use strict';
const byId = id => document.getElementById(id);
let email = null;
let preview = null;
let sessions = [];
let busy = false;
const selected = new Set();
const artifactChoices = new Map();
let invalidation = Promise.resolve();
const dates = SessionDates.mount(byId('session-dates'), () => {
  selected.clear(); artifactChoices.clear(); invalidateReview(); drawSessions(); action(loadSessions);
});
const storageKey = 'token-games-never-upload';
let excluded = new Set();

async function migrateExclusions() {
  const saved = localStorage.getItem(storageKey);
  if (saved === null) return;
  const ids = JSON.parse(saved);
  if (!Array.isArray(ids)) throw new Error('Cannot read saved Never upload preferences.');
  for (let i = 0; i < ids.length; i += 32)
    await api('exclusion', {ids:ids.slice(i, i + 32), exclude:true});
  localStorage.removeItem(storageKey);
}

function announce(text) { byId('status').textContent = text; }

async function api(action, body) {
  const response = await fetch('/api/uploads/' + action, body === undefined ? {} : {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body)
  });
  const value = await response.json();
  if (response.status === 401 && action !== 'login') {
    email = null; selected.clear(); artifactChoices.clear(); clearReview(); drawSessions(); drawAccount();
  }
  if (!response.ok) {
    const prefix = value.uploaded ? value.uploaded + ' already uploaded. ' : '';
    throw new Error(prefix + (value.error || 'Request failed.'));
  }
  return value;
}

function updateButtons() {
  byId('prepare').disabled = byId('prepare-unscanned').disabled = busy || !email || !selected.size;
  byId('prepare').textContent = 'Review selection' + (selected.size ? ' (' + selected.size + ')' : '');
  byId('confirm').disabled = busy || !preview?.records ||
    (!byId('unscanned').hidden && !byId('confirm-unscanned').checked);
}

async function action(fn) {
  if (busy) return;
  busy = true;
  for (const section of document.querySelectorAll('section')) section.inert = true;
  updateButtons();
  try { await fn(); } catch (err) { announce(err.message); }
  finally {
    busy = false;
    for (const section of document.querySelectorAll('section')) section.inert = false;
    updateButtons();
  }
}

function drawAccount() {
  byId('login').hidden = !!email;
  byId('account').hidden = !email;
  byId('identity').textContent = email || '';
  updateButtons();
}
function clearReview() {
  preview = null;
  byId('review').hidden = true;
  byId('confirm-unscanned').checked = false;
  byId('records').replaceChildren();
  updateButtons();
}
function invalidateReview() {
  if (preview) invalidation = api('discard', {}).catch(error => announce(error.message));
  clearReview();
}
function checkbox(text) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox'; label.append(input, ' ' + text);
  return {label,input};
}
function toggle(id, enabled) {
  if (enabled) selected.add(id);
  else { selected.delete(id); artifactChoices.delete(id); }
  invalidateReview();
}

function projectOptions(session) {
  const form = document.createElement('fieldset');
  const title = document.createElement('legend');
  title.textContent = 'Optional project material';
  const scopeLabel = document.createElement('label');
  scopeLabel.textContent = 'Folder';
  const scope = document.createElement('select');
  for (const [value, text, folder] of [
    ['cwd', 'Session working directory', session.folder],
    ['root', 'Checkout root', session.projectRoot]
  ]) {
    if (!folder) continue;
    const option = document.createElement('option');
    option.value = value; option.textContent = text + ' · ' + folder;
    scope.append(option);
  }
  scopeLabel.append(scope);
  const snapshot = checkbox('Include current text files');
  const history = checkbox('Include text file versions and messages from current-branch commits');
  const choice = artifactChoices.get(session.id) || {scope: scope.value};
  scope.value = choice.scope;
  snapshot.input.checked = !!choice.snapshot;
  history.input.checked = !!choice.history;
  function change() {
    artifactChoices.set(session.id, {id:session.id, scope:scope.value,
      snapshot:snapshot.input.checked, history:history.input.checked});
    invalidateReview();
  }
  scope.onchange = snapshot.input.onchange = history.input.onchange = change;
  form.append(title, scopeLabel, snapshot.label, history.label);
  return form;
}

function drawSessions() {
  const groups = new Map();
  for (const s of sessions) {
    const group = s.projectRoot;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(s);
  }
  const elements = [];
  for (const [project, rows] of groups) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = (project || 'Unassigned sessions') + ' (' + rows.length + ')';
    details.append(summary);
    const all = checkbox('Select current project sessions');
    if (project) details.append(all.label);
    const picks = [];
    function refreshChecks() {
      const allowed = rows.filter(s => !excluded.has(s.id));
      all.input.checked = allowed.length > 0 && allowed.every(s => selected.has(s.id));
      all.input.indeterminate = !all.input.checked && allowed.some(s => selected.has(s.id));
      all.input.disabled = !allowed.length;
      for (const [id, pick, options] of picks) {
        pick.disabled = excluded.has(id);
        pick.checked = selected.has(id);
        if (options) {
          options.hidden = !pick.checked;
          if (!pick.checked) {
            for (const input of options.querySelectorAll('input')) input.checked = false;
          }
        }
      }
    }
    all.input.onchange = () => {
      for (const row of rows) if (!excluded.has(row.id)) toggle(row.id, all.input.checked);
      refreshChecks();
    };
    for (const s of rows) {
      const pick = checkbox((s.title || s.id) + (s.agent ? ' · ' + s.agent : ''));
      const skip = checkbox('Never upload');
      const options = (s.folder || s.projectRoot) ? projectOptions(s) : null;
      picks.push([s.id, pick.input, options]);
      skip.label.className = 'exclude';
      skip.input.checked = excluded.has(s.id);
      pick.input.onchange = () => { toggle(s.id, pick.input.checked); refreshChecks(); };
      skip.input.onchange = () => action(async () => {
        const exclude = skip.input.checked;
        if (exclude) toggle(s.id, false);
        try {
          await invalidation;
          await api('exclusion', {ids:[s.id], exclude});
          if (exclude) excluded.add(s.id);
          else excluded.delete(s.id);
        } finally {
          skip.input.checked = excluded.has(s.id);
          refreshChecks();
        }
      });
      const row = document.createElement('div');
      row.className = 'row'; row.append(pick.label, skip.label); details.append(row);
      if (options) details.append(options);
    }
    refreshChecks(); elements.push(details);
  }
  byId('groups').replaceChildren(...elements);
  updateButtons();
}

async function loadSessions() {
  announce('Reading local sessions…');
  invalidateReview();
  await invalidation;
  await migrateExclusions();
  const result = await api('list', {range:dates.range()});
  sessions = result.sessions;
  excluded = new Set(result.excluded);
  const present = new Set(sessions.map(s => s.id));
  for (const id of selected) if (!present.has(id) || excluded.has(id)) toggle(id, false);
  clearReview(); drawSessions(); announce(sessions.length + ' sessions found.');
}

byId('login').onsubmit = event => {
  event.preventDefault();
  action(async () => {
    const form = byId('login');
    const {email: address, password} = Object.fromEntries(new FormData(form));
    form.elements.password.value = '';
    email = (await api('login', {email:address,password})).email;
    clearReview(); drawAccount(); announce('Signed in.');
  });
};
byId('logout').onclick = () => action(async () => {
  try { await api('logout', {}); }
  finally { email = null; selected.clear(); artifactChoices.clear(); clearReview(); drawSessions(); drawAccount(); }
  announce('Signed out.');
});
byId('refresh').onclick = () => action(loadSessions);
function drawReview(result) {
  preview = result;
  byId('scan-setup').hidden = !result.scanRequired;
  byId('install-scanner').hidden = !result.installer.available;
  byId('scanner-release').href = result.installer.release;
  byId('scanner-release').textContent = 'Download Betterleaks ' + result.installer.version;
  const bypassed = result.records?.some(record => record.record.scan.status === 'bypassed');
  byId('unscanned').hidden = !bypassed;
  byId('confirm').textContent = bypassed ? 'Upload without scan' : 'Upload reviewed sessions';
  byId('confirm-unscanned').checked = false;
  byId('scan-status').textContent = result.scanRequired ? '' : bypassed ?
    'Basic masking applied. This preview has no Betterleaks scan.' :
    'Betterleaks ' + result.installer.version + ' verified the preview after masking ' +
      result.records.reduce((sum, record) => sum + record.record.scan.masked, 0) + ' finding(s).';
  byId('records').replaceChildren(...(result.records || []).map((record, sessionIndex) => {
    const detail = document.createElement('details');
    const label = document.createElement('summary');
    label.textContent = record.title + ' · ' + record.record.messages.length + ' messages';
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(record, null, 2);
    detail.append(label);
    const marked = [];
    function maskingFields(current, path = '') {
      for (const [key,value] of Object.entries(current)) {
        const field = path ? path + '.' + key : key;
        if (typeof value === 'string' && value.includes('[redacted')) marked.push(field);
        else if (value && typeof value === 'object') maskingFields(value, field);
      }
    }
    maskingFields(record);
    if (marked.length) {
      const fields = document.createElement('p');
      fields.textContent = 'Fields with masking markers · ' + marked.join(', ');
      detail.append(fields);
    }
    for (const [index,artifact] of (record.record.artifacts || []).entries()) {
      const summary = document.createElement('p');
      const title = artifact.kind === 'snapshot' ? 'Snapshot' : 'Branch history';
      const location = artifact.scope === 'cwd' ? 'session directory' : 'checkout root';
      const omitted = Object.entries(artifact.omissions).filter(([,count]) => count)
        .map(([reason,count]) => count + ' ' + reason).join(', ');
      summary.textContent = title + ' · ' + location + ' · ' + artifact.files.length +
        ' text entries' + (omitted ? ' · Omitted ' + omitted : '');
      detail.append(summary);
      const skipped = result.omissions?.find(entry => entry.session === sessionIndex && entry.artifact === index)?.skipped;
      if (skipped?.length) {
        const examples = document.createElement('details');
        const caption = document.createElement('summary');
        caption.textContent = 'Skipped paths (up to 20 per reason, shown only here)';
        const list = document.createElement('ul');
        for (const item of skipped) {
          const li = document.createElement('li');
          li.textContent = item.path + ' · ' + item.reason;
          list.append(li);
        }
        examples.append(caption, list);
        detail.append(examples);
      }
    }
    detail.append(pre); return detail;
  }));
  byId('recipient').textContent = result.records ?
    'Uploading ' + result.records.length + ' session(s) as ' + result.email + '.' : '';
  byId('review').hidden = false; byId('review').scrollIntoView();
  announce(result.scanRequired ? 'Choose a scan option to continue.' : 'Preview ready.');
}
const prepareSelection = bypassScan => action(async () => {
  clearReview(); announce('Preparing the local preview…');
  await invalidation;
  const artifacts = [...artifactChoices.values()].filter(choice =>
    selected.has(choice.id) && (choice.snapshot || choice.history));
  drawReview(await api('prepare', {ids:[...selected], artifacts, bypassScan}));
});
byId('prepare').onclick = () => prepareSelection(false);
byId('prepare-unscanned').onclick = () => prepareSelection(true);
for (const step of ['install-scanner','rescan','bypass']) {
  byId(step).onclick = () => action(async () => {
    announce(step === 'install-scanner' ? 'Installing Betterleaks and scanning locally…' : 'Preparing the local preview…');
    drawReview(await api(step, {key:preview.key}));
  });
}
byId('confirm-unscanned').onchange = updateButtons;
byId('confirm').onclick = () => action(async () => {
  announce('Uploading reviewed sessions…');
  const result = await api('confirm', {key:preview.key, confirmUnscanned:byId('confirm-unscanned').checked});
  clearReview(); selected.clear(); artifactChoices.clear(); drawSessions(); announce(result.uploaded + ' session(s) uploaded.');
});
byId('discard').onclick = () => action(async () => {
  await api('discard', {}); clearReview(); announce('Preview discarded.');
});
action(async () => {
  const status = await api('status');
  email = status.email; drawAccount();
  byId('destination').textContent = status.hub || 'Configure the hub address to enable sign-in.';
  await loadSessions();
});
