'use strict';
/* RoomCurve - codice di abbinamento YouTube / YouTube Music per il frontend web.
   Apre una sessione "screen" verso YouTube (stesso flusso del ricevitore, con
   screenIdSecret) e chiede il codice TV. Non riproduce nulla: serve solo a
   mostrare il codice nel sito RoomCurve.
   RoomCurve - YouTube / YouTube Music pairing code for the web frontend.
   Opens a "screen" session to YouTube (same flow as the receiver, with
   screenIdSecret) and asks for the TV code. It plays nothing: it only serves
   the pairing code shown in the RoomCurve website. */
const fs = require('fs');
const path = require('path');

const FORMAT = c => String(c || '').replace(/\s+/g, '').replace(/(.{3})/g, '$1 ').trim();

// Il ricevitore YouTube esiste solo se il ruolo Ansible roomcurve_youtube l'ha
// installato: modulo yt-cast-receiver accanto al server (o in /opt/roomcurve-youtube)
// e stato del servizio in <dati>/youtube/state.json.
// The YouTube receiver exists only when the Ansible role roomcurve_youtube
// installed it: yt-cast-receiver module next to the server (or in
// /opt/roomcurve-youtube) and the service state file.
let installLog = () => {};
function setInstallLogger(fn) { installLog = fn || (() => {}); }
function logInstall(e, d) { try { installLog('[youtube] receiver probe ' + (typeof e === 'string' ? e : (d || '') + ': ' + (e && (e.code || e.message)))); } catch (x) {} }
function nodePkg(name) {
  try { return require(name); } catch (e) {
    try { return require(name + '/dist/index.js'); } catch (e2) { return null; }
  }
}
function receiverInstalled(dataDir) {
  // Il ricevitore YouTube esiste solo se il ruolo Ansible roomcurve_youtube l'ha
  // installato: modulo yt-cast-receiver (e volumio-yt-support) accanto al server
  // o in /opt/roomcurve-youtube. Il solo file di stato non basta.
  // The YouTube receiver exists only if installed by the Ansible role: the
  // yt-cast-receiver (and volumio-yt-support) module next to the server or in
  // /opt/roomcurve-youtube. The state file alone is not enough.
  // Con il file di stato presente, il pacchetto deve essere caricabile (non
  // basta il file).
  // With the state file present, the package must still be loadable.
  if (dataDir && fs.existsSync(path.join(dataDir, 'youtube', 'state.json'))) {
    return !!nodePkg('yt-cast-receiver');
  }
  const dirs = [path.join(__dirname, 'node_modules'), '/opt/roomcurve-youtube/node_modules'];
  for (const d of dirs) {
    try {
      const a = fs.statSync(path.join(d, 'yt-cast-receiver', 'package.json')).isFile();
      const b = fs.statSync(path.join(d, 'volumio-yt-support', 'package.json')).isFile();
      if (a && b) return true;
    } catch (e) {}
  }
  return false;
}

function createPairingService(dataDir, log) {
  setInstallLogger(log);
  if (!receiverInstalled(dataDir)) {
    return { available: false, error: 'ricevitore YouTube non installato', status: () => ({ ok: false, error: 'ricevitore YouTube non installato' }), refresh: async () => ({ ok: false, error: 'ricevitore YouTube non installato' }), stop: async () => {} };
  }
  const yt = nodePkg('yt-cast-receiver');
  if (!yt) return { available: false, error: 'yt-cast-receiver non installato', status: () => ({ ok: false, error: 'yt-cast-receiver non installato' }), refresh: async () => ({ ok: false, error: 'yt-cast-receiver non installato' }), stop: async () => {} };
  const YouTubeCastReceiver = yt.default || yt.YouTubeCastReceiver;
  const { Player, DataStore } = yt;
  class FileDataStore extends DataStore {
    constructor(file) { super(); this.file = file; }
    async set(k, v) { const d = await this.read(); d[k] = v; await fs.promises.writeFile(this.file, JSON.stringify(d)); }
    async get(k) { return (await this.read())[k] ?? null; }
    async clear() { await fs.promises.writeFile(this.file, '{}'); }
    async read() { try { return JSON.parse(await fs.promises.readFile(this.file, 'utf8')); } catch (e) { return {}; } }
  }
  class NoopPlayer extends Player {
    doPlay() { return Promise.resolve(false); }
    doPause() { return Promise.resolve(true); }
    doResume() { return Promise.resolve(true); }
    doStop() { return Promise.resolve(true); }
    doSeek() { return Promise.resolve(true); }
    doSetVolume() { return Promise.resolve(true); }
    doGetVolume() { return Promise.resolve({ level: 0, muted: false }); }
    doGetPosition() { return Promise.resolve(0); }
    doGetDuration() { return Promise.resolve(0); }
  }
  const st = { ok: false, code: null, error: null, at: 0, starting: false };
  let receiver = null, svc = null, timer = null;
  const set = v => { Object.assign(st, v, { at: Date.now() }); if (log) log('[youtube-pairing] ' + (v.error || v.code || v.ok)); };
  async function stop() {
    if (timer) { clearTimeout(timer); timer = null; }
    try { svc && svc.stop(); } catch (e) {}
    svc = null;
    try { if (receiver) await receiver.stop(); } catch (e) {}
    receiver = null;
  }
  async function start(name) {
    if (st.starting) return;
    st.starting = true;
    try {
      await stop();
      const dir = path.join(dataDir, 'youtube-pairing');
      fs.mkdirSync(dir, { recursive: true });
      // Niente DIAL: questa sessione serve solo per il codice e non deve
      // annunciarsi sulla rete come un secondo ricevitore (SSDP/DIAL).
      // No DIAL: this session only requests the code and must not advertise
      // itself on the network as a second receiver (SSDP/DIAL).
      receiver = new YouTubeCastReceiver(new NoopPlayer(), {
        dial: { enabled: false },
        device: { name: name || 'RoomCurve', screenName: name || 'RoomCurve' },
        dataStore: new FileDataStore(path.join(dir, 'datastore.json')),
        logLevel: 'warn'
      });
      await receiver.start();
      svc = receiver.getPairingCodeRequestService();
      svc.on('response', code => set({ ok: true, code: FORMAT(code), error: null }));
      svc.on('error', e => set({ ok: false, error: e.message || String(e) }));
      svc.start();
      // Il codice scade dopo qualche minuto: si rinnova da solo / si richiede
      // di nuovo con refresh. Dopo 15 minuti la sessione si chiude.
      // The code expires after a few minutes: it renews itself / request again
      // with refresh. After 15 minutes the session is closed.
      timer = setTimeout(() => { stop().catch(() => {}); }, 15 * 60 * 1000);
      if (timer.unref) timer.unref();
    } catch (e) {
      set({ ok: false, error: e.message || String(e) });
      await stop().catch(() => {});
    } finally { st.starting = false; }
  }
  function status() { return { ok: st.ok, code: st.code, error: st.error, at: st.at, stale: !st.at || Date.now() - st.at > 15 * 60 * 1000 }; }
  async function refresh(name) {
    // Se un'altra richiesta sta già avviando la sessione, non avviarne una
    // seconda: si aspetta che quella risponda, altrimenti si riceverebbe
    // sempre "codice non disponibile".
    // If another request is already starting the session, don't start a
    // second one: wait for its reply, otherwise it always reports "code not
    // available".
    if (!st.starting) await start(name);
    for (let i = 0; i < 120 && !st.code && !st.error && (st.starting || !st.at); i++) await new Promise(r => setTimeout(r, 250));
    return status();
  }
  stop().catch(() => {});
  return { available: true, status, refresh, stop };
}
module.exports = { createPairingService, FORMAT, receiverInstalled, setInstallLogger };
