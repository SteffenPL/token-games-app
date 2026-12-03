const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {collectArtifact} = require('./upload-artifacts');

test('project scopes honor ignores and exclude binary and symlink content while history follows the current branch', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'token-games-project-test-'));
  t.after(() => fs.rm(root,{force:true,recursive:true}));
  const git = (...args) => execFileSync('git',args,{cwd:root,stdio:'pipe'}).toString().trim();
  const write = (name,text) => fs.writeFile(path.join(root,name),text);
  git('init','-b','main');
  git('config','user.email','fixture@example.test');
  git('config','user.name','Fixture');
  await fs.mkdir(path.join(root,'sub'));
  await write('sub/removed.txt','historical-secret');
  await write('sub/keep.txt','original root branch');
  await write('sub/bin',Buffer.from([0,1,255]));
  await write('tracked-ignore','hidden from snapshot');
  await fs.symlink('keep.txt',path.join(root,'sub/link'));
  git('add','.');
  git('commit','-m','historical-secret message');
  git('branch','other');
  git('switch','other');
  await write('other-only','other branch only');
  git('add','.');
  git('commit','-m','other branch only');
  git('switch','main');
  await write('.gitignore','ignored.txt\ntracked-ignore\n');
  await write('sub/ignored.txt','never selected');
  await write('sub/keep.txt','current local text');
  git('rm','sub/removed.txt');
  git('commit','-m','Deleted a file');
  const redact = value => value.replaceAll('historical-secret','[redacted]');
  const snapshot = await collectArtifact('snapshot','cwd',path.join(root,'sub'),redact);
  assert.deepEqual(snapshot.files,[{path:'keep.txt',text:'current local text'}]);
  assert.equal(snapshot.omissions.ignored,1);
  assert.equal(snapshot.omissions.binary,1);
  assert.equal(snapshot.omissions.symlink,1);
  const all = await collectArtifact('snapshot','root',root,redact);
  assert.ok(!all.files.some(file => file.path === 'tracked-ignore'));
  const history = await collectArtifact('history','cwd',path.join(root,'sub'),redact);
  assert.ok(history.files.some(file => file.path === 'removed.txt' && file.change === 'D' && file.text === '[redacted]'));
  assert.ok(history.commits.some(commit => commit.message.includes('[redacted] message')));
  assert.doesNotMatch(JSON.stringify(history), /other branch only|historical-secret|current local text/);
  git('merge','--no-ff','other','-m','Merge second branch');
  const merged = await collectArtifact('history','root',root,redact);
  assert.ok(merged.commits.some(commit => commit.message.includes('Merge second branch')));
  assert.ok(merged.commits.some(commit => commit.message.includes('other branch only')));
  assert.ok(merged.files.some(file => file.path === 'other-only' && file.text === 'other branch only'));
});

test('working directories outside Git still honor local ignore rules', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'token-games-plain-test-'));
  t.after(() => fs.rm(folder,{force:true,recursive:true}));
  await fs.writeFile(path.join(folder,'.gitignore'),'ignore-me\n');
  await fs.writeFile(path.join(folder,'ignore-me'),'excluded');
  await fs.writeFile(path.join(folder,'notes'),'included');
  const result = await collectArtifact('snapshot','cwd',folder,value => value);
  assert.equal(result.omissions.ignored,1);
  assert.deepEqual(result.files.map(file => file.path),['.gitignore','notes']);
});

test('history keeps over 100 small commits and 1,000 small changes within the byte budget', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'token-games-long-history-'));
  t.after(() => fs.rm(folder,{force:true,recursive:true}));
  execFileSync('git',['init','-b','main'],{cwd:folder,stdio:'pipe'});
  const importData = [];
  for (let index = 1; index <= 105; index++) {
    const message = 'Synthetic change ' + index;
    importData.push('commit refs/heads/main', 'mark :' + index,
      'committer Fixture <fixture@example.test> ' + (1700000000 + index) + ' +0000',
      'data ' + message.length, message);
    if (index > 1) importData.push('from :' + (index - 1));
    for (let file = 1; file <= 10; file++) {
      const contents = 'text version ' + index + ' for file ' + file;
      importData.push('M 100644 inline file-' + file + '.txt', 'data ' + contents.length, contents);
    }
    importData.push('');
  }
  execFileSync('git',['fast-import','--quiet'],{cwd:folder,input:importData.join('\n') + '\n',stdio:'pipe'});
  const history = await collectArtifact('history','root',folder,value => value);
  assert.equal(history.error,undefined);
  assert.equal(history.commits.length,105);
  assert.equal(history.files.length,1050);
  assert.ok(history.files.some(file => file.text === 'text version 1 for file 10'));
  assert.ok(history.files.some(file => file.text === 'text version 105 for file 10'));
});

test('private Token Games data stays out of snapshots and history, even from inside its directory', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'token-games-private-'));
  t.after(() => fs.rm(root,{force:true,recursive:true}));
  const settings = path.join(root,'.token-games','lunaroute');
  await fs.mkdir(settings,{recursive:true});
  await fs.writeFile(path.join(settings,'lunaroute.key'),'private-marker');
  const git = args => execFileSync('git',args,{cwd:root,stdio:'pipe'});
  git(['init']); git(['add','.']);
  git(['-c','user.email=test@example.invalid','-c','user.name=Fixture','commit','-m','fixture']);
  for (const kind of ['snapshot','history']) {
    for (const folder of [root,settings]) {
      const result = await collectArtifact(kind,'cwd',folder,value => value);
      assert.deepEqual(result.files,[]);
      assert.ok(result.omissions.ignored);
      assert.doesNotMatch(JSON.stringify(result),/private-marker/);
    }
  }
});
