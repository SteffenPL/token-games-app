'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { removeInstallation, removeProfileBlock, runUninstall } = require('./uninstall-cli');

test('profile cleanup removes only Token Games marked blocks and leaves surrounding content intact', () => {
  const original = 'export BEFORE=1\n\n# >>> Token Games CLI >>>\nexport PATH="$HOME/.token-games/cli/bin:$PATH"\n# <<< Token Games CLI <<<\n\nexport AFTER=2\n';
  const result = removeProfileBlock(original, '\n');
  assert.equal(result.removed, true);
  assert.equal(result.text, 'export BEFORE=1\n\n\nexport AFTER=2\n');
});

test('uninstall offers to remove legacy sysone files and retains local data by default', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-uninstall-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cli = path.join(home, '.token-games', 'cli');
  const bin = path.join(cli, 'bin');
  const lunaroute = path.join(home, '.token-games', 'lunaroute');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(lunaroute, { recursive: true });
  fs.writeFileSync(path.join(lunaroute, 'lunaroute.key'), 'private-test-key');
  fs.writeFileSync(path.join(home, '.profile'), [
    'export BEFORE=1', '# >>> Token Games CLI >>>', 'export PATH="$HOME/.token-games/cli/bin:$PATH"',
    '# <<< Token Games CLI <<<', 'export AFTER=2', '',
  ].join('\n'));
  fs.writeFileSync(path.join(bin, 'tg'), '#!/bin/sh\nnode="$HOME/node"\nexec "$node" "${0%/*}/../tg.js" "$@"\n');
  fs.writeFileSync(path.join(bin, 'sysone'), '#!/bin/sh\nnode="$HOME/node"\nexec "$node" "${0%/*}/../sysone.js" "$@"\n');
  fs.writeFileSync(path.join(cli, 'tg.js'), 'managed');
  fs.writeFileSync(path.join(cli, 'custom.txt'), 'leave me');
  const answers = [true, true, false];
  const questions = [];
  let stdout = '';
  const code = await runUninstall([], {
    home, platform: 'linux', env: { SHELL: '/bin/bash' },
    output: { write: text => { stdout += text; } }, errors: { write: text => assert.fail(text) },
    confirm: async question => { questions.push(question); return answers.shift(); },
  });
  assert.equal(code, 0);
  assert.equal(fs.existsSync(path.join(bin, 'tg')), false);
  assert.equal(fs.existsSync(path.join(bin, 'sysone')), false);
  assert.equal(fs.existsSync(path.join(cli, 'sysone.js')), false);
  assert.equal(fs.existsSync(path.join(cli, 'tg.js')), false);
  assert.equal(fs.readFileSync(path.join(cli, 'custom.txt'), 'utf8'), 'leave me');
  assert.equal(fs.existsSync(path.join(lunaroute, 'lunaroute.key')), true);
  assert.doesNotMatch(fs.readFileSync(path.join(home, '.profile'), 'utf8'), /Token Games CLI/);
  assert.match(stdout, /local data are still saved/);
  assert.match(stdout, /ask an organizer/);
  assert.ok(questions.some(question => question.includes('legacy sysone command files')));
});

test('uninstall keeps legacy sysone files when cleanup is declined', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-uninstall-legacy-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cli = path.join(home, '.token-games', 'cli');
  const bin = path.join(cli, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const legacyLauncher = path.join(bin, 'sysone');
  fs.writeFileSync(legacyLauncher, '#!/bin/sh\nnode="$HOME/node"\nexec "$node" "${0%/*}/../sysone.js" "$@"\n');
  fs.writeFileSync(path.join(cli, 'sysone.js'), 'legacy');
  fs.writeFileSync(path.join(bin, 'tg'), '#!/bin/sh\nnode="$HOME/node"\nexec "$node" "${0%/*}/../tg.js" "$@"\n');
  const answers = [true, false, false];
  let stdout = '';
  const code = await runUninstall([], {
    home, platform: 'linux', env: {},
    output: { write: text => { stdout += text; } }, errors: { write: text => assert.fail(text) },
    confirm: async () => answers.shift(),
  });
  assert.equal(code, 0);
  assert.equal(fs.existsSync(legacyLauncher), true);
  assert.equal(fs.readFileSync(path.join(cli, 'sysone.js'), 'utf8'), 'legacy');
  assert.match(stdout, /Kept the legacy sysone command files/);
});

test('uninstall asks before removing local data folders', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-uninstall-data-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, '.token-games');
  fs.mkdirSync(path.join(root, 'lunaroute'), { recursive: true });
  fs.mkdirSync(path.join(root, 'decision-receipts'), { recursive: true });
  const answers = [true, true];
  const output = { write: () => {} };
  const code = await runUninstall([], {
    home, platform: 'linux', env: {}, output, errors: { write: text => assert.fail(text) },
    confirm: async () => answers.shift(),
  });
  assert.equal(code, 0);
  const removed = ['decision-receipts', 'lunaroute'].filter(name => !fs.existsSync(path.join(root, name)));
  assert.deepEqual(removed.sort(), ['decision-receipts', 'lunaroute']);
  assert.equal(fs.existsSync(root), true);
});

test('canceled uninstall leaves the installed CLI untouched', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-uninstall-cancel-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cli = path.join(home, '.token-games', 'cli');
  fs.mkdirSync(cli, { recursive: true });
  fs.writeFileSync(path.join(cli, 'tg.js'), 'managed');
  let stdout = '';
  const code = await runUninstall([], {
    home, output: { write: text => { stdout += text; } }, errors: { write: () => {} },
    confirm: async () => false,
  });
  assert.equal(code, 0);
  assert.equal(fs.readFileSync(path.join(cli, 'tg.js'), 'utf8'), 'managed');
  assert.match(stdout, /Uninstall canceled/);
});

test('the install path cleanup leaves user-edited launcher files in place', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-uninstall-edited-'));
  try {
    const bin = path.join(home, '.token-games', 'cli', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'tg'), '#!/bin/sh\n# custom launcher\necho custom\n');
    removeInstallation(home, 'linux', {});
    assert.equal(fs.existsSync(path.join(bin, 'tg')), true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
