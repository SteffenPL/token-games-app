#!/usr/bin/env node
'use strict';

const { createCredentialStore } = require('./lunaroute-login');
const { runInvestment, usage: investmentHelp } = require('./investment-cli');
const { runCapture } = require('./capture-cli');
const { routeHelp, runRoute } = require('./lunaroute-route');
const { run: runSystemOne } = require('./sysone');
const { runUninstall, uninstallHelp } = require('./uninstall-cli');
const routeModels = require('./lunaroute-models.json');

const help = `Usage: tg <command> [options]

Capture local usage:
  tg capture start|stop       Start or finish a Token Games capture.
  tg investment               Review and confirm a capture for a completed final.

Use LunaRoute:
  tg lunaroute login          Save the key from your Token Games LunaRoute page.
  tg lunaroute claude on|off  Launch Claude Code through LunaRoute or normally.
  tg lunaroute codex on|off   Launch Codex through LunaRoute or normally.
  tg lunaroute models         List the featured models, makers, and model IDs.

System One:
  tg sysone models            List decision and extraction models.
  tg sysone decide            Send a System One JSON request from stdin.

Remove Token Games commands:
  tg uninstall                Remove the tg command; choose separately whether to delete local data.

Use “tg help <command>” for details. The older sysone command remains available for compatibility.`;

const helpByCommand = {
  investment: investmentHelp,
  capture: 'Usage: tg capture <start|stop>\n\nStart or stop a laptop-wide usage capture in the running Token Games app.',
  lunaroute: `Usage: tg lunaroute <login|models|claude|codex> ...

  login                 Save your Token Games LunaRoute key in the private local key store.
  models                List featured models and their makers.
  claude on|off [args]  Route a Claude Code session through LunaRoute or use normal settings.
  codex on|off [args]   Route a Codex session through LunaRoute or use normal settings.

${routeHelp}`,
  sysone: 'Usage: tg sysone <login|models|decide> [options]\n\nUse “tg sysone --help” for model details and request formats.',
  uninstall: uninstallHelp,
};

function printRouteModels(output) {
  output.write('Featured LunaRoute models (availability depends on your access):\n');
  for (const model of routeModels) {
    output.write(`  ${model.name} · ${model.id}\n    ${model.maker} — ${model.description}\n`);
  }
  output.write('Check the live catalog for current availability: https://docs.lunaroute.com/models/\n');
  return 0;
}

async function run(argv, dependencies = {}) {
  const { output = process.stdout, errors = process.stderr } = dependencies;
  const [command, subcommand, ...rest] = argv;
  if (!argv.length || (['-h', '--help', 'help'].includes(command) && argv.length === 1)) {
    output.write(help + '\n');
    return 0;
  }
  if (command === 'help') {
    const detail = helpByCommand[subcommand];
    if (!detail || rest.length) {
      errors.write('Usage: tg help <capture|lunaroute|sysone|uninstall>\n');
      return 1;
    }
    output.write(detail + '\n');
    return 0;
  }
  if (argv.length === 2 && ['-h', '--help'].includes(subcommand) && helpByCommand[command]) {
    output.write(helpByCommand[command] + '\n');
    return 0;
  }
  if (command === 'investment' || (command === 'capture' && ['runs', 'review', 'submit'].includes(subcommand))) {
    return runInvestment(argv.slice(1), dependencies);
  }
  if (command === 'capture') return runCapture(argv.slice(1), dependencies);
  if (command === 'sysone') return runSystemOne(argv.slice(1), dependencies);
  if (command === 'lunaroute') {
    if (subcommand === 'login' && !rest.length) return runSystemOne(['login'], dependencies);
    if (subcommand === 'models' && !rest.length) return printRouteModels(output);
    if (subcommand === 'claude' || subcommand === 'codex') {
      return runRoute(argv.slice(1), {
        credentials: dependencies.credentials || createCredentialStore(),
        errors,
        spawnProcess: dependencies.spawnProcess,
      });
    }
    output.write(helpByCommand.lunaroute + '\n');
    return subcommand ? 1 : 0;
  }
  if (command === 'uninstall') return runUninstall(argv.slice(1), dependencies);
  if (['login', 'models', 'decide'].includes(command)) return runSystemOne(argv, dependencies);
  if (command === 'claude' || command === 'codex') {
    return runRoute(argv, { credentials: dependencies.credentials || createCredentialStore(), errors,
      spawnProcess: dependencies.spawnProcess });
  }
  errors.write('Unknown command. Run “tg help” to see the available commands.\n');
  return 1;
}

if (require.main === module) run(process.argv.slice(2)).then(status => { process.exitCode = status; });

module.exports = { help, run };
