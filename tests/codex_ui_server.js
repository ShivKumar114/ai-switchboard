'use strict';
// Real host + fake vscode + fake Codex CLI, talking to the panel page over stdio. argv[2] = "installed" | "missing"
const fs = require('fs'); const os = require('os'); const path = require('path'); const readline = require('readline');
const makeVscode = require('./fakevscode'); const { createHost } = require('../vscode/src/host'); const { CodexManager } = require('../vscode/src/codex');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxui-')); const store = path.join(dir, 'storage'); fs.mkdirSync(store);
  const plan = { version: '3.1.4', logins: [], accounts: {} }; fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan)); 
  const vscode = makeVscode(dir); vscode.__cfg['bridge.port'] = 0; const gs = new Map(); gs.set('sb.tourDone', true); const sec = new Map();
  const ctx = { subscriptions: [], globalStorageUri: { fsPath: store }, globalState: { get: (k, d) => (gs.has(k) ? JSON.parse(JSON.stringify(gs.get(k))) : d), update: async (k, v) => { gs.set(k, JSON.parse(JSON.stringify(v))); } }, secrets: { get: async (k) => sec.get(k), store: async (k, v) => { sec.set(k, v); }, delete: async (k) => { sec.delete(k); } } };
  const codex = new CodexManager({ baseDir: store, getBin: () => (process.argv[2] === 'missing' ? '/nonexistent/codex' : path.join(__dirname, 'fx', 'fakecodex.js')), env: Object.assign({}, process.env, { FAKE_CODEX_DIR: dir }) });
  const host = createHost(vscode, ctx, { codex }); host.attach({ webview: { postMessage: (m) => out(m), onDidReceiveMessage: () => {} } }); await host.start();
  readline.createInterface({ input: process.stdin }).on('line', (l) => { try { const m = JSON.parse(l); if (m.__plan) { fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(m.__plan)); return; } if (m.__run) { host.engine.run({ prompt: 'hello', kind: 'code', provider: 'codex', via: 'any', context: null }).then(() => out({ __log: 'ran' }), (e) => out({ __log: 'run failed: ' + e.message })); return; } host.onMessage(m); } catch (e) { out({ __log: String(e) }); } });
})();
