'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const runtimeFile = path.join(os.homedir(), '.token-games', 'app-server.json');

function registerLocalApp(port) {
  const directory = path.dirname(runtimeFile);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = `${runtimeFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ pid: process.pid, port }) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, runtimeFile);
}

function unregisterLocalApp(port) {
  try {
    const current = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
    if (current.pid === process.pid && current.port === port) fs.unlinkSync(runtimeFile);
  } catch (error) {
    if (error.code !== 'ENOENT') return;
  }
}

function readLocalApp() {
  const current = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
  if (!Number.isInteger(current.port) || current.port < 1 || current.port > 65535) {
    throw new Error('invalid');
  }
  return `http://127.0.0.1:${current.port}`;
}

module.exports = { readLocalApp, registerLocalApp, unregisterLocalApp };
