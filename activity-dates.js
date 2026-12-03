'use strict';

function bounds(range) {
  if (range == null) return null;
  const from = Date.parse(range.from), to = Date.parse(range.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) throw new Error('Choose a valid session date range.');
  return { from, to };
}

async function activeInRange(row, range, read) {
  if (!range) return true;
  const start = Date.parse(row.started_at), end = Date.parse(row.ended_at);
  const inside = t => t >= range.from && t < range.to;
  if (inside(start) || inside(end)) return true;
  if (start >= range.to || end < range.from) return false;
  // A long-running session may span idle days. Verify an actual message on
  // those dates before showing it. Read only as far as the discovered count.
  for (let pos = 0; pos < row.message_count;) {
    const page = await read(['session','messages',row.id,'--from',String(pos),'--limit','100','--json']);
    if (!page.messages?.length) throw new Error('Session activity changed. Refresh to retry.');
    if (page.messages.some(m => inside(Date.parse(m.timestamp)))) return true;
    pos += page.messages.length;
  }
  return false;
}
module.exports = { bounds, activeInRange };
