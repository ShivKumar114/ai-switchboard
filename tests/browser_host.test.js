'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { createBrowserHost } = require('../vscode/src/browser/host');
const { Store, MemoryBackend, MemorySecrets } = require('../vscode/src/store');

function rig(opts = {}) {
  const store = new Store(new MemoryBackend(), new MemorySecrets()); let clock = 1000000; const calls = []; const posts = []; const toasts = []; let pushes = 0;
  const chrome = Object.assign({ killed: false, allSites: true, origins: [], owned: 0, version: '1.1.0' }, opts.chrome || {});
  const bridge = { status: () => ({ connected: opts.connected !== false }),
    async command(cmd, args) {
      calls.push({ cmd, args });
      if (opts.fail) { const e = new Error(opts.fail.msg || 'boom'); e.kind = opts.fail.kind || 'other'; throw e; }
      if (cmd === 'browser_state') return { data: chrome }; if (cmd === 'browser_tabs') return { data: { tabs: [{ id: 7, url: 'https://example.com/', title: 'Example', owned: true }] } };
      if (cmd === 'browser_snapshot') return { data: { url: 'https://example.com/', title: 'Example', elements: [{ ref: 1, role: 'button', text: 'Go' }] } };
      if (cmd === 'browser_screenshot') return { data: { image: 'data:image/png;base64,AAAA' } };
      if (cmd === 'browser_act') return { data: { message: 'clicked' } };
      return { data: {} };
    } };
  const engine = { async run() { return { ok: true, text: JSON.stringify({ action: 'done', answer: 'finished' }), provider: 'x' }; } };
  const h = createBrowserHost({ store, bridge, engine, post: (m) => posts.push(m), toast: (k, t) => toasts.push([k, t]), pushState: () => { pushes++; }, audit: { record() {} }, now: () => clock });
  return { h, store, calls, posts, toasts, tick: (ms) => { clock += ms; }, cmds: () => calls.map((c) => c.cmd), pushes: () => pushes };
}

test('defaults: allowed-sites mode, nothing allowed, Free mode off', () => {
  const { h } = rig(); const s = h.state(); assert.equal(s.settings.mode, 'sites'); assert.deepEqual(s.settings.allowed, []); assert.equal(s.freeActive, false); assert.equal(s.running, null); assert.equal(s.confirm, null);
});
test('allow list: add, normalise, remove, and never accept a hard-blocked site', async () => {
  const { h, toasts } = rig();
  await h.handle({ t: 'browser.allow.add', host: 'https://WWW.Example.com/path' }); assert.deepEqual(h.state().settings.allowed, ['example.com']);
  await h.handle({ t: 'browser.allow.add', host: 'paypal.com' }); assert.deepEqual(h.state().settings.allowed, ['example.com']); assert.ok(toasts.some((t) => /never/i.test(t[1])));
  await h.handle({ t: 'browser.allow.remove', host: 'example.com' }); assert.deepEqual(h.state().settings.allowed, []);
});
test('block list: add and remove', async () => {
  const { h } = rig(); await h.handle({ t: 'browser.block.add', host: 'news.example.org' }); assert.deepEqual(h.state().settings.blocked, ['news.example.org']);
  await h.handle({ t: 'browser.block.remove', host: 'news.example.org' }); assert.deepEqual(h.state().settings.blocked, []);
});
test('mode: only known modes are accepted', async () => {
  const { h } = rig(); await h.handle({ t: 'browser.settings', patch: { mode: 'step' } }); assert.equal(h.state().settings.mode, 'step');
  await h.handle({ t: 'browser.settings', patch: { mode: 'nonsense' } }); assert.equal(h.state().settings.mode, 'step');
});
test('Free mode: needs a time limit, counts down, expires, and can be switched off', async () => {
  const { h, tick } = rig(); await h.handle({ t: 'browser.free.on', minutes: 15 }); let s = h.state();
  assert.equal(s.settings.mode, 'free'); assert.equal(s.freeActive, true); assert.equal(s.freeLeftMs, 15 * 60000);
  tick(16 * 60000); s = h.state(); assert.equal(s.freeActive, false);
  await h.handle({ t: 'browser.free.on', minutes: 999 }); s = h.state(); assert.equal(s.freeLeftMs, 30 * 60000, 'unknown durations fall back to 30');
  await h.handle({ t: 'browser.free.off' }); s = h.state(); assert.equal(s.freeActive, false); assert.equal(s.settings.mode, 'sites');
});
test('leaving Free mode clears its timer', async () => {
  const { h } = rig(); await h.handle({ t: 'browser.free.on', minutes: 60 }); await h.handle({ t: 'browser.settings', patch: { mode: 'sites' } }); assert.equal(h.state().settings.freeUntil, 0);
});
test('run is refused with a clear reason: no goal, Free off, killed, no site access, Chrome not connected', async () => {
  let r = rig(); await r.h.handle({ t: 'browser.run', goal: '  ' }); assert.ok(r.toasts.some((t) => /what you want/i.test(t[1])));
  r = rig(); await r.h.handle({ t: 'browser.settings', patch: { mode: 'free' } }); await r.h.handle({ t: 'browser.run', goal: 'x' }); assert.ok(r.toasts.some((t) => /free mode is off/i.test(t[1])));
  r = rig({ chrome: { killed: true } }); await r.h.handle({ t: 'browser.run', goal: 'x' }); assert.ok(r.toasts.some((t) => /resume/i.test(t[1])));
  r = rig({ chrome: { allSites: false, origins: [] } }); await r.h.handle({ t: 'browser.run', goal: 'x' }); assert.ok(r.toasts.some((t) => /not been given access/i.test(t[1])));
  r = rig({ fail: { kind: 'bridge', msg: 'down' } }); await r.h.handle({ t: 'browser.run', goal: 'x' }); assert.ok(r.toasts.some((t) => /not connected/i.test(t[1])));
  for (const x of [r]) assert.equal(x.h.state().running, null);
});
test('run: a hard-blocked start address is refused before anything opens', async () => {
  const r = rig(); await r.h.handle({ t: 'browser.run', goal: 'look', startUrl: 'https://www.paypal.com/' }); assert.ok(r.toasts.length); assert.ok(!r.cmds().includes('browser_open'));
});
test('run: a simple goal finishes and the result is stored', async () => {
  const r = rig(); await r.h.handle({ t: 'browser.run', goal: 'say hi' }); for (let i = 0; i < 80 && !r.h.state().last; i++) await new Promise((x) => setTimeout(x, 10));
  const s = r.h.state(); assert.ok(s.last, 'a result appears'); assert.equal(s.last.ok, true); assert.equal(s.last.answer, 'finished'); assert.equal(s.running, null); assert.ok(r.posts.some((p) => p.t === 'browserDone'));
});
test('stop: tells Chrome to kill and says Resume is needed', async () => {
  const r = rig(); await r.h.handle({ t: 'browser.stop' }); assert.ok(r.cmds().includes('browser_kill')); assert.ok(r.toasts.some((t) => /resume/i.test(t[1])));
});
test('manual open: hard-blocked and user-blocked sites are refused, others go through', async () => {
  const r = rig(); await r.h.handle({ t: 'browser.open', url: 'https://www.paypal.com/' }); assert.ok(!r.cmds().includes('browser_open'));
  await r.h.handle({ t: 'browser.block.add', host: 'blocked.example.org' }); await r.h.handle({ t: 'browser.open', url: 'blocked.example.org' }); assert.ok(!r.cmds().includes('browser_open'));
  await r.h.handle({ t: 'browser.open', url: 'example.com' }); const c = r.calls.find((x) => x.cmd === 'browser_open'); assert.equal(c.args.url, 'https://example.com');
});
test('manual act: only the known actions are forwarded', async () => {
  const r = rig(); await r.h.handle({ t: 'browser.act', tabId: 7, action: 'eval', args: {} }); assert.ok(!r.cmds().includes('browser_act'));
  await r.h.handle({ t: 'browser.act', tabId: 7, action: 'click', args: { ref: 1 } }); assert.ok(r.cmds().includes('browser_act'));
});
test('snapshot and screenshot reach the panel', async () => {
  const r = rig(); await r.h.handle({ t: 'browser.snapshot', tabId: 7 }); await r.h.handle({ t: 'browser.screenshot', tabId: 7 });
  assert.ok(r.posts.some((p) => p.t === 'browserSnapshot' && p.snap.elements.length === 1)); assert.ok(r.posts.some((p) => p.t === 'browserShot' && /^data:image/.test(p.image)));
});
test('refresh: errors are shown, not thrown, and contain no secrets', async () => {
  const r = rig({ fail: { kind: 'bridge', msg: 'Bearer sk-aaaaaaaaaaaaaaaaaaaaaaaa failed' } }); // fake-secret-fixture await r.h.refresh(); const s = r.h.state(); assert.equal(s.info.ok, false); assert.ok(!/sk-aaaa/.test(JSON.stringify(s)));
});
test('unknown messages are not handled; other browser.* messages are', async () => {
  const r = rig(); assert.equal(await r.h.handle({ t: 'ask' }), false); assert.equal(await r.h.handle({ t: 'browser.nope' }), true); assert.equal(await r.h.handle(null), false);
});
test('lists and goal text are bounded', async () => {
  const r = rig(); for (let i = 0; i < 230; i++) await r.h.handle({ t: 'browser.allow.add', host: 'site' + i + '.example.com' }); assert.ok(r.h.state().settings.allowed.length <= 200);
});
