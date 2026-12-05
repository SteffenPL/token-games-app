'use strict';
const byId = id => document.getElementById(id);
let accountSession = null;
let preview = null;
let previewObserver;
let sessionListObserver;
let sessions = [];
let busy = false;
const selected = new Set();
const manuallyDeselected = new Set();
const artifactChoices = new Map();
let invalidation = Promise.resolve();
const dates = SessionDates.mount(byId('session-dates'), () => {
  invalidateReview(); drawSessions(); action(loadSessions);
});
const storageKey = 'token-games-never-upload';
let excluded = new Set();

function activeSelectedIds() {
  return sessions.filter(session => selected.has(session.id) && !excluded.has(session.id)).map(session => session.id);
}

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
  const expected = accountSession;
  const response = await fetch('/api/uploads/' + action, body === undefined ? {} : {
    method: 'POST', headers: {'Content-Type':'application/json', 'X-Workspace-Session':expected},
    body: JSON.stringify(body)
  });
  const value = await response.json();
  if (response.status === 401) leaveUpload();
  if (value.retry_exhausted && preview) preview.retryExhausted = true;
  if (expected !== accountSession) throw new Error('Sign in again to continue.');
  if (!response.ok) {
    const prefix = value.uploaded ? value.uploaded + ' already uploaded. ' : '';
    throw new Error(prefix + (value.error || 'Request failed.'));
  }
  return value;
}

function leaveUpload() {
  accountSession = null;
  selected.clear(); artifactChoices.clear(); clearReview();
  sessions = []; excluded.clear(); drawSessions();
  location.replace('/login?next=%2Fuploads');
}

function updateButtons() {
  const selectedNow = activeSelectedIds();
  const tooMany = selectedNow.length > 200;
  byId('batch-limit').hidden = !tooMany;
  byId('prepare').disabled = byId('prepare-unscanned').disabled = busy || !accountSession || !selectedNow.length || tooMany;
  byId('prepare').textContent = 'Scan selection' + (selectedNow.length ? ' (' + selectedNow.length + ')' : '');
  byId('confirm').disabled = busy || !preview?.records?.length || preview.retryExhausted ||
    (!byId('unscanned').hidden && !byId('confirm-unscanned').checked);
}

async function action(fn) {
  if (busy) return;
  busy = true;
  for (const section of document.querySelectorAll('section')) section.inert = true;
  updateButtons();
  try { await fn(); } catch (err) { announce(err.message); }
  finally {
    byId('upload-progress').hidden = true;
    busy = false;
    for (const section of document.querySelectorAll('section')) section.inert = false;
    updateButtons();
  }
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
  if (enabled) { selected.add(id); manuallyDeselected.delete(id); }
  else { selected.delete(id); manuallyDeselected.add(id); artifactChoices.delete(id); }
}

function drawSessions() {
  sessionListObserver?.disconnect();
  const all = byId('select-all');
  const none = byId('select-none');
  const project = byId('select-project');
  const projectButton = byId('project-select');
  const currentProject = project.value;
  const projects = [...new Set(sessions.map(session => session.projectRoot).filter(Boolean))].sort();
  project.replaceChildren(new Option('Choose a project', ''), ...projects.map(root => new Option(root, root)));
  if (projects.includes(currentProject)) project.value = currentProject;
  const picks = [];
  const groupPicks = [];
  const byProject = new Map();
  for (const session of sessions) {
    const key = session.githubRepo ? 'github:' + session.githubRepo : session.projectRoot ? 'folder:' + session.projectRoot : 'session:' + session.id;
    if (!byProject.has(key)) byProject.set(key, {key,
      title:session.githubRepo || (session.projectRoot ? session.projectRoot.split(/[\\/]/).filter(Boolean).at(-1) : session.project) || 'Local folder', sessions:[]});
    byProject.get(key).sessions.push(session);
  }
  const eligible = () => sessions.filter(session => !excluded.has(session.id));
  const inProject = () => eligible().filter(session => project.value && session.projectRoot === project.value);
  const allSelected = rows => rows.length && rows.every(session => selected.has(session.id));

  function refresh() {
    const allowed = eligible();
    const projectRows = inProject();
    all.disabled = !allowed.length;
    none.disabled = !allowed.length;
    all.textContent = allSelected(allowed) ? 'Clear selection' : 'Select all';
    project.disabled = !projects.length;
    projectButton.disabled = !projectRows.length;
    projectButton.textContent = allSelected(projectRows) ? 'Clear project selection' : 'Select project sessions';
    for (const {group, button, repoToggle} of groupPicks) {
      button.textContent = allSelected(group.sessions.filter(session => !excluded.has(session.id))) ? '−' : '+';
      button.setAttribute('aria-label', (button.textContent === '+' ? 'Add ' : 'Remove ') + group.title + ' sessions');
      const repositories = group.sessions.filter(session => session.hasHistory);
      repoToggle.disabled = !repositories.length;
      repoToggle.checked = repositories.length > 0 && repositories.every(session => artifactChoices.get(session.id)?.history);
    }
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
  none.onclick = () => {
    for (const session of eligible()) markForUpload(session.id, false);
    invalidateReview(); refresh();
  };
  project.onchange = refresh;
  projectButton.onclick = () => toggleRows(inProject());
  const shareAll = byId('share-all-repos');
  shareAll.checked = [...byProject.values()].some(group => group.sessions.some(session => artifactChoices.get(session.id)?.history));
  shareAll.onchange = () => {
    for (const group of byProject.values()) setRepositoryShare(group, shareAll.checked);
    invalidateReview(); refresh();
  };

  function setRepositoryShare(group, enabled) {
    for (const session of group.sessions.filter(row => row.hasHistory && !excluded.has(row.id))) {
      if (enabled) {
        markForUpload(session.id, true);
        artifactChoices.set(session.id, {id:session.id, scope:'root', historyScope:'root', snapshot:false, history:true});
      } else {
        const choice = artifactChoices.get(session.id);
        if (choice) { choice.history = false; if (!choice.snapshot) artifactChoices.delete(session.id); }
      }
    }
  }

  const rows = [];
  for (const group of byProject.values()) {
    const card = document.createElement('tr');
    card.className = 'project-card-heading';
    const headingCell = document.createElement('th');
    headingCell.colSpan = 6;
    const heading = document.createElement('div');
    heading.className = 'project-card-title';
    const title = document.createElement('strong');
    title.textContent = group.title;
    const add = document.createElement('button');
    add.type = 'button'; add.className = 'secondary project-add';
    add.onclick = () => toggleRows(group.sessions.filter(session => !excluded.has(session.id)));
    const repoToggle = checkbox('Share full Git repository history', group.title);
    repoToggle.onchange = () => { setRepositoryShare(group, repoToggle.checked); invalidateReview(); refresh(); };
    heading.append(title, repoToggle, add); headingCell.append(heading); card.append(headingCell); rows.push(card);
    groupPicks.push({group, button:add, repoToggle});
    for (const [index, session] of group.sessions.entries()) {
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
      rows.push(row);
    }
  }
  if (!rows.length) {
    const empty = document.createElement('tr');
    const message = empty.insertCell();
    message.colSpan = 6;
    message.textContent = 'No sessions in this date range.';
    rows.push(empty);
  }
  const tbody = byId('session-rows');
  tbody.replaceChildren();
  let offset = 0;
  const moreRow = document.createElement('tr');
  const moreCell = moreRow.insertCell(); moreCell.colSpan = 6;
  const moreButton = document.createElement('button');
  moreButton.type = 'button'; moreButton.className = 'secondary'; moreButton.textContent = 'Load more projects and sessions';
  moreCell.append(moreButton);
  function appendMore() {
    const batch = rows.slice(offset, offset + 40);
    const fragment = document.createDocumentFragment();
    batch.forEach(row => fragment.append(row));
    tbody.insertBefore(fragment, moreRow);
    offset += batch.length;
    if (offset < rows.length) tbody.append(moreRow);
    else moreRow.remove();
  }
  moreButton.onclick = appendMore;
  if (rows.length > 40) tbody.append(moreRow);
  else rows.forEach(row => tbody.append(row));
  if (rows.length > 40 && 'IntersectionObserver' in window) {
    sessionListObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) appendMore();
    }, {root:byId('session-list'), rootMargin:'160px'});
    sessionListObserver.observe(moreRow);
  }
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
  for (const id of selected) if (excluded.has(id)) selected.delete(id);
  for (const session of sessions) {
    if (!excluded.has(session.id) && !manuallyDeselected.has(session.id)) selected.add(session.id);
  }
  for (const session of sessions) {
    const choice = artifactChoices.get(session.id);
    if (!choice) continue;
    const path = choice.scope === 'cwd' ? session.workingDirectory : session.projectRoot;
    if (!path) artifactChoices.delete(session.id);
    else if (!session.hasHistory) choice.history = false;
  }
  clearReview(); drawSessions(); announce(sessions.length + ' sessions found.');
}

byId('refresh').onclick = () => action(loadSessions);
function reviewText(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function base64Bytes(value) {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(value.length * 3 / 4) - padding);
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
  const disclosure = document.createElement('details');
  const summary = document.createElement('summary'); summary.textContent = 'Preview redacted content';
  const preview = reviewText('pre', text);
  preview.title = text.slice(0, 1200);
  disclosure.append(summary, preview); entry.append(disclosure);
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
      ['Transcript revision', session.record.source_revision || session.revision], ['Betterleaks scan', scan.status],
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
  }, {root:records, rootMargin: '200px 0px'}) : undefined;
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
  const summary = document.createElement('ul');
  summary.append(reviewText('li', (result.newSessions || 0) + ' new session(s), ' +
    (result.alreadySharedSessions || 0) + ' already-shared session(s); ' +
    (result.newRepositories || 0) + ' new repository share(s), ' +
    (result.alreadySharedRepositories || 0) + ' already-shared repository(ies).'));
  if (result.skipped) summary.append(reviewText('li', result.skipped + ' session(s) skipped because an unexpected scan or preparation error occurred.'));
  if (result.skippedRepositories) summary.append(reviewText('li', result.skippedRepositories +
    ' repository share(s) skipped because repository preparation failed.'));
  for (const blocked of result.blocked || [])
    summary.append(reviewText('li', 'Session ' + blocked.session_id.slice(0, 12) + ' cannot be uploaded: ' + blocked.reason));
  for (const blocked of result.blockedRepositories || [])
    summary.append(reviewText('li', blocked.name + ' cannot be uploaded: ' + blocked.reason));
  byId('scan-summary').replaceChildren(...summary.childNodes);
  const repositoryCards = (result.repositories || []).map(repository => {
    const card = document.createElement('article'); card.className = 'preview-entry repository-preview';
    card.append(reviewText('h4', repository.name));
    card.append(reviewText('p', 'Full Git history and repository files · ' + Object.keys(repository.refs).length +
      ' refs · ' + Math.ceil(base64Bytes(repository.bundle) / 1024) + ' KiB to transfer'));
    return card;
  });
  byId('repository-review').replaceChildren(...repositoryCards);
  renderReviewRecords(result);
  byId('recipient').textContent = result.newSessions || result.newRepositories ?
    'Ready to upload ' + result.newSessions + ' new redacted session(s) and ' + result.newRepositories +
      ' new Git repository share(s) as ' + result.email + '.' : 'All reviewed data is already shared.';
  byId('review').hidden = false; byId('review').scrollIntoView();
  announce(result.scanRequired ? 'Choose a scan option to continue.' : 'Preview ready.');
}
const prepareSelection = bypassScan => action(async () => {
  clearReview(); announce('Preparing the local preview…');
  await invalidation;
  const selectedNow = activeSelectedIds();
  const artifacts = [...artifactChoices.values()].filter(choice =>
    selectedNow.includes(choice.id) && (choice.snapshot || choice.history));
  drawReview(await api('prepare', {ids:selectedNow, artifacts, bypassScan}));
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
  const progress = byId('upload-progress');
  progress.hidden = false;
  progress.max = preview.records.length + preview.repositories.length;
  progress.value = 0;
  announce('Uploading reviewed sessions…');
  let result;
  do {
    result = await api('confirm', {key:preview.key, confirmUnscanned:byId('confirm-unscanned').checked});
    progress.max = result.total;
    progress.value = result.completed;
    announce('Uploading reviewed sessions… ' + result.completed + ' of ' + progress.max + '.');
  } while (!result.done);
  clearReview(); selected.clear(); artifactChoices.clear(); manuallyDeselected.clear(); drawSessions();
  announce(result.uploaded + ' item(s) uploaded; ' + result.unchanged + ' unchanged item(s) skipped.');
});
byId('discard').onclick = () => action(async () => {
  await api('discard', {}); clearReview(); announce('Preview discarded.');
});
action(async () => {
  const status = await api('status');
  accountSession = status.session;
  if (!accountSession) return leaveUpload();
  await loadSessions();
});

async function checkAccount() {
  const expected = accountSession;
  if (!expected) return;
  try {
    const {session} = await api('status');
    if (accountSession === expected && session !== expected) leaveUpload();
  } catch {}
}
addEventListener('pageshow', event => { if (event.persisted) checkAccount(); });
addEventListener('focus', checkAccount);
