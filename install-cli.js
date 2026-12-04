'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const home = os.homedir();
const installDir = path.join(home, '.token-games', 'cli');
const bin = path.join(installDir, 'bin');
const marker = '# Token Games CLI';

function addToProfile(profile, body) {
  const existing = fs.existsSync(profile) ? fs.readFileSync(profile, 'utf8') : '';
  if (existing.split(/\r?\n/).includes(marker)) return;
  fs.mkdirSync(path.dirname(profile), { recursive: true });
  fs.appendFileSync(profile, `\n${marker}\n${body}\n`);
}

function configureUnixPath() {
  const shPath = 'case ":$PATH:" in\n  *":$HOME/.token-games/cli/bin:"*) ;;\n  *) export PATH="$HOME/.token-games/cli/bin:$PATH" ;;\nesac';
  switch (path.basename(process.env.SHELL || 'bash')) {
    case 'bash': {
      const profiles = ['.bash_profile', '.bash_login', '.profile'].map(file => path.join(home, file));
      addToProfile(profiles.find(file => fs.existsSync(file)) || profiles[2], shPath);
      addToProfile(path.join(home, '.bashrc'), shPath);
      break;
    }
    case 'zsh': {
      const profileDir = process.env.ZDOTDIR || home;
      addToProfile(path.join(profileDir, '.zprofile'), shPath);
      addToProfile(path.join(profileDir, '.zshrc'), shPath);
      break;
    }
    case 'fish': {
      const config = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
      addToProfile(path.join(config, 'fish', 'config.fish'), 'if not contains -- "$HOME/.token-games/cli/bin" $PATH\n    set -gx PATH "$HOME/.token-games/cli/bin" $PATH\nend');
      break;
    }
    default:
      addToProfile(path.join(home, '.profile'), shPath);
  }
}

function configureWindowsPath() {
  const updatePath = `
    $ErrorActionPreference = 'Stop'
    $bin = $env:TOKEN_GAMES_CLI_BIN
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (($userPath -split ';') -notcontains $bin) {
      $entries = @($bin, $userPath) | Where-Object { $_ }
      [Environment]::SetEnvironmentVariable('Path', ($entries -join ';'), 'User')
    }
  `;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', updatePath], {
    env: { ...process.env, TOKEN_GAMES_CLI_BIN: bin }, stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Could not update your Windows user PATH.');
}

function install() {
  fs.mkdirSync(bin, { recursive: true });
  for (const file of ['sysone.js', 'lunaroute-login.js', 'lunaroute-route.js', 'decision-usage.js', 'systemone-models.json']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(installDir, file));
  }

  if (process.platform === 'win32') {
    const node = process.execPath.replaceAll('%', '%%');
    const launcher = `@echo off\r\nsetlocal DisableDelayedExpansion\r\nif not exist "${node}" goto path_node\r\n"${node}" "%~dp0..\\sysone.js" %*\r\nexit /b %errorlevel%\r\n:path_node\r\nnode.exe "%~dp0..\\sysone.js" %*\r\nexit /b %errorlevel%\r\n`;
    for (const command of ['sysone.cmd', 'tg.cmd']) {
      fs.writeFileSync(path.join(bin, command), launcher);
    }
    configureWindowsPath();
  } else {
    const node = `'${process.execPath.replaceAll("'", "'\\''")}'`;
    const launcher = `#!/bin/sh\nnode=${node}\n[ -x "$node" ] || node=node\nexec "$node" "\${0%/*}/../sysone.js" "$@"\n`;
    for (const command of ['sysone', 'tg']) {
      const shim = path.join(bin, command);
      fs.writeFileSync(shim, launcher, { mode: 0o755 });
      fs.chmodSync(shim, 0o755);
    }
    configureUnixPath();
  }
  console.log('Open a new terminal to use sysone. Run sysone login to configure LunaRoute.');
}

try { install(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
