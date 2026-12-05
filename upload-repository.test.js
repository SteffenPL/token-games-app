const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {collectRepository, sameRefs} = require('./upload-repository');

test('ref equality includes deletions as well as additions and updates', () => {
  const current = {'refs/heads/main':'a'.repeat(40)};
  assert.equal(sameRefs(current, {...current}), true);
  assert.equal(sameRefs(current, {...current,'refs/heads/old':'b'.repeat(40)}), false);
  assert.equal(sameRefs(current, {'refs/heads/main':'c'.repeat(40)}), false);
  assert.equal(sameRefs({}, current), false);
});

test('repository upload contains complete initial history then only objects missing at the hub', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'token-games-repository-test-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], {stdio:'pipe'});
  git('init','--quiet');
  git('-c','user.name=Test','-c','user.email=test@example.test','commit','--quiet','--allow-empty','-m','First');
  let result = await collectRepository(root);
  assert.match(Buffer.from(result.bundle, 'base64').toString('ascii'), /^# v2 git bundle/);
  const firstRefs = result.refs;
  result = await collectRepository(root, firstRefs);
  assert.equal(result.unchanged, true);
  await fs.writeFile(path.join(root, 'new-file.txt'), 'new content');
  git('add','new-file.txt');
  git('-c','user.name=Test','-c','user.email=test@example.test','commit','--quiet','-m','Second');
  const update = await collectRepository(root, firstRefs);
  const updateText = Buffer.from(update.bundle, 'base64').toString('latin1');
  assert.ok(updateText.startsWith('# v2 git bundle\n-' + firstRefs['refs/heads/master'] + ' '));
  assert.notEqual(update.refs['refs/heads/master'], firstRefs['refs/heads/master']);
});
