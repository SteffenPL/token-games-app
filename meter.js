const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Readable } = require('node:stream');
const { createInterface } = require('node:readline');

const { bounds, activeInRange } = require('./activity-dates');

const execute = promisify(execFile);

async function run(args) {
  const binary = process.env.AGENTSVIEW_BIN || 'agentsview';
  let stdout;
  try {
    ({ stdout } = await execute(binary, args, {
      timeout: 180000, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
    }));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('Install AgentsView and put agentsview on PATH, then refresh.');
    }
    throw new Error('AgentsView could not finish this request. Check its version and local daemon, then retry.');
  }
  if (args[0] === 'daemon') return stdout;
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error('AgentsView returned an unreadable report.');
  }
}

function daemonConnection(daemonOutput) {
  const address = daemonOutput.match(/https?:\/\/[^\s)]+/)?.[0];
  if (!address) throw new Error('Could not find the local AgentsView daemon address.');
  let url;
  try { url = new URL(address); } catch { throw new Error('Check the local AgentsView daemon address.'); }
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.username || url.password) throw new Error('AgentsView must listen on a loopback address.');
  const configured = process.env.TOKEN_GAMES_AGENTSVIEW_URL;
  if (configured && new URL(configured).origin !== url.origin) {
    throw new Error('TOKEN_GAMES_AGENTSVIEW_URL differs from the CLI daemon. Select its AGENTSVIEW_DATA_DIR or unset the URL.');
  }
  const headers = { Origin: url.origin, 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  if (process.env.TOKEN_GAMES_AGENTSVIEW_TOKEN) {
    headers.Authorization = 'Bearer ' + process.env.TOKEN_GAMES_AGENTSVIEW_TOKEN;
  }
  return { url, headers };
}

// The CLI's source sync also contacts every configured remote host. The
// writable daemon's /sync endpoint scans only this installation's sources.
async function syncLocal(read) {
  const started = await read(['daemon', 'start']);
  const { url, headers } = daemonConnection(started);
  let res;
  try {
    res = await fetch(new URL('/api/v1/sync?wait=true&changes_only=false', url), {
      method: 'POST', headers, body: '{}', redirect: 'error', signal: AbortSignal.timeout(180000),
    });
  } catch {
    throw new Error('Could not reach the local AgentsView daemon. Check its address and retry.');
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error('Local AgentsView sync failed (HTTP ' + res.status + '). Check daemon access and retry.');
  }
  const stream = Readable.fromWeb(res.body);
  let event;
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      if (line.startsWith('data:') && event === 'done') {
        const stats = JSON.parse(line.slice(5));
        if (stats.aborted || stats.failed || stats.changes_only) {
          throw new Error('AgentsView could not finish scanning every local source. Retry after checking the daemon.');
        }
        return;
      }
      if (event === 'error') break;
    }
    throw new Error('AgentsView did not complete the local source scan. Retry after checking the daemon.');
  } finally {
    stream.destroy();
  }
}

async function listSessions(read = run, range = null) {
  const interval = bounds(range);
  const seen = new Set();
  const sessions = new Map();
  const cursors = new Set();
  let cursor = '';
  do {
    const page = await read(['session', 'list', '--json', '--machine', 'local',
      '--sort', 'id', '--limit', '500', '--include-one-shot', '--include-automated',
      '--include-children', ...(cursor ? ['--cursor', cursor] : [])]);
    for (const s of page.sessions) {
      if (typeof s.id !== 'string' || !s.id || s.id.startsWith('-')) {
        throw new Error('AgentsView returned an invalid session ID.');
      }
      seen.add(s.id);
      if (!(await activeInRange(s, interval, read))) continue;
      sessions.set(s.id, {
        id: s.id, title: s.display_name || s.first_message || s.id,
        folder: s.cwd || '', project: s.project || '', agent: s.agent || '',
        startedAt: s.started_at || '', updatedAt: s.ended_at || s.started_at || '',
      });
    }
    cursor = page.next_cursor;
    if (cursor && cursors.has(cursor)) throw new Error('Session discovery did not finish. Refresh to retry.');
    cursors.add(cursor);
    if (!cursor && seen.size !== page.total) throw new Error('Sessions changed during discovery. Refresh to retry.');
  } while (cursor);
  return [...sessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function amount(value) {
  const n = value?.microdollars;
  if (!Number.isSafeInteger(n)) throw new Error('AgentsView returned an invalid USD figure.');
  return n;
}

function sessionCost(result) {
  const u = result?.usage;
  const missing = { microdollars: null, status: 'unavailable' };
  if (!u || result.exit_code !== 0) return missing;
  if (u.has_cost) {
    const partial = u.refresh_incomplete || u.capture_coverage?.uncaptured_turns > 0;
    return { microdollars: amount(u.cost), status: partial ? 'partial' : 'available' };
  }
  // AgentsView leaves the session total unset when *any* model is unpriced.
  // A row can still have a known fee (e.g. web searches) on an unpriced model.
  const known = (u.breakdown || []).filter(row => row.has_cost || row.cost?.microdollars > 0);
  if (!known.length) return missing;
  return { microdollars: known.reduce((sum, row) => sum + amount(row.cost), 0), status: 'partial' };
}

function preStartUsage(id, result, cutoff) {
  const usage = result?.usage;
  if (usage?.session_id !== id || result.exit_code !== 0) {
    return { id, rows: [], partial: true };
  }
  let partial = usage.refresh_incomplete || usage.capture_coverage?.uncaptured_turns > 0 ||
    usage.breakdown_count > (usage.breakdown?.length || 0);
  const rows = (usage.breakdown || []).filter(row => {
    if (row.subagent_session_id) return false;
    const time = Date.parse(row.timestamp);
    if (!Number.isFinite(time)) partial = true;
    return time < cutoff;
  });
  return { id, agent: usage.agent, rows, partial, measured: !!usage.breakdown?.length };
}

async function messageIdentities(read, { id, agent, rows }) {
  const pending = new Set(rows.filter(row => row.source === 'message' &&
    Number.isSafeInteger(row.message_ordinal)).map(row => row.message_ordinal).sort((a, b) => a - b));
  const identities = new Map();
  while (pending.size) {
    const from = pending.values().next().value;
    let page;
    try {
      page = await read(['session', 'messages', id, '--from', String(from), '--limit', '100', '--json']);
    } catch {
      // Leave unidentified contributions out of the partial estimate.
      break;
    }
    for (const message of page.messages || []) {
      if (message.session_id !== id || !pending.has(message.ordinal)) continue;
      const provider = message.claude_message_id && message.claude_request_id
        ? JSON.stringify(['claude', message.claude_message_id, message.claude_request_id]) : null;
      const source = agent && message.source_uuid ? JSON.stringify(['source', agent, message.source_uuid]) : null;
      identities.set(message.ordinal, { provider, source });
    }
    const end = Math.max(from, ...((page.messages || []).map(message => message.ordinal)
      .filter(Number.isSafeInteger)));
    for (const ordinal of pending) {
      if (ordinal > end) break;
      pending.delete(ordinal);
    }
  }
  return identities;
}

async function preStartCosts(read, sessions) {
  // Own-only reports can copy a parent's usage into another transcript.
  // Look up persisted provider identities only when sessions can overlap.
  const messageSessions = new Map();
  for (const session of sessions) {
    if (session.rows.some(row => row.source === 'message')) {
      messageSessions.set(session.agent, (messageSessions.get(session.agent) || 0) + 1);
    }
  }
  const fallbackProviders = new Map();
  const identitiesBySession = new Map();
  for (const session of sessions) {
    if ((messageSessions.get(session.agent) || 0) < 2) continue;
    const identities = await messageIdentities(read, session);
    identitiesBySession.set(session.id, identities);
    for (const { provider, source } of identities.values()) {
      if (!provider || !source) continue;
      if (!fallbackProviders.has(source)) fallbackProviders.set(source, provider);
      else if (fallbackProviders.get(source) !== provider) fallbackProviders.set(source, null);
    }
  }
  const seen = new Map();
  const costs = [];
  for (const session of sessions) {
    const identities = identitiesBySession.get(session.id);
    let microdollars = 0;
    let known = false;
    let partial = session.partial;
    for (const row of session.rows) {
      const cost = amount(row.cost);
      if (identities && row.source === 'message') {
        const identity = identities.get(row.message_ordinal);
        const key = identity?.provider || (fallbackProviders.has(identity?.source)
          ? fallbackProviders.get(identity.source) : identity?.source);
        if (!key) {
          partial = true;
          continue;
        }
        const previous = seen.get(key);
        if (previous) {
          if (previous.cost !== cost || previous.hasCost !== row.has_cost) partial = true;
          continue;
        }
        seen.set(key, { cost, hasCost: row.has_cost });
      }
      if (row.has_cost || cost > 0) {
        microdollars += cost;
        known = true;
      }
      if (!row.has_cost) partial = true;
    }
    const available = known || (!partial && session.measured);
    costs.push({
      id: session.id, microdollars: available ? microdollars : null,
      status: !available ? 'unavailable' : partial ? 'partial' : 'available',
    });
  }
  return costs;
}

function roundCost(report) {
  const microdollars = amount(report.totals.cost);
  const resolutions = Object.values(report.pricing?.models || {}).flatMap(m => m.resolutions);
  const unpriced = resolutions.some(r => r.matched_pattern == null && r.cost_source !== 'reported');
  const known = microdollars !== 0 || resolutions.some(r =>
    r.matched_pattern != null || r.cost_source === 'reported' || r.cost_source === 'mixed');
  if (!known && (unpriced || report.totals.sessions > 0)) {
    return { microdollars: null, status: 'unavailable' };
  }
  return { microdollars, status: unpriced ? 'partial' : 'available' };
}

// Activity puts both measured zeroes and sessions without usable usage at zero.
// Page cheapest-first and inspect only those ambiguous rows. Once one is missing,
// the report already has incomplete coverage; no other pages are needed.
async function windowCost(report, read, start, end, evidence) {
  const total = roundCost(report);
  if (total.status !== 'available' || !report.totals.sessions) return total;
  const cursors = new Set();
  let page = report;
  do {
    const zero = (page.by_session || []).filter(row => amount(row.cost) === 0);
    for (let i = 0; i < zero.length; i += 12) {
      const ids = zero.slice(i, i + 12).map(row => row.session_id);
      const unknown = ids.filter(id => !evidence.has(id));
      if (!unknown.length) continue;
      if (unknown.some(id => typeof id !== 'string' || !id || id.startsWith('-'))) {
        throw new Error('AgentsView returned an invalid session ID.');
      }
      const batch = await read(['session', 'usage-batch', '--own-only', '--no-sync', '--json', ...unknown]);
      const results = new Map(batch.results.map(item => [item.requested_id, item]));
      for (const id of unknown) {
        const u = results.get(id)?.usage;
        const measured = u?.breakdown?.some(row => row.has_cost &&
          Date.parse(row.timestamp) >= Date.parse(start) && Date.parse(row.timestamp) < Date.parse(end));
        if (!measured) return { ...total, status: 'partial' };
        evidence.add(id);
      }
    }
    if (zero.length < (page.by_session || []).length || !page.sessions_next_cursor) break;
    const cursor = page.sessions_next_cursor;
    if (cursors.has(cursor)) throw new Error('AgentsView could not complete the capture report.');
    cursors.add(cursor);
    const more = ['report', 'activity', '--json', '--sessions-limit', '200', '--sessions-cursor', cursor];
    if (report.report_id) more.push('--sessions-report-id', report.report_id);
    page = await read(more);
  } while (true);
  return total;
}

function createMeter(read = run, now = () => new Date(), sync = () => syncLocal(read)) {
  const refreshes = new Map();
  let capture = null;
  let reading;
  let evidence = new Set();
  async function sessions(range, publish) {
    await sync();
    const rows = await listSessions(read, range);
    publish({ type: 'sessions', rows });
    for (let i = 0; i < rows.length; i += 12) {
      const group = rows.slice(i, i + 12);
      const batch = await read(['session', 'usage-batch', '--own-only', '--no-sync', '--json',
        ...group.map(s => s.id)]);
      const results = new Map(batch.results.map(result => [result.requested_id, result]));
      const costs = group.map(row => {
        const cost = sessionCost(results.get(row.id));
        Object.assign(row, cost);
        return { id: row.id, ...cost };
      });
      publish({ type: 'costs', rows: costs });
    }
    return { sessions: rows, updatedAt: now().toISOString() };
  }
  function refresh(listener, range = null) {
    const key = JSON.stringify(bounds(range));
    let job = refreshes.get(key);
    if (!job) {
      job = { progress: [], listeners: new Set() };
      refreshes.set(key, job);
      job.promise = sessions(range, update => {
        job.progress.push(update);
        for (const receive of job.listeners) receive(update);
      }).finally(() => refreshes.delete(key));
    }
    if (listener) {
      for (const event of job.progress) listener(event);
      job.listeners.add(listener);
    }
    return job.promise;
  }
  function start() {
    if (capture && !capture.finalized) return capture;
    capture = { startedAt: now().toISOString(), stoppedAt: null, finalized: false, result: null };
    reading = null;
    evidence = new Set();
    return capture;
  }
  function stop() {
    if (!capture) throw new Error('Start a capture first.');
    if (!capture.stoppedAt) {
      // AgentsView bounds candidate sessions at whole seconds. End at the
      // next whole second so a worker launched just before Stop is included.
      capture.stoppedAt = new Date(Math.ceil(now().getTime() / 1000) * 1000).toISOString();
      reading = null;
    }
    return capture;
  }
  function sample() {
    if (!capture || capture.finalized) return capture;
    if (reading) return reading;
    const current = capture;
    const windowEvidence = evidence;
    const liveEnd = new Date(Math.floor(now().getTime() / 1000) * 1000).toISOString();
    const stoppedAt = current.stoppedAt;
    const end = stoppedAt || liveEnd;
    if (end <= current.startedAt) {
      current.result = { microdollars: 0, status: 'available', asOf: current.startedAt };
      current.finalized = !!current.stoppedAt;
      return current;
    }
    const work = (async () => {
      if (stoppedAt) {
        const remaining = Date.parse(end) - now().getTime();
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
        await sync();
      }
      const report = await read(['report', 'activity', '--json', '--machine', 'local',
        '--preset', 'custom', '--from', current.startedAt, '--to', end, '--sessions-limit', '200',
        '--sessions-sort', 'cost', '--sessions-direction', 'asc']);
      const cost = await windowCost(report, read, current.startedAt, end, windowEvidence);
      if (current === capture && current.stoppedAt === stoppedAt) {
        current.result = { ...cost, asOf: end };
        current.finalized = !!current.stoppedAt;
      }
      return capture;
    })();
    reading = work;
    return work.finally(() => { if (reading === work) reading = null; });
  }
  async function preStart(ids, startedAt) {
    const rows = [];
    for (let i = 0; i < ids.length; i += 12) {
      const group = ids.slice(i, i + 12);
      const batch = await read(['session', 'usage-batch', '--own-only', '--no-sync', '--json', ...group]);
      const results = new Map(batch.results.map(result => [result.requested_id, result]));
      for (const id of group) {
        const result = results.get(id);
        rows.push(preStartUsage(id, result, Date.parse(startedAt)));
      }
    }
    return preStartCosts(read, rows);
  }
  return { refresh, start, stop, sample, preStart, state: () => capture };
}

module.exports = { daemonConnection, syncLocal, createMeter, listSessions, run, roundCost, sessionCost };
