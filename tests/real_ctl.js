// Starts the REAL Bridge plus a tiny HTTP control API so a Python test can drive it.
const http = require('http'); const { Bridge } = require('../vscode/src/bridge');
(async () => {
  const b = new Bridge({ port: 0, token: 'tok-real' }); const port = await b.start();
  const log = []; b.on('sessions', (s) => log.push({ t: 'sessions', n: s.length }));
  const ctl = http.createServer(async (q, r) => {
    let body = ''; for await (const c of q) body += c; const j = body ? JSON.parse(body) : {};
    const out = (o, c) => { r.writeHead(c || 200, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); };
    try {
      if (q.url === '/state') return out({ port, status: b.status(), sessions: b.sessions, client: b.client });
      if (q.url === '/cmd') { const x = await b.command(j.cmd, j.args || {}, 60000); return out({ ok: true, data: x.data }); }
      if (q.url === '/ask') { const prog = []; const x = await b.ask({ provider: j.provider, sid: j.sid, prompt: j.prompt, timeoutMs: j.timeoutMs || 60000, onProgress: (p) => prog.push(p.step) }); return out({ ok: true, text: x.text, meta: x.meta, steps: [...new Set(prog)] }); }
      out({ error: 'nf' }, 404);
    } catch (e) { out({ ok: false, kind: e.kind, message: e.message, resetAt: e.resetAt }); }
  });
  ctl.listen(0, '127.0.0.1', () => console.log('READY ' + ctl.address().port + ' ' + port));
})();
