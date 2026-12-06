const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const git = promisify(execFile);
const { randomUUID, createHash } = require('node:crypto');
const {collectArtifact} = require('./upload-artifacts');
const {installScanner, maskAndScan, release, version, canInstall} = require('./upload-scan');
const {collectRepository, sameRefs} = require('./upload-repository');

const maxRecord = 16 * 1024 * 1024;
class UploadError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function send(res, status, value) {
  res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(value));
}

async function readBody(req, limit = 128 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new UploadError('Selection exceeds the request limit.', 413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw new UploadError('Invalid request.');
}

// Bare Base64 has no type marker. Treat very long alphabet-only runs as
// encoded data, including URL-safe text and conventional MIME/PEM wrapping.
function compactBase64(text) {
  const marker = '[large Base64 omitted]';
  const threshold = 4096;
  if (text.length < threshold) return text;
  const wrapped = text.replace(/(?<![A-Za-z0-9+/_-])(?:(?:[A-Za-z0-9+/_-]{64}|[A-Za-z0-9+/_-]{76})\r?\n)+(?:[A-Za-z0-9+/_-]{1,76}={0,2}(?=\r?$))?/gm,
    block => {
      const body = block.trimEnd();
      if (body.length - (body.match(/[\r\n]/g)?.length || 0) < threshold) return block;
      return marker + block.slice(body.length);
    });
  return wrapped.replace(/[A-Za-z0-9+/_-]+={0,2}/g,
    token => token.length >= threshold ? marker : token);
}

// Remove common credentials and home paths from every outgoing free-text field.
// The exact resulting document is shown before confirmation.
function redact(value) {
  return compactBase64(String(value ?? '').toWellFormed().replaceAll('\0', '�')).split(os.homedir()).join('~')
    .replace(/-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g, '[redacted private key]')
    .replace(/\b(?:sk-(?:proj-)?[\w-]{18,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|AKIA[0-9A-Z]{16})\b/g, '[redacted credential]')
    .replace(/(\b(?:bearer\s+|(?:password|api[_-]?key|access[_-]?token|secret)\s*["']?\s*[:=]\s*["']?))[^\s"',;}{]+/gi, '$1[redacted]');
}

function label(value, maxLength) {
  const text = redact(value);
  return text.length > maxLength ? Array.from(text).slice(0, maxLength).join('') : text;
}

function sessionHash(id) {
  if (typeof id !== 'string' || !id || id.startsWith('-') || id.length > 512)
    throw new UploadError('Invalid session selection.');
  return createHash('sha256').update(id).digest('hex');
}

function isoTime(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[T ]/.test(value) && Number.isFinite(Date.parse(value)))
    return new Date(value).toISOString();
}

async function prepare(run, id) {
  const hash = sessionHash(id);
  const get = () => run(['session', 'get', id, '--json']);
  const before = await get();
  if (before.id !== id || !before.transcript_revision || !Number.isSafeInteger(before.message_count) ||
      before.message_count < 0 || before.is_truncated || before.parser_malformed_lines)
    throw new UploadError('The session transcript is incomplete. Refresh and try again.', 409);

  const messages = [];
  let size = 0;
  while (messages.length < before.message_count) {
    const page = await run(['session', 'messages', id, '--from', String(messages.length), '--limit', '200', '--json']);
    if (page.transcript_revision !== before.transcript_revision || !Array.isArray(page.messages) ||
        !page.messages.length || page.count !== page.messages.length)
      throw new UploadError('The session changed. Review it again.', 409);
    for (const row of page.messages) {
      if (row.ordinal !== messages.length || typeof row.content !== 'string' || typeof row.role !== 'string')
        throw new UploadError('Incomplete transcript page.', 409);
      const message = {role: redact(row.role), content: redact(row.content)};
      const timestamp = isoTime(row.timestamp);
      if (timestamp) message.timestamp = timestamp;
      if (typeof row.model === 'string' && row.model) message.model = label(row.model, 128);
      for (const key of ['context_tokens', 'output_tokens']) {
        if (row['has_' + key] && Number.isSafeInteger(row[key]) && row[key] >= 0) message[key] = row[key];
      }
      if (Array.isArray(row.tool_calls)) {
        const names = row.tool_calls.map(call => call?.tool_name).filter(name => typeof name === 'string' && name);
        if (names.length) message.tools = names.map(name => label(name, 128));
      }
      size += Buffer.byteLength(JSON.stringify(message));
      if (size > maxRecord) throw new UploadError('This session exceeds the 16 MiB upload limit.', 413);
      messages.push(message);
    }
  }
  const after = await get();
  if (after.transcript_revision !== before.transcript_revision || after.message_count !== messages.length)
    throw new UploadError('The session changed. Review it again.', 409);

  const basename = String(before.project || before.cwd || '').split(/[\\/]/).filter(Boolean).pop() || '';
  const payload = {
    session_id: hash,
    revision: String(before.transcript_revision),
    title: label(before.display_name?.trim() || 'Untitled session', 512),
    project: label(basename, 512), agent: label(before.agent?.trim() || 'Unknown agent', 128),
    record: {messages}
  };
  const started = isoTime(before.started_at) || messages.find(message => message.timestamp)?.timestamp;
  if (started) payload.record.started_at = started;
  if (Buffer.byteLength(JSON.stringify(payload)) > maxRecord)
    throw new UploadError('This session exceeds the 16 MiB upload limit.', 413);
  return payload;
}

async function checkoutInfo(folder) {
  const env = {...process.env, GIT_OPTIONAL_LOCKS:'0'};
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[key];
  const options = {timeout:1500, maxBuffer:8192, windowsHide:true, env};
  const read = async (...args) => (await git('git', ['-C', folder, ...args], options)).stdout.trimEnd();
  try {
    const root = await read('rev-parse', '--show-toplevel');
    if (path.isAbsolute(root)) {
      const head = await read('rev-parse', '--verify', 'HEAD^{commit}').catch(() => '');
      const remote = await read('remote', 'get-url', 'origin').catch(() => '');
      const match = remote.match(/(?:github\.com[:/])([^/]+\/[^/]+?)(?:\.git)?$/i);
      const githubRepo = match ? match[1].toLowerCase() : '';
      const identity = githubRepo ? 'github:' + githubRepo : 'local:' + root;
      return {root, hasHistory:!!head, githubRepo, repositoryId:createHash('sha256').update(identity).digest('hex'),
        repositoryName:githubRepo.split('/').at(-1) || path.basename(root), repositoryIdentity:githubRepo};
    }
  } catch {}
  return {root:folder, hasHistory:false};
}

// Display names can collide. Resolve each working directory once and group by
// its checkout root, falling back to an exact absolute directory for non-Git projects.
async function groupSessions(sessions, resolveCheckout = checkoutInfo) {
  const roots = new Map();
  const rows = [];
  for (const session of sessions) {
    const folder = [session.folder, session.project].find(value => typeof value === 'string' && path.isAbsolute(value));
    if (folder && !roots.has(folder)) roots.set(folder, await resolveCheckout(folder));
    const checkout = roots.get(folder);
    const workingDirectory = path.isAbsolute(session.folder || '') ? session.folder : '';
    rows.push({...session, workingDirectory, projectRoot:checkout?.root || '', hasHistory:checkout?.hasHistory || false,
      githubRepo:checkout?.githubRepo || '', repositoryId:checkout?.repositoryId || '',
      repositoryName:checkout?.repositoryName || '', repositoryIdentity:checkout?.repositoryIdentity || ''});
  }
  return rows;
}

function createUploadHandler({listSessions, run, hubOrigin, scan, install = installScanner,
  exclusionDir = path.join(os.homedir(), '.token-games', 'never-upload')}) {
  let account;
  let preview;
  let busy = false;

  function activeAccount() {
    if (account?.expires != null && account.expires <= Date.now()) account = preview = undefined;
    return account;
  }

  function identityStatus() {
    const current = activeAccount();
    return {email:current?.email ?? null, staff:current?.staff ?? false, session:current?.session ?? null};
  }

  async function exclusionMarkers() {
    try {
      await fs.mkdir(exclusionDir, {recursive:true, mode:0o700});
      return new Set(await fs.readdir(exclusionDir));
    } catch {
      throw new UploadError('Cannot read Never upload preferences. Check the local workspace permissions.', 503);
    }
  }

  async function requireAllowed(hashes) {
    const markers = await exclusionMarkers();
    if (hashes.some(hash => markers.has(hash))) {
      const error = new UploadError('This selection includes a Never upload session. Refresh the list and review again.', 409);
      error.uploaded = preview?.next || 0;
      preview = undefined;
      throw error;
    }
  }

  function configuredOrigin() {
    let url;
    try { url = new URL(hubOrigin); } catch {}
    if (!url || url.username || url.password || !(url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))))
      return null;
    return url.origin;
  }

  async function remote(endpoint, body, token, headers) {
    const hub = configuredOrigin();
    if (!hub) throw new UploadError('Configure the hub HTTPS address before signing in.', 503);
    const response = await fetch(hub + endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(endpoint === '/api/repositories' ? 300000 : 30000),
      headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {}), ...headers},
      body: JSON.stringify(body)
    });
    if (response.status === 401) {
      if (token && account?.token === token) account = preview = undefined;
      throw new UploadError(token ? 'Sign in with your hub email and password.' : 'Email or password is incorrect.', 401);
    }
    if (!response.ok && (endpoint === '/api/investment/handoff' || body.receipt)) {
      const errors = {
        400: 'This game handoff is invalid. Open Provide LLM costs from the game again.',
        403: 'This game is assigned to a different account. Sign out above and use the assigned participant’s account.',
        404: 'Game or assignment not found for this account. Open the completed game again.',
        409: 'A different cost is already attached or this capture was used for another game.',
        410: 'This handoff expired. Return to game stats and open Provide LLM costs again.',
      };
      throw new UploadError(errors[response.status] || 'The game could not confirm this request. Try again.', response.status);
    }
    if (!response.ok) throw new UploadError('The hub declined the request (HTTP ' + response.status + ').', 502);
    return response.status === 204 ? {} : response.json();
  }

  async function scanPreview(selection) {
    const records = [];
    let skipped = selection.skipped || 0;
    for (const original of selection.basicRecords) {
      try {
        const record = structuredClone(original);
        record.record.scan = await maskAndScan(record, scan);
        if (Buffer.byteLength(JSON.stringify(record)) > maxRecord)
          throw new UploadError('A scanned record exceeds the 16 MiB upload limit.', 413);
        records.push(record);
      } catch {
        skipped++;
      }
    }
    selection.records = records;
    selection.skipped = skipped;
  }

  function review() {
    return {key:preview.key, records:preview.records, email:account.email,
      repositories:preview.repositories || [], blockedRepositories:preview.blockedRepositories || [],
      newSessions:Math.max(0, (preview.records?.length || 0) - (preview.checked?.size || 0)),
      alreadySharedSessions:preview.checked?.size || 0,
      newRepositories:preview.repositories?.length || 0,
      alreadySharedRepositories:preview.alreadySharedRepositories || 0,
      skippedRepositories:preview.skippedRepositories || 0,
      skipped:preview.skipped || 0, blocked:preview.blocked || [],
      omissions:preview.records ? preview.omissions : undefined,
      scanRequired:!preview.records, installer:{release, version, available:canInstall}};
  }

  function bypassScan() {
    preview.records = structuredClone(preview.basicRecords);
    for (const record of preview.records) record.record.scan = {status:'bypassed'};
  }

  async function handle(req, res) {
    const route = req.url.split('?')[0];
    const files = {'/uploads': ['upload.html','text/html'], '/upload-ui.js': ['upload-ui.js','text/javascript'],
      '/upload.css': ['upload.css','text/css'], '/login': ['login.html','text/html'], '/login.js': ['login.js','text/javascript']};
    if (req.method === 'GET' && Object.hasOwn(files, route)) {
      if (route === '/uploads' && !activeAccount()) {
        res.writeHead(303, {Location:'/login?next=%2Fuploads', 'Cache-Control':'no-store'});
        res.end();
        return true;
      }
      const [name, type] = files[route];
      let data = await fs.readFile(path.join(__dirname, name), 'utf8');
      if (type === 'text/html')
        data = await require('./navigation-shell').renderLocalPage(data, configuredOrigin());
      res.writeHead(200, {'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
      res.end(data); return true;
    }
    if (!req.url.startsWith('/api/uploads/')) return false;
    const action = req.url.slice('/api/uploads/'.length);
    if (action === 'status' && req.method === 'GET') {
      send(res, 200, {...identityStatus(), hub:configuredOrigin()}); return true;
    }
    if (req.method !== 'POST') { send(res, 405, {error: 'POST required.'}); return true; }
    if (busy) { send(res, 409, {error: 'Another upload action is in progress.'}); return true; }
    busy = true;
    let confirmRequestStarted = false;
    try {
      const current = activeAccount();
      const expected = req.headers['x-workspace-session'];
      function requireSameAccount() {
        if (current !== activeAccount())
          throw new UploadError('Sign in with your hub email and password.', 401);
      }
      if (action !== 'login' && (action !== 'logout' || expected) &&
          (!current || (expected && expected !== current.session)))
        throw new UploadError('Sign in with your hub email and password.', 401);
      const body = await readBody(req, action === 'confirm' ? 150 * 1024 * 1024 : 128 * 1024);
      let result = {};
      if (action === 'login') {
        if (typeof body.email !== 'string' || typeof body.password !== 'string')
          throw new UploadError('Enter your email and password.');
        const identity = await remote('/api/local/login', {email:body.email, password:body.password});
        if (typeof identity.token !== 'string' || !identity.token || typeof identity.email !== 'string' || !identity.email)
          throw new UploadError('Unexpected sign-in response.', 502);
        const expiry = Date.parse(identity.expires_at);
        account = {email:identity.email, token:identity.token, staff:identity.staff === true,
          expires:Number.isFinite(expiry) ? expiry : null, session:randomUUID()};
        preview = undefined;
        result = identityStatus();
      } else if (action === 'logout') {
        const token = account?.token;
        account = preview = undefined;
        if (token) {
          try { await remote('/api/local/logout', {}, token); }
          catch (error) { if (error.status !== 401) throw error; }
        }
      } else if (action === 'game-cost') {
        result = await remote('/api/investment/handoff', {
          receipt:body.receipt, ...(body.reopen === true ? {reopen:true} : {}),
        }, current.token);
        requireSameAccount();
      } else if (action === 'investment') {
        result = await remote('/api/investment/choices', {}, current.token);
      } else if (action === 'repository-status') {
        if (typeof body.repository_id !== 'string' || !/^[a-f0-9]{64}$/.test(body.repository_id))
          throw new UploadError('Invalid repository selection.');
        result = await remote('/api/repositories/status', {repository_id:body.repository_id}, current.token);
      } else if (action === 'list') {
        const sessions = await groupSessions(await listSessions(body.range));
        const markers = await exclusionMarkers();
        result = {sessions, excluded: sessions.filter(row => markers.has(sessionHash(row.id))).map(row => row.id)};
      } else if (action === 'exclusion') {
        if (typeof body.exclude !== 'boolean' || !Array.isArray(body.ids) || !body.ids.length || body.ids.length > 200)
          throw new UploadError('Invalid Never upload preference.');
        const hashes = [...new Set(body.ids.map(sessionHash))];
        await exclusionMarkers();
        for (const hash of hashes) {
          const marker = path.join(exclusionDir, hash);
          try {
            if (body.exclude) await fs.writeFile(marker, '', {flag:'wx', mode:0o600});
            else await fs.unlink(marker);
          } catch (error) {
            if (error.code !== (body.exclude ? 'EEXIST' : 'ENOENT'))
              throw new UploadError('Could not save Never upload preferences. Check the local workspace permissions.', 503);
          }
        }
      } else if (action === 'discard') {
        preview = undefined;
      } else if (action === 'prepare') {
        preview = undefined;
        if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 200)
          throw new UploadError('Select between 1 and 200 sessions per batch.');
        await requireAllowed(body.ids.map(sessionHash));
        const choices = body.artifacts ?? [];
        if (!Array.isArray(choices) || choices.length > body.ids.length ||
            choices.some(choice => !choice || !body.ids.includes(choice.id) ||
              !['cwd','root'].includes(choice.scope) || typeof choice.snapshot !== 'boolean' ||
              typeof choice.history !== 'boolean' || (!choice.snapshot && !choice.history)) ||
            new Set(choices.map(choice => choice.id)).size !== choices.length)
          throw new UploadError('Invalid project file selection.');
        const records = [];
        const omissions = [];
        const blocked = [];
        const repositoryUploads = [];
        const blockedRepositories = [];
        let alreadySharedRepositories = 0;
        let skippedRepositories = 0;
        const sessions = choices.length ? await groupSessions(await listSessions()) : [];
        const collected = new Set();
        let bytes = 0;
        let skippedCount = 0;
        for (const id of new Set(body.ids)) {
          try {
          const record = await prepare(run, id);
          const choice = choices.find(choice => choice.id === id);
          if (choice) {
            const source = sessions.find(session => session.id === id);
            if (choice.history && !source?.hasHistory)
              throw new UploadError('The selected session has no Git history. Refresh and review again.', 409);
            for (const kind of ['snapshot']) {
              if (!choice[kind]) continue;
              // New clients explicitly select repository-wide history. Keep older scoped previews narrow.
              const scope = kind === 'history' && choice.historyScope === 'root' ? 'root' : choice.scope;
              const folder = scope === 'cwd' ? source?.workingDirectory : source?.projectRoot;
              if (typeof folder !== 'string' || !path.isAbsolute(folder))
                throw new UploadError('The selected session has no available working directory.');
              const canonical = await fs.realpath(folder).catch(() => path.resolve(folder));
              const key = kind + '\0' + canonical;
              if (collected.has(key)) continue;
              collected.add(key);
              record.record.artifacts ??= [];
              const skipped = [];
              const artifact = await collectArtifact(kind, scope, canonical, redact, skipped);
              if (artifact.error) throw new UploadError(artifact.error, 413);
              omissions.push({session:records.length, artifact:record.record.artifacts.length, skipped});
              record.record.artifacts.push(artifact);
            }
          }
          record.record.source_revision = record.revision;
          record.revision = createHash('sha256').update(JSON.stringify(record.record)).digest('hex');
          const size = Buffer.byteLength(JSON.stringify(record));
          if (size > maxRecord) throw new UploadError('A session exceeds the 16 MiB upload limit.', 413);
          bytes += size;
          if (bytes > 32 * 1024 * 1024) throw new UploadError('Review a smaller batch (32 MiB maximum).', 413);
          records.push(record);
          } catch (error) {
            if (error instanceof UploadError && [409,413].includes(error.status))
              blocked.push({session_id:sessionHash(id), reason:error.message});
            else skippedCount++;
          }
        }
        const repositoryIds = new Set();
        for (const choice of choices.filter(item => item.history)) {
          const source = sessions.find(session => session.id === choice.id);
          if (!source?.hasHistory || !source.repositoryId || !source.projectRoot)
            throw new UploadError('The selected project has no Git history. Refresh and review again.', 409);
          if (repositoryIds.has(source.repositoryId)) continue;
          repositoryIds.add(source.repositoryId);
          try {
            const status = await remote('/api/repositories/status', {repository_id:source.repositoryId}, current.token);
            const repository = await collectRepository(source.projectRoot, status.refs || {});
            if (!repository.unchanged) repositoryUploads.push(repository);
            else alreadySharedRepositories++;
          } catch (error) {
            if (/upload limit/.test(error.message)) blockedRepositories.push({name:source.repositoryName || 'Git repository', reason:error.message});
            else skippedRepositories++;
          }
        }
        requireSameAccount();
        preview = {key:randomUUID(), basicRecords:records, next:0, uploaded:0, unchanged:0, checked:null, confirmAttempts:0,
          omissions, blocked, skipped:skippedCount, repositories:repositoryUploads,
          blockedRepositories, alreadySharedRepositories, skippedRepositories, repoNext:0};
        if (body.bypassScan === true) bypassScan();
        else {
          try { await scanPreview(preview); } catch {}
        }
        requireSameAccount();
        const existing = await remote('/api/uploads/existing', {
          sessions:(preview.records || []).map(record => ({session_id:record.session_id, revision:record.revision}))
        }, current.token);
        preview.checked = new Set(existing.unchanged || []);
        requireSameAccount();
        result = review();
      } else if (['install-scanner','rescan','bypass'].includes(action)) {
        if (!account || !preview || preview.key !== body.key || preview.records)
          throw new UploadError('Prepare this selection again.', 409);
        if (action === 'bypass') {
          bypassScan();
        } else {
          if (action === 'install-scanner') {
            try { await install(); }
            catch { throw new UploadError('Automatic Betterleaks installation failed. Use the manual installation or rescan after checking setup.', 502); }
          }
          requireSameAccount();
          try { await scanPreview(preview); }
          catch { throw new UploadError('Betterleaks did not complete the scan. Check the installation and try again.', 409); }
        }
        requireSameAccount();
        preview.key = randomUUID();
        result = review();
      } else if (action === 'confirm') {
        if (!account || !preview?.records || preview.key !== body.key)
          throw new UploadError('Review this selection again before uploading.', 409);
        if (preview.confirmAttempts >= 2)
          throw new UploadError('Upload stopped after one retry. ' + (preview.records.length + preview.repositories.length - preview.next - preview.repoNext) + ' upload(s) failed.', 409);
        if (preview.records.some(record => record.record.scan.status === 'bypassed') &&
            body.confirmUnscanned !== true)
          throw new UploadError('Explicitly confirm this unscanned selection.', 409);
        confirmRequestStarted = true;
        let pending = preview.records.slice(preview.next);
        await requireAllowed(pending.map(record => record.session_id));
        if (!preview.checked) {
          const existing = await remote('/api/uploads/existing', {
            sessions:pending.map(record => ({session_id:record.session_id, revision:record.revision}))
          }, current.token);
          preview.checked = new Set(existing.unchanged);
        }
        while (pending.length && preview.checked.has(pending[0].session_id)) {
          preview.next++;
          preview.unchanged++;
          pending = pending.slice(1);
        }
        if (pending.length) {
          requireSameAccount();
          await requireAllowed([pending[0].session_id]);
          await remote('/api/uploads', pending[0], current.token);
          requireSameAccount();
          preview.next++;
          preview.uploaded++;
        }
        if (!pending.length && preview.next === preview.records.length && preview.repoNext < preview.repositories.length) {
          const repository = preview.repositories[preview.repoNext];
          const currentRefs = await remote('/api/repositories/status', {repository_id:repository.repository_id}, current.token);
          if (sameRefs(repository.refs, currentRefs.refs || {})) {
            preview.repoNext++;
            preview.unchanged++;
          } else {
            requireSameAccount();
            await remote('/api/repositories', repository, current.token);
            requireSameAccount();
            preview.repoNext++;
            preview.uploaded++;
          }
        }
        const total = preview.records.length + preview.repositories.length;
        const completed = preview.next + preview.repoNext;
        const remaining = total - completed;
        result = {uploaded:preview.uploaded, unchanged:preview.unchanged, completed, total,
          remaining, done:remaining === 0};
        if (remaining === 0) preview = undefined;
      } else throw new UploadError('Unknown action.', 404);
      if (action !== 'login' && action !== 'logout') requireSameAccount();
      send(res, 200, result);
    } catch (error) {
      if (action === 'confirm' && confirmRequestStarted && preview) {
        preview.confirmAttempts++;
        preview.checked = null;
        if (preview.confirmAttempts >= 2) preview.retryExhausted = true;
      }
      let message = error instanceof UploadError ? error.message : 'Could not complete this action. Check AgentsView and the hub connection, then retry.';
      if (action === 'confirm' && preview?.retryExhausted)
        message = 'Upload stopped after one retry. ' + (preview.records.length + preview.repositories.length - preview.next - preview.repoNext) + ' upload(s) failed.';
      send(res, error.status || 502, {error: message, uploaded: error.uploaded || preview?.uploaded || 0,
        retry_exhausted:action === 'confirm' && !!preview?.retryExhausted});
    } finally { busy = false; }
    return true;
  }

  handle.accountEmail = () => identityStatus().email;
  handle.configuredOrigin = configuredOrigin;
  handle.submitRound = ({key, ...payload}) => {
    const current = activeAccount();
    if (!current) throw new UploadError('Sign in with your hub email and password.', 401);
    return remote(payload.assignment || payload.receipt ? '/api/investment/captures' : '/api/rounds', payload, current.token, {'Idempotency-Key':key});
  };
  return handle;
}

module.exports = { createUploadHandler, prepare, groupSessions, readBody };
