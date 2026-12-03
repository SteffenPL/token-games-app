const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {createHash} = require('node:crypto');

const version = '1.10.1';
const release = 'https://github.com/betterleaks/betterleaks/releases/tag/v' + version;
const downloads = {
  'linux-x64':'c174b42d7aa60caf58c0c3e555c0e4bed01fe6b0d99a412bce777b5af4ce913e',
  'linux-arm64':'62a63199f9f61a6b5e5a6f58f048493db20fbc8c770014f4d903a4d97886e1bf',
  'darwin-x64':'1ae2e3885d161918d8ad2e911e205e73f0d9ffba52c85b38126586c52d355ef4',
  'darwin-arm64':'ca91eb3b006f15478411f235b5e2712fb15cea74f6701ebadc2364efe0af1403',
  'windows-x64':'53d4b37635a999992fb8e1d79f8215279315cbb3b4139314289b69407e79143d',
  'windows-arm64':'f93d26dfc7b939f967c74e3f908b44faec1b1cb6ffb29c75c0a1d7e713ab8f70',
};
const windows = process.platform === 'win32';
const platform = (windows ? 'windows' : process.platform) + '-' + process.arch;
const executable = windows ? 'betterleaks.exe' : 'betterleaks';
const suffix = windows ? '.zip' : '.tar.gz';
const installed = path.join(os.homedir(), '.token-games', 'betterleaks-' + version, executable);

function invoke(bin, args, options, input, allowed = [0]) {
  return new Promise((resolve, reject) => {
    const child = execFile(bin, args, {windowsHide:true, ...options}, (error, stdout, stderr) => {
      if (!error || allowed.includes(error.code)) resolve({stdout, stderr, code:error?.code || 0});
      else reject(new Error('Scanner command failed.'));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function installScanner() {
  const hash = downloads[platform];
  if (!hash) throw new Error('Use the manual scanner installation for this platform.');
  const filename = 'betterleaks_' + version + '_' + platform.replace('-', '_') + suffix;
  const url = release.replace('/tag/', '/download/') + '/' + filename;
  const response = await fetch(url, {signal:AbortSignal.timeout(30000)});
  if (!response.ok) throw new Error('The scanner download is unavailable.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 32 * 1024 * 1024) throw new Error('The scanner download exceeds the installation limit.');
    chunks.push(chunk);
  }
  const archive = Buffer.concat(chunks);
  if (createHash('sha256').update(archive).digest('hex') !== hash)
    throw new Error('The scanner download did not match its checksum.');
  const destination = path.dirname(installed);
  await fs.mkdir(destination, {recursive:true, mode:0o700});
  const dir = await fs.mkdtemp(path.join(destination, 'install-'));
  try {
    const filename = path.join(dir, 'scanner' + suffix);
    await fs.writeFile(filename, archive, {mode:0o600});
    await invoke('tar', ['-xf', filename, executable], {cwd:dir, timeout:10000});
    const binary = path.join(dir, executable);
    if (!(await fs.lstat(binary)).isFile()) throw new Error('The release archive is missing the scanner.');
    await fs.chmod(binary, 0o700);
    await fs.rename(binary, installed);
  } finally { await fs.rm(dir, {recursive:true, force:true}); }
}

async function scanText(text) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'token-games-scan-'));
  const configured = process.env.BETTERLEAKS_BIN;
  const env = {PATH:process.env.PATH, HOME:dir, TMPDIR:dir, TEMP:dir, TMP:dir, USERPROFILE:dir,
    LANG:'C.UTF-8', NO_COLOR:'1', SystemRoot:process.env.SystemRoot};
  const options = {cwd:dir, env, timeout:60000, maxBuffer:32 * 1024 * 1024};
  try {
    const bin = configured ? (/[\\/]/.test(configured) ? path.resolve(configured) : configured) :
      (await fs.stat(installed).catch(() => null))?.isFile() ? installed : executable;
    const identity = await invoke(bin, ['version'], {...options, timeout:5000, maxBuffer:1024});
    if (identity.stdout.trim() !== version) throw new Error('Unsupported Betterleaks version.');
    const result = await invoke(bin, ['stdin', '--no-banner', '--no-color', '--log-level', 'warn',
      '--report-format', 'json', '--report-path', '-', '--redact=0', '--exit-code', '10',
      '--ignore-gitleaks-allow', '--max-target-megabytes', '32'], options, text, [0,10]);
    const diagnostics = result.stderr.split('\n').filter(line => line.trim());
    if (diagnostics.some(line => !/^.*WRN leaks found: \d+\s*$/.test(line)))
      throw new Error('Betterleaks did not complete the scan.');
    const rows = JSON.parse(result.stdout);
    if (!Array.isArray(rows) || (result.code === 0) !== (rows.length === 0) || rows.some(row =>
      !row || typeof row.Secret !== 'string' || !row.Secret || !Number.isSafeInteger(row.StartLine) ||
      !Number.isSafeInteger(row.EndLine) || row.StartLine < 1 || row.EndLine < row.StartLine))
      throw new Error('Unexpected Betterleaks report.');
    return {version, findings:rows.map(row => ({secret:row.Secret, start:row.StartLine, end:row.EndLine}))};
  } finally { await fs.rm(dir, {recursive:true, force:true}); }
}

async function maskAndScan(record, scan = scanText) {
  const slots = [];
  let line = 1;
  function visit(value) {
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === 'string') {
        const end = line + child.split('\n').length - 1;
        slots.push({value, key, start:line, end});
        line = end + 1;
      } else if (child && typeof child === 'object') visit(child);
    }
  }
  visit(record);
  const projection = () => slots.map(slot => slot.value[slot.key]).join('\n');
  const first = await scan(projection());
  function replace(slot, text) {
    const {value,key} = slot;
    if (value === record && ['session_id','revision'].includes(key))
      throw new Error('Betterleaks found a secret in a required record identifier.');
    value[key] = text;
  }
  for (const finding of first.findings) {
    const {secret, start, end} = finding;
    const matches = slots.filter(slot => slot.value[slot.key].includes(secret));
    if (matches.length) {
      for (const slot of matches) replace(slot, slot.value[slot.key].replaceAll(secret, '[redacted]'));
    } else {
      const affected = slots.filter(slot => slot.start <= end && slot.end >= start);
      if (!affected.length) throw new Error('Betterleaks finding could not be mapped to upload text.');
      for (const slot of affected) replace(slot, '[redacted]');
    }
  }
  const final = await scan(projection());
  const serialized = await scan(JSON.stringify(record));
  if (final.version !== first.version || final.findings.length ||
      serialized.version !== final.version || serialized.findings.length)
    throw new Error('Betterleaks could not verify the masked selection.');
  return {status:'scanned', version:final.version, masked:first.findings.length};
}

module.exports = {installScanner, scanText, maskAndScan, release, version, canInstall:!!downloads[platform]};
