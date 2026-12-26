/* RoomCurve - ponte browser per la modalità server senza Electron.
   Preload equivalente a preload.js: parla con il server Node con lo stesso codice segreto.
   Viene caricato solo quando il server headless inietta window.__RC_BOOT.
   RoomCurve - browser bridge for server mode without Electron.
   Equivalent to preload.js: talks to the Node server using the same secret code.
   Loaded only when the headless server injects window.__RC_BOOT. */
(function () {
  'use strict';
  const boot = window.__RC_BOOT;
  if (!boot || boot.v !== 1) return;
  const KEY = String(boot.key || '');
  const Q = KEY ? '?k=' + encodeURIComponent(KEY) : '';
  // una pagina alla volta: vedi server/headless.js / one page at a time
  const PAGE = 'p' + Array.from(crypto.getRandomValues(new Uint8Array(9)), x => x.toString(16).padStart(2, '0')).join('');
  boot.page = PAGE; let off = false, claimed = null;
  const headers = { 'Content-Type': 'application/json', 'x-roomcurve-page': PAGE };
  let lang = boot.lang || 'it';
  try { lang = localStorage.getItem('rc-lang') || lang; } catch (e) {}
  const listeners = new Map();
  let events = null;

  async function invoke(name, ...args) {
    const r = await fetch('/api/' + encodeURIComponent(name) + Q, {
      method: 'POST', headers, credentials: 'same-origin', body: JSON.stringify({ args })
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (j && j.inactive) { standBy(); return false; }
    if (!j || !j.ok) throw new Error((j && j.error) || 'server error');
    return j.value;
  }
  const claim = () => claimed || (claimed = invoke('session-claim', PAGE));
  // questa pagina non comanda più: niente scritture, un avviso e il pulsante per riprendere il comando
  function standBy() {
    if (off) return; off = true;
    const L = localStorage.getItem('rc-lang') || lang, t = L === 'en' ? ['RoomCurve is in use on another device or tab', 'Only one page at a time can control it, so settings are never overwritten. The sound keeps playing.', 'Use it here']
      : L === 'de' ? ['RoomCurve wird auf einem anderen Gerät oder in einem anderen Tab benutzt', 'Es steuert immer nur eine Seite, damit Einstellungen nicht überschrieben werden. Der Ton läuft weiter.', 'Hier benutzen']
        : ['RoomCurve è in uso su un altro dispositivo o in un\'altra scheda', 'Comanda una pagina alla volta, così le impostazioni non si cancellano a vicenda. L\'audio continua a suonare.', 'Usa qui'];
    const d = document.createElement('div'); d.id = 'rcStandby'; d.setAttribute('data-no-i18n', ''); d.setAttribute('role', 'dialog');
    d.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:rgba(10,14,20,.82);padding:24px;font:16px system-ui,sans-serif';
    const box = document.createElement('div'); box.style.cssText = 'max-width:440px;background:#fff;color:#16202c;border-radius:14px;padding:22px;text-align:center';
    const h = document.createElement('b'), p = document.createElement('p'), b = document.createElement('button'); h.textContent = t[0]; p.textContent = t[1]; b.textContent = t[2]; h.style.fontSize = '18px';
    b.style.cssText = 'padding:12px 22px;border:0;border-radius:10px;background:#1f6fd1;color:#fff;font:600 16px system-ui,sans-serif;cursor:pointer'; b.onclick = () => location.reload();
    box.append(h, p, b); d.append(box); (document.body || document.documentElement).append(d); b.focus();
  }
  function send(name, ...args) {
    return fetch('/api/' + encodeURIComponent(name) + Q, {
      method: 'POST', headers, credentials: 'same-origin', body: JSON.stringify({ args }), keepalive: true
    }).catch(() => {});
  }
  function connectEvents() {
    if (events || typeof EventSource === 'undefined') return;
    events = new EventSource('/api/events' + (Q ? Q + '&' : '?') + 'c=' + PAGE);
    let openedOnce = false;
    events.onopen = () => {
      if (!openedOnce) { openedOnce = true; return; }
      if (off) return;
      (listeners.get('reconnect') || []).forEach(cb => { try { cb(); } catch (err) {} });
    };
    events.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.ch === 'session') { const a = m.v && m.v.active; if (off || !claimed) return; if (a && a !== PAGE) standBy(); else if (!a) invoke('session-claim', PAGE).catch(() => {}); return; }
      if (off) return;
      const list = listeners.get(m.ch) || [];
      list.forEach(cb => { try { cb(m.v); } catch (err) {} });
    };
  }
  function on(ch, cb) {
    if (!listeners.has(ch)) listeners.set(ch, []);
    listeners.get(ch).push(cb);
    connectEvents();
  }

  /* ---------- file sul computer dell'utente (download / scelta file) / files on the user's computer ---------- */
  function download(name, blob) {
    try {
      const a = document.createElement('a');
      const u = URL.createObjectURL(blob);
      a.href = u; a.download = String(name || 'roomcurve'); a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(u); } catch (e) {} }, 2000);
      return true;
    } catch (e) { return false; }
  }
  function b64OfBytes(u8) {
    let s = '';
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) s += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    return btoa(s);
  }
  function bytesOfB64(b) {
    const bin = atob(String(b || ''));
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  function pickFiles(opts, read) {
    return new Promise(resolve => {
      const inp = document.createElement('input');
      inp.type = 'file';
      if (opts.multiple) inp.multiple = true;
      if (opts.accept) inp.accept = opts.accept;
      inp.style.cssText = 'position:fixed;left:-9999px;top:-9999px';
      document.body.appendChild(inp);
      let done = false;
      const focusTimer = () => setTimeout(() => {
        if (!done && (!inp.files || !inp.files.length)) finish(null);
      }, 600);
      const finish = v => {
        if (done) return;
        done = true;
        try { inp.remove(); } catch (e) {}
        window.removeEventListener('focus', focusTimer);
        resolve(v);
      };
      inp.onchange = () => {
        const files = [...(inp.files || [])];
        if (!files.length) return finish(null);
        Promise.resolve(read(files)).then(finish, () => finish(null));
      };
      window.addEventListener('focus', focusTimer);
      inp.click();
    });
  }
  function readTextFile(f) {
    return f.arrayBuffer().then(b => {
      const u = new Uint8Array(b);
      if (u.length >= 2 && u[0] === 0xFF && u[1] === 0xFE) return { name: f.name, text: new TextDecoder('utf-16le').decode(u.subarray(2)) };
      if (u.length >= 2 && u[0] === 0xFE && u[1] === 0xFF) {
        const v = new Uint8Array(u.length - 2);
        for (let i = 2; i + 1 < u.length; i += 2) { v[i - 2] = u[i + 1]; v[i - 1] = u[i]; }
        return { name: f.name, text: new TextDecoder('utf-16le').decode(v) };
      }
      return { name: f.name, text: new TextDecoder('utf-8').decode(u) };
    });
  }
  function acceptOf(exts) {
    if (!Array.isArray(exts) || !exts.length || exts.includes('*')) return '';
    return exts.map(e => '.' + String(e).replace(/^\./, '')).join(',');
  }
  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; }
    return t;
  })();
  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function zipStore(files) {
    const enc = new TextEncoder(), parts = [], central = [];
    let offset = 0;
    const now = new Date();
    const time = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((Math.floor(now.getSeconds() / 2)) & 31);
    const date = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
    for (const f of files) {
      const name = String(f.name || 'file').split('/').filter(x => x && x !== '.' && x !== '..').join('/') || 'file';
      const nameBytes = enc.encode(name);
      const data = f.b64 != null ? bytesOfB64(f.b64) : enc.encode(String(f.text == null ? '' : f.text));
      const crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, time, true); lh.setUint16(12, date, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
      lh.setUint16(26, nameBytes.length, true); lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), nameBytes, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, 0, true); ch.setUint16(12, time, true); ch.setUint16(14, date, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
      ch.setUint16(28, nameBytes.length, true); ch.setUint16(30, 0, true); ch.setUint16(32, 0, true);
      ch.setUint16(34, 0, true); ch.setUint16(36, 0, true); ch.setUint32(38, 0, true); ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), nameBytes);
      offset += 30 + nameBytes.length + data.length;
    }
    const cdSize = central.reduce((n, x) => n + x.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(4, 0, true); end.setUint16(6, 0, true);
    end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true); end.setUint16(20, 0, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
  }
  function saveBundle(b) {
    const folder = String((b && b.folder) || 'RoomCurve');
    const blob = zipStore((b && b.files) || []);
    return download(folder + '.zip', blob) ? folder + '.zip' : null;
  }

  /* ---------- appunti (con riserva per HTTP senza contesto sicuro) / clipboard (fallback for HTTP without secure context) ---------- */
  async function clipboardWriteText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
    try {
      const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;left:-9999px';
      document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok;
    } catch (e) { return false; }
  }
  async function clipboardReadText() {
    try { return await navigator.clipboard.readText(); } catch (e) { return ''; }
  }
  async function copyImage(d) {
    try {
      const m = /^data:image\/png;base64,(.+)$/.exec(String(d || '')); if (!m) return false;
      const blob = new Blob([bytesOfB64(m[1])], { type: 'image/png' });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return true;
    } catch (e) { return false; }
  }


  window.cabina = {
    lang,
    dalBrowser: true,   // pagina aperta dal browser del telefono o di un altro PC, non dalla finestra di RoomCurve
    engine: o => invoke('engine-cmd', o),
    loadCfg: async () => { connectEvents(); await claim(); return invoke('cfg-load'); },   // prima il comando, poi le impostazioni più recenti
    restoreCfg: () => invoke('cfg-restore'),
    saveCfg: s => invoke('cfg-save', s),
    backupCfg: tag => invoke('cfg-backup', tag),
    saveBlob: (n, t) => invoke('blob-save', n, t),
    loadBlob: n => invoke('blob-load', n),
    saveText: async (n, t) => download(n, new Blob([String(t == null ? '' : t)], { type: /\.pdf$/.test(n) ? 'application/pdf' : 'text/plain;charset=utf-8' })) ? n : null,
    saveImage: async (n, d) => {
      const m = /^data:image\/png;base64,(.+)$/.exec(String(d || '')); if (!m) return false;
      return download(n, new Blob([bytesOfB64(m[1])], { type: 'image/png' })) ? n : false;
    },
    openText: exts => pickFiles({ accept: acceptOf(exts) }, files => readTextFile(files[0])),
    openWavs: () => pickFiles({ accept: '.wav,audio/wav', multiple: true }, files =>
      Promise.all(files.slice(0, 64).map(f => f.arrayBuffer().then(b => ({ name: f.name, b64: b64OfBytes(new Uint8Array(b)) }))))),
    openMdat: () => pickFiles({ accept: '.mdat' }, files => {
      const f = files[0];
      if (f.size > 1024 * 1024 * 1024) return { name: f.name, error: 'too-big' };
      return f.arrayBuffer().then(b => ({ name: f.name, data: new Uint8Array(b) }));
    }),
    saveBundle,
    log: l => invoke('log', l),
    diario: o => invoke('diario', o),
    inCorso: o => invoke('in-corso', o),
    ultimoBlocco: () => invoke('ultimo-blocco'),
    diarioLeggi: n => invoke('diario-leggi', n),
    openLogs: async () => {
      try {
        const logs = await invoke('logs-read', 3);
        const text = (logs || []).map(x => '===== ' + x.file + ' =====\n' + x.text).join('\n\n');
        return download('roomcurve-logs.txt', new Blob([text], { type: 'text/plain;charset=utf-8' }));
      } catch (e) { return false; }
    },
    setLogin: () => true,
    getLogin: () => false,
    appInfo: () => invoke('app-info'),
    openSound: () => true,
    openSoundCpl: () => false,
    openUrl: u => { if (/^https?:\/\//i.test(String(u || ''))) window.open(String(u), '_blank', 'noopener,noreferrer'); return true; },
    copyImage,
    clipboardReadText,
    clipboardWriteText,
    quit: () => send('quit'),
    installVbcable: () => Promise.resolve(9),
    vbcableStatus: () => Promise.resolve('na'),
    rewReq: (m, p, b) => invoke('rew-req', m, p, b),
    rewSend: files => invoke('rew-send', files),
    setLang: l => {
      try { localStorage.setItem('rc-lang', l); } catch (e) {}
      send('set-lang', l);
    },
    setTray: () => {},
    readLogs: n => invoke('logs-read', n),
    updateDownload: () => Promise.resolve({ ok: false, msg: 'Aggiornamenti non disponibili in modalità server' }),
    updateInstall: () => Promise.resolve({ ok: false, msg: 'Aggiornamenti non disponibili in modalità server' }),
    updateReady: () => Promise.resolve(null),
    // RoomCurve OS: aggiornamenti gestiti dal servizio privilegiato (solo con ROOMCURVE_OS=1)
    // RoomCurve OS: updates handled by the privileged service (only with ROOMCURVE_OS=1)
    osUpdateStatus: () => invoke('os-update-status'),
    osUpdateCheck: () => invoke('os-update-check'),
    osUpdateSetAuto: on => invoke('os-update-set-auto', !!on),
    osUpdateInstall: () => invoke('os-update-install'),
    osUpdateCancel: () => invoke('os-update-cancel'),
    // microfono e suoni di prova della macchina / the machine's own microphone and test signals (macaudio.js)
    mac: (n, ...a) => invoke(n, ...a),
    macTake: async id => { const q = await fetch('/api/mac-take' + (Q ? Q + '&' : '?') + 'id=' + encodeURIComponent(id), { headers, credentials: 'same-origin' }); if (!q.ok) throw new Error('HTTP ' + q.status); return q.arrayBuffer(); },
    camFind: p => invoke('cam-find', p),
    camStart: (exe, port) => invoke('cam-start', exe, port),
    camStop: () => invoke('cam-stop'),
    camRunning: () => invoke('cam-running'),
    camPick: () => Promise.resolve(null),
    camFiles: f => invoke('cam-files', f),
    remoteSet: () => Promise.resolve({ ok: true, ips: [location.hostname], port: Number(location.port) || (location.protocol === 'https:' ? 443 : 80) }),
    volumeKeys: () => {},
    showVolume: () => {},
    remoteState: () => {},
    remoteSnapshot: () => {},
    pulseSinks: () => invoke('pulse-sinks'),
    pulseRoute: (target, fix) => invoke('pulse-route', target, fix),
    camRemember: o => invoke('cam-remember', o).catch(() => false),
    pulseVirtual: (d, ch) => invoke('pulse-virtual', d, ch),
    aiModels: () => invoke('ai-models'),
    aiChat: req => invoke('ai-chat', req),
    bluetoothStatus: () => invoke('bluetooth-status'),
    bluetoothPairing: mode => invoke('bluetooth-pairing', mode),
    receiversStatus: () => invoke('receivers-status'),
    on
  };
})();
