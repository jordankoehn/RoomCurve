'use strict';
/* RoomCurve - PulseAudio / PipeWire su Linux, usato dal programma e dal server leggero.
   CamillaDSP apre PulseAudio senza dire il nome dei canali: con 7 o 8 canali la scheda non si apre, con 6 il sub e i surround
   finiscono nelle casse sbagliate. Per questo CamillaDSP passa dal modulo ALSA «pulse», che i nomi li dà giusti: un piccolo file
   di configurazione, solo per il processo di CamillaDSP, definisce rc_pulse:DEV="nome". L'ordine dei canali è quello di ALSA.
   CamillaDSP opens PulseAudio without a channel map (7-8 channels fail, 6 get mixed up): it goes through ALSA's "pulse" plugin,
   which names the channels correctly. The config file is used only by the CamillaDSP process. */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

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
// ambiente per avviare CamillaDSP / environment for the CamillaDSP process
function camEnv(dir) {
  if (!pluginPath() || process.env.ALSA_CONFIG_PATH) return process.env;
  try { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, 'alsa-roomcurve.conf'); fs.writeFileSync(f, CONF); return { ...process.env, ALSA_CONFIG_PATH: f }; } catch (e) { return process.env; }
}
const canMap = () => !!pluginPath() && !process.env.ALSA_CONFIG_PATH;
// righe che CamillaDSP ripete molte volte al secondo con questo modulo: normali, non vanno nel registro
const noisy = l => /Capture read \d+ frames instead of the requested/i.test(l);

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
module.exports = { pluginPath, camEnv, canMap, noisy, sinks, route, virtual, stop, run };
