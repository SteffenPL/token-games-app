const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {once} = require('node:events');
const {execFileSync} = require('node:child_process');
const {createUploadHandler, prepare, groupSessions} = require('./upload');

async function serve(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return 'http://127.0.0.1:' + server.address().port;
}

async function temporaryExclusions(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'token-games-exclusions-'));
  t.after(() => fs.rm(dir, {force:true, recursive:true}));
  return dir;
}

function archive() {
  const rows = new Map([['one','first message'],['two','second message']]);
  async function run(args) {
    const [command, sub, id] = args;
    if (command === 'source') return;
    if (sub === 'get') return {id, transcript_revision: 'rev', display_name:id, agent:'test',
      project:'repo', started_at:'2026-10-15T12:00:00Z', message_count:1};
    if (sub === 'messages') return {transcript_revision:'rev',count:1,
      messages:[{ordinal:0,role:'user',content:rows.get(id),timestamp:'2026-10-15T12:05:00Z',model:'test-model',
        has_output_tokens:true,output_tokens:5,tool_calls:[{tool_name:'Read',input_json:'excluded internal field'}],thinking_text:'excluded internal field'}]};
  }
  return {rows, run};
}

test('preview freezes exact selected records, supports retry, and never sends local credentials or unselected transcripts in an upload', async t => {
  let stored = [];
  let failOnce = true;
  const calls = [];
  const hubOrigin = await serve(t, async (req,res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    calls.push(req.url);
    if (req.url === '/api/local/login') {
      assert.deepEqual(body,{email:'a@example.test',password:'test'});
      res.end(JSON.stringify({email:body.email,token:'fake-fixture'}));
    } else if (req.url === '/api/local/logout') {
      assert.equal(req.headers.authorization, 'Bearer fake-fixture'); res.writeHead(204).end();
    } else if (req.url === '/api/uploads/existing') {
      assert.equal(req.headers.authorization, 'Bearer fake-fixture');
      res.end(JSON.stringify({unchanged:[], changed:body.sessions.map(row => row.session_id)}));
    } else {
      assert.equal(req.url,'/api/uploads');
      assert.equal(req.headers.authorization, 'Bearer fake-fixture');
      if (stored.length === 1 && failOnce) { failOnce = false; res.writeHead(503).end(); return; }
      stored.push(body); res.end('{"id":1}');
    }
  });
  const {rows, run} = archive();
  const image = Buffer.alloc(96 * 1024, 0xfb).toString('base64');
  rows.set('one', `api_key=sensitive-example image=data:image/png;base64,${image} done`);
  rows.set('three','unselected transcript');
  const local = await serve(t,createUploadHandler({exclusionDir:await temporaryExclusions(t),hubOrigin,run,scan:async()=>({version:'1.10.1',findings:[]}),listSessions:async()=>[...rows.keys()].map(id=>({id}))}));
  const post = async (action,body) => {
    const r = await fetch(local + '/api/uploads/' + action, {method:'POST',body:JSON.stringify(body)});
    return {status:r.status,body:await r.json()};
  };
  assert.equal((await post('list',{})).status,401);
  assert.equal((await post('exclusion',{ids:['one'],exclude:true})).status,401);
  assert.equal((await post('prepare',{ids:['one']})).status,401);
  assert.deepEqual(calls,[]);
  const login = await post('login',{email:'a@example.test',password:'test'});
  assert.equal(login.body.email,'a@example.test');
  assert.equal(login.body.staff,false);
  assert.equal(typeof login.body.session,'string');
  assert.equal((await post('list',{})).body.sessions.length,3);
  const preview = (await post('prepare',{ids:['one','two']})).body;
  assert.equal(preview.records.length,2);
  const {started_at, messages} = preview.records[0].record;
  assert.equal(started_at, '2026-10-15T12:00:00.000Z');
  assert.equal(messages[0].timestamp, '2026-10-15T12:05:00.000Z');
  assert.equal(messages[0].output_tokens, 5);
  assert.deepEqual(messages[0].tools, ['Read']);
  assert.equal(preview.records[0].record.messages[0].content,'api_key=[redacted] image=data:image/png;base64,[large Base64 omitted] done');
  assert.ok(rows.get('one').includes(image));
  assert.deepEqual(calls,['/api/local/login','/api/uploads/existing']);
  rows.set('two','unreviewed changes');
  assert.equal((await post('confirm',{key:'other'})).status,409);
  const partial = await post('confirm',{key:preview.key});
  assert.equal(partial.status,200);
  assert.equal(partial.body.uploaded,1);
  assert.equal(partial.body.done,false);
  const interrupted = await post('confirm',{key:preview.key});
  assert.equal(interrupted.status,502);
  assert.equal(interrupted.body.uploaded,1);
  const retry = await post('confirm',{key:preview.key});
  assert.equal(retry.body.uploaded,2);
  assert.equal(retry.body.done,true);
  assert.deepEqual(stored,preview.records);
  assert.doesNotMatch(JSON.stringify(stored),/unreviewed|unselected|sensitive-example|excluded internal field|fake-fixture/);
  assert.equal((await post('confirm',{key:preview.key})).status,409);
  await post('logout',{});
  assert.equal((await post('prepare',{ids:['two']})).status,401);
});

test('preparation refuses changing transcripts and invalid argument IDs', async () => {
  const {run} = archive();
  await assert.rejects(prepare(async args => {
    const value = await run(args);
    if (args[1] === 'messages') value.transcript_revision = 'newer';
    return value;
  }, 'one'), /session changed/);
  await assert.rejects(prepare(run,'--bad'), /Invalid session selection/);
});

test('project snapshots group by checkout root, keeping same-named repositories separate', async () => {
  const path = require('node:path');
  const a = path.resolve('one/demo');
  const b = path.resolve('two/demo');
  const rows = [a, path.join(a, 'src'), b, ''].map(folder => ({project:'demo',folder}));
  const groups = await groupSessions(rows, async folder => ({root:folder === rows[1].folder ? a : folder, hasHistory:true}));
  assert.deepEqual(groups.map(row => row.projectRoot), [a, a, b, '']);
  assert.deepEqual(groups.map(row => row.hasHistory), [true, true, true, false]);
});

test('project choices expose Git history for any checkout with a committed revision', async t => {
  const root = await temporaryExclusions(t);
  const checkout = path.join(root, 'checkout');
  const folder = path.join(checkout, 'src');
  await fs.mkdir(folder, {recursive:true});
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], {stdio:'pipe'});
  const list = () => groupSessions([{folder}, {folder:root}]);

  git('init', '--quiet');
  let rows = await list();
  assert.deepEqual(rows.map(row => row.projectRoot), [await fs.realpath(checkout), root]);
  assert.deepEqual(rows.map(row => row.hasHistory), [false, false]);

  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    'commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', 'First commit');
  rows = await list();
  assert.deepEqual(rows.map(row => row.hasHistory), [true, false]);

  git('checkout', '--quiet', '--detach');
  rows = await list();
  assert.deepEqual(rows.map(row => row.hasHistory), [true, false]);
});

test('project choices prefer a normalized GitHub repository identity when one is configured', async t => {
  const root = await temporaryExclusions(t);
  const checkout = path.join(root, 'checkout');
  await fs.mkdir(checkout);
  execFileSync('git', ['-C', checkout, 'init', '--quiet']);
  execFileSync('git', ['-C', checkout, 'remote', 'add', 'origin', 'https://github.com/Example/Workshop.git']);
  const [row] = await groupSessions([{folder:checkout}]);
  assert.equal(row.githubRepo, 'example/workshop');
  assert.equal(row.projectRoot, await fs.realpath(checkout));
});

test('sessions with scan errors are skipped while redacted sessions upload without a separate bypass step', async t => {
  const sent = [];
  const hubOrigin = await serve(t, async (req,res) => {
    if (req.url === '/api/local/login') return res.end('{"email":"a@example.test","token":"fixture"}');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (req.url === '/api/uploads/existing')
      return res.end(JSON.stringify({unchanged:[], changed:body.sessions.map(row => row.session_id)}));
    sent.push(body);
    res.end('{"id":1}');
  });
  const {run,rows} = archive();
  rows.set('one', 'first message with password=private-basic-value');
  rows.set('two', 'second message with password=second-private-value');
  const local = await serve(t, createUploadHandler({
    exclusionDir:await temporaryExclusions(t), hubOrigin, run,
    scan:async text => text.includes('first message') ? Promise.reject(new Error('Scanner failed for this record')) :
      {version:'1.10.1',findings:[]}
  }));
  const post = async (action,body) => {
    const response = await fetch(local + '/api/uploads/' + action, {method:'POST',body:JSON.stringify(body)});
    return {status:response.status,...await response.json()};
  };
  await post('login',{email:'a@example.test',password:'test'});
  const review = await post('prepare',{ids:['one','two']});
  assert.equal(review.records.length,1);
  assert.equal(review.records[0].title,'two');
  assert.equal(review.skipped,1);
  assert.deepEqual(review.blocked,[]);
  const result = await post('confirm',{key:review.key});
  assert.equal(result.status,200);
  assert.equal(result.uploaded,1);
  assert.deepEqual(sent[0],review.records[0]);
  assert.equal(sent[0].record.messages[0].content,'second message with password=[redacted]');
});

test('upload stops after one retry and reports the number of remaining failed uploads', async t => {
  let attempts = 0;
  const hubOrigin = await serve(t, async (req,res) => {
    if (req.url === '/api/local/login') return res.end('{"email":"a@example.test","token":"fixture"}');
    if (req.url === '/api/uploads/existing') return res.end('{"unchanged":[],"changed":["id"]}');
    attempts++;
    res.writeHead(503).end();
  });
  const {run} = archive();
  const local = await serve(t, createUploadHandler({hubOrigin, run, exclusionDir:await temporaryExclusions(t),
    scan:async () => ({version:'1.10.1', findings:[]})}));
  const post = async (action, body) => {
    const response = await fetch(local + '/api/uploads/' + action, {method:'POST',body:JSON.stringify(body)});
    return {status:response.status, ...await response.json()};
  };
  await post('login',{email:'a@example.test',password:'test'});
  const review = await post('prepare',{ids:['one']});
  const first = await post('confirm',{key:review.key});
  assert.equal(first.status,502);
  const retry = await post('confirm',{key:review.key});
  assert.equal(retry.status,502);
  assert.match(retry.error,/1 upload\(s\) failed/);
  assert.equal(retry.retry_exhausted,true);
  assert.equal((await post('confirm',{key:review.key})).status,409);
  assert.equal(attempts,2);
});

test('review checks for existing sessions before upload and reports new versus shared counts', async t => {
  const hubOrigin = await serve(t, async (req,res) => {
    if (req.url === '/api/local/login') return res.end('{"email":"a@example.test","token":"fixture"}');
    if (req.url === '/api/uploads/existing') {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const ids = JSON.parse(raw).sessions.map(row => row.session_id);
      return res.end(JSON.stringify({unchanged:[ids[0]], changed:ids.slice(1)}));
    }
    assert.equal(req.url, '/api/uploads');
    res.end('{"id":2}');
  });
  const {run} = archive();
  const local = await serve(t, createUploadHandler({hubOrigin, run, exclusionDir:await temporaryExclusions(t),
    scan:async () => ({version:'1.10.1', findings:[]})}));
  const post = async (action, body) => {
    const response = await fetch(local + '/api/uploads/' + action, {method:'POST',body:JSON.stringify(body)});
    return {status:response.status, ...await response.json()};
  };
  await post('login',{email:'a@example.test',password:'test'});
  const review = await post('prepare',{ids:['one','two']});
  assert.equal(review.newSessions,1);
  assert.equal(review.alreadySharedSessions,1);
  assert.equal(review.newRepositories,0);
  const uploaded = await post('confirm',{key:review.key});
  assert.equal(uploaded.uploaded,1);
  assert.equal(uploaded.unchanged,1);
});

test('repository preparation failures are counted separately from skipped sessions', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'token-games-repository-skip-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  execFileSync('git', ['init','--quiet',root]);
  execFileSync('git', ['-C',root,'config','user.email','fixture@example.test']);
  execFileSync('git', ['-C',root,'config','user.name','Fixture']);
  await fs.writeFile(path.join(root,'README.md'),'fixture');
  execFileSync('git', ['-C',root,'add','README.md']);
  execFileSync('git', ['-C',root,'commit','--quiet','-m','fixture']);
  const hubOrigin = await serve(t, async (req,res) => {
    if (req.url === '/api/local/login') return res.end('{"email":"a@example.test","token":"fixture"}');
    if (req.url === '/api/repositories/status') return res.writeHead(503).end();
    if (req.url === '/api/uploads/existing') return res.end('{"unchanged":[],"changed":["id"]}');
    assert.fail('Unexpected hub request: ' + req.url);
  });
  const {run} = archive();
  const local = await serve(t, createUploadHandler({hubOrigin, run, exclusionDir:await temporaryExclusions(t),
    listSessions:async () => [{id:'one',folder:root}], scan:async () => ({version:'1.10.1',findings:[]})}));
  const post = async (action, body) => {
    const response = await fetch(local + '/api/uploads/' + action, {method:'POST',body:JSON.stringify(body)});
    return {status:response.status, ...await response.json()};
  };
  await post('login',{email:'a@example.test',password:'test'});
  const review = await post('prepare',{ids:['one'],artifacts:[{id:'one',scope:'root',snapshot:false,history:true}]});
  assert.equal(review.status,200);
  assert.equal(review.skipped,0);
  assert.equal(review.skippedRepositories,1);
});

test('Betterleaks findings are masked before the projection and serialized record are verified', async () => {
  const {maskAndScan} = require('./upload-scan');
  const record = {record:{messages:[{content:'marker synthetic-secret'}],
    artifacts:[{files:[{path:'synthetic-secret.txt',text:'marker synthetic-secret'}]}]}};
  const scans = [];
  const result = await maskAndScan(record, async text => {
    scans.push(text);
    return {version:'1.10.1', findings: text.includes('synthetic-secret') ?
      [{secret:'synthetic-secret',start:1,end:1}] : []};
  });
  assert.deepEqual(result,{status:'scanned',version:'1.10.1',masked:1});
  assert.equal(scans.length,3);
  assert.equal(scans.at(-1),JSON.stringify(record));
  assert.doesNotMatch(scans.at(-1), /synthetic-secret/);
});

test('wrapped Base64 is compacted while small encodings and surrounding text survive', async () => {
  const {rows, run} = archive();
  const blob = Buffer.alloc(5000, 0xac).toString('base64');
  for (const width of [64, 76]) {
    const wrapped = blob.match(new RegExp('.{1,' + width + '}', 'g')).join('\r\n');
    rows.set('one', 'example YWJj data:image/png;base64,' + wrapped + '\nafter.');
    const payload = await prepare(run, 'one');
    assert.equal(payload.record.messages[0].content, 'example YWJj data:image/png;base64,[large Base64 omitted]\nafter.');
  }
});

test('prepared text survives PostgreSQL Unicode rules and preserves whole title characters', async () => {
  const {rows, run} = archive();
  rows.set('one', 'before\0after\ud800');
  const payload = await prepare(async args => {
    const result = await run(args);
    if (args[1] === 'get') result.display_name = 'x'.repeat(511) + '🌱!';
    return result;
  }, 'one');
  assert.equal(payload.title, 'x'.repeat(511) + '🌱');
  assert.equal(payload.record.messages[0].content, 'before�after�');
});

test('Never upload persists across workspaces and blocks stale previews before sending', async t => {
  const dir = await temporaryExclusions(t);
  const exclusionDir = path.join(dir, 'markers');
  let uploads = 0;
  const hubOrigin = await serve(t, (req, res) => {
    if (req.url === '/api/local/login') return res.end('{"email":"a@example.test","token":"fixture"}');
    if (req.url === '/api/uploads/existing') return res.end('{"unchanged":[],"changed":[]}');
    if (req.url !== '/api/uploads') return res.writeHead(404).end();
    uploads++;
    res.end('{"id":1}');
  });
  const {run} = archive();
  async function workspace() {
    const local = await serve(t, createUploadHandler({hubOrigin, run, exclusionDir,
      listSessions:async () => [{id:'one'}, {id:'two'}]}));
    return async (action, body) => {
      const response = await fetch(local + '/api/uploads/' + action, {method:'POST', body:JSON.stringify(body)});
      return {status:response.status, ...await response.json()};
    };
  }
  const first = await workspace();
  const second = await workspace();
  await first('login', {email:'a@example.test', password:'test'});
  await second('login', {email:'a@example.test', password:'test'});
  const selection = {ids:['one','two'], bypassScan:true};
  const preview = await first('prepare', selection);
  assert.equal((await second('exclusion', {ids:['two'], exclude:true})).status, 200);
  assert.deepEqual((await first('list', {})).excluded, ['two']);
  assert.match((await fs.readdir(exclusionDir))[0], /^[a-f0-9]{64}$/);
  assert.equal((await first('confirm', {key:preview.key, confirmUnscanned:true})).status, 409);
  assert.equal((await first('prepare', selection)).status, 409);
  await Promise.all([first('exclusion', {ids:['one'], exclude:true}), second('exclusion', {ids:['two'], exclude:true})]);
  assert.deepEqual((await first('list', {})).excluded, ['one','two']);
  await second('exclusion', {ids:['one','two'], exclude:false});
  const fresh = await first('prepare', selection);
  assert.equal(fresh.status, 200);
  await fs.rename(exclusionDir, path.join(dir, 'saved'));
  await fs.writeFile(exclusionDir, 'unreadable preference directory');
  assert.equal((await first('confirm', {key:fresh.key, confirmUnscanned:true})).status, 503);
  assert.equal((await first('prepare', selection)).status, 503);
  assert.equal(uploads, 0);
});

test('the upload route redirects before sign-in and stale tabs cannot act under a different account', async t => {
  let uploads = 0;
  const hubOrigin = await serve(t, async (req,res) => {
    if (req.url === '/api/local/login') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const {email} = JSON.parse(Buffer.concat(chunks));
      return res.end(JSON.stringify({email, token:'token-' + email, staff:email.startsWith('staff@')}));
    }
    if (req.url === '/api/uploads') {
      uploads++;
      return res.writeHead(401).end();
    }
    if (req.url === '/api/uploads/existing') return res.end('{"unchanged":[],"changed":["one"]}');
    res.writeHead(404).end();
  });
  const {run} = archive();
  const local = await serve(t, createUploadHandler({hubOrigin, run, exclusionDir:await temporaryExclusions(t),
    listSessions:async () => [{id:'one'}]}));
  const post = async (action, body, session) => {
    const response = await fetch(local + '/api/uploads/' + action, {method:'POST',
      headers:session ? {'X-Workspace-Session':session} : {}, body:JSON.stringify(body)});
    return {status:response.status, ...await response.json()};
  };
  const status = async () => (await fetch(local + '/api/uploads/status')).json();
  const redirect = await fetch(local + '/uploads', {redirect:'manual'});
  assert.equal(redirect.status,303);
  assert.equal(redirect.headers.get('Location'),'/login?next=%2Fuploads');
  assert.match(await (await fetch(local + redirect.headers.get('Location'))).text(), /id="workspace-login"/);
  assert.deepEqual(await status(),{email:null,staff:false,session:null,hub:hubOrigin});
  const first = await post('login',{email:'staff@example.test',password:'test'});
  assert.equal(first.staff,true);
  const allowed = await fetch(local + '/uploads', {redirect:'manual'});
  assert.equal(allowed.status,200);
  assert.match(await allowed.text(), /<h1>Select sessions to upload<\/h1>/);
  const preview = await post('prepare',{ids:['one'],bypassScan:true},first.session);
  const second = await post('login',{email:'attendee@example.test',password:'test'});
  assert.equal(second.staff,false);
  assert.notEqual(first.session,second.session);
  assert.equal((await post('list',{},first.session)).status,401);
  assert.equal((await post('logout',{},first.session)).status,401);
  assert.equal((await post('confirm',{key:preview.key,confirmUnscanned:true},second.session)).status,409);
  assert.equal(uploads,0);
  const current = await post('prepare',{ids:['one'],bypassScan:true},second.session);
  assert.equal((await post('confirm',{key:current.key,confirmUnscanned:true},second.session)).status,401);
  assert.equal(uploads,1);
  assert.equal((await status()).email,null);
});
