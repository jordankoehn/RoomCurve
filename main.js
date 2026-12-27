// RoomCurve - processo principale: finestra, icona nella barra, avvio automatico, motore audio (nativo su Windows, CamillaDSP su Linux e macOS)
const { app, BrowserWindow, ipcMain, dialog, Tray, Menu, nativeImage, session, shell, clipboard, ClipboardItem } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const AICore = require('./app/ai-core.js');
const AIOllama = require('./app/ai-ollama.js');
const AIPrompt = require('./app/ai-prompt.js');
const { createBrowserServer } = require('./app/browser-server.js');

// versione di prova (cartella con prova.flag): dati separati da quelli del programma installato e niente aggiornamenti
const PROVA = fs.existsSync(path.join(__dirname, 'prova.flag'));
app.setName(PROVA ? 'RoomCurve Prova' : 'RoomCurve');
if (PROVA) app.setPath('userData', path.join(app.getPath('appData'), 'RoomCurve Prova'));
// Linux: Electron 45 sceglierebbe da solo Wayland, dove il programma non può mettere il riquadro del volume al suo posto né prendere i tasti del volume.
// Come prima si usa X11 (XWayland) quando c'è: dal menu il comando ha già --ozone-platform=x11, negli altri casi si riparte una volta sola.
if (process.platform === 'linux' && process.env.WAYLAND_DISPLAY && process.env.DISPLAY && !process.argv.some(a => /^--ozone-platform/.test(a))) {
  app.relaunch({ execPath: process.env.APPIMAGE || process.execPath, args: [...process.argv.slice(1), '--ozone-platform=x11'] }); app.exit(0); process.exit(0);
}
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const IS_WIN = process.platform === 'win32';
let win = null, tray = null, eng = null, engBuf = '', quitting = false, engWanted = true, engRestarts = 0;
const userDir = () => app.getPath('userData');
const cfgFile = () => path.join(userDir(), 'config.json');
const today = () => new Date().toISOString().slice(0, 10);
const SERVER = /^(1|true|yes)$/i.test(process.env.ROOMCURVE_SERVER || '');   // RoomCurve Server: senza schermo, controllo da browser sempre acceso
let hidden = SERVER || process.argv.includes('--nascosto');   // avvio con Windows: solo l'icona nella barra
function serverCfg() {
  const f = path.join(userDir(), 'server.json'); let c = {};
  try { c = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (e) {}
  const port = Math.min(65535, Math.max(1024, +process.env.ROOMCURVE_SERVER_PORT || +c.port || 8780));
  let key = String(process.env.ROOMCURVE_SERVER_KEY || c.key || '');
  if (key.length < 8) key = require('crypto').randomBytes(9).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);
  try { fs.mkdirSync(userDir(), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ port, key }), { mode: 0o600 }); } catch (e) {}
  return { port, key };
}
const send = (ch, v) => { if (win && !win.isDestroyed()) win.webContents.send(ch, v); };
// RoomCurve Server scrive il registro anche su stdout (docker logs): se chi legge si chiude, il programma deve continuare
if (SERVER) process.stdout.on('error', () => {});
// registro degli errori e segno di «cosa stavo facendo»: se il programma si blocca, alla riapertura lo sa dire (app/diario-file.js)
const diario = require('./app/diario-file.js')({ dir: userDir, version: app.getVersion(), os: () => osName() });
process.on('uncaughtException', e => { try { log('[errore] ' + (e && e.stack || e)); diario.scrivi({ k: 'errore', cod: 'RC-GEN-03', cosa: 'programma', msg: String(e && e.message || e), riga: String(e && e.stack || '').split('\n').slice(0, 6).join(' | ') }); } catch (x) {} });
function log(line) {
  const stamp = new Date().toISOString() + ' ' + diario.pulito(line);
  try { const d = path.join(userDir(), 'registro'); fs.mkdirSync(d, { recursive: true }); fs.appendFileSync(path.join(d, 'roomcurve-' + today() + '.log'), stamp + '\r\n'); } catch (e) {}
  if (SERVER) { try { process.stdout.write(stamp + '\n'); } catch (e) {} }
}

/* ---------- lingua: scelta nell'installazione (registro), poi dalle Opzioni ---------- */
const langFile = () => path.join(userDir(), 'lingua.txt');
function readLang() {
  try { const l = fs.readFileSync(langFile(), 'utf8').trim(); if (l === 'it' || l === 'en' || l === 'de') return l; } catch (e) {}
  if (IS_WIN) try { const out = require('child_process').execSync('reg query "HKCU\\Software\\RoomCurve" /v Language', { windowsHide: true }).toString();
    const m = out.match(/Language\s+REG_\w+\s+(\S+)/); if (m) { const c = m[1].trim(); return c === '1040' ? 'it' : c === '1031' ? 'de' : 'en'; } } catch (e) {}
  const loc = app.getLocale() || '';
  return /^it/i.test(loc) ? 'it' : /^de/i.test(loc) ? 'de' : 'en';
}
let LANG = 'it';
const T = (it, en, de) => LANG === 'en' ? en : LANG === 'de' ? (de || en) : it;
/* ---------- motore audio nativo ---------- */
function enginePath() {
  const c = [path.join(process.resourcesPath || '', 'engine', 'RoomCurveEngine.exe'),
    path.join(__dirname, 'engine', 'bin', 'publish', 'RoomCurveEngine.exe'),
    path.join(__dirname, 'engine', 'bin', 'Release', 'net8.0-windows', 'win-x64', 'publish', 'RoomCurveEngine.exe')];
  return c.find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
}
function startEngine() {
  if (!IS_WIN) return;   // su Linux e macOS il suono lo elabora CamillaDSP
  const exe = enginePath();
  if (!exe) { send('engine', { ev: 'error', msg: T('Motore audio non trovato (RoomCurveEngine.exe)', 'Audio engine not found (RoomCurveEngine.exe)', 'Audio-Engine nicht gefunden (RoomCurveEngine.exe)') }); return; }
  eng = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  engBuf = '';
  eng.stdout.on('data', d => {
    engBuf += d.toString('utf8');
    let i;
    while ((i = engBuf.indexOf('\n')) >= 0) {
      const line = engBuf.slice(0, i).trim(); engBuf = engBuf.slice(i + 1);
      if (!line) continue;
      try { const m = JSON.parse(line); if (m.ev !== 'meters') log('[motore] ' + line.slice(0, 400)); send('engine', m); } catch (e) { log('[motore?] ' + line.slice(0, 200)); }
    }
  });
  eng.stderr.on('data', d => log('[motore err] ' + d.toString().slice(0, 1000)));
  eng.on('exit', code => {
    log('[motore] uscito con codice ' + code); eng = null;
    send('engine', { ev: 'exit', code });
    if (engWanted && !quitting && engRestarts++ < 20) setTimeout(() => { startEngine(); send('engine', { ev: 'restarted' }); }, 1500);
  });
}
function engineCmd(o) { if (eng && eng.stdin.writable) { eng.stdin.write(JSON.stringify(o) + '\n'); return true; } return false; }

/* ---------- finestra e icona nella barra ---------- */
// la finestra si apre a tutto schermo la prima volta, poi com'era quando l'hai chiusa (finestra.json: solo posizione e grandezza)
const winFile = () => path.join(userDir(), 'finestra.json');
function winLoad() {
  let s = {}; try { s = JSON.parse(fs.readFileSync(winFile(), 'utf8')) || {}; } catch (e) {}
  const o = { width: 1360, height: 880, max: s.max !== false }, b = s.b;
  if (b && [b.x, b.y, b.width, b.height].every(Number.isFinite) && b.width >= 900 && b.height >= 600) {
    const { screen } = require('electron'), v = screen.getAllDisplays().some(d => b.x + b.width / 2 > d.workArea.x && b.x + b.width / 2 < d.workArea.x + d.workArea.width && b.y + 20 > d.workArea.y && b.y + 20 < d.workArea.y + d.workArea.height);
    if (v) Object.assign(o, { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) });   // solo se quello schermo c'è ancora
  }
  return o;
}
let winT = null, inCorso = null, fermato = false, avviso = false, ripartito = 0, giri = 0;
function winSave() { clearTimeout(winT); winT = setTimeout(() => { try { if (!win || win.isDestroyed() || win.isMinimized() || !win.isVisible()) return; fs.writeFileSync(winFile(), JSON.stringify({ max: win.isMaximized() || win.isFullScreen(), b: win.getNormalBounds() })); } catch (e) {} }, 400); }
function createWindow() {
  const st = winLoad(), { max, ...size } = st;
  win = new BrowserWindow({
    ...size, minWidth: 900, minHeight: 600, backgroundColor: '#131924', title: 'RoomCurve', show: !hidden,
    icon: path.join(__dirname, 'app', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
  });
  require('./app/target-preview')(win, log);
  win.setMenuBarVisibility(false);
  if (max) { if (hidden) win.once('show', () => win.maximize()); else win.maximize(); }   // nascosta all'avvio di Windows: maximize() la farebbe comparire
  for (const e of ['resize', 'move', 'maximize', 'unmaximize']) win.on(e, winSave);
  require('./app/slot-keys')(win, log);
  require('./app/volume-osd')(win, log);
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  win.on('close', e => {
    if (quitting) return;
    e.preventDefault(); win.hide();
    if (tray && !app.__notified) { app.__notified = true; tray.displayBalloon && tray.displayBalloon({ title: 'RoomCurve', content: T('La correzione audio resta attiva qui. Clic sull\'icona per riaprire.', 'The audio correction keeps running here. Click the icon to reopen.', 'Die Audiokorrektur läuft hier weiter. Klick auf das Symbol zum erneuten Öffnen.') }); }
  });
  win.webContents.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'F12' && i.control) win.webContents.toggleDevTools(); });
  win.webContents.on('console-message', d => { if (d.level === 'error') log('[console] ' + d.message); });
  win.on('session-end', () => diario.inCorso(null));   // Windows si spegne: non è un blocco
  win.webContents.on('did-finish-load', () => log('[avvio] interfaccia caricata'));
  // interfaccia caduta: prima restava una finestra vuota. Ora si riapre da sola e dice cosa stava facendo (l'audio va avanti: lo fa il motore a parte)
  win.webContents.on('render-process-gone', (e, d) => { log('[console] interfaccia chiusa: ' + d.reason); if (quitting || d.reason === 'clean-exit') return; diario.blocco(d.reason === 'oom' ? 'RC-BLO-04' : fermato ? 'RC-BLO-02' : 'RC-BLO-01', inCorso || {}); inCorso = null; fermato = false; diario.inCorso(null);
    if (Date.now() - ripartito < 15000 && ++giri > 2) return log('[console] interfaccia caduta tre volte di seguito: mi fermo'); if (Date.now() - ripartito >= 15000) giri = 0; ripartito = Date.now(); setTimeout(() => { if (win && !win.isDestroyed()) win.reload(); }, 400); });
  // interfaccia ferma da parecchi secondi: si può aspettare o riaprire, senza dover chiudere tutto da Windows
  win.on('unresponsive', async () => { log('[console] interfaccia ferma' + (inCorso ? ': ' + inCorso.cosa : '')); diario.scrivi({ k: 'fermo', cod: 'RC-BLO-02', ...(inCorso || {}) }); if (avviso) return; avviso = true; const stop = new AbortController(); win.once('responsive', () => stop.abort());
    try { const r = await dialog.showMessageBox(win, { type: 'warning', signal: stop.signal, noLink: true, defaultId: 0, cancelId: 0, title: 'RoomCurve', message: T('RoomCurve non risponde', 'RoomCurve is not responding', 'RoomCurve reagiert nicht'), detail: (inCorso && LANG === 'it' ? inCorso.cosa + '\n\n' : '') + T('Puoi aspettare ancora, oppure riaprire la finestra senza il file che stava caricando. La musica e i banchi salvati non cambiano.', 'You can keep waiting, or reopen the window without the file it was loading. The music and the saved banks do not change.', 'Du kannst weiter warten oder das Fenster ohne die geladene Datei neu öffnen. Musik und gespeicherte Plätze ändern sich nicht.'), buttons: [T('Aspetta', 'Wait', 'Warten'), T('Riapri la finestra', 'Reopen the window', 'Fenster neu öffnen')] });
      if (r.response === 1 && !stop.signal.aborted) { fermato = true; win.webContents.forcefullyCrashRenderer(); } } catch (e) {} avviso = false; });
}
// stato mostrato nel menu dell'icona: profilo d'ascolto e Prima/Dopo (lo manda l'interfaccia)
let trayState = { profile: 'film', dspOn: true };
ipcMain.on('set-tray', (e, st) => { if (st && typeof st === 'object') { trayState = { profile: String(st.profile || 'film'), dspOn: st.dspOn !== false }; trayMenu(); } });
function trayMenu() {
  if (!tray) return;
  const prof = (k, it, en, de) => ({ label: T(it, en, de), type: 'radio', checked: trayState.profile === k, click: () => send('tray', 'profile:' + k) });
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: T('Apri RoomCurve', 'Open RoomCurve', 'RoomCurve öffnen'), click: () => { win.show(); win.focus(); } },
    { type: 'separator' },
    prof('film', 'Film', 'Movies', 'Filme'), prof('music', 'Musica', 'Music', 'Musik'), prof('night', 'Notte (volume basso)', 'Night (low volume)', 'Nacht (geringe Lautstärke)'),
    { type: 'separator' },
    { label: T('Senza correzione (Prima)', 'Without correction (Before)', 'Ohne Korrektur (Vorher)'), type: 'checkbox', checked: !trayState.dspOn, click: () => send('tray', 'toggle-dsp') },
    { type: 'separator' },
    { label: T('Esci (ferma la correzione)', 'Exit (stops the correction)', 'Beenden (stoppt die Korrektur)'), click: () => { quitting = true; app.quit(); } }
  ]));
}
function createTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'app', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('RoomCurve');
  trayMenu();
  tray.on('click', () => { win.show(); win.focus(); });
}

app.whenReady().then(() => {
  log('[avvio] RoomCurve ' + app.getVersion() + ' su ' + process.platform + ' ' + process.arch);
  { const b = diario.avvio(); if (b) log('[avvio] l\'ultima volta si è chiuso mentre lavorava: ' + (b.cosa || '')); }
  const failed = PROVA ? null : lastUpdateFailed(), up = PROVA ? null : pendingUpdate(); if (up && !failed && installUpdate(up.file).ok) return;
  LANG = readLang();
  if (!hidden && takeHiddenFlag()) { hidden = true; log('[avvio] dopo l\'aggiornamento riparto nascosto, come all\'avvio con Windows'); }
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(['media', 'speaker-selection', 'audioCapture'].includes(perm)));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => ['media', 'speaker-selection', 'audioCapture'].includes(perm));
  createWindow(); if (!SERVER) createTray(); startEngine(); if (SERVER) log('[server] RoomCurve Server: controllo da browser automatico, porta ' + serverCfg().port + ' (codice in server.json, solo rete di casa)');
  if (failed) setTimeout(() => offerManualUpdate(failed), 2500);
});
// un secondo avvio «nascosto» (es. avvio con Windows mentre RoomCurve è già aperto dopo un aggiornamento) non apre la finestra
app.on('second-instance', (e, argv) => { if (win && !(argv || []).includes('--nascosto')) { win.show(); win.focus(); } });
app.on('before-quit', () => { quitting = true; diario.inCorso(null); engWanted = false; camStop(); remoteStop(); try { engineCmd({ cmd: 'quit' }); } catch (e) {} setTimeout(() => { try { eng && eng.kill(); } catch (e) {} }, 800); });
app.on('window-all-closed', () => {});

/* ---------- IPC ---------- */
/* ---------- REW (localhost:4735) e file per altri programmi ---------- */
function rewHttp(method, pth, body) {
  return new Promise(res => {
    const data = body != null ? Buffer.from(JSON.stringify(body)) : null;
    const req = require('http').request({ host: '127.0.0.1', port: 4735, path: pth, method, headers: Object.assign({ Accept: 'application/json' }, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), timeout: 60000 }, r => {
      const ch = []; r.on('data', c => ch.push(c)); r.on('end', () => { const t = Buffer.concat(ch).toString('utf8'); let j = null; try { j = JSON.parse(t); } catch (e) {} res({ ok: r.statusCode >= 200 && r.statusCode < 300, status: r.statusCode, json: j, msg: r.statusCode >= 300 ? (j && (j.message || j.error) || t.slice(0, 200)) : '' }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', err => res({ ok: false, status: 0, msg: T("REW non risponde: apri REW e attiva l'API (Preferenze > API > Start server)", 'REW does not answer: open REW and start the API (Preferences > API > Start server)', 'REW antwortet nicht: öffne REW und starte die API (Preferences > API > Start server)') + ' [' + err.code + ']' }));
    if (data) req.write(data); req.end();
  });
}
ipcMain.handle('rew-req', (e, method, pth, body) => rewHttp(method, pth, body));
ipcMain.handle('rew-send', async (e, files) => {
  const dir = path.join(require('os').tmpdir(), 'RoomCurve-REW', String(Date.now())); fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  for (const f of files) {
    const p = path.join(dir, path.basename(f.name)); fs.writeFileSync(p, Buffer.from(f.b64, 'base64'));
    const r = await rewHttp('POST', '/import/impulse-response', { path: p.replace(/\\/g, '/') });
    if (!r.ok) return { ok: false, n, msg: r.msg || ('REW: errore ' + r.status), dir };
    n++;
  }
  log('[rew] inviate ' + n + ' misure');
  return { ok: true, n, dir };
});
// finestre «Apri»: Electron 45 ripartirebbe sempre da Download, qui si riparte dall'ultima cartella usata (anche dopo un riavvio), come faceva Windows
const lastDirFile = () => path.join(userDir(), 'ultima-cartella.txt');
async function openDialog(o) {
  // l'ultima cartella può stare su un disco staccato o in rete: se non risponde subito si parte da quella di serie, senza fermare il programma
  let d = ''; try { d = fs.readFileSync(lastDirFile(), 'utf8').trim(); const st = d && await Promise.race([fs.promises.stat(d), new Promise(r => setTimeout(r, 700, null))]); if (!st || !st.isDirectory()) d = ''; } catch (e) { d = ''; }
  const r = await dialog.showOpenDialog(win, d ? { defaultPath: d, ...o } : o), f = !r.canceled && r.filePaths[0];
  if (f) try { fs.writeFileSync(lastDirFile(), (o.properties || []).includes('openDirectory') ? f : path.dirname(f)); } catch (e) {}
  return r;
}
ipcMain.handle('open-wavs', async () => {
  const r = await openDialog({ properties: ['openFile', 'multiSelections'], filters: [{ name: 'WAV', extensions: ['wav'] }] });
  if (r.canceled) return [];
  return r.filePaths.slice(0, 64).map(p => ({ name: path.basename(p), b64: fs.readFileSync(p).toString('base64') }));
});
ipcMain.handle('open-mdat', async () => {
  // file .mdat di REW: solo lettura dei dati, il programma non esegue niente di quello che c'è dentro
  const r = await openDialog({ properties: ['openFile'], filters: [{ name: 'REW (.mdat)', extensions: ['mdat'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const f = r.filePaths[0], st = fs.statSync(f);
  if (st.size > 1024 * 1024 * 1024) return { name: path.basename(f), error: 'too-big' };
  return { name: path.basename(f), data: new Uint8Array(fs.readFileSync(f)) };
});
ipcMain.handle('save-bundle', async (e, b) => {
  const r = await openDialog({ title: (b && typeof b.title === 'string' && b.title) || T('Scegli dove salvare i filtri', 'Choose where to save the filters', 'Wähle, wo die Filter gespeichert werden'), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  let dir = path.join(r.filePaths[0], String(b.folder || 'RoomCurve').replace(/[<>:"/\\|?*]/g, '-')), i = 2;
  while (fs.existsSync(dir)) dir = path.join(r.filePaths[0], String(b.folder).replace(/[<>:"/\\|?*]/g, '-') + ' (' + (i++) + ')');
  for (const f of b.files || []) {
    const rel = String(f.name).split('/').map(x => x.replace(/[<>:"\\|?*]/g, '-')).filter(x => x && x !== '..');
    const p = path.join(dir, ...rel); fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, f.b64 != null ? Buffer.from(f.b64, 'base64') : Buffer.from(String(f.text), 'utf8'));
  }
  shell.openPath(dir);
  return dir;
});

ipcMain.on('get-lang', e => { e.returnValue = LANG; });
ipcMain.on('set-lang', (e, l) => { if (l !== 'it' && l !== 'en' && l !== 'de') return; LANG = l; try { fs.mkdirSync(userDir(), { recursive: true }); fs.writeFileSync(langFile(), l); } catch (err) {} trayMenu(); });
ipcMain.handle('engine-cmd', (e, o) => engineCmd(o));
// impostazioni: se config.json manca o è rovinato si riprende l'ultima copia di sicurezza valida (cartella backup, una al giorno)
ipcMain.handle('cfg-load', () => {
  try { const s = fs.readFileSync(cfgFile(), 'utf8'); JSON.parse(s); return s; } catch (e) {}
  try {
    const bdir = path.join(userDir(), 'backup'), list = fs.readdirSync(bdir).filter(f => /^config-.*\.json$/.test(f)).sort().reverse();
    for (const f of list) { try { const s = fs.readFileSync(path.join(bdir, f), 'utf8'); JSON.parse(s); log('[impostazioni] config.json mancante o rovinato: ripreso ' + f); return s; } catch (e) {} }
  } catch (e) {}
  return null;
});
ipcMain.handle('cfg-save', (e, s) => {
  try {
    const f = cfgFile(), bdir = path.join(userDir(), 'backup');
    fs.mkdirSync(userDir(), { recursive: true });
    if (fs.existsSync(f)) { fs.mkdirSync(bdir, { recursive: true }); const b = path.join(bdir, 'config-' + today() + '.json'); if (!fs.existsSync(b)) fs.copyFileSync(f, b); }
    fs.writeFileSync(f + '.tmp', s); fs.renameSync(f + '.tmp', f); return true;
  } catch (err) { log('cfg-save ' + err.message); return false; }
});
// copia di sicurezza esplicita (es. prima di importare un preset)
ipcMain.handle('cfg-backup', (e, tag) => {
  try { const f = cfgFile(); if (!fs.existsSync(f)) return false; const bdir = path.join(userDir(), 'backup'); fs.mkdirSync(bdir, { recursive: true });
    const b = path.join(bdir, 'config-' + today() + '-' + String(tag || 'copia').replace(/[^a-z0-9-]/gi, '') + '-' + Date.now() + '.json'); fs.copyFileSync(f, b);
    for (const x of fs.readdirSync(bdir).filter(x => /-prima-del-file-\d+\.json$/.test(x)).sort((a, c) => +/(\d+)\.json$/.exec(c)[1] - +/(\d+)\.json$/.exec(a)[1]).slice(8)) fs.unlinkSync(path.join(bdir, x));   // solo le ultime 8
    return b; } catch (err) { log('cfg-backup ' + err.message); return false; }
});
// Opzioni › «Ripristina una copia»: le copie di sicurezza (una al giorno) da scegliere; quella attuale viene salvata prima
ipcMain.handle('cfg-restore', async () => {
  try {
    const bdir = path.join(userDir(), 'backup'); let list = [];
    try { list = fs.readdirSync(bdir).filter(f => /^config-\d{4}-\d\d-\d\d(-prima-del-(preset|file)-\d+)?\.json$/.test(f)).sort((a, b) => fs.statSync(path.join(bdir, b)).mtimeMs - fs.statSync(path.join(bdir, a)).mtimeMs).slice(0, 6); } catch (e) {}
    if (!list.length) { await dialog.showMessageBox(win, { type: 'info', message: T('Non ci sono ancora copie di sicurezza.', 'There are no backups yet.', 'Es gibt noch keine Sicherungen.') }); return false; }
    const lab = f => { const d = f.slice(7, 17) + (/prima-del-preset/.test(f) ? ' ' + T('prima del preset', 'before preset', 'vor Preset') : /prima-del-file/.test(f) ? ' ' + T('prima di aprire un file', 'before opening a file', 'vor dem Öffnen einer Datei') : ''), st = fs.statSync(path.join(bdir, f)); return d + ' (' + Math.max(1, Math.round(st.size / 1024)) + ' KB)'; };
    const r = await dialog.showMessageBox(win, { type: 'question', buttons: [...list.map(lab), T('Annulla', 'Cancel', 'Abbrechen')], cancelId: list.length, title: 'RoomCurve',
      message: T('Quale copia delle impostazioni vuoi ripristinare?', 'Which settings backup do you want to restore?', 'Welche Sicherung der Einstellungen möchtest du wiederherstellen?'),
      detail: T('Ogni giorno RoomCurve salva una copia di impostazioni, banchi e calibrazioni. Quelle attuali vengono messe da parte prima (backup/config-prima-del-ripristino.json), poi il programma si riavvia.', 'Every day RoomCurve saves a copy of settings, banks and calibrations. The current ones are set aside first (backup/config-prima-del-ripristino.json), then the app restarts.', 'RoomCurve speichert jeden Tag eine Kopie von Einstellungen, Plätzen und Kalibrierungen. Die aktuellen werden vorher beiseitegelegt (backup/config-prima-del-ripristino.json), dann startet das Programm neu.') });
    if (r.response >= list.length) return false;
    const src = path.join(bdir, list[r.response]); JSON.parse(fs.readFileSync(src, 'utf8'));
    try { fs.copyFileSync(cfgFile(), path.join(bdir, 'config-prima-del-ripristino.json')); } catch (e) {}
    fs.copyFileSync(src, cfgFile()); log('[impostazioni] ripristinata la copia ' + list[r.response]);
    app.relaunch(); quitAll(); return true;
  } catch (err) { log('[impostazioni] ripristino: ' + err.message); return false; }
});
ipcMain.handle('blob-save', (e, name, text) => { try { const d = path.join(userDir(), 'dati'); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, path.basename(name)); fs.writeFileSync(f + '.tmp', text); fs.renameSync(f + '.tmp', f); return true; } catch (err) { log('[dati] ' + path.basename(String(name)) + ' non salvato: ' + err.message); diario.scrivi({ k: 'errore', cod: 'RC-SAL-03', cosa: 'salvataggio dei dati', msg: err.code || err.message }); return false; } });   // prima il file nuovo per intero, poi il cambio: se il PC si spegne a metà resta quello di prima
ipcMain.handle('blob-load', (e, name) => { try { return fs.readFileSync(path.join(userDir(), 'dati', path.basename(name)), 'utf8'); } catch (err) { return null; } });
ipcMain.handle('image-save', async (e, name, dataUrl) => {
  const m = /^data:image\/png;base64,(.+)$/.exec(String(dataUrl || '')); if (!m) return false;
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('pictures'), path.basename(name)), filters: [{ name: 'PNG', extensions: ['png'] }] });
  if (r.canceled || !r.filePath) return false; fs.writeFileSync(r.filePath, Buffer.from(m[1], 'base64')); return r.filePath;
});
ipcMain.handle('text-save', async (e, name, text) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), name) });
  if (r.canceled || !r.filePath) return false;
  fs.writeFileSync(r.filePath, text); return r.filePath;
});
ipcMain.handle('text-open', async (e, exts) => {
  const r = await openDialog({ properties: ['openFile'], filters: [{ name: 'File', extensions: exts && exts.length ? exts : ['*'] }, { name: T('Tutti i file', 'All files', 'Alle Dateien'), extensions: ['*'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  try { if ((await fs.promises.stat(r.filePaths[0])).size > 300 * 1024 * 1024) return { name: path.basename(r.filePaths[0]), text: '', grande: true, byte: (await fs.promises.stat(r.filePaths[0])).size };   // troppo grande per essere un file di testo
    const b = await fs.promises.readFile(r.filePaths[0]); // anche file in UTF-16 (alcuni programmi su Windows)
    const text = b[0] === 0xFF && b[1] === 0xFE ? b.slice(2).toString('utf16le') : b[0] === 0xFE && b[1] === 0xFF ? Buffer.from(b.slice(2)).swap16().toString('utf16le') : b.toString('utf8');
    return { name: path.basename(r.filePaths[0]), text, byte: b.length }; } catch (err) { log('[file] non letto: ' + err.message); return { name: path.basename(r.filePaths[0]), text: '' }; }
});
ipcMain.handle('log', (e, line) => { log(line); return true; });
ipcMain.handle('diario', (e, o) => diario.scrivi(o));
ipcMain.handle('in-corso', (e, o) => { inCorso = o || null; return diario.inCorso(inCorso); });
ipcMain.handle('ultimo-blocco', () => diario.ultimo());
ipcMain.handle('diario-leggi', (e, n) => diario.righe(n));
// ultimi registri, per il pacchetto d'aiuto (al massimo 3 giorni, 300 kB ciascuno)
ipcMain.handle('logs-read', (e, n) => { try { const d = path.join(userDir(), 'registro'); return fs.readdirSync(d).filter(f => f.endsWith('.log')).sort().slice(-Math.min(5, +n || 3)).map(f => { const t = fs.readFileSync(path.join(d, f), 'utf8'); return { file: f, text: t.slice(-300000) }; }); } catch (err) { return []; } });
ipcMain.handle('open-logs', () => shell.openPath(path.join(userDir(), 'registro')));
ipcMain.handle('set-login', (e, on) => { app.setLoginItemSettings({ openAtLogin: !!on, args: ['--nascosto'] }); return true; });
ipcMain.handle('get-login', () => app.getLoginItemSettings({ args: ['--nascosto'] }).openAtLogin);
// nome del sistema come lo dice chi lo usa: serve al ticket dell'Aiuto
const osName = () => { const v = process.getSystemVersion ? process.getSystemVersion() : ''; if (IS_WIN) { const b = +(v.split('.')[2] || 0); return 'Windows ' + (b >= 22000 ? '11' : '10') + (v ? ' (' + v + ')' : ''); }
  if (process.platform === 'darwin') return 'macOS ' + v; let n = 'Linux'; try { n = (/^PRETTY_NAME="?([^"\n]+)/m.exec(fs.readFileSync('/etc/os-release', 'utf8')) || [])[1] || n; } catch (e) {} return n; };
// messaggio vocale del ticket: un file WAV in Download, sul computer; non viene mandato a nessuno
ipcMain.handle('voice-save', (e, name, b64) => {
  if (!b64) { const q = path.join(app.getPath('downloads'), path.basename(String(name || ''))); if (!/^RoomCurve-ticket[\w-]*\.wav$/.test(path.basename(q)) || !fs.existsSync(q)) return false; shell.showItemInFolder(q); return q; }   // già salvato: si apre solo la cartella
  const b = Buffer.from(String(b64 || ''), 'base64'); if (b.length < 44 || b.length > 12e6 || b.toString('latin1', 0, 4) !== 'RIFF') return false;
  const base = path.basename(String(name || 'RoomCurve-ticket')).replace(/[^\w.-]/g, '-').replace(/\.wav$/i, ''), dir = app.getPath('downloads'); let p = path.join(dir, base + '.wav'), i = 2; while (fs.existsSync(p)) p = path.join(dir, base + '-' + (i++) + '.wav');
  try { fs.writeFileSync(p, b); } catch (x) { return false; } shell.showItemInFolder(p); return p;
});
ipcMain.handle('app-info', () => {
  const packageType = process.env.APPIMAGE
    ? 'appimage'
    : process.platform === 'linux' && (fs.existsSync('/var/lib/rpm') || fs.existsSync('/usr/lib/sysimage/rpm'))
      ? 'rpm'
      : 'deb';
  return { version: app.getVersion(), prova: PROVA, server: SERVER ? serverCfg() : null, data: userDir(), engine: IS_WIN && !!enginePath(), platform: process.platform, os: osName(), arch: process.arch, appimage: !!process.env.APPIMAGE, packageType };
});
ipcMain.handle('open-sound', () => IS_WIN && shell.openExternal('ms-settings:sound'));
ipcMain.handle('open-sound-cpl', () => { if (!IS_WIN) return false; spawn('control.exe', ['mmsys.cpl'], { detached: true, stdio: 'ignore' }).unref(); return true; });
// grafico negli appunti (se la copia dal programma non riesce)
ipcMain.handle('copy-image', async (e, d) => {
  if (typeof d !== 'string' || !d.startsWith('data:image/png;base64,')) return false;
  try { await clipboard.write([new ClipboardItem({ 'image/png': new Blob([Buffer.from(d.slice(22), 'base64')], { type: 'image/png' }) })]); return true; } catch (err) { log('[appunti] ' + err.message); return false; }
});
ipcMain.handle('clipboard-read-text', async () => String(await clipboard.readText() || '').slice(0, 20000));
ipcMain.handle('clipboard-write-text', async (e, text) => {
  if (typeof text !== 'string' || text.length > 20000) return false;
  await clipboard.writeText(text);
  return true;
});
ipcMain.handle('open-url', (e, u) => { if (/^https:\/\//.test(u)) shell.openExternal(u); return true; });
ipcMain.handle('vbcable-status', () => new Promise(res => {
  if (!IS_WIN) return res('na');
  const c = [path.join(process.resourcesPath || '', 'vbcable.ps1'), path.join(__dirname, 'build', 'vbcable.ps1')];
  const ps = c.find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
  if (!ps) return res('unknown');
  let out = '';
  const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps, '-status'], { windowsHide: true });
  p.stdout.on('data', d => { out += d; });
  p.on('exit', () => { const v = (out.trim().split(/\s+/).pop() || 'unknown'); log('[vbcable] stato ' + v); res(v); }); p.on('error', () => res('unknown'));
}));
ipcMain.handle('install-vbcable', () => new Promise(res => {
  if (!IS_WIN) return res(9);
  const c = [path.join(process.resourcesPath || '', 'vbcable.ps1'), path.join(__dirname, 'build', 'vbcable.ps1')];
  const ps = c.find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
  if (!ps) return res(9);
  const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps, '-lang', LANG, '-quiet'], { windowsHide: true });
  // i passi si vedono nella pagina Input, non in finestrelle che possono finire dietro
  p.stdout.on('data', d => { for (const m of String(d).matchAll(/PASSO (\w+)([^\r\n]*)/g)) { log('[vbcable] ' + m[1] + m[2]); if (m[1] === 'download' || m[1] === 'setup') send('vbc', { step: m[1] }); } });
  p.on('exit', code => { log('[vbcable] uscita ' + code); res(code); }); p.on('error', () => res(8));
}));
ipcMain.handle('quit',() => { quitting = true; app.quit(); });

/* ---------- CamillaDSP (Linux, macOS, e Windows se scelto): il programma esterno che elabora il suono ---------- */
const Pulse = require('./app/pulse-linux.js');
const SpdifCards = require('./app/spdif-cards.js');
let cam = null, camWanted = false, camArgs = null, camRestarts = 0, camT0 = 0;
const camDir = () => path.join(userDir(), 'camilladsp');
const exeName = IS_WIN ? 'camilladsp.exe' : 'camilladsp';
const isFile = p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } };
function camFind(pref) {
  const home = require('os').homedir();
  const c = [pref, path.join(camDir(), exeName), path.join(home, exeName), path.join(home, 'camilladsp', exeName), path.join(home, 'bin', exeName), path.join(home, '.local', 'bin', exeName),
    '/usr/local/bin/camilladsp', '/usr/bin/camilladsp', '/opt/homebrew/bin/camilladsp', '/opt/camilladsp/camilladsp']
    .concat(String(process.env.PATH || '').split(path.delimiter).filter(Boolean).map(d => path.join(d, exeName)));
  return c.find(p => p && isFile(p)) || null;
}
// Optical PCM/AC-3 options are handled directly on ALSA and need the card
// released from PipeWire and its HID/profile prepared before CamillaDSP starts.
const isOpticalOpts = o => !!(o && (o.bitstream === 'ac3' || o.bitstream === 'pcm'));
// Stop CamillaDSP, reset the card's optical routing and wait briefly for the
// process to exit before restoring the PipeWire card profile.
async function stopCamWait() {
  camWanted = false;
  try { SpdifCards.disable(); } catch (e) {}
  const c = cam; cam = null;
  if (c) await new Promise(res => {
    let done = false; const fin = () => { if (done) return; done = true; res(); };
    try { c.once('exit', fin); } catch (e) { return fin(); }
    Pulse.stop(c, quitting); setTimeout(fin, 900);
  });
  try { Pulse.restoreCard(); } catch (e) {}
}
// Start CamillaDSP. For optical output, resolve the card, temporarily take it
// off PipeWire, switch the CM6206 HID/S-PDIF route and generate the ALSA config.
async function camStart(exe, port, opts) {
  await stopCamWait(); camWanted = true; camArgs = [exe, port, opts || null]; camT0 = Date.now();
  let bit = null;
  if (isOpticalOpts(opts)) {
    const mode = opts.bitstream === 'pcm' ? 'pcm' : 'ac3', name = mode === 'pcm' ? 'PCM ottico' : 'AC3';
    try { Pulse.restoreCard(); } catch (e) {}
    try { bit = await Pulse.bitstreamTarget(opts); } catch (e) { bit = { ok: false, msg: e.message }; }
    if (!bit.ok) { log('[camilladsp] ' + name + ': ' + bit.msg); send('cam', { ev: 'error', msg: 'Uscita ' + name + ' non disponibile: ' + bit.msg }); camWanted = false; return false; }
    if (bit.warning) log('[camilladsp] ' + bit.warning);
    const rel = Pulse.releaseCard(bit);
    if (!rel.ok) {
      log('[camilladsp] ' + name + ': libero la scheda da PipeWire: ' + (rel.msg || 'errore'));
      send('cam', { ev: 'error', msg: 'Uscita ' + name + ' non disponibile: ' + (rel.msg || 'scheda occupata da PipeWire') });
      camWanted = false; return false;
    }
    const en = SpdifCards.enable(bit, mode);
    if (!en.ok) {
      Pulse.restoreCard();
      const why = en.error || 'controllo HID del CM6206 non trovato';
      log('[camilladsp] CM6206 uscita ottica: ' + why);
      send('cam', { ev: 'error', msg: 'Uscita ' + name + ' non disponibile: ' + why });
      camWanted = false; return false;
    }
  }
  // -w: aspetta la configurazione dal websocket (la manda l'interfaccia); solo su questo PC (127.0.0.1)
  try { cam = spawn(exe, ['-w', '-p', String(port), '-a', '127.0.0.1'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: Pulse.camEnv(camDir(), bit && bit.ok ? { ac3Card: bit.card, a52: bit.a52, opticalCard: bit.card, opticalDevice: bit.device } : null) }); }
  catch (e) { if (bit && bit.ok) { SpdifCards.disable(); Pulse.restoreCard(); } send('cam', { ev: 'error', msg: e.message }); return false; }
  const lg = d => String(d).split(/\r?\n/).filter(l => l && !Pulse.noisy(l)).forEach(l => { log('[camilladsp] ' + l.slice(0, 400)); if (/ERROR|panicked/i.test(l) && !Pulse.echo(l)) send('cam', { ev: 'log', msg: Pulse.plain(l).slice(0, 300) }); });
  cam.stdout.on('data', lg); cam.stderr.on('data', lg);
  cam.on('error', e => { log('[camilladsp] ' + e.message); send('cam', { ev: 'error', msg: e.message }); });
  cam.on('exit', code => {
    log('[camilladsp] uscito con codice ' + code); cam = null; send('cam', { ev: 'exit', code });
    if (Date.now() - camT0 > 60000) camRestarts = 0;   // come nel server: se ha retto un minuto, i tentativi ripartono da zero
    if (camWanted && !quitting && camRestarts++ < 20) setTimeout(() => { if (camWanted && !cam) { camStart(...camArgs); send('cam', { ev: 'restarted' }); } }, 1500);
  });
  log('[camilladsp] avviato ' + exe + ' porta ' + port);
  return true;
}
// Stop CamillaDSP and undo optical card changes: reset HID routing, then
// restore the saved PipeWire card profile once the process exits.
function camStop() {
  camWanted = false;
  try { SpdifCards.disable(); } catch (e) {}
  const c = cam; cam = null;
  if (c) {
    let done = false; const fin = () => { if (done) return; done = true; try { Pulse.restoreCard(); } catch (e) {} };
    try { c.once('exit', fin); } catch (e) { return fin(); }
    Pulse.stop(c, quitting); setTimeout(fin, 900);
  } else { try { Pulse.restoreCard(); } catch (e) {} }
}
ipcMain.handle('cam-find', (e, pref) => camFind(pref));
ipcMain.handle('cam-start', (e, exe, port, opts) => camStart(exe, port || 1234, opts || null));
ipcMain.handle('cam-stop', async () => { await stopCamWait(); return true; });
ipcMain.handle('cam-running', () => !!cam);
ipcMain.handle('cam-pick', async () => {
  const r = await openDialog({ title: T('Dov\'è il programma camilladsp?', 'Where is the camilladsp program?', 'Wo ist das Programm camilladsp?'), properties: ['openFile'] });
  return r.canceled ? null : r.filePaths[0];
});
// scrive i FIR in file WAV che CamillaDSP legge; restituisce i percorsi completi
ipcMain.handle('cam-files', (e, files) => {
  const d = camDir(); fs.mkdirSync(d, { recursive: true });
  return (files || []).map(f => { const p = path.join(d, path.basename(f.name)); fs.writeFileSync(p, Buffer.from(f.b64, 'base64')); return p; });
});
// PulseAudio / PipeWire: elenco delle uscite e scheda virtuale "RoomCurve" a 8 canali
ipcMain.handle('pulse-sinks', () => Pulse.sinks());
ipcMain.handle('pulse-virtual', (e, makeDefault, ch) => Pulse.virtual(makeDefault, log, ch));

/* ---------- controllo completo da browser: specchio vivo dell'interfaccia sulla rete di casa (solo con codice segreto) ---------- */
const http = require('http'), os = require('os');
let remSrv = null, remPort = 8780;
const lanIps = () => Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);
async function remoteStop() { if (remSrv) { const srv = remSrv; remSrv = null; await srv.close(); } }
async function remoteStart(port, key) {
  await remoteStop(); remPort = port;
  if (String(key || '').length < 6) return { ok: false, msg: 'codice troppo corto' };
  const srv = createBrowserServer({
    root: path.join(__dirname, 'app'), key,
    onAction: action => send('remote-action', action),
    onWatch: on => send('remote-action', { type: 'watch', on }),
    log
  });
  try {
    await srv.listen(port);
    remSrv = srv;
    log('[browser] controllo completo attivo sulla porta ' + port);
    send('remote-action', { type: 'snapshot' });
    return { ok: true, ips: lanIps(), port };
  } catch (e) {
    log('[browser] ' + e.message);
    return { ok: false, msg: e.code === 'EADDRINUSE' ? 'porta ' + port + ' già in uso' : e.message };
  }
}
ipcMain.handle('remote-set', (e, o) => o && o.on ? remoteStart(+o.port || 8780, o.key) : remoteStop().then(() => ({ ok: true, off: true })));
ipcMain.on('remote-snapshot', (e, snapshot) => { if (remSrv) remSrv.setSnapshot(snapshot); });
ipcMain.on('remote-state', () => {}); // compatibilità con versioni precedenti dell'interfaccia

/* ---------- assistente IA locale: richieste solo al servizio Ollama sul PC ---------- */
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
ipcMain.handle('ai-models', async () => {
  const result = await ollamaRequest('GET', '/api/tags');
  if (!result.ok) return result;
  const models = result.data && Array.isArray(result.data.models)
    ? result.data.models.map(x => x && typeof x.name === 'string' ? x.name : '').filter(Boolean)
    : [];
  return { ok: true, models };
});
ipcMain.handle('ai-chat', async (e, input) => {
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
});

/* ---------- aggiornamenti: scarica la nuova versione da GitHub e la installa ----------
   Windows: installazione silenziosa e riavvio del programma; Linux (AppImage): sostituisce il file e riparte;
   Mac e .deb: apre il file scaricato (va trascinato/installato a mano). Con "da solo" si installa al prossimo avvio. */
const updDir = () => path.join(userDir(), 'aggiornamenti');
const { newer, download, verifySha256 } = require('./updater.js');
// L'installer va avviato solo quando RoomCurve è chiuso del tutto: se un suo processo (motore audio, finestre di Electron)
// tiene aperti i file, l'installer non li può sostituire, rinuncia e riapre la versione vecchia. Si passa da cmd (niente file
// di script, che l'antivirus può togliere): aspetta 3 secondi, poi l'installer stesso aspetta che RoomCurve sia sparito
// (build/installer.nsh, customInit) e chiude a forza quello che resta.
// Dalla 3.9.5 l'installer (un programma con finestra, senza console) si avvia direttamente: l'attesa la fa lui (customInit).
// Prima passava da cmd + ping per aspettare 3 secondi, ma un cmd «staccato» apre una finestra nera per il ping: con
// l'aggiornamento installato all'avvio di Windows i tester vedevano il prompt dei comandi. cmd resta solo come riserva.
function launchAfterQuit(file, args) {
  let p;
  try { p = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true }); }
  catch (err) { log('[aggiornamento] avvio diretto non riuscito: ' + err.message); return launchViaCmd(file, args); }
  p.on('error', err => { log('[aggiornamento] avvio diretto non riuscito: ' + err.message); launchViaCmd(file, args); });
  p.unref();
}
function launchViaCmd(file, args) {
  const q = s => '"' + s + '"';
  const line = 'ping -n 4 127.0.0.1 >nul & start "" ' + q(file) + (args.length ? ' ' + args.join(' ') : '');
  const p = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', q(line)], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
  p.on('error', err => log('[aggiornamento] avvio installer: ' + err.message));
  p.unref();
}
// aggiornamento installato mentre RoomCurve partiva nascosto (avvio con Windows): la versione nuova deve ripartire nascosta,
// ma l'installer la riapre senza argomenti; un segno su disco (valido 10 minuti) glielo dice
const hiddenFlag = () => path.join(userDir(), 'riparti-nascosto.json');   // fuori da «aggiornamenti», che all'avvio si svuota
function takeHiddenFlag() {
  try { const j = JSON.parse(fs.readFileSync(hiddenFlag(), 'utf8')); fs.unlinkSync(hiddenFlag()); return Date.now() - (+j.time || 0) < 10 * 60 * 1000; } catch (e) { return false; }
}
function quitAll() {
  quitting = true; engWanted = false; camStop(); try { engineCmd({ cmd: 'quit' }); } catch (e) {}
  // il motore ha mezzo secondo per chiudersi da solo, poi si chiude a forza
  setTimeout(() => { try { if (eng && eng.exitCode == null) eng.kill(); } catch (e) {} app.quit(); }, 500);
}
function installUpdate(file) {
  try {
    if (!isFile(file)) return { ok: false, msg: 'file non trovato' };
    // verifica l'integrità del file scaricato con il checksum SHA256, se disponibile
    const j = loadPronto();
    if (j && j.sha && isFile(j.sha)) {
      if (!verifySha256(file, j.sha)) { log('[aggiornamento] checksum non corrispondente: installazione annullata, il file verrà scaricato di nuovo'); cleanUpdDir([]); return { ok: false, msg: 'checksum non corrispondente' }; }
    }
    if (IS_WIN) {
      // l'installer stesso fa tutto, come gli aggiornamenti standard di Electron: aspetta che RoomCurve si chiuda (se serve lo chiude),
      // installa in silenzio e riapre la versione nuova (--force-run). Niente script PowerShell: l'antivirus li blocca.
      // Un segno su disco permette al prossimo avvio di capire se l'aggiornamento non è riuscito (vedi lastUpdateFailed).
      let ver = ''; try { ver = JSON.parse(fs.readFileSync(path.join(updDir(), 'pronto.json'), 'utf8')).version || ''; } catch (e) {}
      try { fs.writeFileSync(path.join(updDir(), 'tentativo.json'), JSON.stringify({ version: ver, from: app.getVersion(), file, time: Date.now() })); } catch (e) {}
      try { fs.unlinkSync(path.join(updDir(), 'aggiorna.ps1')); } catch (e) {}
      if (hidden) try { fs.writeFileSync(hiddenFlag(), JSON.stringify({ time: Date.now() })); } catch (e) {}
      launchAfterQuit(file, ['/S', '--updated', '--force-run']);
    }
    else if (process.platform === 'linux' && process.env.APPIMAGE && /\.AppImage$/i.test(file)) {
      const t = process.env.APPIMAGE; fs.copyFileSync(file, t + '.nuovo'); fs.chmodSync(t + '.nuovo', 0o755); fs.renameSync(t + '.nuovo', t);
      spawn(t, [], { detached: true, stdio: 'ignore' }).unref();
    } else { shell.openPath(file); return { ok: true, manual: true }; }
    try { fs.unlinkSync(path.join(updDir(), 'pronto.json')); } catch (e) {}
    log('[aggiornamento] installo ' + path.basename(file));
    quitAll();
    return { ok: true };
  } catch (err) { log('[aggiornamento] ' + err.message); return { ok: false, msg: err.message }; }
}
ipcMain.handle('update-download', async (e, o) => {
  try {
    fs.mkdirSync(updDir(), { recursive: true });
    // nome con la versione e scaricato sempre da capo: prima il file aveva sempre lo stesso nome (RoomCurve-Windows.exe) e, se ne restava
    // uno vecchio (l'installer appena usato è ancora bloccato da Windows al primo avvio e non si cancella), veniva preso per quello nuovo:
    // «installa la 3.9.7» reinstallava ogni volta la 3.9.6
    const ext = path.extname(o.name), base = path.basename(o.name, ext), dest = path.join(updDir(), base + '-' + String(o.version).replace(/[^\w.-]/g, '') + ext);
    cleanUpdDir([path.basename(dest)]);
    for (const f of [dest, dest + '.part', dest + '.sha256']) try { fs.unlinkSync(f); } catch (e) {}
    await download(o.url, dest, p => send('upd', { p }));
    // scarica anche il checksum SHA256 generato dal workflow di build, per verificare l'integrità prima di installare
    const shaUrl = o.url + '.sha256';
    const shaDest = dest + '.sha256';
    try { await download(shaUrl, shaDest); } catch (err) { log('[aggiornamento] checksum non disponibile (' + err.message + ')'); }
    fs.writeFileSync(path.join(updDir(), 'pronto.json'), JSON.stringify({ file: dest, version: o.version, auto: !!o.auto, sha: isFile(shaDest) ? shaDest : null }));
    log('[aggiornamento] scaricata la versione ' + o.version);
    return { ok: true, file: dest };
  } catch (err) { log('[aggiornamento] ' + err.message); return { ok: false, msg: err.message }; }
});
ipcMain.handle('update-install', (e, file) => installUpdate(file));
ipcMain.handle('update-ready', () => { try { const j = JSON.parse(fs.readFileSync(path.join(updDir(), 'pronto.json'), 'utf8')); return newer(j.version, app.getVersion()) && isFile(j.file) ? j : null; } catch (e) { return null; } });
// all'avvio: aggiornamento già scaricato e "da solo" attivo -> lo installa prima di aprire; vecchi file -> via
// l'ultimo aggiornamento è riuscito? se dopo il tentativo la versione è ancora vecchia, non si riprova in silenzio (niente chiusure a ripetizione):
// si propone l'installazione normale, con le sue finestre
// toglie dalla cartella degli aggiornamenti i file vecchi (installer di versioni precedenti, checksum, segni); quelli ancora bloccati
// da Windows si riprovano più tardi
function cleanUpdDir(keep) {
  let left = 0;
  try { for (const f of fs.readdirSync(updDir())) { if ((keep || []).some(k => f === k || f === k + '.sha256')) continue; try { fs.unlinkSync(path.join(updDir(), f)); } catch (e) { left++; } } } catch (e) {}
  return left;
}
function loadPronto() {
  try { return JSON.parse(fs.readFileSync(path.join(updDir(), 'pronto.json'), 'utf8')); } catch (e) { return null; }
}
function lastUpdateFailed() {
  try {
    const f = path.join(updDir(), 'tentativo.json'), t = JSON.parse(fs.readFileSync(f, 'utf8')); fs.unlinkSync(f);
    if (t.version && newer(t.version, app.getVersion())) { log('[aggiornamento] non riuscito: dopo il tentativo c\'è ancora la ' + app.getVersion() + ' (voleva la ' + t.version + ')'); return isFile(t.file) ? t : null; }
    if (t.version) log('[aggiornamento] riuscito: ' + (t.from || '?') + ' -> ' + app.getVersion());
  } catch (e) {}
  return null;
}
async function offerManualUpdate(t) {
  try {
    const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'warning', buttons: [T('Installa adesso', 'Install now', 'Jetzt installieren'), T('Più tardi', 'Later', 'Später')], defaultId: 0, cancelId: 1,
      title: 'RoomCurve', message: T('L\'aggiornamento automatico alla versione ' + t.version + ' non è riuscito.', 'The automatic update to version ' + t.version + ' did not work.', 'Das automatische Update auf Version ' + t.version + ' ist fehlgeschlagen.'),
      detail: T('RoomCurve si chiude e si apre l\'installazione normale: segui le sue finestre. Le tue impostazioni e calibrazioni restano.', 'The normal setup will open: follow its windows (if it asks to close RoomCurve, answer OK). Your settings and calibrations are kept.', 'Das normale Setup öffnet sich: folge seinen Fenstern (wenn es fragt, ob RoomCurve geschlossen werden soll, mit OK antworten). Deine Einstellungen und Kalibrierungen bleiben erhalten.') });
    if (r.response === 0) { log('[aggiornamento] apro l\'installazione normale (dopo aver chiuso RoomCurve)'); if (IS_WIN) { launchAfterQuit(t.file, []); quitAll(); } else shell.openPath(t.file); }
  } catch (e) { log('[aggiornamento] ' + e.message); }
}
function pendingUpdate() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(updDir(), 'pronto.json'), 'utf8'));
    if (newer(j.version, app.getVersion()) && isFile(j.file)) return j.auto && (IS_WIN || process.env.APPIMAGE) ? j : null;
  } catch (e) {}
  // l'installer appena usato può essere ancora in uso (si chiude qualche secondo dopo aver riaperto RoomCurve): si riprova tra un minuto
  if (cleanUpdDir([])) setTimeout(() => cleanUpdDir([]), 60000);
  return null;
}
