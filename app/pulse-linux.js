'use strict';
/* RoomCurve - PulseAudio / PipeWire su Linux, usato dal programma e dal server leggero.
   CamillaDSP apre PulseAudio senza dire il nome dei canali: con 7 o 8 canali la scheda non si apre, con 6 il sub e i surround
   finiscono nelle casse sbagliate. Per questo CamillaDSP passa dal modulo ALSA «pulse», che i nomi li dà giusti: un piccolo file
   di configurazione, solo per il processo di CamillaDSP, definisce rc_pulse:DEV="nome". L'ordine dei canali è quello di ALSA.
   CamillaDSP opens PulseAudio without a channel map (7-8 channels fail, 6 get mixed up): it goes through ALSA's "pulse" plugin,
   which names the channels correctly. The config file is used only by the CamillaDSP process. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const Cards = require('./spdif-cards.js');

const SO = 'libasound_module_pcm_pulse.so';
function pluginPath() {
  if (process.platform !== 'linux') return null;
  const dirs = ['/usr/lib/alsa-lib', '/usr/lib64/alsa-lib', '/usr/local/lib/alsa-lib'];
  if (process.env.ALSA_PLUGIN_DIR) dirs.unshift(process.env.ALSA_PLUGIN_DIR);
  try { for (const d of fs.readdirSync('/usr/lib')) if (/-linux-/.test(d)) dirs.push('/usr/lib/' + d + '/alsa-lib'); } catch (e) {}
  return dirs.map(d => path.join(d, SO)).find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }) || null;
}
const CONF = '</usr/share/alsa/alsa.conf>\n# scritto da RoomCurve, usato solo da CamillaDSP / written by RoomCurve, used only by CamillaDSP\n' +
  'pcm.rc_pulse {\n @args [ DEV ]\n @args.DEV { type string default "" }\n type pulse\n device $DEV\n}\n';
// Optional AC-3 encoder PCM: ALSA a52 plugin produces IEC 61937 on the card's S/PDIF output.
// It is defined only when the active config asks for bitstream output.
// Resolve and validate AC-3 encoder settings; fall back to the defaults.
const A52_DEFAULTS = { rate: 48000, channels: 6, bitrate: 640 };
function a52Options(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const bitrate = [384, 448, 512, 640].includes(+o.bitrate) ? +o.bitrate : A52_DEFAULTS.bitrate;
  return { rate: A52_DEFAULTS.rate, channels: A52_DEFAULTS.channels, bitrate };
}
// ALSA PCM fragment for the a52 plugin, wrapped in plug to accept CamillaDSP's
// native sample format and channel layout.
function a52Conf(card, opts) {
  const a = a52Options(opts);
  return 'pcm.rc_a52 {\n type plug\n slave.pcm {\n  type a52\n  rate ' + a.rate + '\n  channels ' + a.channels + '\n  bitrate ' + a.bitrate + '\n  card ' + JSON.stringify(String(card)) + '\n }\n}\n';
}
// Stereo PCM over the card's optical S/PDIF output, used by automatic stereo/AC-3 mode.
function opticalConf(card, device) {
  const dev = /^\d+$/.test(String(device == null ? '0' : device)) ? String(device == null ? '0' : device) : '0';
  const pcm = 'iec958:CARD=' + String(card) + ',DEV=' + dev;
  return 'pcm.rc_optical {\n type plug\n slave.pcm ' + JSON.stringify(pcm) + '\n}\n';
}
// ambiente per avviare CamillaDSP / environment for the CamillaDSP process
// Add the requested optical PCM/AC-3 PCM definitions to the private ALSA config.
function camEnv(dir, opts) {
  if (!pluginPath() || process.env.ALSA_CONFIG_PATH) return process.env;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'alsa-roomcurve.conf');
    const extra = (opts && opts.ac3Card ? a52Conf(opts.ac3Card, opts.a52) : '') +
      (opts && opts.opticalCard ? opticalConf(opts.opticalCard, opts.opticalDevice) : '');
    fs.writeFileSync(f, CONF + extra);
    return { ...process.env, ALSA_CONFIG_PATH: f };
  } catch (e) { return process.env; }
}
const canMap = () => !!pluginPath() && !process.env.ALSA_CONFIG_PATH;
// righe che CamillaDSP ripete molte volte al secondo con questo modulo: normali, non vanno nel registro
const noisy = l => /Capture read \d+ frames instead of the requested/i.test(l);
// quando ingresso o uscita non si aprono CamillaDSP scrive il motivo e subito dopo questa riga, che è solo una conseguenza: va nel registro ma
// non sullo schermo, dove copriva il motivo vero (segnalazione da Ubuntu con ALSA Loopback) / only a consequence of the real error before it
const echo = l => /Message channel error/i.test(l);
const plain = l => l.replace(/\x1b\[[0-9;]*m/g, '');

// Synchronous command helper with a timeout for short-lived audio setup probes.
function runSync(cmd, args) {
  let r;
  try { r = spawnSync(cmd, args, { windowsHide: true, env: { ...process.env, LC_ALL: 'C' }, encoding: 'utf8', timeout: 5000 }); }
  catch (e) { return { code: -1, out: '', err: e.message }; }
  return { code: typeof r.status === 'number' ? r.status : -1, out: r.stdout || '', err: r.stderr || (r.error && r.error.message) || '' };
}
function run(cmd, args) {
  return new Promise(res => {
    let out = '', err = '', p;
    try { p = spawn(cmd, args, { windowsHide: true, env: { ...process.env, LC_ALL: 'C' } }); } catch (e) { return res({ code: -1, out: '', err: e.message }); }
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    p.on('error', e => res({ code: -1, out, err: e.message })); p.on('exit', code => res({ code, out, err }));
  });
}
const parse = out => out.split('\n').filter(Boolean).map(l => { const c = l.split('\t'), m = /(\d+)ch\s+(\d+)Hz/.exec(c[3] || ''); return { idx: +c[0], name: c[1], ch: m ? +m[1] : 2, rate: m ? +m[2] : 48000 }; });
async function sinks() {
  const r = await run('pactl', ['list', 'short', 'sinks']);
  if (r.code !== 0) return { ok: false, msg: r.err || 'pactl non trovato' };
  return { ok: true, def: (await run('pactl', ['get-default-sink'])).out.trim(), sinks: parse(r.out), spreads: await spreads() };
}
// Read /proc/asound/cards and sysfs to map a card id/index to its ALSA index
// and USB vendor/product identifiers.
function cardComponents(card) {
  let idx = String(card), id = String(card), components = '', vendor = '', product = '';
  try {
    const txt = fs.readFileSync('/proc/asound/cards', 'utf8');
    for (const line of txt.split('\n')) {
      const m = /^\s*(\d+)\s+\[([^\]]+)\]\s*:/.exec(line);
      if (!m) continue;
      if (m[1] === String(card) || m[2].trim().toLowerCase() === String(card).toLowerCase()) { idx = m[1]; id = m[2].trim(); break; }
    }
  } catch (e) {}
  try {
    const dev = fs.realpathSync('/sys/class/sound/card' + idx + '/device');
    for (const d of [dev, path.dirname(dev)]) {
      try {
        const v = fs.readFileSync(path.join(d, 'idVendor'), 'utf8').trim();
        const p = fs.readFileSync(path.join(d, 'idProduct'), 'utf8').trim();
        if (v && p) { vendor = v; product = p; components = 'USB' + v + ':' + p; break; }
      } catch (e) {}
    }
  } catch (e) {}
  return { card: id, index: idx, components, vendor, product };
}
let iecCache = null;
// Cache the cards that advertise an iec958 PCM, parsed from `aplay -L`.
function iec958Devices() {
  if (iecCache) return iecCache;
  const r = runSync('aplay', ['-L']);
  if (r.code !== 0) return (iecCache = { ok: false, set: null });
  const set = new Map();
  for (const line of r.out.split(/\r?\n/)) {
    const m = /^\s*iec958:CARD=([^,]+)(?:,DEV=(\d+))?/i.exec(line);
    if (m) set.set(m[1].trim().toLowerCase(), m[2] == null ? null : String(m[2]));
  }
  return (iecCache = { ok: true, set });
}
// Check whether the card exposes the requested IEC958/S-PDIF output device.
function hasIec958(meta, device) {
  const p = iec958Devices();
  if (!p.ok) return true;   // no aplay: don't block cards we cannot inspect here
  const key = String((meta && meta.card) || '').trim().toLowerCase();
  if (!p.set.has(key)) return false;
  const d = p.set.get(key);
  return d == null || String(device == null ? '0' : device) === d;
}
// Merge sysfs card identity with the detected S/PDIF profile and warning.
function cardInfo(raw) {
  const meta = cardComponents(raw.card || raw.cardIndex);
  const comp = raw.components || meta.components || '';
  const info = {
    card: meta.card || String(raw.card || ''),
    cardIndex: raw.cardIndex != null && raw.cardIndex !== '' ? String(raw.cardIndex) : meta.index,
    device: String(raw.device == null ? '0' : raw.device),
    components: comp,
    vendor: meta.vendor,
    product: meta.product,
    name: raw.name || ''
  };
  const prof = Cards.profileFor(info);
  return { ...info, profile: prof.id, profileLabel: prof.label, needsHid: prof.needsHid, cm6206: prof.id === 'cm6206-hid', warning: prof.warning || '' };
}
// Resolve the ALSA hardware card behind a PipeWire/Pulse sink (for AC-3/PCM -> optical S/PDIF).
async function sinkAlsa(name) {
  const r = await run('pactl', ['list', 'sinks']);
  if (r.code !== 0) return { ok: false, msg: r.err || 'pactl non trovato' };
  for (const b of r.out.split(/^Sink #/m).slice(1)) {
    const nm = /^\s*Name:\s*(.+)$/m.exec(b);
    if (!nm || nm[1].trim() !== name) continue;
    const props = {};
    for (const line of b.split('\n')) {
      const m = /^\s*([A-Za-z0-9_.-]+) = "(.*)"\s*$/.exec(line);
      if (m) props[m[1]] = m[2];
    }
    const rawCard = props['alsa.card'] || props['alsa.card_name'] || '';
    if (!rawCard) return { ok: false, msg: 'la scheda scelta non è una scheda ALSA con uscita ottica' };
    const device = props['alsa.device'] || '0';
    const meta = cardComponents(rawCard);
    if (!hasIec958(meta, device)) return { ok: false, msg: 'la scheda scelta non espone un\'uscita IEC958/S/PDIF' };
    const comp = props['alsa.components'] || meta.components || '';
    const info = cardInfo({ card: meta.card || rawCard, cardIndex: props['alsa.card'] || meta.index, device, components: comp, name });
    return { ok: true, name, ...info };
  }
  return { ok: false, msg: 'uscita non trovata: ' + name };
}
// Resolve the target card for encoded AC-3 or optical PCM from the UI selection.
async function bitstreamTarget(opts) {
  if (!opts || (opts.bitstream !== 'ac3' && opts.bitstream !== 'pcm')) return { ok: true };
  const backend = opts.backend || 'Pulse', target = String(opts.target || ''), a52 = a52Options(opts.a52);
  if (backend === 'Pulse') {
    if (!target) return { ok: false, msg: 'nessuna uscita scelta per l\'uscita ottica' };
    let last = { ok: false, msg: 'uscita non trovata: ' + target };
    for (let i = 0; i < 12; i++) {
      last = await sinkAlsa(target);
      if (last.ok || !/uscita non trovata/.test(last.msg || '')) return last.ok ? { ...last, a52 } : last;
      await new Promise(z => setTimeout(z, 200));
    }
    return last;
  }
  let card = '', device = '0';
  const cm = /CARD=([^,]+)/i.exec(target), dm = /DEV=([^,]+)/i.exec(target);
  if (cm) card = cm[1];
  if (dm) device = dm[1];
  if (!card) {
    const nm = /^(?:hw|plughw|iec958|default):(\d+)(?:,(\d+))?/i.exec(target);
    if (nm) { card = nm[1]; if (nm[2] != null) device = nm[2]; }
  }
  if (!card) return { ok: false, msg: 'uscita ALSA non riconosciuta per AC3: ' + target };
  const meta = cardComponents(card);
  if (!hasIec958(meta, device)) return { ok: false, msg: 'la scheda scelta non espone un\'uscita IEC958/S/PDIF' };
  const info = cardInfo({ card: meta.card || card, cardIndex: meta.index, device, components: meta.components, name: target });
  return { ok: true, ...info, a52 };
}
// PipeWire keeps the card PCM open even while idle, so ALSA's a52 plugin cannot open the card.
// Temporarily switch the PipeWire card profile off while AC-3 bitstream output owns it, then restore it.
let savedCardProfile = { name: '', profile: '' };
const cardStateFile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'RoomCurve', 'bitstream-card.json');
// Load the saved card state from memory or the per-user fallback file.
function loadSavedCard() {
  if (savedCardProfile.name) return savedCardProfile;
  try {
    const j = JSON.parse(fs.readFileSync(cardStateFile(), 'utf8'));
    if (j && j.name) savedCardProfile = { name: String(j.name), profile: String(j.profile || '') };
  } catch (e) {}
  return savedCardProfile;
}
// Persist the card state so a crash between release and restore can be undone.
function saveSavedCard() {
  try { const f = cardStateFile(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(savedCardProfile)); } catch (e) {}
}
// Clear the in-memory and on-disk saved card state after restoration.
function clearSavedCard() {
  savedCardProfile = { name: '', profile: '' };
  try { fs.unlinkSync(cardStateFile()); } catch (e) {}
}
// Match a pactl card block by ALSA card index or card name from a bitstream target.
function cardMatch(block, bit) {
  if (!bit) return false;
  const ai = /^\s*(?:api\.)?alsa\.card\s*=\s*"(.*)"\s*$/m.exec(block);
  const an = /^\s*(?:alsa\.card_name|api\.alsa\.card\.name)\s*=\s*"(.*)"\s*$/m.exec(block);
  const idx = String(bit.cardIndex || bit.index || ''), nm = String(bit.card || '').toLowerCase();
  return !!((idx && ai && ai[1].trim() === idx) || (nm && an && an[1].trim().toLowerCase() === nm));
}
// Pick the best fallback PipeWire profile with an output for card recovery.
function bestCardProfile(block) {
  const list = [...block.matchAll(/^\s+([A-Za-z0-9_.+:-]+):.*?\(sinks:\s*(\d+), sources:\s*(\d+), priority:\s*(-?\d+)/gm)]
    .map(m => ({ n: m[1], sinks: +m[2], srcs: +m[3], prio: +m[4] }))
    .filter(x => x.sinks > 0);
  const prefer = ['output:analog-stereo+input:analog-stereo', 'output:analog-stereo', 'output:iec958-stereo+input:analog-stereo', 'output:iec958-stereo'];
  for (const p of prefer) { const f = list.find(x => x.n === p); if (f) return f.n; }
  return (list.sort((a, b) => b.prio - a.prio)[0] || {}).n || '';
}
// Switch the selected PipeWire card to the "off" profile and remember the old
// profile so restoreCard() can bring it back after optical output stops.
function releaseCard(bit) {
  if (!bit || !bit.ok) return { ok: true };
  const r = runSync('pactl', ['list', 'cards']);
  if (r.code !== 0) return { ok: true, msg: r.err };
  for (const b of r.out.split(/^Card #/m).slice(1)) {
    if (!cardMatch(b, bit)) continue;
    const nm = /^\s*Name:\s*(.+)$/m.exec(b), ap = /^\s*Active Profile:\s*(.+)$/m.exec(b);
    if (!nm) continue;
    const name = nm[1].trim(), profile = ap ? ap[1].trim() : '';
    if (profile === 'off') {
      const cur = loadSavedCard();
      if (!cur.name || cur.name !== name) { savedCardProfile = { name, profile: bestCardProfile(b) }; saveSavedCard(); }
      return { ok: true, card: name, profile: 'off', already: true };
    }
    savedCardProfile = { name, profile };
    const set = runSync('pactl', ['set-card-profile', name, 'off']);
    if (set.code === 0) { saveSavedCard(); return { ok: true, card: name, profile }; }
    clearSavedCard();
    return { ok: false, card: name, msg: set.err || 'pactl set-card-profile fallito' };
  }
  return { ok: true };
}
// Restore the card profile saved by releaseCard(); also recovers a CM6206 left
// switched off by an earlier crash/restart.
function restoreCard() {
  const saved = { ...loadSavedCard() };
  let name = saved.name, profile = saved.profile;
  const hadSaved = !!name;
  clearSavedCard();
  const r = runSync('pactl', ['list', 'cards']);
  if (r.code !== 0) return { ok: true, msg: r.err };
  const blocks = r.out.split(/^Card #/m).slice(1);
  if (hadSaved) {
    const b = blocks.find(x => { const nm = /^\s*Name:\s*(.+)$/m.exec(x); return nm && nm[1].trim() === name; });
    if (b) {
      const ap = /^\s*Active Profile:\s*(.+)$/m.exec(b);
      if (ap && ap[1].trim() !== 'off') return { ok: true, card: name, profile: ap[1].trim() };
      const target = profile && profile !== 'off' ? profile : bestCardProfile(b);
      if (target) {
        const set = runSync('pactl', ['set-card-profile', name, target]);
        if (set.code === 0) return { ok: true, card: name, profile: target };
        const alt = bestCardProfile(b);
        if (alt && alt !== target) {
          const s2 = runSync('pactl', ['set-card-profile', name, alt]);
          if (s2.code === 0) return { ok: true, card: name, profile: alt };
        }
        return { ok: false, card: name, msg: set.err || 'pactl set-card-profile fallito' };
      }
      return { ok: true, card: name };
    }
  }
  // A previous server/process may have exited while the card was switched off: recover the CM6206 profile.
  for (const b of blocks) {
    if (!/0d8c|ICUSBAUDIO|CM6206|CM106|CM6202/i.test(b)) continue;
    const nm = /^\s*Name:\s*(.+)$/m.exec(b), ap = /^\s*Active Profile:\s*(.+)$/m.exec(b);
    if (!nm || !ap || ap[1].trim() !== 'off') continue;
    const target = bestCardProfile(b); if (!target) continue;
    const set = runSync('pactl', ['set-card-profile', nm[1].trim(), target]);
    if (set.code === 0) return { ok: true, card: nm[1].trim(), profile: target, recovered: true };
    return { ok: false, card: nm[1].trim(), msg: set.err || 'pactl set-card-profile fallito' };
  }
  return { ok: true };
}
// Is the selected sink present and is CamillaDSP's playback stream really attached to it?
// PipeWire can keep a stale stream on the default sink (roomcurve) after boot even if
// CamillaDSP asked for the DAC, so this reports both facts separately.
// CamillaDSP is called "CamillaDSP" when it opens Pulse directly, "ALSA plug-in [camilladsp]" through rc_pulse
// (RoomCurve's normal way). fix: move the stream. Sending the same config again does nothing: CamillaDSP ignores it.
const isCam = app => app === 'CamillaDSP' || /^ALSA plug-in \[[^\]]*camilladsp[^\]]*\]$/i.test(app);
async function route(target, fix) {
  const q = await run('pactl', ['list', 'short', 'sinks']);
  if (q.code !== 0) return { ok: false, msg: q.err || 'pactl non trovato' };
  const all = parse(q.out), wanted = String(target || '');
  const sink = wanted ? all.find(x => x.name === wanted) : null;
  const r = await run('pactl', ['list', 'sink-inputs']);
  if (r.code !== 0) return { ok: false, msg: r.err || 'pactl non risponde' };
  const streams = [];
  for (const block of r.out.split(/^Sink Input #/m).slice(1)) {
    const id = parseInt(block, 10), sm = /^\s*Sink:\s*(\d+)/m.exec(block);
    const am = /application\.name = "((?:[^"\\]|\\.)*)"/.exec(block);
    const tm = /target\.object = "((?:[^"\\]|\\.)*)"/.exec(block);
    if (!Number.isFinite(id)) continue;
    const app = (am ? am[1] : '').replace(/\\"/g, '"');
    if (!isCam(app)) continue;
    const sinkIdx = sm ? +sm[1] : null;
    streams.push({ id, sink: sinkIdx, sinkName: (all.find(x => x.idx === sinkIdx) || {}).name || '', target: tm ? tm[1] : '' });
  }
  if (fix && sink) for (const x of streams) if (x.sink !== sink.idx && (await run('pactl', ['move-sink-input', String(x.id), sink.name])).code === 0) { x.sink = sink.idx; x.sinkName = sink.name; }
  return { ok: true, target: wanted, present: !!sink, attached: !!sink && streams.length > 0 && streams.every(x => x.sink === sink.idx), streams };
}
// il vecchio PulseAudio (non PipeWire) manda da solo la musica stereo a tutte le casse, se non gli si dice di no nella sua configurazione
async function spreads() {
  const i = await run('pactl', ['info']);
  if (i.code !== 0 || /PipeWire/i.test(i.out)) return false;
  const files = [path.join(process.env.XDG_CONFIG_HOME || path.join(require('os').homedir(), '.config'), 'pulse', 'daemon.conf'), '/etc/pulse/daemon.conf'];
  for (const d of [files[0] + '.d', '/etc/pulse/daemon.conf.d']) try { for (const f of fs.readdirSync(d)) if (f.endsWith('.conf')) files.push(path.join(d, f)); } catch (e) {}
  return !files.some(f => { try { return /^\s*(remixing-use-all-sink-channels|enable-remixing)\s*=\s*(no|false|0|off)\b/im.test(fs.readFileSync(f, 'utf8')); } catch (e) { return false; } });
}
const MAP = ['front-left', 'front-right', 'front-center', 'lfe', 'rear-left', 'rear-right', 'side-left', 'side-right'];
/* scheda virtuale "RoomCurve" con i canali dell'impianto: 6, oppure 8 con il 7.1 (con 8 canali PulseAudio riempiva anche i posteriori dei
   film 5.1, che poi finivano nei surround). makeDefault null: la sorgente scelta è un'altra scheda, quella virtuale non serve.
   Restituisce map: CamillaDSP può dare i nomi giusti ai canali; out: uscita vera se non è stata scelta; ch: canali della scheda virtuale */
async function virtual(makeDefault, log, channels) {
  const l = await sinks(), want = +channels === 8 ? 8 : 6;
  if (!l.ok) return l;
  const real = l.sinks.filter(x => x.name !== 'roomcurve'), out = (real.find(x => x.name === l.def) || real[0] || {}).name || '';
  if (makeDefault !== null) {
    const now = l.sinks.find(x => x.name === 'roomcurve'); let moved = [];
    if (now && now.ch !== want) {   // cambia l'impianto, o scheda creata da una versione vecchia: si rifà e i programmi che suonano tornano lì
      const id = (/^(\d+)\t[^\n]*sink_name=roomcurve\s/m.exec((await run('pactl', ['list', 'short', 'modules'])).out) || [])[1];
      const idx = (new RegExp('^(\\d+)\\troomcurve\\t', 'm').exec((await run('pactl', ['list', 'short', 'sinks'])).out) || [])[1];
      moved = (await run('pactl', ['list', 'short', 'sink-inputs'])).out.split('\n').map(x => x.split('\t')).filter(x => x[1] === idx).map(x => x[0]);
      if (id) await run('pactl', ['unload-module', id]);
    }
    if (!now || now.ch !== want) {
      const r = await run('pactl', ['load-module', 'module-null-sink', 'sink_name=roomcurve', 'sink_properties=device.description=RoomCurve', 'channels=' + want, 'channel_map=' + MAP.slice(0, want).join(',')]);
      if (r.code !== 0) return { ok: false, msg: r.err };
      if (log) log('[pulse] creata la scheda virtuale roomcurve, ' + want + ' canali');
    }
    if (makeDefault) await run('pactl', ['set-default-sink', 'roomcurve']);
    for (const m of moved) await run('pactl', ['move-sink-input', m, 'roomcurve']);
  }
  return { ok: true, map: canMap(), out, ch: want };
}
// CamillaDSP a volte ci mette a chiudersi: se resta aperto continuerebbe a suonare insieme a quello nuovo / never leave two running
function stop(p, now) {
  if (!p || p.exitCode !== null) return;
  try { p.kill(now ? 'SIGKILL' : 'SIGTERM'); } catch (e) {}
  if (!now) setTimeout(() => { if (p.exitCode === null && p.signalCode === null) try { p.kill('SIGKILL'); } catch (e) {} }, 700);
}
module.exports = { pluginPath, camEnv, canMap, noisy, echo, plain, sinks, route, virtual, stop, run, sinkAlsa, bitstreamTarget, releaseCard, restoreCard, a52Options, a52Conf, opticalConf, hasIec958, cardComponents };
