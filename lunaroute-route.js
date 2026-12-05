'use strict';

const { spawn } = require('node:child_process');

const CODEX_OVERRIDES = [
  'model_provider="lunaroute"',
  'model_providers.lunaroute.name="LunaRoute"',
  'model_providers.lunaroute.base_url="https://gw.lunaroute.com/v1"',
  'model_providers.lunaroute.model_catalog_url="https://gw.lunaroute.com/v1/codex/models"',
  'model_providers.lunaroute.env_key="LUNAROUTE_API_KEY"',
  'model_providers.lunaroute.wire_api="responses"',
  'features.api_key_model_discovery=true',
];

const routeHelp = `Usage: tg lunaroute claude <on|off> [arguments...]
       tg lunaroute codex run [arguments...]

“claude on” routes one Claude Code launch through LunaRoute; “claude off” launches it normally.
“codex run” routes one Codex launch through LunaRoute. Run “codex” directly for normal settings.
These commands do not edit your config files.

Run tg lunaroute login once to save your Token Games LunaRoute key locally.`;

function launch(binary, args, options, spawnProcess) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnProcess(binary, args, options);
    } catch {
      reject(new Error('start'));
      return;
    }
    child.once('error', () => reject(new Error('start')));
    child.once('close', (code, signal) => {
      if (signal) resolve(1);
      else resolve(Number.isInteger(code) ? code : 1);
    });
  });
}

async function runRoute(argv, {
  credentials,
  errors = process.stderr,
  spawnProcess = spawn,
  env = process.env,
} = {}) {
  const [harness, requestedMode, ...passedArgs] = argv;
  const mode = harness === 'codex' && requestedMode === 'run' ? 'on' : requestedMode;
  const args = passedArgs[0] === '--' ? passedArgs.slice(1) : passedArgs;
  if ((argv.length === 1 && ['-h', '--help', 'help'].includes(harness)) ||
      (argv.length === 2 && ['claude', 'codex'].includes(harness) && ['-h', '--help'].includes(requestedMode))) {
    errors.write(routeHelp + '\n');
    return 0;
  }
  const validMode = harness === 'claude' ? ['on', 'off'].includes(mode)
    : harness === 'codex' && requestedMode === 'run';
  if (!validMode) {
    errors.write(routeHelp + '\n');
    return 1;
  }

  const childEnv = { ...env };
  let childArgs = args;
  if (mode === 'on') {
    let key;
    try {
      key = await credentials.load();
    } catch {
      errors.write('Could not read the local LunaRoute key. Run tg lunaroute login again.\n');
      return 1;
    }
    if (!key) {
      errors.write('Run tg lunaroute login to save your LunaRoute key before routing a session.\n');
      return 1;
    }

    if (harness === 'claude') {
      childEnv.ANTHROPIC_BASE_URL = 'https://gw.lunaroute.com';
      childEnv.ANTHROPIC_AUTH_TOKEN = key;
      childEnv.CLAUDE_CODE_GATEWAY_HINT_HEADERS = '1';
    } else {
      childEnv.LUNAROUTE_API_KEY = key;
      childArgs = CODEX_OVERRIDES.flatMap((override) => ['-c', override]).concat(args);
    }
  }

  try {
    return await launch(harness, childArgs, { env: childEnv, stdio: 'inherit' }, spawnProcess);
  } catch {
    errors.write(`${harness === 'claude' ? 'Claude Code' : 'Codex'} could not start. Confirm it is installed and on PATH.\n`);
    return 1;
  }
}

module.exports = { CODEX_OVERRIDES, routeHelp, runRoute };
