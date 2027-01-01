'use strict';
const { test, after } = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const os = require('os'); const path = require('path');
const makeVscode = require('./fakevscode'); const { createHost } = require('../vscode/src/host'); const { stripToolbarNoise } = require('../vscode/src/util');

const RIGS = [];
after(async () => { for (const h of RIGS) { try { await h.dispose(); } catch (e) {} } });
async function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sba-')); const vscode = makeVscode(dir); vscode.__cfg['bridge.port'] = 0;
  const gs = new Map(); const sec = new Map();
  const ctx = { subscriptions: [], globalState: { get: (k, d) => (gs.has(k) ? JSON.parse(JSON.stringify(gs.get(k))) : d), update: async (k, v) => { gs.set(k, JSON.parse(JSON.stringify(v))); } }, secrets: { get: async (k) => sec.get(k), store: async (k, v) => { sec.set(k, v); }, delete: async (k) => { sec.delete(k); } }, extensionUri: vscode.Uri.file(dir), globalStorageUri: { fsPath: path.join(dir, '.gs') } };
  const host = createHost(vscode, ctx); const a = []; const b = []; let disposed = false;
  host.attach({ webview: { postMessage: (x) => a.push(x), onDidReceiveMessage: () => {} } });
  const second = { webview: { postMessage: (x) => b.push(x), onDidReceiveMessage: () => {} }, onDidDispose: (fn) => { second.dispose = () => { disposed = true; fn(); }; } }; host.attach(second);
  await host.start(); RIGS.push(host);
  const edits = []; const docs = []; vscode.window.showTextDocument = async (d) => { docs.push(d); };
  vscode.workspace.openTextDocument = Object.assign(async (o) => (o && o.content !== undefined ? { content: o.content, language: o.language } : { uri: o }), {});
  const setEditor = (selEmpty) => { vscode.window.activeTextEditor = { document: { uri: vscode.Uri.file(path.join(dir, 'a.js')), languageId: 'javascript', lineCount: 1, getText: () => '', isUntitled: false }, selection: { isEmpty: selEmpty, active: { line: 0, character: 0 }, start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, edit: async (fn) => { fn({ insert: (p, t) => edits.push(['insert', t]), replace: (s, t) => edits.push(['replace', t]) }); return true; } }; };
  return { host, vscode, dir, a, b, edits, docs, setEditor, second, disposed: () => disposed, toasts: (arr) => arr.filter((x) => x.t === 'toast') };
}
const TURN = { taskId: 'tk1', prompt: 'Write isEven', status: 'done', text: 'Here:\n```js\nconst a = 1;\n```\n', explanation: 'Here:', edits: [], rejected: [], result: { provider: 'deepseek', label: 'x', ms: 1200 } };

test('broadcast: every open view (sidebar and answer tab) gets the same messages, and a closed view is dropped', async () => {
  const r = await rig(); r.host.post({ t: 'ping' }); assert.ok(r.a.some((x) => x.t === 'ping')); assert.ok(r.b.some((x) => x.t === 'ping'));
  r.second.dispose(); const n = r.b.length; r.host.post({ t: 'ping2' }); assert.equal(r.b.length, n, 'closed view gets nothing'); assert.ok(r.a.some((x) => x.t === 'ping2'));
});
test('answer.open hands a cleaned copy of the answer to the opener', async () => {
  const r = await rig(); let got = null; r.host.setAnswerOpener((t, o) => { got = { t, o }; });
  await r.host.onMessage({ t: 'answer.open', turn: Object.assign({}, TURN, { evil: 'x', edits: new Array(500).fill({ id: 'e' }) }) });
  assert.equal(got.t.taskId, 'tk1'); assert.equal(got.t.status, 'done'); assert.ok(!('evil' in got.t)); assert.equal(got.t.edits.length, 200); assert.equal(got.o.quiet, false);
  await r.host.onMessage({ t: 'answer.open', turn: TURN, auto: true }); assert.equal(got.o.quiet, true, 'an automatic open does not steal focus');
});
test('answer.open ignores junk and says so when the editor cannot show it', async () => {
  const r = await rig(); await r.host.onMessage({ t: 'answer.open', turn: TURN }); assert.ok(r.toasts(r.a).some((x) => /cannot open/i.test(x.text)));
  let n = 0; r.host.setAnswerOpener(() => { n++; }); await r.host.onMessage({ t: 'answer.open', turn: null }); await r.host.onMessage({ t: 'answer.open', turn: { prompt: 'x' } }); assert.equal(n, 0);
});
test('Insert puts the code at the cursor, and tells you when no file is open', async () => {
  const r = await rig(); await r.host.onMessage({ t: 'insert', text: 'x' }); assert.ok(r.toasts(r.a).some((x) => /open a file/i.test(x.text)));
  r.setEditor(true); await r.host.onMessage({ t: 'insert', text: 'let y;' }); assert.deepEqual(r.edits, [['insert', 'let y;']]);
});
test('Replace selection needs a selection', async () => {
  const r = await rig(); r.setEditor(true); await r.host.onMessage({ t: 'code.replace', text: 'z' }); assert.equal(r.edits.length, 0); assert.ok(r.toasts(r.a).some((x) => /select the text/i.test(x.text)));
  r.setEditor(false); await r.host.onMessage({ t: 'code.replace', text: 'z' }); assert.deepEqual(r.edits, [['replace', 'z']]);
});
test('New file opens the code as an untitled document with the right language', async () => {
  const r = await rig(); await r.host.onMessage({ t: 'code.newfile', text: 'print(1)', lang: 'py' }); assert.equal(r.docs[0].content, 'print(1)'); assert.equal(r.docs[0].language, 'python');
  await r.host.onMessage({ t: 'code.newfile', text: 'x', lang: 'not a lang!' }); assert.equal(r.docs[1].language, undefined, 'odd language names are ignored');
});
test('Save writes where you choose, cleans the name, and does nothing if you cancel', async () => {
  const r = await rig(); await r.host.onMessage({ t: 'code.save', text: 'hello', name: '../../x y.md' }); assert.equal(r.toasts(r.a).length, 0, 'cancelled dialog: silent');
  const target = path.join(r.dir, 'out.md'); r.vscode.window.showSaveDialog = async (o) => { r.lastDefault = o && o.defaultUri && o.defaultUri.path; return r.vscode.Uri.file(target); };
  await r.host.onMessage({ t: 'code.save', text: 'hello', name: '../../x y.md' }); assert.equal(fs.readFileSync(target, 'utf8'), 'hello'); assert.ok(!/[\\/]\.\.[\\/]/.test(r.lastDefault || '') && path.basename(r.lastDefault || '') === '.._.._x y.md', 'the name cannot climb out of the folder');
});
test('toolbar noise from a chat page is removed and a lost opening fence is put back', () => {
  assert.equal(stripToolbarNoise('file.js\n\njs\n\nCopy\n\nDownload\n\nlet a;\n```\n'), 'file.js\n\n```js\nlet a;\n```\n');
  assert.equal(stripToolbarNoise('x\n\njs\nCopy\nDownload\n```js\nlet a;\n```\n'), 'x\n\n```js\nlet a;\n```\n');
  assert.equal(stripToolbarNoise('Please copy the file.\nCopy\nthis is fine'), 'Please copy the file.\nCopy\nthis is fine');
  assert.equal(stripToolbarNoise('```py\nprint(1)\n```'), '```py\nprint(1)\n```');
});
