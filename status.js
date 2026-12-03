const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { daemonConnection } = require('./meter');

const exec = promisify(execFile);
const windows = process.platform === 'win32';
const manual = windows ? 'powershell -ExecutionPolicy ByPass -c "irm https://agentsview.io/install.ps1 | iex"'
  : 'curl -fsSL https://agentsview.io/install.sh | bash';
const commands = [
  ['session', 'list', '--include-children'], ['session', 'usage-batch', '--own-only'],
  ['session', 'get', '--json'], ['session', 'messages', '--from'], ['report', 'activity', '--sessions-sort'],
];

function defaultBinary() {
  if (windows) return path.join(process.env.AGENTSVIEW_INSTALL_DIR || path.join(os.homedir(), '.agentsview', 'bin'), 'agentsview.exe');
  try {
    fs.accessSync('/usr/local/bin', fs.constants.W_OK);
    return '/usr/local/bin/agentsview';
  } catch {
    return path.join(os.homedir(), '.local', 'bin', 'agentsview');
  }
}

async function cli(...args) {
  const { stdout } = await exec(process.env.AGENTSVIEW_BIN || 'agentsview', args, {
    windowsHide: true, timeout: args[1] === 'start' ? 120000 : 8000, maxBuffer: 256 * 1024,
  });
  return stdout;
}

function initial() {
  const node = process.versions.node;
  return { node, nodeOK: parseInt(node, 10) >= 22, cliOK: false, serverOK: false, ready: false,
    cliMessage: 'Checking…', serverMessage: 'Waiting for CLI', action: null, manual };
}

async function checkStatus() {
  const state = initial();
  async function probe() {
    const version = (await cli('version')).match(/^agentsview (v?[\d.]+(?:-[\w.-]+)?)/m)?.[1];
    if (!version) throw new Error();
    for (const [group, command, flag] of commands) {
      const help = await cli(group, command, '--help').catch(() => '');
      if (!help.includes(flag)) return { version, missing: [group, command, flag].join(' ') };
    }
    return { version };
  }
  let found;
  try {
    found = await probe();
  } catch (error) {
    state.message = state.cliMessage = error.code === 'ENOENT' ? 'Install the AgentsView CLI.' : 'AgentsView could not run. Check agentsview version in your terminal.';
  }
  if ((!found || found.missing) && !process.env.AGENTSVIEW_BIN && fs.existsSync(defaultBinary())) {
    process.env.AGENTSVIEW_BIN = defaultBinary();
    try { found = await probe(); } catch { /* Show the original diagnostic. */ }
    if (!found || found.missing) delete process.env.AGENTSVIEW_BIN;
  }
  if (!found || found.missing) {
    if (found) state.message = state.cliMessage = found.version + ' lacks ' + found.missing + '.';
    if (process.env.AGENTSVIEW_BIN && process.env.AGENTSVIEW_BIN !== defaultBinary()) {
      state.cliMessage += ' Correct AGENTSVIEW_BIN or unset it and restart npm to use the default installer.';
    } else {
      state.action = found ? 'update' : 'install';
    }
    return state;
  }
  state.cliOK = true;
  state.cliMessage = found.version + ' · compatible';
  try {
    const daemon = await cli('daemon', 'status');
    if (!/running at https?:\/\//i.test(daemon)) {
      state.serverMessage = 'Stopped';
      state.action = 'start';
      return state;
    }
    const { url, headers } = daemonConnection(daemon);
    const read = async endpoint => {
      const response = await fetch(new URL(endpoint, url), { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
      if ([401, 403].includes(response.status)) throw new Error('auth');
      if (!response.ok) throw new Error();
      return response.json();
    };
    const info = await read('/api/v1/version');
    if (typeof info.version !== 'string' || typeof info.read_only !== 'boolean') throw new Error();
    state.uiUrl = url.origin;
    if (info.read_only || info.archive_only) state.serverMessage = 'Read-only. Use a writable local daemon.';
    else {
      const sync = await read('/api/v1/sync/status');
      if (typeof sync.sync_pending !== 'boolean') throw new Error();
      if (sync.writes_paused) state.serverMessage = 'Writes are paused. Check the daemon, then check again.';
      else if (sync.startup_pending || sync.upgrade_pending) {
        state.serverMessage = 'Initializing…';
        state.initializing = true;
      } else {
        state.ready = state.nodeOK;
        state.serverOK = true;
        state.serverMessage = 'Running and writable';
      }
    }
  } catch (e) {
    if (e.message.includes('TOKEN_GAMES_AGENTSVIEW_URL')) state.serverMessage = e.message;
    else if (e.message === 'auth') state.serverMessage = 'Access denied. Set TOKEN_GAMES_AGENTSVIEW_TOKEN and restart npm.';
    else state.serverMessage = 'Cannot connect. Check agentsview daemon status and the local address.';
  }
  return state;
}

async function stopDaemon() {
  if (process.env.TOKEN_GAMES_AGENTSVIEW_URL) daemonConnection(await cli('daemon', 'status'));
  await cli('daemon', 'stop');
}

function createSetup(check = checkStatus, start = () => cli('daemon', 'start'), install = installCLI, stop = stopDaemon) {
  let state = initial();
  let busy = false;
  let paused = false;
  async function perform(action) {
    state = await check();
    if (action === 'stop') {
      paused = true;
      try { await stop(); state = await check(); }
      catch { paused = false; state.error = 'Could not stop AgentsView. Check agentsview daemon status.'; }
      return;
    }
    if (action !== 'check') paused = false;
    if (action === 'install' && ['install', 'update'].includes(state.action)) {
      state.progress = 'Running the official installer…';
      try { await install(); }
      catch { state.error = 'Installation failed. Run the command shown here in your terminal, then check again.'; return; }
      state = await check();
    }
    if (['start','install'].includes(action) && state.action === 'start') {
      state.progress = 'Starting the local daemon…';
      try { await start(); state = await check(); }
      catch { state.error = 'Start failed. Try agentsview daemon start in your terminal.'; }
    }
  }
  function begin(action) {
    if (!busy) {
      busy = true;
      state.progress = 'Checking dependencies…';
      delete state.error;
      perform(action).catch(() => { state.error = 'Check failed. Try again.'; }).finally(() => {
        busy = false;
        delete state.progress;
      });
    }
    return snapshot();
  }
  function snapshot() { return { ...state, busy }; }
  return { begin, snapshot, paused: () => paused };
}

async function installCLI() {
  if (!['win32', 'darwin', 'linux'].includes(process.platform)) throw new Error('Unsupported OS');
  const explicit = process.env.AGENTSVIEW_BIN;
  const executable = windows ? 'powershell.exe' : 'bash';
  const args = windows ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', "$ErrorActionPreference='Stop'; irm https://agentsview.io/install.ps1 | iex"]
    : ['-o', 'pipefail', '-c', manual];
  const job = exec(executable, args, { timeout: 240000, windowsHide: true });
  job.child.stdin.end();
  await job;
  if (!explicit || explicit === defaultBinary()) process.env.AGENTSVIEW_BIN = defaultBinary();
}
module.exports = { checkStatus, createSetup, installCLI };
