const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {TextDecoder} = require('node:util');
const maxFile = 256 * 1024;
const maxArtifact = 2 * 1024 * 1024;
const maxPaths = 1000;

function git(cwd, args, gitDir, input) {
  const env = {...process.env, GIT_OPTIONAL_LOCKS:'0', GIT_NO_REPLACE_OBJECTS:'1', GIT_NO_LAZY_FETCH:'1', GIT_LITERAL_PATHSPECS:'1'};
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[key];
  const invocation = ['-c', 'core.fsmonitor=false',
    ...(gitDir ? ['--git-dir=' + gitDir, '--work-tree=' + cwd] : []), ...args];
  const options = {cwd, env, encoding:'buffer', maxBuffer:4 * 1024 * 1024, timeout:5000, windowsHide:true};
  return new Promise((resolve, reject) => {
    const child = execFile('git', invocation, options, (error, stdout) => {
      if (error) reject(error);
      else resolve({stdout});
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function paths(stdout) {
  return stdout.subarray(0, -1).toString('latin1').split('\0').filter(Boolean);
}

function isInternal(relative) {
  return relative.split(/[\\/]/).some(part => ['.git', '.gitmodules', '.token-games'].includes(part.toLowerCase()));
}

function decode(data) {
  if (data.some(byte => byte < 32 && ![9,10,13,12].includes(byte))) return null;
  try { return new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(data); }
  catch { return null; }
}

function decodePath(raw) {
  return decode(Buffer.from(raw, 'latin1'));
}

async function snapshot(folder, add, skip) {
  let temp;
  try {
    // An empty, temporary index lets Git apply the normal ignore rules outside a checkout.
    try { await git(folder, ['rev-parse', '--show-toplevel']); }
    catch {
      temp = await fs.mkdtemp(path.join(os.tmpdir(), 'token-games-index-'));
      await git(temp, ['init', '--bare', '--template=']);
    }
    const {stdout} = await git(folder, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], temp);
    const ignored = await git(folder, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], temp);
    const ignoredTracked = await git(folder, ['ls-files', '-z', '--cached', '--ignored', '--exclude-standard'], temp);
    const ignoredPaths = new Set([...paths(ignored.stdout), ...paths(ignoredTracked.stdout)]);
    for (const relative of ignoredPaths) skip('ignored', decodePath(relative));
    const unique = [...new Set(paths(stdout))].filter(relative => !ignoredPaths.has(relative)).sort();
    for (const raw of unique.slice(maxPaths)) skip('limit', decodePath(raw));
    for (const raw of unique.slice(0, maxPaths)) {
      const relative = decodePath(raw);
      if (!relative) { skip('unavailable'); continue; }
      if (isInternal(relative)) { skip('ignored', relative); continue; }
      const expected = path.resolve(folder, relative);
      if (!expected.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep)) { skip('unavailable', relative); continue; }
      try {
        const info = await fs.lstat(expected);
        if (info.isSymbolicLink() || await fs.realpath(expected) !== expected) { skip('symlink', relative); continue; }
        if (!info.isFile()) { skip('unavailable', relative); continue; }
        if (info.size > maxFile) { skip('limit', relative); continue; }
        const file = await fs.open(expected, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
        try {
          const opened = await file.stat();
          if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev ||
              await fs.realpath(expected) !== expected) { skip('unavailable', relative); continue; }
          const data = Buffer.alloc(maxFile + 1);
          const {bytesRead} = await file.read(data, 0, data.length, 0);
          add(relative, data.subarray(0, bytesRead));
        } finally { await file.close(); }
      } catch { skip('unavailable', relative); }
    }
  } finally { if (temp) await fs.rm(temp, {recursive:true, force:true}); }
}

class HistoryLimit extends Error {}

function limitHistory(reason) {
  throw new HistoryLimit('Branch history ' + reason + '. Select the snapshot without history.');
}

function parseHistory(stdout, skip, addCommit) {
  const fields = stdout.toString('latin1').split('\0');
  const changes = [];
  let commit;
  for (let i = 0; i < fields.length - 1;) {
    const field = fields[i++];
    if (!field) {
      commit = fields[i++];
      const message = fields[i++];
      if (!/^[a-f0-9]{40,64}$/.test(commit) || fields[i++] !== '' || typeof message !== 'string')
        throw new Error('Unexpected history metadata.');
      addCommit(commit, Buffer.from(message, 'latin1'));
      continue;
    }
    if (!commit || !field.trimStart().startsWith(':')) throw new Error('Unexpected file history.');
    const relative = decodePath(fields[i++]);
    if (!relative) { skip('unavailable'); continue; }
    if (isInternal(relative)) { skip('ignored', relative); continue; }
    const [oldMode, newMode, oldBlob, newBlob, change] = field.trimStart().split(' ');
    const mode = change === 'D' ? oldMode.slice(1) : newMode;
    const blob = change === 'D' ? oldBlob : newBlob;
    if (mode === '120000') { skip('symlink', relative); continue; }
    if (!['100644','100755'].includes(mode) || !/^[a-f0-9]{40,64}$/.test(blob)) {
      skip('unavailable', relative); continue;
    }
    changes.push({commit, relative, blob, change});
  }
  return changes;
}

async function history(folder, add, skip, addCommit) {
  // Pin the checked-out revision once and walk only its reachable history.
  const {stdout: head} = await git(folder, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const deadline = Date.now() + 30000;
  async function read(args, input) {
    if (Date.now() > deadline) limitHistory('exceeded the local preparation time limit');
    try { return (await git(folder, args, undefined, input)).stdout; }
    catch (error) {
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') limitHistory('exceeds the local metadata limit');
      if (error.killed) limitHistory('exceeded the local preparation time limit');
      throw error;
    }
  }
  const log = await read(['log', '--full-history', '--root', '--diff-merges=first-parent', '--relative',
    '--no-ext-diff', '--no-textconv', '--no-renames', '--no-notes', '--no-show-signature', '--no-abbrev', '--raw', '-z',
    '--format=%x00%H%x00%B%x00', head.toString().trim(), '--', '.']);
  const changes = parseHistory(log, skip, addCommit);
  if (!changes.length) return;
  const ids = [...new Set(changes.map(entry => entry.blob))];
  const sizes = await read(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], ids.join('\n') + '\n');
  const byId = new Map();
  for (const row of sizes.toString().trimEnd().split('\n')) {
    const [id,type,size] = row.split(' ');
    if (type === 'blob' && /^\d+$/.test(size)) byId.set(id, Number(size));
  }
  let batch = [];
  let batchBytes = 0;
  async function flush() {
    if (!batch.length) return;
    const data = await read(['cat-file', '--batch'], batch.map(entry => entry.blob).join('\n') + '\n');
    let offset = 0;
    for (const {relative, blob, commit, change} of batch) {
      const boundary = data.indexOf(10, offset);
      const size = byId.get(blob);
      if (boundary < 0 || data.subarray(offset, boundary).toString() !== blob + ' blob ' + size)
        throw new Error('Unexpected historical blob.');
      const end = boundary + 1 + size;
      if (data[end] !== 10) throw new Error('Incomplete historical blob.');
      add(relative, data.subarray(boundary + 1, end), {commit, change});
      offset = end + 1;
    }
    batch = [];
    batchBytes = 0;
  }
  for (const entry of changes) {
    const size = byId.get(entry.blob);
    if (size === undefined) { skip('unavailable', entry.relative); continue; }
    if (size > maxFile) { skip('limit', entry.relative); continue; }
    const cost = size + 128;
    if (batchBytes + cost > 1024 * 1024) await flush();
    batch.push(entry);
    batchBytes += cost;
  }
  await flush();
}

async function collectArtifact(kind, scope, folder, redact, skipped = []) {
  const files = [];
  const commits = [];
  const omissions = {ignored:0, binary:0, symlink:0, limit:0, unavailable:0};
  let bytes = 0;
  function skip(reason, relative) {
    omissions[reason]++;
    if (relative && omissions[reason] <= 20) skipped.push({reason,path:redact(relative).slice(0,512)});
  }
  function add(relative, data, historyEntry) {
    if (data.length > maxFile) { skip('limit', relative); return; }
    const text = decode(data);
    if (text === null) { skip('binary', relative); return; }
    const file = {path:redact(relative), text:redact(text), ...historyEntry};
    const size = Buffer.byteLength(JSON.stringify(file));
    if (bytes + size > maxArtifact) {
      if (kind === 'history') limitHistory('exceeds the 2 MiB review limit');
      skip('limit', relative); return;
    }
    bytes += size;
    files.push(file);
  }
  function addCommit(commit, data) {
    const text = decode(data);
    if (text === null) { skip('binary', 'Commit ' + commit); return; }
    const message = {commit, message:redact(text)};
    const size = Buffer.byteLength(JSON.stringify(message));
    if (size > maxFile) { skip('limit', 'Commit ' + commit); return; }
    if (bytes + size > maxArtifact) limitHistory('exceeds the 2 MiB review limit');
    bytes += size;
    commits.push(message);
  }
  try {
    const canonical = await fs.realpath(folder);
    if (canonical.split(path.sep).some(part => part.toLowerCase() === '.token-games')) skip('ignored');
    else if (kind === 'snapshot') await snapshot(canonical, add, skip);
    else await history(canonical, add, skip, addCommit);
  } catch (error) {
    if (error instanceof HistoryLimit) return {error:error.message};
    skip('unavailable');
  }
  return {kind, scope, files, omissions, ...(kind === 'history' ? {commits} : {})};
}

module.exports = {collectArtifact};
