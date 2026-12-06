'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {readBody} = require('./upload');

const assets = new Map([
  ['/investment-game', ['index.html','text/html; charset=utf-8']],
  ['/valley/game.css', ['game.css','text/css']],
  ['/valley/local.js', ['local.js','application/javascript']],
  ['/valley/game.js', ['game.js','application/javascript']],
  ['/valley/fee-preview.js', ['fee-preview.js','application/javascript']],
  ['/valley/money.js', ['money.js','application/javascript']],
  ['/valley/valley.webp', ['valley.webp','image/webp']],
]);
const playerRoutes = {
  GET: /^\/(?:runs\/[a-f0-9]{32}(?:\/news\/\d+\/\d+)?|practice\/practice-(?:harbor|grid)\/(?:runs\/[a-f0-9]{32}|(?:v\d+\/)?news\/\d+\/\d+))$/,
  POST: /^\/(?:runs(?:\/[a-f0-9]{32}\/(?:rounds\/\d+|cost-handoff|cost-capture))?|practice\/practice-(?:harbor|grid)\/(?:play|runs\/[a-f0-9]{32}\/cost-handoff))$/,
};

async function gameWorkspace(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const asset = assets.get(url.pathname);
  if (asset && req.method === 'GET') {
    const bytes = await fs.readFile(path.join(__dirname,'valley',asset[0]));
    res.writeHead(200, {'Content-Type':asset[1]});
    res.end(bytes);
    return true;
  }
  const prefix = '/api/arena/player';
  if (!url.pathname.startsWith(prefix + '/')) return false;
  const route = url.pathname.slice(prefix.length);
  if (!playerRoutes[req.method]?.test(route)) return false;
  const headers = {Accept:'application/json'};
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;
  let body;
  if (req.method === 'POST') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(await readBody(req));
  }
  const origin = process.env.TOKEN_GAMES_ARENA_URL || 'https://investment-game.exe.xyz';
  const response = await fetch(new URL(route + url.search,origin), {method:req.method,headers,body,redirect:'error'});
  const contentType = response.headers.get('content-type') || '';
  if (!/^(application\/json|image\/png|text\/plain)(?:;|$)/i.test(contentType))
    throw new Error('The arena returned an unexpected response.');
  res.writeHead(response.status, {'Content-Type':contentType});
  res.end(Buffer.from(await response.arrayBuffer()));
  return true;
}

function arenaReading(capture, cutoffs) {
  const result = capture.result;
  const reading = {microdollars:result?.microdollars ?? null, coverage:result?.status};
  if (!Array.isArray(cutoffs) || cutoffs.length > 20 || !result || result.status !== 'available') return reading;
  const times = cutoffs.map(at => typeof at === 'string' ? Date.parse(at) : NaN);
  if (times.some((time,i) => !Number.isFinite(time) || (i && time < times[i-1]))) return reading;
  if (!capture.steps && result.microdollars !== 0) return reading;
  const steps = capture.steps || [];
  let index = 0;
  let cumulative = 0;
  reading.roundUsd = times.map((time,i) => {
    if (!capture.finalized && time > Date.parse(result.asOf)) return null;
    const before = cumulative;
    while (index < steps.length && Date.parse(steps[index].at) <= time) {
      cumulative = Number(steps[index++].amount_usd);
    }
    if (i === 19 && capture.finalized) cumulative = result.microdollars / 1e6;
    return cumulative - before;
  });
  return reading;
}

module.exports = {arenaReading, gameWorkspace};
