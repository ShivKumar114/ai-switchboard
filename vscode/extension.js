'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createHost } = require('./src/host');

let host;
let answerPanel = null, answerReady = false, answerQueue = [];
async function activate(context) {
  host = createHost(vscode, context);
  await host.start();
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  const pageHtml = (webview, mode) => {
    const nonce = crypto.randomBytes(16).toString('base64');
    return fs.readFileSync(path.join(context.extensionPath, 'media', 'panel.html'), 'utf8')
      .replace(/\{\{nonce\}\}/g, nonce).replace(/\{\{csp\}\}/g, webview.cspSource).replace('{{mode}}', mode)
      .replace('{{css}}', webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.css')).toString())
      .replace('{{js}}', webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.js')).toString());
  };
  // The answer view: one wide tab beside the editor. Every answer the user sends here is added to its history.
  const openAnswer = (turn, opts) => {
    opts = opts || {};
    if (!answerPanel) {
      answerReady = false; answerQueue = [];
      answerPanel = vscode.window.createWebviewPanel('switchboard.answer', 'AI answer', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: !!opts.quiet }, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] });
      answerPanel.webview.html = pageHtml(answerPanel.webview, 'answer');
      host.attach(answerPanel);
      answerPanel.webview.onDidReceiveMessage((m) => { if (m && m.t === 'answerReady') { answerReady = true; for (const q of answerQueue.splice(0)) answerPanel && answerPanel.webview.postMessage({ t: 'answerSeed', turn: q }); } });
      answerPanel.onDidDispose(() => { answerPanel = null; answerReady = false; answerQueue = []; });
    } else answerPanel.reveal(answerPanel.viewColumn || vscode.ViewColumn.Beside, !!opts.quiet);
    if (answerReady) answerPanel.webview.postMessage({ t: 'answerSeed', turn }); else answerQueue.push(turn);
  };
  host.setAnswerOpener(openAnswer);
  const provider = {
    resolveWebviewView(view) {
      view.webview.options = { enableScripts: true, localResourceRoots: [media] };
      view.webview.html = pageHtml(view.webview, ''); host.attach(view);
      view.onDidChangeVisibility(() => { if (view.visible) host.onMessage({ t: 'refresh' }); });
    },
  };
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('switchboard.panel', provider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('switchboard.open', () => vscode.commands.executeCommand('switchboard.panel.focus')),
    vscode.commands.registerCommand('switchboard.openAnswer', () => { host.post({ t: 'answer.requestOpen' }); }),
    vscode.commands.registerCommand('switchboard.askSelection', async () => { const q = await vscode.window.showInputBox({ prompt: 'Ask AI about the selection', placeHolder: 'e.g. fix the bug, explain this, add error handling' }); if (q) host.ask(q, { useSelection: true }); }),
    vscode.commands.registerCommand('switchboard.askFile', async () => { const q = await vscode.window.showInputBox({ prompt: 'Ask AI about the current file', placeHolder: 'e.g. review this file' }); if (q) host.ask(q, { useSelection: false }); }),
    vscode.commands.registerCommand('switchboard.applyLast', async () => { const id = host.lastAnswers[0]; if (!id) return vscode.window.showInformationMessage('No answer to apply yet.'); await vscode.commands.executeCommand('switchboard.panel.focus'); await host.resolveFor(id); await host.applyEdits(id); }),
    vscode.commands.registerCommand('switchboard.tour', async () => { await vscode.commands.executeCommand('switchboard.panel.focus'); setTimeout(() => host.onMessage({ t: 'tour.start' }), 500); }),
    vscode.commands.registerCommand('switchboard.copyDiagnostics', () => host.onMessage({ t: 'diag.copy' })),
    vscode.commands.registerCommand('switchboard.copyToken', () => host.onMessage({ t: 'token.copy' })),
    vscode.commands.registerCommand('switchboard.cancelAll', () => host.onMessage({ t: 'cancelAll' })),
    { dispose: () => host && host.dispose() }
  );
}
function deactivate() { return host && host.dispose(); }
module.exports = { activate, deactivate };
