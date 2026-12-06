#!/usr/bin/env node
'use strict';

const { createCredentialStore, promptForKey } = require('./lunaroute-login');
const { runInvestment, usage: investmentHelp } = require('./investment-cli');
const { runCapture } = require('./capture-cli');
const { routeHelp, runRoute } = require('./lunaroute-route');
const { run: runSystemOne } = require('./systemone');
const { runUninstall, uninstallHelp } = require('./uninstall-cli');
const routeModels = require('./lunaroute-models.json');

const help = `Usage: tg <command> [options]

Capture local usage:
  tg capture start|stop       Start or finish a Token Games capture.
  tg capture submit --game ID Attach the stopped capture to a completed game.
  tg investment               Review and confirm a capture for a completed final.

Use LunaRoute:
  tg lunaroute login          Save the key from your Token Games LunaRoute page.
  tg lunaroute claude on|off  Enable or restore routing for subsequent Claude launches.
  tg lunaroute codex run     Run one Codex session through LunaRoute.
  tg lunaroute models         List the featured models, makers, and model IDs.

System One:
  tg systemone models         List decision and extraction models.
  tg systemone decide         Send a System One JSON request from stdin.

Remove Token Games commands:
  tg uninstall                Remove the tg command; choose separately whether to delete local data.

Use “tg help <command>” for details.`;

const helpByCommand = {
  investment: investmentHelp,
  capture: 'Usage: tg capture <start|stop> or tg capture submit --game GAME_ID\n\nSubmit the stopped capture from the signed-in app. For practice set ARENA_PRACTICE_SCENARIO, ARENA_PRACTICE_SESSION and ARENA_PRACTICE_ATTEMPT from the prompt. For finals use ARENA_SCENARIO_TOKEN.',
  lunaroute: `Usage: tg lunaroute <login|models|claude|codex> ...

  login                 Save your Token Games LunaRoute key in the private local key store.
  models                List featured models and their makers.
  claude on|off         Enable LunaRoute for Claude or restore previous settings.
  codex run [args]      Run one Codex session through LunaRoute; use codex directly for normal settings.

${routeHelp}`,
  systemone: 'Usage: tg systemone <models|decide> [options]\n\nUse “tg systemone --help” for model details and request formats.',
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
      errors.write('Usage: tg help <capture|investment|lunaroute|systemone|uninstall>\n');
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
  if (command === 'systemone') return runSystemOne(argv.slice(1), dependencies);
  if (command === 'lunaroute') {
    if (subcommand === 'login' && !rest.length) {
      const credentials = dependencies.credentials || createCredentialStore();
      try {
        if (dependencies.input && !dependencies.input.isTTY) throw new Error('terminal');
        await credentials.save(await (dependencies.readKey || promptForKey)(dependencies.input, errors));
      } catch {
        errors.write('Could not save the LunaRoute API key locally. Run tg lunaroute login in a terminal.\n');
        return 1;
      }
      errors.write('LunaRoute key saved locally.\n');
      return 0;
    }
    if (subcommand === 'models' && !rest.length) return printRouteModels(output);
    if (subcommand === 'claude' || subcommand === 'codex') {
      return runRoute(argv.slice(1), {
        credentials: dependencies.credentials || createCredentialStore(),
        errors,
        spawnProcess: dependencies.spawnProcess,
        home: dependencies.home, env: dependencies.env,
      });
    }
    output.write(helpByCommand.lunaroute + '\n');
    return subcommand ? 1 : 0;
  }
  if (command === 'uninstall') return runUninstall(argv.slice(1), dependencies);
  errors.write('Unknown command. Run “tg help” to see the available commands.\n');
  return 1;
}

if (require.main === module) run(process.argv.slice(2)).then(status => { process.exitCode = status; });

module.exports = { help, run };
