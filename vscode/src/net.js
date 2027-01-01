'use strict';
// Network layer: optional HTTP proxy (CONNECT tunnel for https), extra CA certificates, strict-TLS switch.
// With nothing configured the platform's own fetch is used unchanged. No dependencies.
const http = require('http'); const https = require('https'); const tls = require('tls'); const fs = require('fs'); const { Readable } = require('stream');

const isLoopback = (h) => { h = String(h || '').toLowerCase().replace(/^\[|\]$/g, ''); return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h) || h.endsWith('.localhost'); };

function parseProxy(raw) {
  if (!raw) return null; let u; try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'http://' + raw); } catch (e) { throw new Error('The proxy address is not valid. Example: http://proxy.corp.example:8080'); }
  if (u.protocol !== 'http:') throw new Error('Only http:// proxies are supported (not ' + u.protocol.replace(':', '') + '://).');
  const auth = u.username ? 'Basic ' + Buffer.from(decodeURIComponent(u.username) + ':' + decodeURIComponent(u.password || '')).toString('base64') : '';
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: +u.port || 80, auth };
}
// NO_PROXY: comma list. "*" = everything, "corp.com" and ".corp.com" match the domain and its subdomains, an optional :port is ignored. CIDR ranges are not supported.
function bypass(host, noProxy) {
  host = String(host || '').toLowerCase(); if (isLoopback(host)) return true;
  for (let e of String(noProxy || '').split(',')) { e = e.trim().toLowerCase().replace(/:\d+$/, ''); if (!e) continue; if (e === '*') return true; e = e.replace(/^\*?\./, ''); if (host === e || host.endsWith('.' + e)) return true; }
  return false;
}
function readCa(file) { try { const pem = fs.readFileSync(file, 'utf8'); if (!/BEGIN CERTIFICATE/.test(pem)) throw new Error('no certificate found'); return pem; } catch (e) { throw new Error('Cannot use the CA file "' + file + '": ' + (e.code === 'ENOENT' ? 'file not found' : e.message)); } }

// cfg: { proxy, noProxy, caFile, strictSSL }  env: process.env-like (HTTPS_PROXY etc. are the fallback)
function resolve(cfg = {}, env = process.env) {
  const proxy = (cfg.proxy || env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || '').trim();
  return { proxy, noProxy: cfg.noProxy || env.NO_PROXY || env.no_proxy || '', caFile: (cfg.caFile || '').trim(), strictSSL: cfg.strictSSL !== false };
}

function makeFetch(rcfg, deps = {}) {
  const base = deps.fetch || globalThis.fetch;
  if (!rcfg || (!rcfg.proxy && !rcfg.caFile && rcfg.strictSSL !== false)) return base;
  const proxy = parseProxy(rcfg.proxy); const extra = rcfg.caFile ? readCa(rcfg.caFile) : null;
  const ca = extra ? tls.rootCertificates.concat([extra]) : undefined; const strict = rcfg.strictSSL !== false;
  const lookupBypass = (h) => !proxy || bypass(h, rcfg.noProxy);

  return function proxiedFetch(input, init = {}) {
    return new Promise((resolveP, rejectP) => {
      let u; try { u = new URL(typeof input === 'string' ? input : input.url); } catch (e) { return rejectP(new TypeError('Invalid URL')); }
      const signal = init.signal; if (signal && signal.aborted) return rejectP(abortErr());
      const headers = Object.assign({ 'accept-encoding': 'identity' }, init.headers || {}); const method = (init.method || 'GET').toUpperCase();
      const body = init.body == null ? null : Buffer.from(init.body); if (body) headers['content-length'] = String(body.length);
      const isHttps = u.protocol === 'https:'; const port = +u.port || (isHttps ? 443 : 80); const host = u.hostname.replace(/^\[|\]$/g, '');
      let req; let done = false;
      const fail = (e) => { if (!done) { done = true; rejectP(e); } };
      const onAbort = () => { try { req && req.destroy(abortErr()); } catch (e) {} fail(abortErr()); };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const respond = (res) => {
        const h = new Headers(); for (const [k, v] of Object.entries(res.headers)) { if (Array.isArray(v)) v.forEach((x) => h.append(k, x)); else if (v != null) h.set(k, String(v)); }
        const noBody = [101, 204, 205, 304].includes(res.statusCode) || method === 'HEAD';
        if (noBody) res.resume();
        const r = new Response(noBody ? null : Readable.toWeb(res), { status: res.statusCode, statusText: res.statusMessage || '', headers: h });
        done = true; resolveP(r);
      };
      const opts = { method, headers, path: u.pathname + u.search };
      try {
        if (!isHttps) {
          if (lookupBypass(host)) { req = http.request(Object.assign({ host, port }, opts), respond); }
          else { const ph = Object.assign({}, headers, { host: u.host }); if (proxy.auth) ph['proxy-authorization'] = proxy.auth; req = http.request({ host: proxy.host, port: proxy.port, method, path: u.href, headers: ph }, respond); }
          req.on('error', fail); req.end(body || undefined);
        } else if (lookupBypass(host)) {
          req = https.request(Object.assign({ host, port, servername: host, ca, rejectUnauthorized: strict }, opts), respond); req.on('error', fail); req.end(body || undefined);
        } else {
          const ch = { host: u.host }; if (proxy.auth) ch['proxy-authorization'] = proxy.auth;
          const c = http.request({ host: proxy.host, port: proxy.port, method: 'CONNECT', path: host + ':' + port, headers: ch });
          req = c;
          c.on('error', (e) => fail(proxyErr(e, proxy)));
          c.on('connect', (cres, socket) => {
            if (cres.statusCode !== 200) { socket.destroy(); return fail(new Error('The proxy refused the connection (HTTP ' + cres.statusCode + (cres.statusCode === 407 ? ': it needs a user name and password, put them in the proxy address' : '') + ').')); }
            const tsock = tls.connect({ socket, servername: host, ca, rejectUnauthorized: strict });
            tsock.on('error', fail);
            req = https.request(Object.assign({ host, port, createConnection: () => tsock }, opts), respond); req.on('error', fail); req.end(body || undefined);
          });
          c.end();
        }
      } catch (e) { fail(e); }
    });
  };
}
const abortErr = () => { const e = new Error('This operation was aborted'); e.name = 'AbortError'; return e; };
const proxyErr = (e, p) => { const x = new Error('Cannot reach the proxy ' + p.host + ':' + p.port + ' (' + (e.code || e.message) + ').'); x.code = e.code; return x; };

module.exports = { makeFetch, resolve, parseProxy, bypass, isLoopback, readCa };
