'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {createHash} = require('node:crypto');
const run = promisify(execFile);
const maxBundle = 96 * 1024 * 1024;

function gitEnvironment() {
  const env = {...process.env, GIT_OPTIONAL_LOCKS:'0', GIT_NO_REPLACE_OBJECTS:'1', GIT_NO_LAZY_FETCH:'1'};
  for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_PREFIX']) delete env[key];
  return env;
}

function sameRefs(left = {}, right = {}) {
  const entries = Object.entries(left);
  return entries.length === Object.keys(right).length && entries.every(([ref, oid]) => right[ref] === oid);
}

async function git(folder, args, options = {}) {
  const result = await run('git', ['-C', folder, ...args], {env:gitEnvironment(),
    timeout:30000, maxBuffer:4 * 1024 * 1024, windowsHide:true, ...options});
  return result.stdout.trim();
}

async function collectRepository(folder, knownRefs = {}) {
  const root = await fs.realpath(folder);
  const [remote, refsText] = await Promise.all([
    git(root, ['remote','get-url','origin']).catch(() => ''),
    git(root, ['for-each-ref','--format=%(objectname) %(refname)'])
  ]);
  const github = remote.match(/(?:github\.com[:/])([^/]+\/[^/]+?)(?:\.git)?$/i)?.[1]?.toLowerCase();
  const identity = github ? 'github:' + github : 'local:' + root;
  const repositoryId = createHash('sha256').update(identity).digest('hex');
  const name = github?.split('/').at(-1) || path.basename(root);
  const refs = Object.fromEntries(refsText.split('\n').filter(Boolean).map(line => {
    const [oid, ref] = line.split(' '); return [ref, oid];
  }));
  const sameRefs = Object.keys(refs).length === Object.keys(knownRefs).length &&
    Object.entries(refs).every(([ref, oid]) => knownRefs[ref] === oid);
  if (sameRefs) return {repository_id:repositoryId, name, identity:github || '', refs, bundle:'', unchanged:true};

  const haves = [...new Set(Object.values(knownRefs).filter(oid => /^[a-f0-9]{40,64}$/.test(oid)))];
  const hasNewTip = Object.entries(refs).some(([ref, oid]) => knownRefs[ref] !== oid && !haves.includes(oid));
  let bundle = '';
  if (hasNewTip) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'token-games-repo-'));
    const filename = path.join(directory, 'share.bundle');
    try {
      const args = ['bundle','create',filename, ...Object.keys(refs), ...haves.map(oid => '^' + oid)];
      await git(root, args);
      if ((await fs.stat(filename)).size > maxBundle) throw new Error('Repository bundle exceeds the 96 MiB upload limit.');
      bundle = (await fs.readFile(filename)).toString('base64');
    } finally { await fs.rm(directory, {recursive:true, force:true}); }
  }
  return {repository_id:repositoryId, name, identity:github || '', refs, bundle, unchanged:false};
}

module.exports = {collectRepository, sameRefs};
