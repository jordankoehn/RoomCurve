'use strict';
/* RoomCurve OS: server side of automatic updates.
   The privileged updater owns downloads, verification and releases. This module gives it a small local
   control socket (audio idle state, park before activation, resume after confirmation), proxies the
   authenticated web API to the updater, and keeps the UI informed over the existing event stream.
   An update never interrupts playback: automatic installs wait for 30 minutes without audio. */
const fs = require('fs');
const path = require('path');
const net = require('net');
const { execFile, spawn } = require('child_process');

function rpc(socketPath, req, timeoutMs) {
  return new Promise(resolve => {
    let done = false, buf = '';
    const finish = v => { if (done) return; done = true; try { s.destroy(); } catch (e) {} resolve(v); };
    const s = net.connect(socketPath);
    s.setTimeout(timeoutMs || 3000, () => finish({ ok: false, error: 'timeout' }));
    s.on('error', e => finish({ ok: false, error: e.code || e.message }));
    s.on('connect', () => { try { s.write(JSON.stringify(req) + '\n'); } catch (e) { finish({ ok: false, error: e.message }); } });
    s.on('data', d => { buf += d; if (buf.includes('\n')) { try { finish(JSON.parse(buf.slice(0, buf.indexOf('\n')))); } catch (e) { finish({ ok: false, error: 'risposta non valida' }); } } });
    s.on('close', () => finish({ ok: false, error: 'connessione chiusa' }));
  });
}

// pactl list sink-inputs -> true only when an uncorked stream is feeding the RoomCurve sink.
// Silence level is not used: a quiet passage is still playback. Corked/suspended streams do not count.
function activePlayback(listText, sinkIndexes) {
  const set = new Set((sinkIndexes || []).map(String));
  if (!set.size) return false;
  for (const block of String(listText || '').split(/^Sink Input #/m).slice(1)) {
    const sink = /^\s*Sink:\s*(\d+)/m.exec(block), cork = /^\s*Corked:\s*(\w+)/m.exec(block);
    if (sink && set.has(sink[1]) && cork && cork[1].toLowerCase() === 'no') return true;
  }
  return false;
}
function parseRoomcurveSinks(shortText) {
  const out = [];
  for (const line of String(shortText || '').split(/\r?\n/)) {
    const p = line.split('\t');
    if (p.length >= 2 && (p[1] === 'roomcurve' || /^roomcurve[_-]/.test(p[1]))) out.push(p[0]);
  }
  return out;
}

function create(opts) {
  opts = opts || {};
  const enabled = !!opts.enabled;
  const version = String(opts.version || '');
  const stateDir = opts.stateDir || process.env.ROOMCURVE_UPDATE_STATE_DIR || '/var/lib/roomcurve-update';
  const installDir = opts.installDir || process.env.ROOMCURVE_UPDATE_INSTALL_DIR || '/opt/roomcurve';
  const updaterSocket = opts.updaterSocket || process.env.ROOMCURVE_UPDATE_SOCKET || '/run/roomcurve-update/control.sock';
  const runtime = process.env.XDG_RUNTIME_DIR || ('/run/user/' + (process.getuid ? process.getuid() : 0));
  const controlSocket = opts.controlSocket || process.env.ROOMCURVE_CONTROL_SOCKET || path.join(runtime, 'roomcurve', 'control.sock');
  const log = opts.log || (() => {});
  const onPark = opts.onPark || (() => {});
  const onResume = opts.onResume || (() => {});
  const extraBusy = opts.extraBusy || (() => false);
  const startedAt = Date.now();
  let maintenance = false, trial = false, stopped = false;
  let busy = true, idleSince = startedAt, refreshing = null;
  let sockServer = null, pollTimer = null, lastPollText = '';
  // Audio activity comes from the actual signal on the RoomCurve virtual sink, not merely from an open
  // stream: an always-on input (USB, Bluetooth, a paused app that does not cork) can keep a stream open
  // for hours while sending only silence. Real audio is well above this -60 dBFS threshold; digital
  // silence and an idle ADC noise floor are below it. A short hold bridges gaps between blocks/tracks.
  const monitor = { proc: null, ready: false, lastData: 0, lastLoud: startedAt, sink: null, sinkPresent: false, restart: null };
  const SILENCE_LEVEL = 1e-3, ACTIVITY_HOLD_MS = 3000;
  let cached = fallbackStatus('updater-unavailable');
  let pollNow = null;

  function releaseId() { try { return path.basename(fs.realpathSync(path.join(installDir, 'current'))); } catch (e) { return ''; } }
  try {
    const txn = JSON.parse(fs.readFileSync(path.join(stateDir, 'txn.json'), 'utf8'));
    if (txn && txn.trialRelease && txn.trialRelease === releaseId()) trial = true;
  } catch (e) {}
  if (trial) maintenance = true;   // trial mode: no audio, no settings writes

  function fallbackStatus(reason, extra) {
    return Object.assign({
      available: false, enabled, reason: reason || '', currentVersion: version, autoUpdate: false,
      checkIntervalHours: 12, autoIdleMinutes: 30, lastCheckAt: 0, lastCheckOk: null, lastCheckError: '',
      update: null, job: { state: 'idle', targetVersion: null, manual: false, progress: 0, error: '', waitingFor: '', idleForMinutes: 0, idleRemainingMinutes: 0, updatedAt: 0 },
      lastResult: null,
      server: { trial, maintenance }
    }, extra || {});
  }
  function execPactl(args) {
    return new Promise(resolve => {
      execFile('pactl', args, { timeout: 3500, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout) => resolve(err ? null : String(stdout || '')));
    });
  }
  function stopMonitor() {
    clearTimeout(monitor.restart); monitor.restart = null;
    const p = monitor.proc; monitor.proc = null; monitor.ready = false;
    if (p) { try { p.kill('SIGTERM'); } catch (e) {} }
  }
  function startMonitor() {
    if (stopped || !enabled || monitor.proc) return;
    // No sink yet is normal before the first correction; retry quietly.
    if (!monitor.sinkPresent) { clearTimeout(monitor.restart); monitor.restart = setTimeout(startMonitor, 2000); return; }
    const p = spawn('parec', ['--device=' + monitor.sink + '.monitor', '--raw', '--format=float32le', '--rate=8000', '--channels=1', '--latency-msec=150', '--client-name=RoomCurve aggiornamenti'], { stdio: ['ignore', 'pipe', 'ignore'] });
    monitor.proc = p; monitor.ready = false; monitor.lastData = Date.now();
    let rest = Buffer.alloc(0);
    p.stdout.on('data', d => {
      if (monitor.proc !== p) return;
      rest = rest.length ? Buffer.concat([rest, d]) : d;
      const n = rest.length & ~3; let loud = false;
      for (let i = 0; i < n; i += 4) if (Math.abs(rest.readFloatLE(i)) >= SILENCE_LEVEL) { loud = true; break; }
      rest = rest.subarray(n);
      const now = Date.now();
      monitor.ready = true; monitor.lastData = now;
      if (loud) monitor.lastLoud = now;
    });
    const gone = () => {
      if (monitor.proc !== p) return;
      monitor.proc = null; monitor.ready = false;
      if (!stopped) { clearTimeout(monitor.restart); monitor.restart = setTimeout(startMonitor, 2000); }
    };
    p.on('error', gone); p.on('exit', gone);
  }
  async function refreshAudio() {
    // Check the sink while no monitor is running. Once monitoring, no pactl polling is needed.
    if (!monitor.proc) {
      const sinks = await execPactl(['list', 'short', 'sinks']);
      if (stopped) return;
      if (sinks == null) { monitor.sinkPresent = true; monitor.sink = monitor.sink || 'roomcurve'; busy = true; idleSince = null; return; }
      const ids = parseRoomcurveSinks(sinks);
      monitor.sinkPresent = ids.length > 0; monitor.sink = ids.length ? ids[0] : null;
      if (!monitor.sinkPresent) { stopMonitor(); busy = false; if (idleSince == null) idleSince = Date.now(); return; }
      startMonitor();
    }
    if (stopped) return;
    const now = Date.now(), extra = !!extraBusy();
    // If the monitor is not delivering samples, treat audio as possibly playing (fail safe).
    // Keep measuring during maintenance too: park calls this to make its final check.
    const fresh = monitor.ready && now - monitor.lastData < 3000;
    const playing = extra || !fresh || now - monitor.lastLoud < ACTIVITY_HOLD_MS;
    if (playing) { busy = true; idleSince = null; }
    else if (busy || idleSince == null) { busy = false; idleSince = now; }
  }
  function audioState() {
    return { ok: true, busy: busy || !!extraBusy(), idleSince: idleSince || null, maintenance, trial, version, release: releaseId(), startedAt };
  }
  function hello() { return { ok: true, version, release: releaseId(), trial, maintenance, pid: process.pid, startedAt }; }

  function handleControl(req) {
    if (!req || typeof req !== 'object') return { ok: false, error: 'richiesta non valida' };
    if (req.cmd === 'hello') return hello();
    if (req.cmd === 'audio') return audioState();
    if (req.cmd === 'park') {
      if (trial) return { ok: false, error: 'server in prova' };
      maintenance = true;   // block cam-start/settings immediately, before the final audio check
      return refreshAudio().then(() => {
        if (busy || extraBusy()) { maintenance = false; return { ok: false, leftBusy: true, error: 'audio in riproduzione' }; }
        try { onPark(); } catch (e) { maintenance = false; log('[aggiornamento] park: ' + e.message); return { ok: false, error: e.message }; }
        idleSince = Date.now();
        return { ok: true, parked: true, token: String(req.token || '') };
      });
    }
    if (req.cmd === 'resume') {
      if (stopped) return { ok: true };
      const wasHeld = maintenance || trial;
      maintenance = false; trial = false; busy = true; idleSince = null;
      if (wasHeld) setImmediate(() => { try { onResume(); } catch (e) { log('[aggiornamento] resume: ' + e.message); } refreshAudio().catch(() => {}); });
      return { ok: true };
    }
    return { ok: false, error: 'comando sconosciuto' };
  }
  function listenControl() {
    if (!enabled) return Promise.resolve();
    return new Promise((resolve, reject) => {
      try {
        fs.mkdirSync(path.dirname(controlSocket), { recursive: true, mode: 0o700 });
        try { fs.unlinkSync(controlSocket); } catch (e) {}
      } catch (e) { return reject(e); }
      sockServer = net.createServer(sock => {
        let buf = '';
        sock.on('error', () => {});
        sock.on('data', d => {
          buf += d; if (buf.length > 8192) { sock.destroy(); return; }
          if (!buf.includes('\n')) return;
          let req; try { req = JSON.parse(buf.slice(0, buf.indexOf('\n'))); } catch (e) { sock.end('{"ok":false,"error":"JSON non valido"}\n'); return; }
          Promise.resolve(handleControl(req)).then(r => { try { sock.end(JSON.stringify(r) + '\n'); } catch (e) {} }).catch(e => { try { sock.end(JSON.stringify({ ok: false, error: e.message }) + '\n'); } catch (x) {} });
        });
      });
      sockServer.on('error', reject);
      sockServer.listen(controlSocket, () => { try { fs.chmodSync(controlSocket, 0o600); } catch (e) {} resolve(); });
    });
  }

  async function updaterCall(req, ms) {
    if (!enabled) return { ok: false, error: 'disponibile solo su RoomCurve OS' };
    return rpc(updaterSocket, req, ms || 4000);
  }
  async function readStatus() {
    if (!enabled) return fallbackStatus('not-roomcurve-os');
    const r = await updaterCall({ cmd: 'status' }, 2500);
    if (r && r.ok && r.value) return Object.assign({ available: true, enabled: true, reason: '' }, r.value, { server: { trial, maintenance } });
    // A missing socket is almost always the brief restart window during an Ansible deployment or update.
    // Do not tell the user the service is not installed; keep reporting it as temporarily unavailable.
    return fallbackStatus('updater-unavailable');
  }
  async function refreshStatus(force) {
    if (!enabled || stopped) return cached;
    if (pollNow && !force) return pollNow;
    pollNow = (async () => {
      const s = await readStatus();
      const text = JSON.stringify(s);
      cached = s;
      if (text !== lastPollText) {
        lastPollText = text;
        if (opts.onStatus) { try { opts.onStatus(s); } catch (e) {} }
      }
      return s;
    })().finally(() => { pollNow = null; });
    return pollNow;
  }
  async function command(name, args) {
    if (!enabled) return { ok: false, error: 'disponibile solo su RoomCurve OS' };
    if (maintenance || trial) return { ok: false, error: 'aggiornamento in corso' };
    let r;
    if (name === 'check') r = await updaterCall({ cmd: 'check' }, 8000);
    else if (name === 'set-auto') r = await updaterCall({ cmd: 'set-auto', enabled: !!args[0] }, 4000);
    else if (name === 'install') r = await updaterCall({ cmd: 'install' }, 4000);
    else if (name === 'cancel') r = await updaterCall({ cmd: 'cancel' }, 4000);
    else return { ok: false, error: 'comando sconosciuto' };
    setTimeout(() => refreshStatus(true).catch(() => {}), 100);
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'updater non disponibile' };
    return { ok: true, value: r.value === undefined ? true : r.value };
  }

  return {
    enabled, version, controlSocket,
    async start() {
      if (!enabled) return;
      await listenControl();
      await refreshAudio();
      refreshStatus(true).catch(() => {});
      pollTimer = setInterval(() => {
        if (stopped) return;
        refreshAudio().catch(() => {});
        refreshStatus().catch(() => {});
      }, 2000);
      if (pollTimer.unref) pollTimer.unref();
    },
    async stop() {
      stopped = true; clearInterval(pollTimer); stopMonitor();
      if (sockServer) await new Promise(r => sockServer.close(r));
      try { fs.unlinkSync(controlSocket); } catch (e) {}
    },
    status: () => refreshStatus(true),
    command,
    isHeld: () => maintenance || trial,
    isTrial: () => trial,
    audio: audioState,
    releaseId,
    // exposed for tests
    _activePlayback: activePlayback, _parseSinks: parseRoomcurveSinks
  };
}

module.exports = { create, activePlayback, parseRoomcurveSinks };
