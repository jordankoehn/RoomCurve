'use strict';
/* RoomCurve Server - modalità headless in puro Node (senza Electron, senza Xvfb).
   Serve l'interfaccia completa sul browser con lo stesso codice segreto del controllo da browser
   e offre al browser le operazioni di sistema (configurazione, misure, CamillaDSP, PulseAudio, REW, IA).
   RoomCurve Server - pure Node headless mode (no Electron, no Xvfb).
   Serves the full interface to the browser with the same secret code as browser control
   and exposes system operations to the browser (config, measurements, CamillaDSP, PulseAudio, REW, AI). */
const fs = require('fs');
const osName = () => { let n = process.platform === 'linux' ? 'Linux' : process.platform; try { n = (/^PRETTY_NAME="?([^"\n]+)/m.exec(fs.readFileSync('/etc/os-release', 'utf8')) || [])[1] || n; } catch (e) {} return (isRoomcurveOs() ? 'RoomCurve OS · ' : '') + n; };
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { createBrowserServer } = require('../app/browser-server.js');
const Pulse = require('../app/pulse-linux.js');
const MachineAudio = require('./machine-audio.js');
const SpdifCards = require('../app/spdif-cards.js');
const AICore = require('../app/ai-core.js');
const AIOllama = require('../app/ai-ollama.js');
const AIPrompt = require('../app/ai-prompt.js');

const ROOT = path.join(__dirname, '..');
const APP_DIR = path.join(ROOT, 'app');
let VERSION = '';
try { VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || ''; } catch (e) {}

let dataDir = null;
function defaultUserDir() {
  if (process.env.ROOMCURVE_DATA_DIR) return path.resolve(process.env.ROOMCURVE_DATA_DIR);
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'RoomCurve');
}
const userDir = () => dataDir || defaultUserDir();
const cfgFile = () => path.join(userDir(), 'config.json');
const today = () => new Date().toISOString().slice(0, 10);
const isFile = p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } };

function log(line) {
  const stamp = new Date().toISOString() + ' ' + line;
  try {
    const d = path.join(userDir(), 'registro');
    fs.mkdirSync(d, { recursive: true });
    fs.appendFileSync(path.join(d, 'roomcurve-' + today() + '.log'), stamp + '\r\n');
  } catch (e) {}
  try { process.stdout.write(stamp + '\n'); } catch (e) {}
}
process.stdout.on('error', () => {});   // se chi legge il registro si chiude, il server continua / keep running if the log reader goes away

let LANG = 'en';
function readLang() {
  try {
    const l = fs.readFileSync(path.join(userDir(), 'lingua.txt'), 'utf8').trim();
    if (l === 'it' || l === 'en' || l === 'de') return l;
  } catch (e) {}
  const loc = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '';
  return /^it/i.test(loc) ? 'it' : /^de/i.test(loc) ? 'de' : 'en';
}
const T = (it, en, de) => LANG === 'en' ? en : LANG === 'de' ? (de || en) : it;

function serverCfg(opts) {
  opts = opts || {};
  const dir = userDir();
  const f = path.join(dir, 'server.json');
  let c = {};
  try { c = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (e) {}
  const envPort = opts.port != null ? String(opts.port) : process.env.ROOMCURVE_SERVER_PORT;
  const port = envPort === '0' ? 0 : Math.min(65535, Math.max(1, +envPort || +c.port || 8780));
  let key = String(opts.key || process.env.ROOMCURVE_SERVER_KEY || c.key || '');
  if (key.length < 8) key = crypto.randomBytes(9).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, JSON.stringify({ port, key }), { mode: 0o600 }); } catch (e) {}
  return { port, key };
}
const lanIps = () => Object.values(os.networkInterfaces()).flat()
  .filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);

/* ---------- eventi verso tutti i browser collegati (Server-Sent Events) / events to all connected browsers ---------- */
const clients = new Set();
function broadcast(ch, v) {
  const payload = 'data: ' + JSON.stringify({ ch, v }) + '\n\n';
  for (const res of [...clients]) {
    try { res.write(payload); } catch (e) { clients.delete(res); }
  }
}

/* ---------- una pagina alla volta / one page at a time ----------
   Ogni pagina ha la sua copia delle impostazioni e salva tutto: con due pagine aperte l'ultima che tocca qualcosa cancellerebbe le
   modifiche dell'altra. Comanda solo l'ultima pagina aperta; le altre mostrano «Usa qui» e non possono più scrivere.
   Every page keeps its own copy of the settings: only the last opened page is in control, the others cannot write. */
let active = null;
const wsOpen = new Map();   // collegamenti a CamillaDSP di ogni pagina / CamillaDSP links of each page
const WRITE = new Set(['cfg-save', 'cfg-backup', 'blob-save', 'cam-start', 'cam-stop', 'cam-files', 'cam-remember', 'pulse-virtual', 'set-lang', 'quit', 'bluetooth-pairing', 'mac-open', 'mac-close', 'mac-level', 'mac-noise', 'mac-gain', 'mac-job', 'mac-cancel']);
const cleanId = v => String(v || '').replace(/[^\w-]/g, '').slice(0, 40);
const allowed = id => !active || id === active;
function claim(id) {
  id = cleanId(id); if (!id) return false;
  active = id; broadcast('session', { active });
  for (const [sock, who] of [...wsOpen]) if (who !== id) { wsOpen.delete(sock); try { sock.destroy(); } catch (e) {} }
  return true;
}
const activeOnline = () => [...clients].some(c => c.rcId && c.rcId === active);

let quitting = false;

/* ---------- CamillaDSP ---------- */
let cam = null, camWanted = false, camArgs = null, camRestarts = 0, healT = null, lastStart = 0;
const camDir = () => path.join(userDir(), 'camilladsp');
const exeName = process.platform === 'win32' ? 'camilladsp.exe' : 'camilladsp';
function camFind(pref) {
  const home = os.homedir();
  const c = [pref, path.join(camDir(), exeName), path.join(home, exeName), path.join(home, 'camilladsp', exeName),
    path.join(home, 'bin', exeName), path.join(home, '.local', 'bin', exeName),
    '/usr/local/bin/camilladsp', '/usr/bin/camilladsp', '/opt/homebrew/bin/camilladsp', '/opt/camilladsp/camilladsp']
    .concat(String(process.env.PATH || '').split(path.delimiter).filter(Boolean).map(d => path.join(d, exeName)));
  return c.find(p => p && isFile(p)) || null;
}
// si avvia solo il programma CamillaDSP: dal browser non deve essere possibile lanciare altro / only CamillaDSP may be started from the browser
const camOk = exe => typeof exe === 'string' && path.isAbsolute(exe) && /^camilladsp[\w.-]*$/i.test(path.basename(exe)) && isFile(exe);
const okPort = p => Number.isInteger(+p) && +p >= 1024 && +p <= 65535 ? +p : 1234;
// il ponte WebSocket arriva solo alla porta di CamillaDSP, non a qualunque servizio del server / the bridge only reaches CamillaDSP's port
function camPort() { if (camArgs) return camArgs[1]; try { return okPort(JSON.parse(cfgLoad() || '{}').cam.port); } catch (e) { return 1234; } }
// Optical PCM/AC-3 options: direct ALSA playback through the card's S/PDIF
// route, requiring the card to be freed from PipeWire before CamillaDSP starts.
const isOpticalOpts = o => !!(o && (o.bitstream === 'ac3' || o.bitstream === 'pcm'));
// Validate and sanitize the remembered bitstream settings loaded/saved with
// the last correction; reject unknown modes and invalid bitrates.
function normBitstream(j) {
  if (!j || typeof j !== 'object') return null;
  const k = j.bitstream === 'ac3' || j.bitstream === 'pcm' ? j.bitstream : '';
  if (!k) return null;
  const out = { bitstream: k, backend: String(j.backend || 'Pulse'), target: String(j.target || '') };
  if (j.auto === true) out.auto = true;
  if (j.a52 && typeof j.a52 === 'object' && isFinite(+j.a52.bitrate)) out.a52 = { bitrate: +j.a52.bitrate };
  return out;
}
// Stop CamillaDSP and wait for it to exit, resetting the CM6206 HID route and
// restoring the saved PipeWire card profile so audio can return to the card.
async function stopCamWait() {
  camWanted = false; clearTimeout(healT); healT = null;
  try { SpdifCards.disable(); } catch (e) {}
  const c = cam; cam = null;
  if (c) await new Promise(res => {
    let done = false; const fin = () => { if (done) return; done = true; res(); };
    try { c.once('exit', fin); } catch (e) { return fin(); }
    Pulse.stop(c, quitting); setTimeout(fin, 900);
  });
  try { Pulse.restoreCard(); } catch (e) {}
}
// Start CamillaDSP with optional optical output: resolve and release the ALSA
// card, switch CM6206 HID/S-PDIF routing and add the a52/iec958 ALSA fragments.
async function camStart(exe, port, opts) {
  port = okPort(port);
  if (!camOk(exe)) { log('[camilladsp] rifiutato: non è CamillaDSP'); broadcast('cam', { ev: 'error', msg: 'CamillaDSP non trovato' }); return false; }
  await stopCamWait(); camWanted = true; camArgs = [exe, port, opts || null]; lastStart = Date.now();
  let bit = null;
  if (isOpticalOpts(opts)) {
    const mode = opts.bitstream === 'pcm' ? 'pcm' : 'ac3', name = mode === 'pcm' ? 'PCM ottico' : 'AC3';
    try { Pulse.restoreCard(); } catch (e) {}
    try { bit = await Pulse.bitstreamTarget(opts); } catch (e) { bit = { ok: false, msg: e.message }; }
    if (!bit.ok) {
      log('[camilladsp] ' + name + ': ' + bit.msg);
      broadcast('cam', { ev: 'error', msg: 'Uscita ' + name + ' non disponibile: ' + bit.msg });
      camWanted = false; return false;
    }
    if (bit.warning) log('[camilladsp] ' + bit.warning);
    const rel = Pulse.releaseCard(bit);
    if (!rel.ok) {
      log('[camilladsp] ' + name + ': libero la scheda da PipeWire: ' + (rel.msg || 'errore'));
      broadcast('cam', { ev: 'error', msg: 'Uscita ' + name + ' non disponibile: ' + (rel.msg || 'scheda occupata da PipeWire') });
      camWanted = false; return false;
    }
    const en = SpdifCards.enable(bit, mode);
    if (!en.ok) {
      Pulse.restoreCard();
      const why = en.error || 'controllo HID del CM6206 non trovato';
      log('[camilladsp] CM6206 uscita ottica: ' + why);
      broadcast('cam', { ev: 'error', msg: 'Uscita ' + name + ' non disponibile: ' + why });
      camWanted = false; return false;
    }
    if (en.needsHid) log('[camilladsp] CM6206 uscita ottica ' + (mode === 'pcm' ? 'PCM' : 'AC3') + ' attiva');
    else log('[camilladsp] uscita ottica ' + (mode === 'pcm' ? 'PCM' : 'AC3') + ' su ' + bit.card + ' (' + en.profile + ')');
  }
  // con l'ultima correzione salvata CamillaDSP parte già pronto; la pagina, quando si apre, manda la sua.
  // Se l'ultima correzione è per l'altro tipo di uscita (PCM o AC3) si aspetta la configurazione della pagina:
  // il profilo della scheda o il file ALSA sono già cambiati e quella vecchia non si aprirebbe.
  // Ready to start with the saved correction; if it belongs to the other output kind, wait for the page config
  // because the card profile or ALSA definitions have already changed.
  const mem0 = memLoad(), wantOpt = isOpticalOpts(opts);
  const mem = mem0 && (wantOpt
    ? !!(mem0.bitstream && mem0.bitstream.bitstream === opts.bitstream && !!mem0.bitstream.auto === !!opts.auto)
    : !mem0.bitstream) ? mem0 : null;
  const args = ['-w', '-p', String(port), '-a', '127.0.0.1'];
  if (mem) { args.push('--gain=' + mem.vol); if (mem.mute) args.push('-m'); args.push(memFile()); }
  let me;
  try { me = cam = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: Pulse.camEnv(camDir(), bit && bit.ok ? { ac3Card: bit.card, a52: bit.a52, opticalCard: bit.card, opticalDevice: bit.device } : null) }); }
  catch (e) { if (bit && bit.ok) { SpdifCards.disable(); Pulse.restoreCard(); } broadcast('cam', { ev: 'error', msg: e.message }); return false; }
  const lg = d => String(d).split(/\r?\n/).filter(l => l && !Pulse.noisy(l)).forEach(l => {
    log('[camilladsp] ' + l.slice(0, 400));
    if (/ERROR|panicked/i.test(l) && !Pulse.echo(l)) broadcast('cam', { ev: 'log', msg: Pulse.plain(l).slice(0, 300) });
    if (/(Capture|Playback) error/i.test(l) && me === cam) heal();
  });
  me.stdout.on('data', lg); me.stderr.on('data', lg);
  me.on('error', e => { log('[camilladsp] ' + e.message); broadcast('cam', { ev: 'error', msg: e.message }); });
  me.on('exit', code => {
    log('[camilladsp] uscito con codice ' + code); if (me !== cam) return;   // era già stato sostituito / already replaced
    cam = null; broadcast('cam', { ev: 'exit', code });
    if (Date.now() - lastStart > 60000) camRestarts = 0;
    if (camWanted && !quitting && camRestarts++ < 20) setTimeout(() => {
      if (camWanted && !cam && !quitting) { camStart(...camArgs); broadcast('cam', { ev: 'restarted' }); }
    }, 1500);
  });
  log('[camilladsp] avviato ' + exe + ' porta ' + port + (mem ? ' con l\'ultima correzione' : ''));
  return true;
}
// scheda staccata o errore audio: se una pagina è aperta ci pensa lei, altrimenti il server riprova da solo ogni 5 secondi
function heal() {
  if (healT || !camWanted || quitting) return;
  healT = setTimeout(async () => { healT = null; if (!camWanted || quitting || activeOnline() || !memLoad()) return; const m = memLoad(); await Pulse.virtual(true, null, m.ch).catch(() => {}); log('[camilladsp] riprovo'); camStart(...camArgs); }, 5000);
}
// Stop CamillaDSP and undo optical card state: reset HID routing and restore
// the PipeWire profile after the child exits.
function camStop() {
  camWanted = false; clearTimeout(healT); healT = null;
  try { SpdifCards.disable(); } catch (e) {}
  const c = cam; cam = null;
  if (c) {
    let done = false; const fin = () => { if (done) return; done = true; try { Pulse.restoreCard(); } catch (e) {} };
    try { c.once('exit', fin); } catch (e) { return fin(); }
    Pulse.stop(c, quitting); setTimeout(fin, 900);
  } else { try { Pulse.restoreCard(); } catch (e) {} }
}

/* ---------- ultima correzione: riparte da sola dopo un riavvio / last correction: restarts by itself after a reboot ---------- */
const memFile = () => path.join(camDir(), 'ultima.yml'), memInfo = () => path.join(camDir(), 'ultima.json');
function memLoad() {
  try { const j = JSON.parse(fs.readFileSync(memInfo(), 'utf8')); if (j.on !== true || !isFile(memFile())) return null; const bs = normBitstream(j.bitstream); return { ...j, bitstream: bs, vol: Math.max(-150, Math.min(12, Number.isFinite(+j.vol) ? +j.vol : -30)), port: okPort(j.port) }; } catch (e) { return null; }
}
function memSave(o) {
  try {
    fs.mkdirSync(camDir(), { recursive: true });
    if (!o || !o.on) { fs.writeFileSync(memInfo(), JSON.stringify({ on: false })); return true; }
    if (!configOk(o.config) || !o.config.pipeline) return false;
    const w = (f, t) => { fs.writeFileSync(f + '.tmp', t); fs.renameSync(f + '.tmp', f); };
    const bs = normBitstream(o.bitstream);
    w(memFile(), JSON.stringify(o.config)); w(memInfo(), JSON.stringify({ on: true, vol: +o.vol || 0, mute: !!o.mute, port: okPort(o.port), ch: +o.config.devices.capture.channels === 8 ? 8 : 6, ...(bs ? { bitstream: bs } : {}) })); return true;   // JSON è YAML valido / JSON is valid YAML
  } catch (e) { log('[camilladsp] ' + e.message); return false; }
}
// RoomCurve OS (ansible/): lo dice il servizio con ROOMCURVE_OS=1. Chi usa il server normale non ha niente di diverso.
const isRoomcurveOs = () => process.env.ROOMCURVE_OS === '1';
async function autoStart(ensureSink) {
  const mem = memLoad();
  const wantSink = ensureSink === true && process.platform === 'linux';
  if (!mem && !wantSink) return;
  let pref = ''; try { pref = JSON.parse(cfgLoad() || '{}').cam.path || ''; } catch (e) {}
  let channels = mem ? mem.ch : 6;
  if (!mem) {
    try {
      const c = JSON.parse(cfgLoad() || '{}');
      channels = c && c.dsp && c.dsp.layout === '7.1' ? 8 : 6;
    } catch (e) {}
  }
  const usesPulse = mem ? /rc_pulse|"Pulse"/.test(fs.readFileSync(memFile(), 'utf8')) : true;
  if (!usesPulse) {
    if (mem) { const exe = camFind(pref); if (exe) { log('[server] riparto da solo con l\'ultima correzione'); camStart(exe, mem.port, mem.bitstream); } }
    return;
  }
  for (let i = 0; i < 60 && !quitting && !camWanted; i++) {   // dopo l'accensione PulseAudio/PipeWire può metterci un po'
    const exe = mem ? camFind(pref) : null;
    // correzione spenta: la scheda virtuale serve ai ricevitori, ma non diventa quella predefinita (la musica finirebbe lì, muta).
    // Se il sistema l'aveva tenuta come predefinita da prima, si torna alla scheda vera
    const r = await Pulse.virtual(!!mem, log, channels);
    if (camWanted) return;
    if (r.ok) {
      if (!mem && r.out) { const s = await Pulse.sinks(); if (s.ok && s.def === 'roomcurve' && !camWanted) await Pulse.run('pactl', ['set-default-sink', r.out]); return; }
      if (exe) { log('[server] riparto da solo con l\'ultima correzione'); camStart(exe, mem.port, mem.bitstream); return; }
    }
    if (i === 0) log('[server] aspetto ' + (mem && !exe ? 'il programma camilladsp' : 'PulseAudio/PipeWire: ' + r.msg));
    await new Promise(z => setTimeout(z, 3000));
  }
}
function camFiles(files) {
  const d = camDir(); fs.mkdirSync(d, { recursive: true });
  return (files || []).map(f => {
    const name = path.basename(String(f.name));
    if (!/\.(wav|yml|yaml|txt|raw|f32)$/i.test(name)) throw new Error('tipo di file non ammesso');   // solo filtri e configurazioni, mai programmi / filters and configs only
    const p = path.join(d, name);
    fs.writeFileSync(p, Buffer.from(String(f.b64 || ''), 'base64'));
    return p;
  });
}

/* ---------- configurazione e dati / configuration and data ---------- */
function cfgLoad() {
  try { const s = fs.readFileSync(cfgFile(), 'utf8'); JSON.parse(s); return s; } catch (e) {}
  try {
    const bdir = path.join(userDir(), 'backup');
    const list = fs.readdirSync(bdir).filter(f => /^config-.*\.json$/.test(f)).sort().reverse();
    for (const f of list) {
      try { const s = fs.readFileSync(path.join(bdir, f), 'utf8'); JSON.parse(s); log('[impostazioni] config.json mancante o rovinato: ripreso ' + f); return s; } catch (e) {}
    }
  } catch (e) {}
  return null;
}
function cfgSave(s) {
  try {
    const f = cfgFile(), bdir = path.join(userDir(), 'backup');
    fs.mkdirSync(userDir(), { recursive: true });
    if (fs.existsSync(f)) {
      fs.mkdirSync(bdir, { recursive: true });
      const b = path.join(bdir, 'config-' + today() + '.json');
      if (!fs.existsSync(b)) fs.copyFileSync(f, b);
    }
    fs.writeFileSync(f + '.tmp', String(s)); fs.renameSync(f + '.tmp', f); return true;
  } catch (err) { log('cfg-save ' + err.message); return false; }
}
function cfgBackup(tag) {
  try {
    const f = cfgFile(); if (!fs.existsSync(f)) return false;
    const bdir = path.join(userDir(), 'backup'); fs.mkdirSync(bdir, { recursive: true });
    const b = path.join(bdir, 'config-' + today() + '-' + String(tag || 'copia').replace(/[^a-z0-9-]/gi, '') + '-' + Date.now() + '.json');
    fs.copyFileSync(f, b); return b;
  } catch (err) { log('cfg-backup ' + err.message); return false; }
}
function blobSave(name, text) {
  try {
    const d = path.join(userDir(), 'dati'); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, path.basename(String(name))), String(text)); return true;
  } catch (err) { return false; }
}
function blobLoad(name) {
  try { return fs.readFileSync(path.join(userDir(), 'dati', path.basename(String(name))), 'utf8'); } catch (err) { return null; }
}
const diario = require('../app/diario-file.js')({ dir: userDir, version: VERSION, os: () => osName() });
function logsRead(n) {
  try {
    const d = path.join(userDir(), 'registro');
    return fs.readdirSync(d).filter(f => f.endsWith('.log')).sort().slice(-Math.min(5, +n || 3)).map(f => {
      const t = fs.readFileSync(path.join(d, f), 'utf8'); return { file: f, text: t.slice(-300000) };
    });
  } catch (err) { return []; }
}

/* ---------- REW (localhost:4735) ---------- */
function rewHttp(method, pth, body) {
  return new Promise(res => {
    const data = body != null ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({
      host: '127.0.0.1', port: 4735, path: pth, method,
      headers: Object.assign({ Accept: 'application/json' }, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
      timeout: 60000
    }, r => {
      const ch = []; r.on('data', c => ch.push(c));
      r.on('end', () => {
        const t = Buffer.concat(ch).toString('utf8'); let j = null; try { j = JSON.parse(t); } catch (e) {}
        res({ ok: r.statusCode >= 200 && r.statusCode < 300, status: r.statusCode, json: j, msg: r.statusCode >= 300 ? ((j && (j.message || j.error)) || t.slice(0, 200)) : '' });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', err => res({ ok: false, status: 0, msg: T("REW non risponde: apri REW e attiva l'API (Preferenze > API > Start server)", 'REW does not answer: open REW and start the API (Preferences > API > Start server)', 'REW antwortet nicht: öffne REW und starte die API (Preferences > API > Start server)') + ' [' + err.code + ']' }));
    if (data) req.write(data); req.end();
  });
}
async function rewSend(files) {
  const dir = path.join(os.tmpdir(), 'RoomCurve-REW', String(Date.now())); fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  for (const f of files || []) {
    const p = path.join(dir, path.basename(String(f.name)));
    fs.writeFileSync(p, Buffer.from(String(f.b64 || ''), 'base64'));
    const r = await rewHttp('POST', '/import/impulse-response', { path: p.replace(/\\/g, '/') });
    if (!r.ok) return { ok: false, n, msg: r.msg || ('REW: errore ' + r.status), dir };
    n++;
  }
  log('[rew] inviate ' + n + ' misure');
  return { ok: true, n, dir };
}

/* ---------- assistente IA locale (Ollama) / local AI assistant ---------- */
function ollamaRequest(method, pathname, body, timeoutMs) {
  return new Promise(resolve => {
    let settled = false, size = 0, requestError = '';
    const chunks = [];
    const finish = result => { if (settled) return; settled = true; resolve(result); };
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      hostname: '127.0.0.1', port: 11434, path: pathname, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
      timeout: timeoutMs || 10000
    }, res => {
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) { requestError = 'Risposta del modello troppo grande.'; req.destroy(new Error(requestError)); return; }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) {
          let reason = '';
          try { const json = JSON.parse(text); reason = json.error || ''; } catch (e) {}
          finish({ ok: false, error: reason || `Ollama ha risposto con HTTP ${res.statusCode}.` });
          return;
        }
        try { finish({ ok: true, data: JSON.parse(text) }); }
        catch (e) { finish({ ok: false, error: 'Risposta non valida da Ollama.' }); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', err => finish({ ok: false, error: requestError || (err.message === 'timeout'
      ? 'Ollama non ha risposto in tempo. Riprova o scegli un modello più capace.'
      : 'Ollama non è raggiungibile su questo PC. Installalo e avvialo, poi aggiorna i modelli.') }));
    if (data) req.write(data);
    req.end();
  });
}
async function aiModels() {
  const result = await ollamaRequest('GET', '/api/tags');
  if (!result.ok) return result;
  const models = result.data && Array.isArray(result.data.models)
    ? result.data.models.map(x => x && typeof x.name === 'string' ? x.name : '').filter(Boolean) : [];
  return { ok: true, models };
}
async function aiChat(input) {
  if (!input || typeof input !== 'object' || typeof input.model !== 'string' || typeof input.message !== 'string') {
    return { ok: false, error: 'Richiesta IA non valida.' };
  }
  const model = input.model.trim(), message = input.message.trim();
  if (!model || model.length > 200 || !message || message.length > 4000) return { ok: false, error: 'La domanda o il modello selezionato non sono validi.' };
  let context;
  try {
    context = JSON.stringify(input.context == null ? {} : input.context);
    if (context.length > 20000) return { ok: false, error: 'Il contesto da analizzare è troppo grande.' };
  } catch (err) { return { ok: false, error: 'Contesto IA non valido.' }; }
  const tags = await ollamaRequest('GET', '/api/tags');
  if (!tags.ok) return tags;
  const models = tags.data && Array.isArray(tags.data.models) ? tags.data.models.map(x => x && x.name).filter(Boolean) : [];
  if (!models.includes(model)) return { ok: false, error: 'Il modello selezionato non è più disponibile. Aggiorna l’elenco.' };
  const history = Array.isArray(input.history) ? input.history.slice(-2).filter(x =>
    x && (x.role === 'user' || x.role === 'assistant') && typeof x.content === 'string' && x.content.length <= 1000)
    .map(x => ({ role: x.role, content: x.content })) : [];
  try {
    const messages = AIPrompt.buildMessages({ message, context: JSON.parse(context), history, language: input.language });
    const result = await ollamaRequest('POST', '/api/chat', AIOllama.chatRequest(model, messages), AIOllama.CHAT_TIMEOUT_MS);
    if (!result.ok) return result;
    const content = result.data && result.data.message && result.data.message.content;
    if (typeof content !== 'string') return { ok: false, error: 'Il modello non ha restituito una risposta.' };
    return { ok: true, ...AICore.parseResponse(content) };
  } catch (err) {
    return { ok: false, error: 'Il modello ha restituito una risposta non valida o non è riuscito a completare la richiesta. Riprova con una domanda più specifica.' };
  }
}


/* ---------- ricevitore Bluetooth: modalità abbinamento (solo RoomCurve OS) / Bluetooth receiver: pairing mode (RoomCurve OS only) ----------
   L'abbinamento è opt-in: il demone di sistema roomcurve-bluetooth-pairing gestisce
   agente di abbinamento, discoverability e il timer di 120 s; il server lo comanda
   dal socket locale (nessuna rete). Fuori da RoomCurve OS (ROOMCURVE_OS!=1) il
   riquadro e l'API non sono disponibili.
   Pairing is opt-in: the system daemon roomcurve-bluetooth-pairing owns the pairing
   agent, discoverability and the 120 s timer; the server talks to it over a local
   socket (no network). Outside RoomCurve OS (ROOMCURVE_OS!=1) the panel and API
   are unavailable. */
const btSocketPath = () => process.env.ROOMCURVE_BLUETOOTH_SOCKET || '/run/roomcurve-bluetooth/control.sock';
const btStateFile = () => process.env.ROOMCURVE_BLUETOOTH_STATE || '/run/roomcurve-bluetooth/pairing.json';
const BT_TIMEOUT = 120;
function btOffState(available) {
  return { available: !!available, on: false, mode: 'off', deadline: 0, remaining: 0, timeout: BT_TIMEOUT, updated: 0, name: '', adapter: 'hci0', adapterPresent: true };
}
function bluetoothCall(cmd, extra) {
  return new Promise(resolve => {
    let sock;
    try { sock = require('net').createConnection(btSocketPath()); } catch (e) { resolve({ ok: false, error: e.message }); return; }
    let buf = '', done = false;
    const finish = v => { if (done) return; done = true; try { sock.destroy(); } catch (e) {} resolve(v); };
    sock.setTimeout(15000, () => finish({ ok: false, error: 'timeout' }));
    sock.on('error', e => finish({ ok: false, error: e.message }));
    sock.on('connect', () => sock.write(JSON.stringify({ cmd, ...(extra || {}) }) + '\n'));
    sock.on('data', d => { buf += d.toString('utf8'); const i = buf.indexOf('\n'); if (i >= 0) { let j = null; try { j = JSON.parse(buf.slice(0, i)); } catch (e) { j = { ok: false, error: 'risposta non valida' }; } finish(j); } });
    sock.on('end', () => finish({ ok: false, error: 'connessione chiusa' }));
  });
}
const BT_NOT_INSTALLED = 'ricevitore Bluetooth non installato (roomcurve_bluetooth)';
function btMissingSocket(serr) {
  // The pairing daemon socket is only created by the roomcurve_bluetooth
  // Ansible role: if it is missing and there is no state file, the receiver
  // is not installed on this machine.
  return /ENOENT|ECONNREFUSED/.test(String(serr || ''));
}
async function bluetoothStatus() {
  if (!isRoomcurveOs()) return btOffState(false);
  let r = null;
  try { r = await bluetoothCall('status'); } catch (e) {}
  let st = null;
  if (r && !r.error && r.on !== undefined) st = r;
  else { try { st = JSON.parse(fs.readFileSync(btStateFile(), 'utf8')); } catch (e) {} }
  if (!st) {
    const serr = (r && r.error) || '';
    if (btMissingSocket(serr)) return { ...btOffState(false), installed: false, error: BT_NOT_INSTALLED };
    return { ...btOffState(true), error: 'servizio di abbinamento Bluetooth non attivo' };
  }
  const now = Date.now();
  const deadline = st.deadline ? Math.round(+st.deadline * 1000) : 0;
  return {
    available: true,
    on: !!st.on,
    mode: st.on ? 'timed' : 'off',
    deadline,
    remaining: st.on && st.mode === 'timed' && deadline > now ? Math.ceil((deadline - now) / 1000) : 0,
    timeout: BT_TIMEOUT,
    updated: +st.updated || 0,
    name: st.name || '',
    adapter: st.adapter || 'hci0',
    adapterPresent: st.adapterPresent !== false
  };
}
async function bluetoothPairing(mode) {
  if (!isRoomcurveOs()) return { ...btOffState(false), error: 'ricevitore Bluetooth non disponibile (solo RoomCurve OS)' };
  const cur = await bluetoothStatus();
  if (!cur.available) return cur;
  let r;
  if (mode === 'timed') r = await bluetoothCall('enable');   // solo 120 secondi: niente abbinamento sempre acceso
  else if (mode === 'off' || mode === 'disable' || mode === false) r = await bluetoothCall('disable');
  else return { ...cur, error: 'modalità non valida' };
  if (r && r.error && btMissingSocket(r.error)) return { ...btOffState(false), installed: false, error: BT_NOT_INSTALLED };
  if (r && r.error) log('[bluetooth] ' + r.error);
  const st = await bluetoothStatus();
  broadcast('bluetooth', st);
  return st;
}

/* ---------- ricevitori aggiuntivi / receiver add-ons ----------
   Gli add-on esterni (ruoli Ansible separati) pubblicano un file JSON in
   <dati>/receivers/<id>.json; il server mostra il riquadro generico
   «Ricevitori aggiuntivi» senza codice specifico per il singolo add-on.
   External add-ons (separate Ansible roles) publish one JSON file in
   <data>/receivers/<id>.json; the server shows the generic receiver add-ons
   box with no add-on specific code. */
const receiversDir = () => path.join(userDir(), 'receivers');
function rxLocalized(v, max) {
  if (typeof v === 'string') return v.trim().slice(0, max) || null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const k of ['it', 'en', 'de']) {
    if (typeof v[k] === 'string' && v[k].trim()) out[k] = v[k].trim().slice(0, max);
  }
  return Object.keys(out).length ? out : null;
}
function rxPlain(v, max) {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
}
function receiversList() {
  if (!isRoomcurveOs()) return [];
  let names = [];
  try { names = fs.readdirSync(receiversDir()).filter(f => /^[A-Za-z0-9._-]+\.json$/.test(f)).sort(); } catch (e) { return []; }
  const out = [], statuses = new Set(['ready', 'playing', 'paused', 'loading', 'error', 'stopped', 'idle']);
  for (const name of names) {
    try {
      const p = path.join(receiversDir(), name);
      const st = fs.statSync(p);
      if (!st.isFile() || st.size > 64 * 1024) continue;
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (!j || typeof j !== 'object' || Array.isArray(j)) continue;
      const id = cleanId(j.id || name.replace(/\.json$/i, ''));
      if (!id) continue;
      const rec = {
        id,
        order: Number.isFinite(+j.order) ? +j.order : 100,
        name: rxLocalized(j.name, 120) || id,
        description: rxLocalized(j.description, 500),
        status: statuses.has(j.status) ? j.status : 'idle',
        statusText: rxLocalized(j.statusText, 200),
        error: rxPlain(j.error, 300),
        updated: Number.isFinite(+j.updated) ? +j.updated : 0
      };
      if (j.pairing && typeof j.pairing === 'object' && !Array.isArray(j.pairing)) {
        const code = rxPlain(j.pairing.code, 64);
        if (code) rec.pairing = { code, label: rxLocalized(j.pairing.label, 80), hint: rxLocalized(j.pairing.hint, 600) };
      }
      if (Array.isArray(j.senders)) rec.senders = j.senders.map(s => rxPlain(s, 80)).filter(Boolean).slice(0, 12);
      if (j.track && typeof j.track === 'object' && !Array.isArray(j.track)) {
        const title = rxPlain(j.track.title, 200), artist = rxPlain(j.track.artist, 200);
        if (title || artist) rec.track = { title, artist };
      }
      out.push(rec);
    } catch (e) {}
  }
  out.sort((a, b) => (a.order - b.order) || a.id.localeCompare(b.id));
  return out;
}

const mac = MachineAudio.create(log);   // suono di prova e microfono di questa macchina
/* ---------- API per il browser / browser API ---------- */
function makeHandlers() {
  return {
    'bluetooth-status': () => bluetoothStatus(),
    'bluetooth-pairing': mode => bluetoothPairing(mode),
    'receivers-status': () => receiversList(),
    'mac-mics': () => mac.mics(), 'mac-open': n => mac.open(String(n || '')), 'mac-close': () => mac.close(), 'mac-level': () => mac.level(), 'mac-noise': (b, ch, g) => mac.noise(b, +ch, g), 'mac-gain': g => mac.noiseGain(g), 'mac-job': o => mac.job(o || {}), 'mac-cancel': () => mac.cancel(),
    'engine-cmd': () => false,
    'cfg-load': () => cfgLoad(),
    'cfg-save': s => cfgSave(s),
    'cfg-backup': tag => cfgBackup(tag),
    'cfg-restore': () => false,
    'blob-save': (n, t) => blobSave(n, t),
    'blob-load': n => blobLoad(n),
    'log': line => { log(diario.pulito(line)); return true; },
    'diario': o => diario.scrivi(o), 'in-corso': o => diario.inCorso(o || null), 'ultimo-blocco': () => diario.ultimo(), 'diario-leggi': n => diario.righe(n),
    'logs-read': n => logsRead(n),
    'open-logs': () => path.join(userDir(), 'registro'),
    'set-login': () => true,
    'get-login': () => false,
    'app-info': () => ({
      version: VERSION, prova: false, server: null, headless: true, roomcurveOs: isRoomcurveOs(), data: userDir(), engine: false,
      platform: process.platform, os: osName(), arch: process.arch, appimage: false, packageType: 'deb'
    }),
    'open-sound': () => true,
    'open-sound-cpl': () => false,
    'open-url': () => true,
    'cam-find': pref => camFind(pref),
    'cam-start': (exe, port, opts) => camStart(exe, port || 1234, opts || null),
    'cam-stop': async () => { await stopCamWait(); return true; },
    'cam-running': () => !!cam,
    'cam-pick': () => null,
    'cam-files': files => camFiles(files),
    'pulse-sinks': () => Pulse.sinks(),
    // solo su RoomCurve OS: negli altri casi il controllo dell'uscita resta spento e tutto va come prima
    'pulse-route': (target, fix) => isRoomcurveOs() ? Pulse.route(target, fix === true) : { ok: false, msg: 'solo RoomCurve OS' },
    'cam-remember': o => memSave(o),
    'session-claim': id => claim(id),
    'pulse-virtual': (makeDefault, ch) => Pulse.virtual(makeDefault, log, ch),
    'rew-req': (m, p, b) => rewHttp(m, p, b),
    'rew-send': files => rewSend(files),
    'ai-models': () => aiModels(),
    'ai-chat': input => aiChat(input),
    'get-lang': () => LANG,
    'set-lang': l => {
      if (l !== 'it' && l !== 'en' && l !== 'de') return false;
      LANG = l;
      try { fs.mkdirSync(userDir(), { recursive: true }); fs.writeFileSync(path.join(userDir(), 'lingua.txt'), l); } catch (e) {}
      return true;
    },
    'update-ready': () => null,
    'update-download': () => ({ ok: false, msg: 'Aggiornamenti non disponibili in modalità server' }),
    'update-install': () => ({ ok: false, msg: 'Aggiornamenti non disponibili in modalità server' }),
    'vbcable-status': () => 'na',
    'install-vbcable': () => 9,
    'remote-set': () => ({ ok: false, msg: 'Il controllo da browser è già attivo su questo indirizzo' }),
    'remote-snapshot': () => true
  };
}

function sendJson(res, status, value, headers) {
  res.writeHead(status, { ...(headers || {}), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

/* ---------- cosa può chiedere il browser a CamillaDSP / what the browser may ask CamillaDSP ----------
   Solo i comandi usati da RoomCurve, solo schede audio vere (CamillaDSP sa anche scrivere su file) e solo i filtri della sua cartella.
   Only RoomCurve's commands, only real audio devices (CamillaDSP can also write files) and only filters from its own folder. */
const CAM_CMDS = new Set(['GetVersion', 'GetState', 'GetClippedSamples', 'GetCaptureSignalPeak', 'GetPlaybackSignalPeak', 'GetAvailableCaptureDevices', 'GetAvailablePlaybackDevices', 'SetVolume', 'SetMute', 'SetConfigJson', 'Stop']);
const DEV_TYPES = new Set(['Alsa', 'Pulse', 'CoreAudio', 'Wasapi']);
function configOk(c) {
  try {
    if (!c || !c.devices || !DEV_TYPES.has(c.devices.capture.type) || !DEV_TYPES.has(c.devices.playback.type)) return false;
    return Object.values(c.filters || {}).every(f => { const p = f && f.parameters || {}; return p.filename === undefined || path.dirname(path.resolve(String(p.filename))) === path.resolve(camDir()); });
  } catch (e) { return false; }
}
function camMessageOk(text) {
  try {
    const j = JSON.parse(text), k = typeof j === 'string' ? j : Object.keys(j)[0];
    if (!CAM_CMDS.has(k) || (typeof j === 'object' && Object.keys(j).length !== 1)) return false;
    return k !== 'SetConfigJson' || configOk(JSON.parse(j.SetConfigJson));
  } catch (e) { return false; }
}
// legge i messaggi WebSocket dal browser e li lascia passare interi solo se ammessi / forwards whole allowed messages only
function wsFilter(onOk, onBad) {
  let buf = Buffer.alloc(0), raw = [], parts = [], size = 0;
  return chunk => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = !!(buf[0] & 0x80), rsv = buf[0] & 0x70, op = buf[0] & 15, masked = !!(buf[1] & 0x80); let len = buf[1] & 127, at = 2;
      if (rsv || !masked) return onBad();
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
      else if (len === 127) { if (buf.length < 10) return; const b = buf.readBigUInt64BE(2); if (b > 33554432n) return onBad(); len = Number(b); at = 10; }
      if (buf.length < at + 4 + len) return;
      const whole = Buffer.from(buf.subarray(0, at + 4 + len)); buf = buf.subarray(at + 4 + len);
      if (op >= 8) { onOk(whole); continue; }   // chiusura, ping, pong
      if (op === 2 || (op === 0 && !raw.length)) return onBad();
      const mask = whole.subarray(at, at + 4), data = Buffer.from(whole.subarray(at + 4)); for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      raw.push(whole); parts.push(data); size += len; if (size > 33554432) return onBad();
      if (!fin) continue;
      if (!camMessageOk(Buffer.concat(parts).toString('utf8'))) return onBad();
      onOk(Buffer.concat(raw)); raw = []; parts = []; size = 0;
    }
  };
}

/* ---------- proxy WebSocket per CamillaDSP (127.0.0.1:porta, senza esporlo sulla rete) / WebSocket proxy for CamillaDSP ---------- */
function proxyCamilla(req, socket, head, u) {
  if (u.pathname !== '/api/camilla' && u.pathname !== '/camilla') { socket.destroy(); return; }
  const port = okPort(u.searchParams.get('port')), who = cleanId(u.searchParams.get('c'));
  if (!allowed(who)) { socket.destroy(); return; }   // comanda un'altra pagina / another page is in control
  if (port !== camPort()) { socket.destroy(); return; }
  const headers = Object.assign({}, req.headers, { host: '127.0.0.1:' + port }); delete headers.cookie; delete headers['x-roomcurve-key']; delete headers['sec-websocket-extensions'];
  const up = http.request({ host: '127.0.0.1', port, path: '/', method: req.method || 'GET', headers });
  up.on('upgrade', (res, upSocket, upHead) => {
    let raw = 'HTTP/1.1 ' + res.statusCode + ' ' + (res.statusMessage || 'Switching Protocols') + '\r\n';
    const hh = res.rawHeaders || [];
    for (let i = 0; i + 1 < hh.length; i += 2) raw += hh[i] + ': ' + hh[i + 1] + '\r\n';
    raw += '\r\n';
    try { socket.write(raw); } catch (e) { socket.destroy(); upSocket.destroy(); return; }
    if (upHead && upHead.length) { try { socket.write(upHead); } catch (e) {} }
    const pass = wsFilter(b => { try { upSocket.write(b); } catch (e) {} }, () => { log('[camilladsp] messaggio non ammesso dal browser: collegamento chiuso'); socket.destroy(); upSocket.destroy(); });
    if (head && head.length) pass(head);
    upSocket.pipe(socket); socket.on('data', pass); wsOpen.set(socket, who);
    if (!allowed(who)) { socket.destroy(); upSocket.destroy(); return; }
    const closeBoth = () => { try { upSocket.destroy(); } catch (e) {} try { socket.destroy(); } catch (e) {} };
    socket.on('error', closeBoth); upSocket.on('error', closeBoth);
    socket.on('close', () => { wsOpen.delete(socket); try { upSocket.destroy(); } catch (e) {} });
    upSocket.on('close', () => { try { socket.destroy(); } catch (e) {} });
  });
  up.on('response', res => {
    let raw = 'HTTP/1.1 ' + res.statusCode + ' ' + (res.statusMessage || '') + '\r\n';
    const hh = res.rawHeaders || [];
    for (let i = 0; i + 1 < hh.length; i += 2) raw += hh[i] + ': ' + hh[i + 1] + '\r\n';
    try { socket.write(raw + '\r\n'); } catch (e) { socket.destroy(); return; }
    res.pipe(socket);
    res.on('error', () => socket.destroy());
  });
  up.on('error', () => { try { socket.destroy(); } catch (e) {} });
  up.end();
}

/* ---------- avvio del server headless / headless server startup ---------- */
function startHeadless(opts) {
  opts = opts || {};
  if (opts.userDir) dataDir = path.resolve(opts.userDir);
  LANG = readLang();
  const cfg = serverCfg({ port: opts.port, key: opts.key });
  const key = cfg.key;
  const port = cfg.port;
  const handlers = makeHandlers();

  const handleRequest = (req, res, u, ctx) => {
    if (u.pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        ...ctx.headers, 'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'
      });
      try { res.write(': roomcurve\n\n'); } catch (e) {}
      res.rcId = cleanId(u.searchParams.get('c')); clients.add(res);
      try { res.write('data: ' + JSON.stringify({ ch: 'session', v: { active } }) + '\n\n'); } catch (e) {}
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 15000);
      const done = () => { clearInterval(ping); clients.delete(res); };
      req.on('close', done); res.on('close', done); res.on('error', done);
      return true;
    }
    if (u.pathname === '/api/mac-take' && req.method === 'GET') {
      const b = mac.take(String(u.searchParams.get('id') || '')); if (!b) { res.writeHead(404, ctx.headers); res.end(); return true; }
      res.writeHead(200, { ...ctx.headers, 'Content-Type': 'application/octet-stream', 'Content-Length': b.length }); res.end(b); return true;
    }
    if (u.pathname.startsWith('/api/')) {
      const name = decodeURIComponent(u.pathname.slice(5));
      if (req.method !== 'POST') { res.writeHead(405, ctx.headers); res.end(); return true; }
      const who = cleanId(req.headers['x-roomcurve-page']);
      const chunks = []; let size = 0, tooBig = false;
      req.on('data', c => { size += c.length; if (size > 64 * 1024 * 1024) { tooBig = true; req.destroy(); } else chunks.push(c); });
      req.on('end', async () => {
        if (tooBig) return;
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
        catch (e) { sendJson(res, 400, { ok: false, error: 'JSON non valido' }, ctx.headers); return; }
        const args = Array.isArray(body && body.args) ? body.args : [];
        const fn = handlers[name];
        if (!fn) { sendJson(res, 404, { ok: false, error: 'comando sconosciuto: ' + name }, ctx.headers); return; }
        if (WRITE.has(name) && !allowed(who)) { sendJson(res, 200, { ok: false, inactive: true, error: 'RoomCurve è in uso su un altro dispositivo' }, ctx.headers); return; }
        try {
          const value = await fn(...args);
          sendJson(res, 200, { ok: true, value }, ctx.headers);
        } catch (e) {
          log('[api] ' + name + ': ' + e.message);
          sendJson(res, 200, { ok: false, error: e.message }, ctx.headers);
        }
      });
      return true;
    }
    return false;
  };

  // ROOMCURVE_OS=1 (impostato dal servizio RoomCurve OS) dice al frontend che
  // questo è il sistema dedicato: mostra solo le funzioni di RoomCurve OS.
  // ROOMCURVE_OS=1 (set by the RoomCurve OS service) tells the frontend this is
  // the dedicated system: only RoomCurve OS features are shown.
  const boot = {
    v: 1, key, lang: LANG, version: VERSION, platform: process.platform,
    arch: process.arch, data: userDir(), headless: true, roomcurveOs: isRoomcurveOs()
  };
  const injectHtml = '<script>window.__RC_BOOT=' + JSON.stringify(boot).replace(/</g, '\\u003c') + ';</script>' +
    '<script src="cabina.js"></script>';

  const srv = createBrowserServer({
    root: APP_DIR, key, fullApp: true, indexFile: 'index.html', injectHtml, log,
    handleRequest,
    handleUpgrade: proxyCamilla
  });
  handlers['quit'] = () => {
    quitting = true; mac.close(); camStop();
    setTimeout(() => { try { srv.close(); } catch (e) {} process.exit(0); }, 100);
    return true;
  };

  return srv.listen(port).then(addr => {
    const p = addr.port || port;
    const ips = lanIps();
    log('[server] RoomCurve Server headless pronto sulla porta ' + p + ' (codice in server.json, solo rete di casa)');
    if (opts.auto !== false) autoStart(opts.ensureSink === true).catch(e => log('[server] ' + e.message));
    // Solo su RoomCurve OS: aggiorna i browser quando la modalità abbinamento scade.
    if (isRoomcurveOs()) {
      let btLast = null;
      const btT = setInterval(async () => {
        if (quitting) return;
        const st = await bluetoothStatus();
        const k = JSON.stringify(st);
        if (k !== btLast) { btLast = k; broadcast('bluetooth', st); }
      }, 2000);
      if (btT.unref) btT.unref();
      // stato dei ricevitori aggiuntivi (file receivers/*.json) / receiver add-on state files
      let rxLast = null;
      const rxT = setInterval(() => {
        if (quitting) return;
        const list = receiversList();
        const k = JSON.stringify(list);
        if (k !== rxLast) { rxLast = k; broadcast('receivers', list); }
      }, 2000);
      if (rxT.unref) rxT.unref();
    }
    for (const ip of ips) log('[server] apri http://' + ip + ':' + p + '/?k=CODICE');   // il codice non si scrive nel registro / never log the code
    return {
      port: p, key, ips,
      server: srv,
      close: async () => { quitting = true; mac.close(); camStop(); for (const r of [...clients]) { try { r.end(); } catch (e) {} } clients.clear(); await srv.close(); }
    };
  });
}

function run() {
  startHeadless({ ensureSink: isRoomcurveOs() }).then(info => {
    const stop = () => { quitting = true; mac.close(); camStop(); info.close().finally(() => process.exit(0)); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }).catch(err => {
    log('[server] avvio non riuscito: ' + err.message);
    process.exit(1);
  });
}

if (require.main === module) run();
module.exports = { camMessageOk, configOk, wsFilter, startHeadless, run, userDir, serverCfg, log };
