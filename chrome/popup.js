const $ = (id) => document.getElementById(id);
const send = (m) => new Promise((r) => chrome.runtime.sendMessage(m, (x) => r(x)));
const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function note(t, bad) { const m = $('msg'); m.textContent = t; m.style.color = bad ? 'var(--bad)' : 'var(--mut)'; }
async function refresh() {
  const s = await send({ type: 'POPUP_STATUS' }); if (!s) return;
  $('ver').textContent = 'v' + s.version;
  const st = $('status');
  st.className = 'status ' + (s.connected ? 'ok' : 'bad');
  st.textContent = !s.paired ? 'Not paired: paste the token below' : s.connected ? 'Connected to VS Code' + (s.running ? ' · running ' + s.running : '') : 'Not connected: ' + (s.error || 'waiting');
  if (!$('port').matches(':focus')) $('port').value = s.cfg.port; $('mode').value = s.cfg.windowMode; $('keep').checked = s.cfg.keepOpenOnError;
  $('sessions').innerHTML = s.sessions.length ? s.sessions.map((x) => '<div class="item"><span><b>' + esc(x.label) + '</b> <small>' + esc(x.provider) + (x.identity ? ' · ' + esc(x.identity) : '') + '</small></span><span><small class="st-' + esc(x.state) + '" title="' + esc(x.note) + '">' + esc(x.state) + '</small><button class="x" data-sid="' + esc(x.sid) + '" title="Remove">✕</button></span></div>').join('') : '<small class="hint">No saved logins yet.</small>';
}
async function cmd(c, args) { note('Working…'); const r = await send({ type: 'POPUP_CMD', cmd: c, args }); if (r && r.ok) note((r.data && r.data.message) || 'Done'); else note((r && r.error) || 'Failed', true); refresh(); }
$('save').onclick = async () => { await send({ type: 'POPUP_SAVE', token: $('token').value, port: $('port').value, windowMode: $('mode').value, keepOpenOnError: $('keep').checked }); $('token').value = ''; note('Saved. Connecting…'); setTimeout(refresh, 1500); };
$('prep').onclick = () => cmd('login_prepare', { provider: $('prov').value });
$('savelogin').onclick = () => { const p = $('prov').value; const v = $('lbl').value.trim(); cmd('session_save', p === 'gemini' ? { provider: p, index: v || '0', label: '' } : { provider: p, label: v }); };
$('verify').onclick = () => cmd('session_verify', {});
$('sessions').onclick = (e) => { const b = e.target.closest('button[data-sid]'); if (b && confirm('Remove this saved login from the browser?')) cmd('session_remove', { sid: b.dataset.sid }); };
$('center').onclick = () => chrome.runtime.openOptionsPage();
$('bstop').onclick = async () => { await send({ type: 'POPUP_CMD', cmd: 'browser_kill', args: { why: 'Stopped from the popup' } }); note('Browser control stopped. Resume it in the control center.'); };
$('diag').onclick = async () => { const r = await send({ type: 'POPUP_DIAG' }); if (!(r && r.ok)) return note('Could not collect diagnostics', true); try { await navigator.clipboard.writeText(r.text); note('Diagnostics copied'); } catch (_) { note('Copy blocked: open the control center', true); } };
refresh(); setInterval(refresh, 2500);
