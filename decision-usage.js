const { createHash, randomUUID } = require('node:crypto');
const { link, mkdir, open, readdir, readFile, unlink } = require('node:fs/promises');
const { homedir } = require('node:os');
const { join } = require('node:path');
const models = require('./systemone-models.json');

const rateVersion = 1;
const inputRates = new Map(models.map(({ id, inputNanodollars }) => [id, inputNanodollars]));

function receiptDirectory() {
  return join(homedir(), '.token-games', 'decision-receipts');
}

function nonnegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function checkedAmount(value) {
  if (!nonnegativeInteger(value)) throw new Error('Decision usage exceeds the supported meter range.');
  return value;
}

async function writeReceipt({ id, completedAt, model, decisions, inputTokens, outputTokens },
  directory = receiptDirectory()) {
  const time = new Date(completedAt ?? NaN);
  if (typeof id !== 'string' || !id || !Number.isFinite(time.getTime()) ||
      !inputRates.has(model) || !nonnegativeInteger(decisions)) {
    throw new Error('Invalid decision usage receipt.');
  }
  const requestId = createHash('sha256').update(id).digest('hex');
  const input = nonnegativeInteger(inputTokens) ? inputTokens : null;
  const output = nonnegativeInteger(outputTokens) ? outputTokens : null;
  const inputRate = inputRates.get(model);
  const receipt = {
    requestId, completedAt: time.toISOString(), model, decisions,
    inputTokens: input, outputTokens: output, rateVersion,
    nanodollars: input === null || inputRate === null ? null : checkedAmount(input * inputRate),
  };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, '.' + randomUUID() + '.tmp');
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(receipt) + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
    // A hard link publishes the completed file only if this ID has no receipt.
    await link(temporary, join(directory, requestId + '.json'));
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    await unlink(temporary);
  }
}

function decisionMultiplier() {
  const raw = process.env.TOKEN_GAMES_DECISION_MULTIPLIER ?? '1';
  const multiplier = Number(raw);
  if (!/^\d+$/.test(raw) || !nonnegativeInteger(multiplier)) {
    throw new Error('TOKEN_GAMES_DECISION_MULTIPLIER must be a nonnegative integer.');
  }
  return multiplier;
}

async function readDecisionUsage(start, end, directory, receipts, amounts) {
  let files;
  try {
    files = await readdir(directory);
  } catch (error) {
    if (error.code === 'ENOENT') {
      receipts.clear();
      return null;
    }
    throw error;
  }
  const listed = new Set(files);
  for (const filename of receipts.keys()) {
    if (!listed.has(filename)) receipts.delete(filename);
  }
  const from = Date.parse(start);
  const until = Date.parse(end);
  const summary = { requests: 0, count: 0, inputTokens: 0, outputTokens: 0, unknownRequests: 0 };
  let nanodollars = 0;
  let priced = 0;
  let inputKnown = false;
  let outputKnown = false;
  for (const filename of files) {
    if (!/^[a-f0-9]{64}\.json$/.test(filename)) continue;
    let receipt = receipts.get(filename);
    if (!receipt) {
      try {
        receipt = JSON.parse(await readFile(join(directory, filename), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      receipt.completed = Date.parse(receipt.completedAt);
      receipts.set(filename, receipt);
    }
    const completed = receipt.completed;
    if (!(completed >= from && completed < until)) continue;
    summary.requests++;
    summary.count = checkedAmount(summary.count + receipt.decisions);
    const hasInput = nonnegativeInteger(receipt.inputTokens);
    const hasOutput = nonnegativeInteger(receipt.outputTokens);
    const hasCost = nonnegativeInteger(receipt.nanodollars);
    if (hasInput) {
      summary.inputTokens = checkedAmount(summary.inputTokens + receipt.inputTokens);
      inputKnown = true;
    }
    if (hasOutput) {
      summary.outputTokens = checkedAmount(summary.outputTokens + receipt.outputTokens);
      outputKnown = true;
    }
    if (hasCost) {
      nanodollars = checkedAmount(nanodollars + receipt.nanodollars);
      if (amounts && receipt.nanodollars) {
        const at = new Date(completed).toISOString();
        amounts.set(at, checkedAmount((amounts.get(at) || 0) + receipt.nanodollars));
      }
      priced++;
    }
    if (!hasInput || !hasOutput || !hasCost) summary.unknownRequests++;
  }
  if (!summary.requests) return null;
  const multiplier = decisionMultiplier();
  return {
    ...summary, multiplier,
    inputTokens: inputKnown ? summary.inputTokens : null,
    outputTokens: outputKnown ? summary.outputTokens : null,
    nanodollars: priced ? nanodollars : null,
    gameFeeNanodollars: priced ? checkedAmount(nanodollars * multiplier) : null,
  };
}

function createDecisionUsageReader(directory = receiptDirectory()) {
  // Published receipts are immutable. Reuse their metadata across samples.
  const receipts = new Map();
  return (start, end, amounts) => readDecisionUsage(start, end, directory, receipts, amounts);
}

module.exports = { writeReceipt, createDecisionUsageReader };
