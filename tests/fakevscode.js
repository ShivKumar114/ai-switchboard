'use strict';
// Minimal in-memory stand-in for the parts of the VS Code API that host.js uses.
const fs = require('fs'); const path = require('path');
module.exports = function makeVscode(rootDir) {
  const cfg = {}; const calls = []; const clip = { v: '' }; const docs = {};
  class Uri { constructor(s, p, str) { this.scheme = s; this.path = p; this._s = str; } static file(p) { return new Uri('file', p.replace(/\\/g, '/'), 'file://' + p); } static parse(s) { const m = s.match(/^([\w-]+):(.*)$/); return new Uri(m[1], m[2], s); } static joinPath(b, ...p) { return Uri.file(path.join(b.path, ...p)); } get fsPath() { return this.path; } toString() { return this._s; } }
  class Position { constructor(l, c) { this.line = l; this.character = c; } }
  class Range { constructor(a, b) { this.start = a; this.end = b; } }
  class WorkspaceEdit { constructor() { this.ops = []; } replace(u, r, t) { this.ops.push(['replace', u, t]); } createFile(u) { this.ops.push(['create', u]); } insert(u, p, t) { this.ops.push(['insert', u, t]); } }
  const root = Uri.file(rootDir); const folder = { uri: root, name: path.basename(rootDir) };
  const mkdoc = (u) => { const t = () => fs.readFileSync(u.path, 'utf8'); return { uri: u, languageId: ({ js: 'javascript', ts: 'typescript', py: 'python' })[path.extname(u.path).slice(1)] || 'plaintext', getText: (r) => (r && r._text ? r._text : t()), positionAt: (n) => new Position(0, n), lineCount: t().split('\n').length }; };
  const listeners = [];
  const vscode = {
    Uri, Position, Range, WorkspaceEdit, ConfigurationTarget: { Global: 1 }, StatusBarAlignment: { Left: 1, Right: 2 }, ThemeColor: class { constructor(id) { this.id = id; } }, version: '1.99.0',
    workspace: {
      isTrusted: true, workspaceFolders: [folder], name: folder.name, getWorkspaceFolder: () => folder, asRelativePath: (u) => path.relative(rootDir, (u.path || u)).replace(/\\/g, '/'),
      getConfiguration: () => ({ get: (k, d) => (k in cfg ? cfg[k] : d), update: async (k, v) => { cfg[k] = v; } }),
      fs: { readFile: async (u) => { if (!fs.existsSync(u.path)) throw new Error('ENOENT'); return fs.readFileSync(u.path); }, writeFile: async (u, b) => fs.writeFileSync(u.path, b) },
      findFiles: async (g) => { const name = g.replace('**/', ''); const out = []; (function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) { if (f !== 'node_modules') walk(p); } else if (p.endsWith('/' + name) || f === name) out.push(Uri.file(p)); } })(rootDir); return out; },
      openTextDocument: async (u) => mkdoc(u),
      applyEdit: async (we) => { calls.push(['applyEdit', we.ops.length]); for (const [k, u, t] of we.ops) { if (k === 'replace') fs.writeFileSync(u.path, t); else if (k === 'create') { fs.mkdirSync(path.dirname(u.path), { recursive: true }); fs.writeFileSync(u.path, ''); } else if (k === 'insert') fs.appendFileSync(u.path, t); } return true; },
      registerTextDocumentContentProvider: () => ({ dispose() {} }), onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    window: {
      createStatusBarItem: (al, pr) => { const it = { text: '', tooltip: '', command: '', shown: false, backgroundColor: undefined, show() { this.shown = true; }, hide() { this.shown = false; }, dispose() {} }; vscode.__status = it; return it; },
      activeTextEditor: null, tabGroups: { all: [] }, onDidChangeActiveTextEditor: () => ({ dispose() {} }), onDidChangeTextEditorSelection: () => ({ dispose() {} }),
      showWarningMessage: async (m, o, ...b) => { calls.push(['warn', m]); return b[0]; }, showInformationMessage: async () => {}, showTextDocument: async () => {}, showInputBox: async () => 'q', showSaveDialog: async () => null, showOpenDialog: async () => null,
    },
    commands: { executeCommand: async (...a) => { calls.push(['cmd', a[0], a[1] && a[1].toString ? a[1].toString() : '', a[2] && a[2].toString ? a[2].toString() : '']); } },
    env: { clipboard: { writeText: async (t) => { clip.v = t; }, readText: async () => clip.v }, openExternal: async (u) => { calls.push(['open', u.toString()]); } },
    __calls: calls, __clip: clip, __cfg: cfg,
    __setEditor(rel, selText) { const u = Uri.file(path.join(rootDir, rel)); const d = mkdoc(u); vscode.window.activeTextEditor = { document: d, selection: { isEmpty: !selText, start: new Position(2, 0) } }; if (selText) { const orig = d.getText; d.getText = (r) => (r ? selText : orig()); } },
  };
  return vscode;
};
