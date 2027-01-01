// Control center: everything the popup does, with room to breathe, plus per-login Test/Rename and a site check.
const $ = (id) => document.getElementById(id);
const send = (m) => new Promise((r) => chrome.runtime.sendMessage(m, (x) => r(x)));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NAMES = { deepseek: 'DeepSeek', claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini' };
let busy = 0, toastT = 0;
function toast(t, bad) { const e = $('toast') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'toast' })); e.textContent = t; e.className = 'on' + (bad ? ' bad' : ''); clearTimeout(toastT); toastT = setTimeout(() => { e.className = ''; }, bad ? 7000 : 3500); }
async function cmd(c, args, label) {
  busy++; toast((label || 'Working') + '…');
  try { const r = await send({ type: 'POPUP_CMD', cmd: c, args }); if (r && r.ok) { toast((r.data && r.data.message) || 'Done'); return r.data || {}; } toast((r && r.error) || 'Failed', true); return null; }
  finally { busy--; refresh(); }
}
function ago(ms) { if (!ms) return ''; const d = Math.round((Date.now() - ms) / 60000); return d < 1 ? 'just now' : d < 60 ? d + ' min ago' : d < 1440 ? Math.round(d / 60) + ' h ago' : Math.round(d / 1440) + ' d ago'; }
function stateCell(s) { const ok = s.state === 'ok', bad = s.state === 'expired'; return '<span class="st ' + (ok ? 'ok' : bad ? 'bad' : 'warn') + '" title="' + esc(s.note || '') + '">' + (ok ? 'Working' : bad ? 'Log in again' : 'Not checked') + '</span>'; }
async function refresh() {
  const s = await send({ type: 'POPUP_STATUS' }); if (!s) return;
  $('ver').textContent = 'v' + s.version;
  const st = $('status'); st.className = 'pill ' + (s.connected ? 'ok' : 'bad');
  st.textContent = !s.paired ? 'Not paired' : s.connected ? 'Connected to VS Code' + (s.running ? ' · running ' + s.running : '') : 'Not connected' + (s.error ? ': ' + s.error : '');
  const f = document.activeElement; if (!(f && (f.id === 'port' || f.id === 'token'))) $('port').value = s.cfg.port;
  if (document.activeElement !== $('mode')) $('mode').value = s.cfg.windowMode; if (document.activeElement !== $('keep')) $('keep').checked = !!s.cfg.keepOpenOnError;
  $('count').textContent = s.sessions.length ? '(' + s.sessions.length + ')' : ''; $('empty').hidden = !!s.sessions.length;
  if (!document.querySelector('#rows input')) $('rows').innerHTML = s.sessions.map((x) => '<tr data-sid="' + esc(x.sid) + '"><td>' + esc(NAMES[x.provider] || x.provider) + '</td><td class="nm">' + esc(x.label) + '</td><td>' + esc(x.identity || '') + '</td><td>' + stateCell(x) + '</td><td>' + esc(ago(x.savedAt)) + '</td><td class="act"><button data-a="test">Test</button><button data-a="rename">Rename</button><button data-a="remove">Remove</button></td></tr>').join('');
  $('reloadlog').disabled = busy > 0;
}
async function loadLog() { const s = await send({ type: 'POPUP_STATUS' }); $('log').textContent = (s && s.log && s.log.length ? s.log.map((e) => (e.at ? new Date(e.at).toTimeString().slice(0, 8) + ' ' : '') + (e.level || '') + ' ' + (e.msg || e)).join('\n') : 'No log lines yet.'); $('log').scrollTop = 1e9; }
$('save').onclick = async () => {
  const port = +$('port').value; if (!(port >= 1024 && port <= 65535)) return toast('Port must be between 1024 and 65535', true);
  await send({ type: 'POPUP_SAVE', token: $('token').value, port, windowMode: $('mode').value, keepOpenOnError: $('keep').checked }); $('token').value = '';
  $('connmsg').textContent = 'Saved. Connecting…'; toast('Saved'); setTimeout(refresh, 800);
};
$('prov').onchange = () => { const g = $('prov').value === 'gemini'; $('lbllabel').textContent = g ? 'Google account number (0 = first)' : 'Name (optional)'; $('lbl').placeholder = g ? '0' : 'for example Work'; };
$('prep').onclick = () => cmd('login_prepare', { provider: $('prov').value }, 'Opening login window');
$('savelogin').onclick = async () => { const p = $('prov').value, v = $('lbl').value.trim(); const r = await cmd('session_save', p === 'gemini' ? { provider: p, index: v || '0', label: '' } : { provider: p, label: v }, 'Saving login'); if (r) $('lbl').value = ''; };
$('verify').onclick = () => cmd('session_verify', {}, 'Checking logins');
$('rows').onclick = async (e) => {
  const b = e.target.closest('button[data-a]'); if (!b) return; const tr = b.closest('tr'), sid = tr.dataset.sid;
  if (b.dataset.a === 'test') { b.disabled = true; await cmd('session_test', { sid }, 'Testing (opens a small window)'); }
  else if (b.dataset.a === 'remove') { if (confirm('Remove this saved login from the browser?')) cmd('session_remove', { sid }, 'Removing'); }
  else if (b.dataset.a === 'rename') {
    const td = tr.querySelector('.nm'), old = td.textContent; td.innerHTML = '<input maxlength="60" value="' + esc(old) + '">'; const i = td.firstChild; i.focus(); i.select();
    const done = (ok) => { const v = i.value.trim(); td.textContent = ok && v ? v : old; if (ok && v && v !== old) cmd('session_rename', { sid, label: v }, 'Renaming'); };
    i.onkeydown = (ev) => { if (ev.key === 'Enter') { i.onblur = null; done(true); } else if (ev.key === 'Escape') { i.onblur = null; done(false); } }; i.onblur = () => done(false);
  }
};
$('probes').innerHTML = Object.keys(NAMES).map((p) => '<button data-p="' + p + '">Check ' + NAMES[p] + '</button>').join('');
$('probes').onclick = async (e) => {
  const b = e.target.closest('button[data-p]'); if (!b) return; b.disabled = true; const out = $('probeout'); out.hidden = false; out.textContent = 'Checking ' + NAMES[b.dataset.p] + '…';
  const r = await send({ type: 'POPUP_CMD', cmd: 'site_probe', args: { provider: b.dataset.p } }); b.disabled = false;
  out.textContent = r && r.ok ? r.data.message.split(' · ').join('\n') : 'Failed: ' + ((r && r.error) || 'no answer'); loadLog();
};
$('diag').onclick = async () => { const r = await send({ type: 'POPUP_DIAG' }); if (!(r && r.ok)) return toast('Could not collect diagnostics', true); try { await navigator.clipboard.writeText(r.text); $('supmsg').textContent = 'Copied. Paste it in your message.'; } catch (_) { $('log').textContent = r.text; $('supmsg').textContent = 'Copy blocked: the text is shown below.'; } };
$('reloadlog').onclick = loadLog;
// ---- browser control: Chrome's own permission prompt is the only way to grant access
const hostOf = (v) => { v = String(v || '').trim().toLowerCase().replace(/^https?:\/\//, '').split(/[\/?#]/)[0].replace(/^\*\./, '').replace(/:\d+$/, ''); return /^[a-z0-9.-]+\.[a-z]{2,}$|^localhost$|^127\.0\.0\.1$/.test(v) ? v : ''; };
async function bcRefresh() {
  const r = await send({ type: 'POPUP_CMD', cmd: 'browser_state', args: {} }); if (!(r && r.ok && r.data)) return; const s = Object.assign({ killed: false, allSites: false, origins: [] }, r.data); if (!Array.isArray(s.origins)) s.origins = [];
  $('bcState').textContent = s.killed ? 'Stopped' : (s.allSites || s.origins.length) ? 'Allowed' : 'Off';
  $('bcStop').hidden = s.killed; $('bcResume').hidden = !s.killed; $('bcMsg').textContent = s.killed ? 'Browser control is stopped. Nothing will be controlled until you press Resume.' : '';
  const list = $('bcList'); const items = s.allSites ? ['All websites'] : s.origins; list.hidden = !items.length;
  list.innerHTML = items.map((o) => '<div class="bcrow"><span>' + esc(o.replace(/^https?:\/\//, '').replace(/\/\*$/, '')) + '</span><button class="ghost" data-rm="' + esc(s.allSites ? '<all_urls>' : o) + '">Remove</button></div>').join('');
}
$('bcAll').onclick = async () => { const ok = await chrome.permissions.request({ origins: ['<all_urls>'] }); toast(ok ? 'All websites allowed' : 'Not allowed', !ok); bcRefresh(); };
$('bcNone').onclick = async () => { const p = await chrome.permissions.getAll(); const o = (p.origins || []).filter((x) => x === '<all_urls>' || !/deepseek|claude\.ai|chatgpt|openai|gemini|127\.0\.0\.1|localhost/.test(x)); if (o.length) await chrome.permissions.remove({ origins: o }).catch(() => {}); toast('Access removed'); bcRefresh(); };
$('bcAdd').onclick = async () => { const h = hostOf($('bcSite').value); if (!h) return toast('Type a website like example.com', true); const ok = await chrome.permissions.request({ origins: ['https://' + h + '/*', 'http://' + h + '/*', 'https://*.' + h + '/*'] }); toast(ok ? h + ' allowed' : 'Not allowed', !ok); if (ok) $('bcSite').value = ''; bcRefresh(); };
$('bcList').onclick = async (e) => { const b = e.target.closest('[data-rm]'); if (!b) return; await chrome.permissions.remove({ origins: [b.dataset.rm] }).catch(() => {}); toast('Removed'); bcRefresh(); };
$('bcStop').onclick = async () => { await send({ type: 'POPUP_CMD', cmd: 'browser_kill', args: { why: 'Stopped from the control center' } }); toast('Browser control stopped'); bcRefresh(); };
$('bcResume').onclick = async () => { await send({ type: 'POPUP_CMD', cmd: 'browser_resume', args: {} }); toast('Browser control resumed'); bcRefresh(); };
bcRefresh(); setInterval(bcRefresh, 4000);
refresh(); loadLog(); setInterval(refresh, 3000); setInterval(loadLog, 8000);
