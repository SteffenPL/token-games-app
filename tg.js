#!/usr/bin/env node
const { randomUUID } = require('node:crypto');
const { createCredentialStore, promptForKey } = require('./lunaroute-login');

const ENDPOINT = 'https://gw.lunaroute.com/v1/systemone';
const MODELS = ['clef-flash', 'djev'];
const UNKNOWN_OUTCOME = 'LunaRoute decision outcome is unknown. Check provider usage before submitting again.';
const USAGE = 'Usage: tg login | tg decide < request.json';
const MAX_BODY_BYTES = 8 * 1024 * 1024;

class CommandError extends Error {}

class UnknownOutcome extends CommandError {
  constructor() {
    super(UNKNOWN_OUTCOME);
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function readDecision(input) {
  if (input.isTTY) throw new CommandError('Pipe one JSON decision request to tg decide on stdin.');
  let size = 0;
  const chunks = [];
  let request;
  try {
    for await (const chunk of input) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_BODY_BYTES) throw new CommandError('The decision request exceeds 8 MiB.');
      chunks.push(bytes);
    }
    request = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError('Provide one valid JSON decision request on stdin.');
  }

  if (!isObject(request) || !MODELS.includes(request.model)) {
    throw new CommandError('Set model to clef-flash or djev in the JSON request.');
  }

  const { state, questions } = request;
  if (!(typeof state === 'string' || isObject(state) || Array.isArray(state)) ||
      !isObject(questions) || !Object.keys(questions).length) {
    throw new CommandError('Provide state (a string, object, or array) and a non-empty questions object.');
  }
  return request;
}

function tokens(usage, key) {
  const value = isObject(usage) ? usage[key] : null;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function requestDecision(request, key, fetchDecision) {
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
    throw new CommandError(`LunaRoute rejected the decision request (HTTP ${response.status}).`);
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new UnknownOutcome();
  }
  const questions = Object.keys(request.questions);
  if (!isObject(result) || !isObject(result.answers) ||
      Object.keys(result.answers).length !== questions.length ||
      !questions.every((name) => Object.hasOwn(result.answers, name) && isObject(result.answers[name]))) {
    throw new UnknownOutcome();
  }
  return {
    answers: result.answers,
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
} = {}) {
  try {
    if (argv.length === 1 && ['-h', '--help', 'help'].includes(argv[0])) {
      output.write(USAGE + '\n');
      return 0;
    }
    if (argv.length === 1 && argv[0] === 'login') {
      if (!input.isTTY || !errors.isTTY) {
        throw new CommandError('Run tg login in a terminal to enter your LunaRoute API key.');
      }
      try {
        await credentials.save(await readKey(input, errors));
      } catch {
        throw new CommandError('Could not save the LunaRoute API key locally.');
      }
      errors.write('LunaRoute API key saved locally.\n');
      return 0;
    }
    if (argv.length !== 1 || argv[0] !== 'decide') throw new CommandError(USAGE);

    const request = await readDecision(input);
    let key;
    try {
      key = await credentials.load();
    } catch {
      throw new CommandError('Could not read the local LunaRoute API key.');
    }
    if (!key) throw new CommandError('Run tg login to save your LunaRoute API key.');
    const id = randomUUID();
    let result;
    let unknown;
    try {
      result = await requestDecision(request, key, fetchDecision);
    } catch (error) {
      if (!(error instanceof UnknownOutcome)) throw error;
      unknown = error;
    }
    try {
      await writeReceipt({
        id, completedAt: new Date().toISOString(), model: request.model,
        decisions: result ? Object.keys(result.answers).length : 0,
        inputTokens: result?.inputTokens ?? null,
        outputTokens: result?.outputTokens ?? null,
      });
    } catch {
      errors.write('The local LunaRoute usage receipt could not be saved.\n');
    }
    if (unknown) throw unknown;
    output.write(JSON.stringify(result.answers) + '\n');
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
