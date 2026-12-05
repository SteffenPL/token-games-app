const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

function windowsProtection(value, operation) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
    `$result = [Security.Cryptography.ProtectedData]::${operation}($bytes, $null, $scope)`,
    '[Console]::Write([Convert]::ToBase64String($result))',
  ].join('\n');

  return new Promise((resolve, reject) => {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows',
      'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let result = '';
    child.stdout.setEncoding('ascii').on('data', (chunk) => { result += chunk; });
    const failure = () => reject(new Error('Windows could not access the LunaRoute credential.'));
    child.once('error', failure);
    child.stdin.once('error', failure);
    child.once('close', (code) => {
      if (code === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(result)) {
        resolve(Buffer.from(result, 'base64'));
      } else {
        failure();
      }
    });
    child.stdin.end(value.toString('base64'));
  });
}

function cleanKey(value) {
  const key = value.trim();
  if (!/^[!-~]{1,4096}$/.test(key)) throw new Error('Enter a valid LunaRoute API key.');
  return key;
}

function createCredentialStore({
  platform = process.platform, home = os.homedir(),
  protect = windowsProtection,
} = {}) {
  const directory = path.join(home, '.token-games', 'lunaroute');
  const encrypted = platform === 'win32';
  const file = path.join(directory, encrypted ? 'lunaroute.dpapi' : 'lunaroute.key');

  async function checkDirectory() {
    const info = await fs.lstat(directory);
    if (!info.isDirectory() || (!encrypted && (info.mode & 0o077 || info.uid !== process.getuid()))) {
      throw new Error('The LunaRoute credential directory must be private.');
    }
  }

  return {
    async save(value) {
      const data = Buffer.from(cleanKey(value));
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await checkDirectory();
      const temporary = path.join(directory, randomUUID());
      try {
        await fs.writeFile(temporary, encrypted ? await protect(data, 'Protect') : data,
          { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, file);
      } finally {
        await fs.rm(temporary, { force: true });
      }
    },

    async load() {
      let data;
      try {
        await checkDirectory();
        const info = await fs.lstat(file);
        if (!info.isFile() || (!encrypted && (info.mode & 0o077 || info.uid !== process.getuid()))) {
          throw new Error('The LunaRoute credential file must be private.');
        }
        data = await fs.readFile(file);
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
      if (encrypted) data = await protect(data, 'Unprotect');
      return cleanKey(data.toString('utf8'));
    },
  };
}

function promptForKey(input = process.stdin, output = process.stderr) {
  if (!input.isTTY || !output.isTTY) {
    throw new Error('Run tg lunaroute login in a terminal to enter your LunaRoute API key.');
  }
  return new Promise((resolve, reject) => {
    const wasRaw = input.isRaw;
    let key = '';
    function done(error) {
      input.off('data', onData);
      input.off('end', cancel);
      input.off('error', cancel);
      input.setRawMode(wasRaw);
      input.pause();
      output.write('\n');
      if (error) reject(error);
      else resolve(key);
    }

    function cancel() {
      done(new Error('LunaRoute login canceled.'));
    }

    function onData(chunk) {
      // Ignore terminal escape sequences, including bracketed paste markers.
      for (const character of chunk.toString('utf8').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')) {
        if (character === '\r' || character === '\n') return done();
        if (character === '\x03' || character === '\x04') return cancel();
        if (character === '\x7f' || character === '\b') key = key.slice(0, -1);
        else if (character === '\x15') key = '';
        else if (character >= ' ' && key.length < 4097) key += character;
      }
    }

    input.setRawMode(true);
    output.write('LunaRoute API key: ');
    input.on('data', onData);
    input.once('end', cancel);
    input.once('error', cancel);
    input.resume();
  });
}

module.exports = { cleanKey, createCredentialStore, promptForKey };
