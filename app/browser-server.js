'use strict';
/* Controllo completo RoomCurve da browser sulla rete di casa.
   Il server non contiene logica audio: mostra lo specchio vivo dell'interfaccia desktop
   e inoltra clic/campi alla finestra RoomCurve già aperta. Senza codice segreto non risponde. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const ACTIONS = new Set(['click', 'input', 'change', 'keydown', 'hash', 'pointer']);

function sameKey(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length >= 6 && crypto.timingSafeEqual(x, y);
}
function isPrivateAddress(address) {
  let a = String(address || '').toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (a === '::1' || a.startsWith('fe80:') || a.startsWith('fc') || a.startsWith('fd')) return true;
  const p = a.split('.').map(Number);
  if (p.length !== 4 || p.some(x => !Number.isInteger(x) || x < 0 || x > 255)) return false;
  return p[0] === 10 || p[0] === 127 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254);
}
function cleanAction(o) {
  if (!o || typeof o !== 'object' || !ACTIONS.has(o.type)) return null;
  const out = { type: o.type };
  if (o.type === 'hash') {
    out.hash = String(o.hash || '').slice(0, 80);
    return /^#[a-z0-9_-]*$/i.test(out.hash) ? out : null;
  }
  if (!Array.isArray(o.path) || o.path.length > 24 || o.path.some(x => !Number.isInteger(x) || x < 0 || x > 10000)) return null;
  out.path = o.path.slice();
  if (o.sig) out.sig = String(o.sig).slice(0, 200);
  if ('value' in o) out.value = String(o.value == null ? '' : o.value).slice(0, 20000);
  if ('checked' in o) out.checked = !!o.checked;
  if (o.type === 'pointer') {
    if (!['down', 'move', 'up'].includes(o.phase)) return null;
    out.phase = o.phase;
    out.rx = Math.max(0, Math.min(1, Number(o.rx) || 0));
    out.ry = Math.max(0, Math.min(1, Number(o.ry) || 0));
    out.buttons = Math.max(0, Math.min(7, Number(o.buttons) || 0));
  }
  if (o.type === 'keydown') {
    out.key = String(o.key || '').slice(0, 30);
    out.code = String(o.code || '').slice(0, 30);
    out.ctrlKey = !!o.ctrlKey; out.metaKey = !!o.metaKey; out.altKey = !!o.altKey; out.shiftKey = !!o.shiftKey;
  }
  return out;
}

function createBrowserServer(options) {
  const root = path.resolve(options.root);
  const key = String(options.key || '');
  const onAction = typeof options.onAction === 'function' ? options.onAction : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};
  const fullApp = !!options.fullApp;
  const welcome = typeof options.welcome === 'function' ? options.welcome : null;
  const handleRequest = typeof options.handleRequest === 'function' ? options.handleRequest : null;
  const handleUpgrade = typeof options.handleUpgrade === 'function' ? options.handleUpgrade : null;
  const onWatch = typeof options.onWatch === 'function' ? options.onWatch : () => {};
  // pagina intera per chi si collega, e le ultime modifiche per chi segue già: a chi segue parte solo quello che è cambiato
  let snapshot = null, seq = 0, img = {}, watched = false, watchTimer = null; const storia = [], CODA = 60, avvio = crypto.randomBytes(6).toString('hex');
  const waiters = new Set();
  function guardato() { clearTimeout(watchTimer); watchTimer = setTimeout(() => { watched = false; onWatch(false); }, 25000); if (watchTimer.unref) watchTimer.unref(); if (!watched) { watched = true; onWatch(true); } }

  const headers = {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
  };
  function sendJson(r, status, value, extra) {
    invia(r, status, { ...headers, ...(extra || {}), 'Content-Type': 'application/json; charset=utf-8' }, Buffer.from(JSON.stringify(value)));
  }
  // testo compresso, se il browser lo accetta: sul wifi di casa la pagina arriva 4-6 volte più leggera
  function invia(r, status, h, data) {
    if (data.length < 1200 || !/\bgzip\b/.test(String(r.req && r.req.headers['accept-encoding'] || ''))) { r.writeHead(status, h); return r.end(data); }
    zlib.gzip(data, { level: 5 }, (e, z) => { if (r.destroyed) return; if (e) { r.writeHead(status, h); return r.end(data); } r.writeHead(status, { ...h, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }); r.end(z); });
  }
  function modifiche(since, chi) {
    if (chi !== avvio) return null;   // seguiva un altro avvio del programma: pagina intera
    const L = storia.filter(x => x.seq > since); if (!since || since > seq || !L.length || L[0].seq !== since + 1 || L.some(x => !x.ops)) return null;
    const nuove = {}; for (const x of L) for (const id of x.img) if (id in img) nuove[id] = img[id];
    const { html, ...resto } = snapshot; return { ...resto, seq, ops: L.flatMap(x => x.ops), img: nuove };
  }
  function cookieKey(q) {
    const raw = String(q.headers.cookie || '');
    for (const part of raw.split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === 'roomcurve-browser') {
        try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { return ''; }
      }
    }
    return '';
  }
  function authorized(q, u) {
    return sameKey(u.searchParams.get('k'), key) || sameKey(cookieKey(q), key) || sameKey(q.headers['x-roomcurve-key'], key);
  }
  function wake() {
    for (const w of [...waiters]) { waiters.delete(w); clearTimeout(w.timer); w.done(); }
  }
  const server = http.createServer((q, r) => {
    let u;
    try { u = new URL(q.url, 'http://roomcurve.local'); } catch (e) { r.writeHead(400, headers); return r.end(); }
    if (!isPrivateAddress(q.socket && q.socket.remoteAddress)) { r.writeHead(403, headers); return r.end('RoomCurve: solo rete di casa / home network only'); }
    if (!authorized(q, u)) {
      if (welcome) {
        let w = null;
        try { w = welcome(q, u); } catch (e) { log('[server] welcome non riuscito: ' + e.message); }
        if (w && w.redirect) {
          r.writeHead(302, { ...headers, Location: w.redirect, 'Referrer-Policy': 'no-referrer' });
          return r.end();
        }
        if (w && w.html) {
          r.writeHead(w.status || 403, { ...headers, 'Content-Type': 'text/html; charset=utf-8', ...(w.extra || {}) });
          return r.end(w.html);
        }
      }
      r.writeHead(403, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' }); return r.end('RoomCurve: codice sbagliato / wrong code');
    }

    if (handleRequest) {
      try { if (handleRequest(q, r, u, { headers, authorized: query => authorized(q, query), log })) return; }
      catch (e) { log('[server] richiesta non riuscita: ' + e.message); if (!r.headersSent) { r.writeHead(500, headers); r.end(); } return; }
    }

    if (u.pathname === '/api/snapshot' && q.method === 'GET') {
      const since = Number(u.searchParams.get('since') || 0); guardato();
      const reply = () => { if (seq === since && snapshot) return sendJson(r, 200, { seq, uguale: true }); sendJson(r, 200, snapshot ? { avvio, ...(modifiche(since, u.searchParams.get('avvio')) || { ...snapshot, seq, img }) } : { seq, waiting: true }); };
      if (!snapshot || seq !== since) return reply();
      const w = { done: reply, timer: null };
      w.timer = setTimeout(() => { waiters.delete(w); reply(); }, 12000);
      waiters.add(w);
      q.on('close', () => { if (waiters.delete(w)) clearTimeout(w.timer); });
      return;
    }
    if (u.pathname === '/api/action' && q.method === 'POST') {
      let size = 0; const chunks = [];
      q.on('data', c => { size += c.length; if (size > 65536) q.destroy(); else chunks.push(c); });
      q.on('end', () => {
        let action = null;
        try { action = cleanAction(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) {}
        if (!action) return sendJson(r, 400, { ok: false });
        try { onAction(action); } catch (e) { log('[browser] azione non riuscita: ' + e.message); return sendJson(r, 500, { ok: false }); }
        sendJson(r, 200, { ok: true, seq });
      });
      return;
    }
    if (q.method !== 'GET') { r.writeHead(405, headers); return r.end(); }

    const rel = u.pathname === '/' ? (options.indexFile || 'remote.html') : decodeURIComponent(u.pathname.slice(1));
    const ext = path.extname(String(rel)).toLowerCase();
    if (!rel || rel.includes('/') || rel.includes('\\') || rel.startsWith('.') || !TYPES[ext] || (!fullApp && ext === '.js')) {
      r.writeHead(404, headers); return r.end();
    }
    const file = path.join(root, rel);
    if (!file.startsWith(root + path.sep)) { r.writeHead(404, headers); return r.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { r.writeHead(404, headers); return r.end(); }
      if (fullApp && u.pathname === '/' && typeof options.injectHtml === 'string' && ext === '.html') {
        data = Buffer.from(data.toString('utf8').replace('</head>', options.injectHtml + '</head>'));
      }
      const extra = u.pathname === '/' && u.searchParams.get('k')
        ? { 'Set-Cookie': 'roomcurve-browser=' + encodeURIComponent(key) + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000' } : {};
      // la pagina si ricontrolla sempre; fogli grafici, immagini e programma si riscaricano solo se cambiati
      const h = { ...headers, ...extra, 'Content-Type': TYPES[ext] };
      if (ext !== '.html') { h['Cache-Control'] = 'private, no-cache'; h.ETag = '"' + crypto.createHash('sha1').update(data).digest('base64').slice(0, 20) + '"'; if (q.headers['if-none-match'] === h.ETag) { r.writeHead(304, h); return r.end(); } }
      if (ext === '.png') { r.writeHead(200, h); return r.end(data); }
      invia(r, 200, h, data);
    });
  });
  server.on('upgrade', (req, socket, head) => {
    let u;
    try { u = new URL(req.url, 'http://roomcurve.local'); } catch (e) { return socket.destroy(); }
    if (!isPrivateAddress(socket.remoteAddress) || !authorized(req, u) || !handleUpgrade) return socket.destroy();
    try { handleUpgrade(req, socket, head, u); } catch (e) { log('[server] collegamento non riuscito: ' + e.message); socket.destroy(); }
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 20000;
  return {
    server,
    setSnapshot(value) {
      if (!value || typeof value.html !== 'string' || value.html.length > 8 * 1024 * 1024) return false;
      snapshot = {
        html: value.html,
        bodyClass: String(value.bodyClass || '').slice(0, 300),
        htmlClass: String(value.htmlClass || '').slice(0, 300),
        lang: String(value.lang || 'it').slice(0, 10),
        hash: String(value.hash || '').slice(0, 80),
        title: String(value.title || 'RoomCurve').slice(0, 100)
      };
      seq++;
      const nuove = value.img && typeof value.img === 'object' ? value.img : {}, ids = [];
      for (const id of Object.keys(nuove)) if (/^\d{1,9}$/.test(id) && /^(data:image\/(webp|png);base64,[A-Za-z0-9+/=]*)?$/.test(String(nuove[id]))) { img[id] = String(nuove[id]); ids.push(id); }
      if (Array.isArray(value.vivi)) { const v = new Set(value.vivi.map(String)); for (const id of Object.keys(img)) if (!v.has(id)) delete img[id]; }
      storia.push({ seq, ops: Array.isArray(value.ops) ? value.ops : null, img: ids }); if (storia.length > CODA) storia.shift();
      wake();
      return true;
    },
    listen(port) {
      return new Promise((resolve, reject) => {
        const onError = e => reject(e);
        server.once('error', onError);
        server.listen(port, '0.0.0.0', () => { server.removeListener('error', onError); resolve(server.address()); });
      });
    },
    close() {
      clearTimeout(watchTimer); watched = false;
      wake();
      return new Promise(resolve => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
        if (server.closeAllConnections) server.closeAllConnections();
      });
    }
  };
}

module.exports = { createBrowserServer, isPrivateAddress, cleanAction, sameKey };
