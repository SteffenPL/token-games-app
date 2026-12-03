'use strict';
const byId = id => document.getElementById(id);
let email = null;
let preview = null;
let previewObserver;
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
  const tooMany = selected.size > 200;
  byId('batch-limit').hidden = !tooMany;
  byId('prepare').disabled = byId('prepare-unscanned').disabled = busy || !email || !selected.size || tooMany;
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
  previewObserver?.disconnect();
  previewObserver = undefined;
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
function checkbox(name, session) {
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('aria-label', name + ': ' + session);
  return input;
}

function markForUpload(id, enabled) {
  if (enabled) selected.add(id);
  else { selected.delete(id); artifactChoices.delete(id); }
}

function drawSessions() {
  const all = byId('select-all');
  const project = byId('select-project');
  const projectButton = byId('project-select');
  const currentProject = project.value;
  const projects = [...new Set(sessions.map(session => session.projectRoot).filter(Boolean))].sort();
  project.replaceChildren(new Option('Choose a project', ''), ...projects.map(root => new Option(root, root)));
  if (projects.includes(currentProject)) project.value = currentProject;
  const picks = [];
  const eligible = () => sessions.filter(session => !excluded.has(session.id));
  const inProject = () => eligible().filter(session => project.value && session.projectRoot === project.value);
  const allSelected = rows => rows.length && rows.every(session => selected.has(session.id));

  function refresh() {
    const allowed = eligible();
    const projectRows = inProject();
    all.disabled = !allowed.length;
    all.textContent = allSelected(allowed) ? 'Clear selection' : 'Select all';
    project.disabled = !projects.length;
    projectButton.disabled = !projectRows.length;
    projectButton.textContent = allSelected(projectRows) ? 'Clear project selection' : 'Select project sessions';
    for (const {session, upload, never, scope, snapshot, history} of picks) {
      const disabled = excluded.has(session.id);
      upload.disabled = disabled;
      upload.checked = selected.has(session.id);
      never.checked = disabled;
      const choice = artifactChoices.get(session.id);
      if (snapshot) snapshot.checked = !!choice?.snapshot;
      if (history) history.checked = !!choice?.history;
      for (const input of [scope, snapshot, history]) if (input) input.disabled = !upload.checked;
    }
    updateButtons();
  }

  function toggleRows(rows) {
    const enabled = !allSelected(rows);
    for (const session of rows) markForUpload(session.id, enabled);
    invalidateReview();
    refresh();
  }

  all.onclick = () => toggleRows(eligible());
  project.onchange = refresh;
  projectButton.onclick = () => toggleRows(inProject());

  const rows = sessions.map((session, index) => {
    const row = document.createElement('tr');
    const label = (session.title || session.id) + (session.agent ? ' · ' + session.agent : '');
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = label;
    row.append(heading);
    function cell(content) {
      row.insertCell().append(content || '—');
    }

    const upload = checkbox('Upload', label);
    upload.onchange = () => {
      markForUpload(session.id, upload.checked);
      invalidateReview();
      refresh();
    };
    const never = checkbox('Never upload', label);
    never.onchange = () => action(async () => {
      const exclude = never.checked;
      try {
        invalidateReview();
        await invalidation;
        await api('exclusion', {ids:[session.id], exclude});
        if (exclude) {
          excluded.add(session.id);
          markForUpload(session.id, false);
        } else excluded.delete(session.id);
      } finally {
        refresh();
      }
    });
    cell(upload);
    cell(never);

    let scope, snapshot, history;
    if (session.workingDirectory || session.projectRoot) {
      scope = document.createElement('select');
      scope.setAttribute('aria-label', 'Snapshot folder: ' + label);
      const folder = document.createElement('span');
      folder.id = 'session-folder-' + index;
      folder.className = 'session-folder';
      scope.setAttribute('aria-describedby', folder.id);
      const paths = {cwd:session.workingDirectory, root:session.projectRoot};
      if (paths.cwd) scope.add(new Option('Session directory', 'cwd'));
      if (paths.root) scope.add(new Option('Project root', 'root'));
      const choice = artifactChoices.get(session.id);
      if (choice && paths[choice.scope]) scope.value = choice.scope;
      folder.textContent = paths[scope.value];
      snapshot = checkbox('Upload snapshot', label);
      snapshot.checked = !!choice?.snapshot;
      if (session.hasHistory) {
        history = checkbox('Upload Git repo with history', label);
        history.checked = !!choice?.history;
      }
      function change() {
        folder.textContent = paths[scope.value];
        artifactChoices.set(session.id, {id:session.id, scope:scope.value, historyScope:'root',
          snapshot:snapshot.checked, history:!!history?.checked});
        invalidateReview();
      }
      scope.onchange = snapshot.onchange = change;
      if (history) history.onchange = change;
      const projectFolder = document.createDocumentFragment();
      projectFolder.append(scope, folder);
      cell(projectFolder);
    } else cell();
    cell(snapshot);
    cell(history);
    picks.push({session, upload, never, scope, snapshot, history});
    return row;
  });
  if (!rows.length) {
    const empty = document.createElement('tr');
    const message = empty.insertCell();
    message.colSpan = 6;
    message.textContent = 'No sessions in this date range.';
    rows.push(empty);
  }
  byId('session-rows').replaceChildren(...rows);
  refresh();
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
  for (const id of selected) if (!present.has(id) || excluded.has(id)) selected.delete(id);
  for (const id of artifactChoices.keys()) if (!present.has(id)) artifactChoices.delete(id);
  for (const session of sessions) {
    const choice = artifactChoices.get(session.id);
    if (!choice) continue;
    const path = choice.scope === 'cwd' ? session.workingDirectory : session.projectRoot;
    if (!path) artifactChoices.delete(session.id);
    else if (!session.hasHistory) choice.history = false;
  }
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
function reviewText(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function reviewFields(fields) {
  const list = document.createElement('dl');
  list.className = 'preview-fields';
  for (const [label, value] of fields) {
    list.append(reviewText('dt', label), reviewText('dd', value));
  }
  return list;
}

function reviewEntry(title, text, fields = []) {
  const entry = document.createElement('article');
  entry.className = 'preview-entry';
  entry.append(reviewText('h5', title));
  if (fields.length) entry.append(reviewFields(fields));
  entry.append(reviewText('pre', text));
  return entry;
}

function* reviewBlocks({records, omissions}) {
  const skippedPaths = new Map((omissions || []).map(({session, artifact, skipped}) =>
    [session + '/' + artifact, skipped]));
  for (const [sessionIndex, session] of records.entries()) {
    const {messages, scan, artifacts = []} = session.record;
    const heading = document.createElement('header');
    heading.className = 'preview-session';
    heading.append(reviewText('h3', session.title), reviewFields([
      ...(session.record.started_at ? [['Session start', session.record.started_at]] : []),
      ['Agent', session.agent], ['Project', session.project], ['Session ID', session.session_id],
      ['Transcript revision', session.revision], ['Betterleaks scan', scan.status],
      ...(scan.status === 'scanned' ? [['Scanner version', scan.version], ['Findings masked', scan.masked]] : [])
    ]), reviewText('h4', 'Transcript (' + messages.length + ' messages)'));
    yield heading;
    for (const message of messages) {
      const fields = [['Time', message.timestamp], ['Model', message.model], ['Context tokens', message.context_tokens],
        ['Output tokens', message.output_tokens], ['Tools', message.tools?.join(', ')]];
      yield reviewEntry(message.role, message.content, fields.filter(([, value]) => value != null));
    }

    for (const [artifactIndex, artifact] of artifacts.entries()) {
      const history = artifact.kind === 'history';
      const heading = document.createElement('div');
      heading.className = 'preview-artifact';
      const fields = [
        ['Folder scope', artifact.scope === 'cwd' ? 'Session working directory' : 'Checkout root'],
        ['Text entries', artifact.files.length],
        ...(history ? [['Commit messages', (artifact.commits || []).length]] : [])
      ];
      const skipped = Object.entries(artifact.omissions).filter(([, count]) => count);
      if (skipped.length) fields.push(['Omissions', skipped.map(([reason, count]) => count + ' ' + reason).join(', ')]);
      heading.append(reviewText('h4', history ? 'Branch history' : 'Current file snapshot'), reviewFields(fields));
      const examples = skippedPaths.get(sessionIndex + '/' + artifactIndex);
      if (examples?.length) {
        const list = document.createElement('ul');
        for (const {path, reason} of examples) list.append(reviewText('li', path + ' · ' + reason));
        heading.append(reviewText('p', 'Skipped paths (local only, up to 20 per reason)'), list);
      }
      yield heading;
      for (const commit of artifact.commits || []) {
        yield reviewEntry('Commit message', commit.message, [['Commit', commit.commit]]);
      }
      for (const file of artifact.files) {
        const fields = history ? [['Commit', file.commit], ['Change', file.change]] : [];
        yield reviewEntry(file.path, file.text, fields);
      }
    }
  }
}

function renderReviewRecords(result) {
  previewObserver?.disconnect();
  previewObserver = undefined;
  const records = byId('records');
  records.replaceChildren();
  if (!result.records?.length) return;

  const blocks = reviewBlocks(result);
  const more = reviewText('button', 'Load more preview', 'secondary');
  more.type = 'button';
  records.append(more);
  const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    if (preview === result && document.activeElement !== more && entries.some(entry => entry.isIntersecting)) {
      appendBatch();
    }
  }, {rootMargin: '200px 0px'}) : undefined;
  previewObserver = observer;

  let next = blocks.next();
  function appendBatch(focus = false) {
    observer?.unobserve(more);
    const fragment = document.createDocumentFragment();
    const first = next.value;
    let size = 0;
    for (let count = 0; !next.done && count < 12 && size < 128 * 1024; count++) {
      size += next.value.textContent.length;
      fragment.append(next.value);
      next = blocks.next();
    }
    more.before(fragment);
    if (focus && first) {
      first.tabIndex = -1;
      first.focus();
    }
    if (next.done) more.remove();
    else observer?.observe(more);
  }
  more.onclick = () => appendBatch(true);
  appendBatch();
}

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
  renderReviewRecords(result);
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
