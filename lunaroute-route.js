'use strict';

const { spawn } = require('node:child_process');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readSettings(file) {
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error('Expected a regular file.');
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function saveSettings(file, value) {
  const temp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', {mode: 0o600, flag: 'wx'});
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, {force: true});
  }
}

const claudePicker = {
  replaceBuiltInOptions: true,
  options: [
    ['deepseek-4.1-flash', 'DeepSeek 4.1 Flash'],
    ['deepseek-4.1-flash-background', 'DeepSeek v4.1 Flash Background'],
    ['glm-5.3', 'GLM 5.3'],
    ['glm-5.3-background', 'GLM 5.3 Background'],
    ['glm-5.3-flash', 'GLM 5.3 Flash'],
    ['glm-5.3-flash-background', 'GLM 5.3 Flash Background'],
    ['glm-5.3-vision', 'GLM 5.3 Vision'],
    ['glm-5.3-vision-background', 'GLM 5.3 Vision Background'],
    ['muse-spark-open', 'Muse Spark Open'],
    ['muse-spark-open-background', 'Muse Spark Open Background'],
  ].map(([model, label]) => ({model, label, description: 'Managed by LunaRoute'})),
};

function switchClaude(dir, key) {
  const settings = path.join(dir, 'settings.json');
  const backup = path.join(dir, '.token-games-route.json');
  if (!key && !fs.existsSync(dir)) return;
  fs.mkdirSync(dir, {recursive: true, mode: 0o700});
  const lock = backup + '.lock';
  fs.mkdirSync(lock, {mode: 0o700});
  try {
    const saved = readSettings(backup);
    if (!key && saved === null) return;
    const raw = readSettings(settings);
    const config = raw === null ? {} : JSON.parse(raw);
    if (!object(config) || ('env' in config && !object(config.env))) throw new Error('Invalid settings.');
    const routed = {ANTHROPIC_BASE_URL: 'https://gw.lunaroute.com',
      ANTHROPIC_AUTH_TOKEN: key, CLAUDE_CODE_GATEWAY_HINT_HEADERS: '1'};
    const previous = saved === null ? {
      hadFile: raw !== null, hadEnv: 'env' in config,
      env: Object.fromEntries(Object.entries(config.env || {}).filter(([name]) => Object.hasOwn(routed, name))),
    } : JSON.parse(saved);
    if (!object(previous.env)) throw new Error('Invalid backup.');
    if (key) {
      if (!Object.hasOwn(previous, 'hadPicker')) {
        previous.hadPicker = Object.hasOwn(config, 'modelPicker');
        if (previous.hadPicker) previous.modelPicker = config.modelPicker;
        saveSettings(backup, previous);
      }
      config.modelPicker = claudePicker;
      config.env = {...config.env, ...routed};
      saveSettings(settings, config);
    } else {
      if (previous.hadPicker === true) config.modelPicker = previous.modelPicker;
      if (previous.hadPicker === false) delete config.modelPicker;
      config.env ??= {};
      for (const name of Object.keys(routed)) delete config.env[name];
      Object.assign(config.env, previous.env);
      if (!previous.hadEnv && !Object.keys(config.env).length) delete config.env;
      if (!previous.hadFile && !Object.keys(config).length) fs.rmSync(settings, {force: true});
      else saveSettings(settings, config);
      fs.unlinkSync(backup);
    }
  } finally {
    fs.rmdirSync(lock);
  }
}

const CODEX_OVERRIDES = [
  'model_provider="lunaroute"',
  'model_providers.lunaroute.name="LunaRoute"',
  'model_providers.lunaroute.base_url="https://gw.lunaroute.com/v1"',
  'model_providers.lunaroute.model_catalog_url="https://gw.lunaroute.com/v1/codex/models"',
  'model_providers.lunaroute.env_key="LUNAROUTE_API_KEY"',
  'model_providers.lunaroute.wire_api="responses"',
  'features.api_key_model_discovery=true',
];

const routeHelp = `Usage: tg lunaroute claude <on|off>
       tg lunaroute codex run [arguments...]

Run “claude on”, then launch “claude”. Use “claude off” to restore your previous Claude settings.
“codex run” routes one Codex launch through LunaRoute. Run “codex” directly for normal settings.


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
  home = os.homedir(),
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
  if (!validMode || (harness === 'claude' && passedArgs.length)) {
    errors.write(routeHelp + '\n');
    return 1;
  }

  const childEnv = { ...env };
  let childArgs = args;
  let key;
  if (mode === 'on') {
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

    if (harness === 'codex') {
      childEnv.LUNAROUTE_API_KEY = key;
      childArgs = CODEX_OVERRIDES.flatMap((override) => ['-c', override]).concat(args);
    }
  }

  if (harness === 'claude') {
    try {
      switchClaude(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), key);
      return 0;
    } catch {
      errors.write('Could not update Claude settings. Check settings.json, directory permissions, and whether another switch is running.\n');
      return 1;
    }
  }
  try {
    return await launch(harness, childArgs, { env: childEnv, stdio: 'inherit' }, spawnProcess);
  } catch {
    errors.write(`${harness === 'claude' ? 'Claude Code' : 'Codex'} could not start. Confirm it is installed and on PATH.\n`);
    return 1;
  }
}

module.exports = { CODEX_OVERRIDES, routeHelp, runRoute, switchClaude };
