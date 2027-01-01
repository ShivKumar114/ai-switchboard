'use strict';
// Runs the REAL host (with fake vscode + mock model API) and talks to the browser page through stdio.
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http'); const readline = require('readline');
const makeVscode = require('./fakevscode'); const { createHost } = require('../vscode/src/host');
const EDIT = 'The operator is wrong.\n\nsrc/a.js\n<<<<<<< SEARCH\n  return a - b;\n=======\n  return a + b;\n>>>>>>> REPLACE\n\nsrc/b.js\n```js\nexport const b = 1;\n```\n';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
(async () => {
  const api = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { let body = {}; try { body = JSON.parse(b || '{}'); } catch (e) {} if (!Array.isArray(body.messages) || !body.messages.length) { r.writeHead(404, { 'content-type': 'application/json' }); return r.end('{"error":"not found"}'); } const last = body.messages[body.messages.length - 1].content; const ans = /Reply with the single word OK/.test(last) ? 'OK' : /explain/.test(last) ? 'It adds two numbers.' : /fix the add/.test(last) ? EDIT : 'Hello there.'; r.writeHead(200, { 'content-type': 'text/event-stream' }); let i = 0; const pieces = ans.match(/[\s\S]{1,25}/g); const iv = setInterval(() => { if (i < pieces.length) r.write('data: ' + JSON.stringify({ choices: [{ delta: { content: pieces[i++] } }] }) + '\n\n'); else { clearInterval(iv); r.write('data: ' + JSON.stringify({ choices: [{ finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 120, completion_tokens: 40 } }) + '\n\ndata: [DONE]\n\n'); r.end(); } }, 60); }); });
  await new Promise((r) => api.listen(0, '127.0.0.1', r)); out({ __port: api.address().port });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbui-')); fs.mkdirSync(path.join(dir, 'src')); fs.writeFileSync(path.join(dir, 'src/a.js'), 'function add(a, b) {\n  return a - b;\n}\n');
  const vscode = makeVscode(dir); vscode.__cfg['bridge.port'] = 0; vscode.__setEditor('src/a.js', '');
  const gs = new Map(); if (!process.env.SB_TOUR) gs.set('sb.tourDone', true); const sec = new Map(); const ctx = { subscriptions: [], globalState: { get: (k, d) => (gs.has(k) ? JSON.parse(JSON.stringify(gs.get(k))) : d), update: async (k, v) => { gs.set(k, JSON.parse(JSON.stringify(v))); } }, secrets: { get: async (k) => sec.get(k), store: async (k, v) => sec.set(k, v), delete: async (k) => sec.delete(k) } };
  const host = createHost(vscode, ctx, process.env.SB_FAKE_GH ? { fetchImpl: require('./fake_github').fakeGithub() } : undefined); host.attach({ webview: { postMessage: (m) => out(m), onDidReceiveMessage: () => {} } }); await host.start();
  readline.createInterface({ input: process.stdin }).on('line', (l) => { try { host.onMessage(JSON.parse(l)); } catch (e) { out({ __log: String(e) }); } });
})();
