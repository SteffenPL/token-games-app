'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline/promises');
const { spawnSync } = require('node:child_process');

const beginMarker = '# >>> Token Games CLI >>>';
const endMarker = '# <<< Token Games CLI <<<';
const legacyMarker = '# Token Games CLI';
const installedFiles = [
  'tg.js', 'systemone.js', 'capture-cli.js', 'investment-cli.js', 'submit-game.js', 'local-runtime.js', 'uninstall-cli.js',
  'lunaroute-login.js', 'lunaroute-route.js', 'lunaroute-models.json', 'decision-usage.js',
  'systemone-models.json',
];
const localData = ['lunaroute', 'decision-receipts', 'never-upload'];

const uninstallHelp = `Usage: tg uninstall

Remove the Token Games CLI files and PATH entries after confirmation. If found, you can also remove legacy sysone command files. A separate confirmation is required to delete the local LunaRoute key, usage receipts, upload exclusions, and downloaded scanner tools. This does not remove the Token Games app or revoke access on the hub.`;

async function ask(question, { input, output, confirm }) {
  if (confirm) return Boolean(await confirm(question));
  if (!input.isTTY || !output.isTTY) return false;
  const prompt = readline.createInterface({ input, output });
  try {
    return (await prompt.question(`${question} [y/N] `)).trim().toLowerCase() === 'y';
  } finally {
    prompt.close();
  }
}

function removeProfileBlock(text, newline) {
  const lines = text.split(/\r?\n/);
  const legacyShell = [
    'case ":$PATH:" in',
    '  *":$HOME/.token-games/cli/bin:"*) ;;',
    '  *) export PATH="$HOME/.token-games/cli/bin:$PATH" ;;',
    'esac',
  ];
  const result = [];
  let removed = false;
  for (let index = 0; index < lines.length; index++) {
    if (lines[index] === beginMarker) {
      const end = lines.indexOf(endMarker, index + 1);
      if (end !== -1) {
        removed = true;
        index = end;
        continue;
      }
    }
    if (lines[index] === legacyMarker) {
      if (legacyShell.every((line, offset) => lines[index + 1 + offset] === line)) {
        removed = true;
        index += legacyShell.length;
        continue;
      }
    }
    result.push(lines[index]);
  }
  let output = result.join(newline);
  const oldFish = [
    'if not contains -- "$HOME/.token-games/cli/bin" $PATH',
    '    set -gx PATH "$HOME/.token-games/cli/bin" $PATH',
    'end',
  ].join(newline);
  if (output.includes(oldFish)) {
    removed = true;
    output = output.replace(oldFish, '');
  }
  return { text: output, removed };
}

function profilePaths(home, env) {
  const candidates = [
    ...['.bash_profile', '.bash_login', '.profile', '.bashrc', '.zprofile', '.zshrc']
      .map(name => path.join(home, name)),
    path.join(env.ZDOTDIR || home, '.zprofile'),
    path.join(env.ZDOTDIR || home, '.zshrc'),
    path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'fish', 'config.fish'),
  ];
  return [...new Set(candidates)];
}

function removeProfileEntries(home, env) {
  let count = 0;
  for (const file of profilePaths(home, env)) {
    let source;
    try { source = fs.readFileSync(file, 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const cleaned = removeProfileBlock(source, newline);
    if (!cleaned.removed) continue;
    fs.writeFileSync(file, cleaned.text, { mode: fs.statSync(file).mode & 0o777 });
    count++;
  }
  return count;
}

function removeWindowsPath(bin, { env, spawn = spawnSync }) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$target = $env:TOKEN_GAMES_CLI_BIN.TrimEnd(\'\\\')',
    "$parts = [Environment]::GetEnvironmentVariable('Path', 'User') -split ';'",
    "$parts = @($parts | Where-Object { $_ -and !$_.TrimEnd('\\').Equals($target, [StringComparison]::OrdinalIgnoreCase) })",
    "[Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')",
  ].join('\n');
  const result = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...env, TOKEN_GAMES_CLI_BIN: bin }, stdio: 'ignore', windowsHide: true,
  });
  return !result.error && result.status === 0;
}

function isLauncher(file, target) {
  try {
    const source = fs.readFileSync(file, 'utf8');
    if (file.toLowerCase().endsWith('.cmd')) {
      return source.startsWith('@echo off\r\nsetlocal DisableDelayedExpansion') &&
        source.includes(`%~dp0..\\${target}.js" %*`);
    }
    return source.startsWith('#!/bin/sh\n') && source.includes(`"\${0%/*}/../${target}.js" "$@"`);
  } catch {
    return false;
  }
}

function removeIfFile(file) {
  try {
    if (!fs.lstatSync(file).isFile()) return false;
    fs.unlinkSync(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function legacyInstallationFiles(home, platform) {
  const installDir = path.join(home, '.token-games', 'cli');
  const bin = path.join(installDir, 'bin');
  const files = [];
  try {
    const info = fs.lstatSync(installDir);
    if (!info.isDirectory() || info.isSymbolicLink()) return files;
  } catch (error) { if (error.code === 'ENOENT') return files; throw error; }
  const legacyScript = path.join(installDir, 'sysone.js');
  try {
    if (fs.lstatSync(legacyScript).isFile()) files.push(legacyScript);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  try {
    const info = fs.lstatSync(bin);
    if (!info.isDirectory() || info.isSymbolicLink()) return files;
  } catch (error) { if (error.code === 'ENOENT') return files; throw error; }
  const legacyLauncher = path.join(bin, `sysone${platform === 'win32' ? '.cmd' : ''}`);
  if (isLauncher(legacyLauncher, 'sysone')) files.push(legacyLauncher);
  return files;
}

function removeInstallation(home, platform, env, { removeLegacy = true } = {}) {
  const installDir = path.join(home, '.token-games', 'cli');
  const bin = path.join(installDir, 'bin');
  let removed = 0;
  let validInstall = false;
  let validBin = false;
  try {
    const info = fs.lstatSync(installDir);
    validInstall = info.isDirectory() && !info.isSymbolicLink();
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  try {
    const info = fs.lstatSync(bin);
    validBin = info.isDirectory() && !info.isSymbolicLink();
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (validBin) {
    const launchers = [['tg', 'tg'], ['systemone', 'systemone']];
    if (removeLegacy) launchers.push(['sysone', 'sysone']);
    for (const [command, target, extension] of launchers.flatMap(([name, entry]) =>
      platform === 'win32' ? [[name, entry, '.cmd']] : [[name, entry, '']])) {
      const shim = path.join(bin, command + extension);
      if (isLauncher(shim, target)) removed += Number(removeIfFile(shim));
    }
  }
  if (validInstall) {
    for (const filename of installedFiles) removed += Number(removeIfFile(path.join(installDir, filename)));
    if (removeLegacy) removed += Number(removeIfFile(path.join(installDir, 'sysone.js')));
  }
  let directoriesRemoved = 0;
  for (const [directory, safe] of [[bin, validBin], [installDir, validInstall]]) {
    if (!safe) continue;
    try { fs.rmdirSync(directory); directoriesRemoved++; } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
    }
  }
  const profiles = platform === 'win32' ? 0 : removeProfileEntries(home, env);
  const pathRemoved = platform !== 'win32' || removeWindowsPath(bin, { env });
  return { removed, directoriesRemoved, profiles, pathRemoved };
}

function removeLocalData(home) {
  const root = path.join(home, '.token-games');
  const names = [...localData];
  try {
    const info = fs.lstatSync(root);
    if (!info.isDirectory() || info.isSymbolicLink()) return [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  try {
    for (const name of fs.readdirSync(root)) if (/^betterleaks-[0-9][0-9A-Za-z._-]*$/.test(name)) names.push(name);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const removed = [];
  for (const name of names) {
    const target = path.join(root, name);
    try {
      const stat = fs.lstatSync(target);
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      fs.rmSync(target, { recursive: true, force: false });
      removed.push(name);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return removed;
}

async function runUninstall(argv, {
  home = os.homedir(), platform = process.platform, env = process.env,
  input = process.stdin, output = process.stdout, errors = process.stderr, confirm,
} = {}) {
  if (argv.length && argv.length === 1 && ['-h', '--help', 'help'].includes(argv[0])) {
    output.write(uninstallHelp + '\n');
    return 0;
  }
  if (argv.length) {
    errors.write(uninstallHelp + '\n');
    return 1;
  }
  const cliDir = path.join(home, '.token-games', 'cli');
  const legacyFiles = legacyInstallationFiles(home, platform);
  if (!await ask(`Remove the Token Games command and PATH entries installed under ${cliDir}?`, { input, output, confirm })) {
    output.write('Uninstall canceled.\n');
    return 0;
  }
  const removeLegacy = legacyFiles.length > 0 && await ask(
    `Remove the legacy sysone command files found (${legacyFiles.map(file => path.relative(home, file)).join(', ')})?`,
    { input, output, confirm },
  );
  let result;
  try {
    require('./lunaroute-route').switchClaude(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'));
    result = removeInstallation(home, platform, env, { removeLegacy }); } catch {
    errors.write('Could not remove all Token Games CLI files.\n');
    return 1;
  }
  if (legacyFiles.length && !removeLegacy) output.write('Kept the legacy sysone command files.\n');
  output.write('Token Games CLI removed. Your LunaRoute key and local data are still saved.\n');
  if (platform === 'win32' && !result.pathRemoved) {
    output.write('Remove the Token Games CLI folder from your user PATH manually if it remains there.\n');
  }
  if (await ask('Also delete the local LunaRoute key, usage receipts, upload exclusions, and downloaded Betterleaks folders?',
    { input, output, confirm })) {
    try {
      const removed = removeLocalData(home);
      output.write(removed.length ? `Deleted local data folders: ${removed.join(', ')}.\n` : 'No local data folders were found.\n');
    } catch {
      errors.write('The CLI was removed, but some local data folders could not be deleted.\n');
      return 1;
    }
  } else {
    output.write('Kept local data. To revoke LunaRoute access on the hub, ask an organizer to disable your account under Administration → Users.\n');
  }
  return 0;
}

module.exports = { legacyInstallationFiles, removeInstallation, removeLocalData, removeProfileBlock, runUninstall, uninstallHelp };
