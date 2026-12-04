#!/usr/bin/env node
const { randomUUID } = require('node:crypto');
const { createCredentialStore, promptForKey } = require('./lunaroute-login');
const { routeHelp, runRoute } = require('./lunaroute-route');
const models = require('./systemone-models.json');

const ENDPOINT = 'https://gw.lunaroute.com/v1/systemone';
const UNKNOWN_OUTCOME = 'LunaRoute request outcome is unknown. Check provider usage before submitting again.';
const MAX_BODY_MIB = 12;
function modelLine({ id, description, shape }) {
  return `  ${id} (${shape})  ${description}`;
}
const pricedModelList = models.map((model) => {
  const { inputNanodollars } = model;
  const price = inputNanodollars === null
    ? 'unknown'
    : `USD ${(inputNanodollars / 1000).toFixed(3)} per million input tokens`;
  return `${modelLine(model)}\n    Reference price: ${price}`;
}).join('\n');
const usage = 'Usage: sysone <command> [--help]';
const help = `${usage}

Commands:
  login    Save your LunaRoute API key locally.
  models   List supported models and their request shapes.
  decide   Send a native System One JSON request from stdin.
  claude   Launch Claude Code with LunaRoute on or off for this session.
  codex    Launch Codex with LunaRoute on or off for this session.

Models:
${models.map(modelLine).join('\n')}`;
const commandHelp = {
  login: 'Usage: sysone login\n\nEnter your LunaRoute API key at the hidden terminal prompt.',
  models: 'Usage: sysone models\n\nList supported model IDs, request shapes, descriptions, and reference prices.',
  decide: `Usage: sysone decide < request.json

Send a native JSON object with model, state, and the selected model's questions or fields.
Decision models write the answers map as JSON. Extraction models write JSON with answers and truncated.
Native image and document inputs can be included when the model supports them.
Run sysone models for the list of model IDs and request shapes.
API reference: https://docs.lunaroute.com/api/systemone/`,
  claude: routeHelp,
  codex: routeHelp,
};

class CommandError extends Error {}

class UnknownOutcome extends CommandError {
  constructor() {
    super(UNKNOWN_OUTCOME);
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function readRequest(input) {
  if (input.isTTY) throw new CommandError('Pipe one JSON request to sysone decide on stdin.');
  let size = 0;
  const chunks = [];
  let request;
  try {
    for await (const chunk of input) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_BODY_MIB * 1024 * 1024) throw new CommandError(`The request exceeds ${MAX_BODY_MIB} MiB.`);
      chunks.push(bytes);
    }
    request = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError('Provide one valid JSON request on stdin.');
  }

  const model = isObject(request) && models.find(({ id }) => id === request.model);
  if (!model) throw new CommandError('Set model to a supported ID from sysone models.');

  const { state } = request;
  const shape = request[model.shape];
  const otherShape = model.shape === 'fields' ? 'questions' : 'fields';
  if (!(typeof state === 'string' || isObject(state) || Array.isArray(state)) ||
      !isObject(shape) || !Object.keys(shape).length || Object.hasOwn(request, otherShape)) {
    throw new CommandError(`Provide state (a string, object, or array) and a non-empty ${model.shape} object for this model.`);
  }
  return { request, model };
}

function tokens(usage, key) {
  const value = isObject(usage) ? usage[key] : null;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function sendRequest(request, model, key, fetchDecision) {
  let response;
  try {
    response = await fetchDecision(ENDPOINT, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'LUNAROUTE-API-KEY': key },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(125_000),
    });
  } catch {
    throw new UnknownOutcome();
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status >= 500 || response.status === 408) throw new UnknownOutcome();
    throw new CommandError(`LunaRoute rejected the request (HTTP ${response.status}).`);
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new UnknownOutcome();
  }
  if (!isObject(result) || !isObject(result.answers)) throw new UnknownOutcome();
  const extraction = model.shape === 'fields';
  if (extraction && Object.hasOwn(result, 'truncated') && typeof result.truncated !== 'boolean') {
    throw new UnknownOutcome();
  }
  const truncated = extraction && result.truncated === true;
  const answers = Object.entries(result.answers);
  const requested = request[model.shape];
  if ((!truncated && answers.length !== Object.keys(requested).length) ||
      !answers.every(([name, answer]) => Object.hasOwn(requested, name) && isObject(answer))) {
    throw new UnknownOutcome();
  }
  return {
    response: extraction ? { answers: result.answers, truncated } : result.answers,
    decisions: answers.length,
    inputTokens: tokens(result.usage, 'input_tokens'),
    outputTokens: tokens(result.usage, 'output_tokens'),
  };
}

async function run(argv, {
  input = process.stdin,
  output = process.stdout,
  errors = process.stderr,
  credentials = createCredentialStore(),
  readKey = promptForKey,
  fetchDecision = globalThis.fetch,
  writeReceipt = (receipt) => require('./decision-usage').writeReceipt(receipt),
  spawnProcess,
} = {}) {
  try {
    const [command, option] = argv;
    if (!argv.length || (argv.length === 1 && ['-h', '--help', 'help'].includes(command))) {
      output.write(help + '\n');
      return 0;
    }
    if (argv.length === 2 && command === 'help' && Object.hasOwn(commandHelp, option)) {
      output.write(commandHelp[option] + '\n');
      return 0;
    }
    if (argv.length === 2 && Object.hasOwn(commandHelp, command) && ['-h', '--help'].includes(option)) {
      output.write(commandHelp[command] + '\n');
      return 0;
    }
    if (command === 'claude' || command === 'codex') {
      return await runRoute(argv, { credentials, errors, spawnProcess });
    }
    if (argv.length !== 1) throw new CommandError(usage + '\nRun sysone --help for available commands.');
    if (command === 'models') {
      output.write(pricedModelList + '\n');
      return 0;
    }
    if (command === 'login') {
      if (!input.isTTY || !errors.isTTY) {
        throw new CommandError('Run sysone login in a terminal to enter your LunaRoute API key.');
      }
      try {
        await credentials.save(await readKey(input, errors));
      } catch {
        throw new CommandError('Could not save the LunaRoute API key locally.');
      }
      errors.write('LunaRoute API key saved locally.\n');
      return 0;
    }
    if (command !== 'decide') throw new CommandError(usage + '\nRun sysone --help for available commands.');

    const { request, model } = await readRequest(input);
    let key;
    try {
      key = await credentials.load();
    } catch {
      throw new CommandError('Could not read the local LunaRoute API key.');
    }
    if (!key) throw new CommandError('Run sysone login to save your LunaRoute API key.');
    const id = randomUUID();
    let result;
    let unknown;
    try {
      result = await sendRequest(request, model, key, fetchDecision);
    } catch (error) {
      if (!(error instanceof UnknownOutcome)) throw error;
      unknown = error;
    }
    try {
      await writeReceipt({
        id, completedAt: new Date().toISOString(), model: request.model,
        decisions: result?.decisions ?? 0,
        inputTokens: result?.inputTokens ?? null,
        outputTokens: result?.outputTokens ?? null,
      });
    } catch {
      errors.write('The local LunaRoute usage receipt could not be saved.\n');
    }
    if (unknown) throw unknown;
    output.write(JSON.stringify(result.response) + '\n');
    return 0;
  } catch (error) {
    const message = error instanceof CommandError ? error.message : 'Token Games could not complete the command.';
    errors.write(message + '\n');
    return 1;
  }
}

if (require.main === module) {
  run(process.argv.slice(2)).then((status) => { process.exitCode = status; });
}

module.exports = { run };
