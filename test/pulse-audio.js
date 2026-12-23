'use strict';
/* Prova con il suono vero su Linux: scheda virtuale RoomCurve -> CamillaDSP -> scheda finta, canale per canale.
   Servono pulseaudio (o PipeWire: PW=1), libasound2-plugins e CamillaDSP con PulseAudio:  CDSP=/percorso/camilladsp node test/pulse-audio.js
   Real audio test on Linux: every channel must come out of its own speaker, at the right level. */
const { spawn, execFileSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const sleep = ms => new Promise(r => setTimeout(r, ms)), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-pulse-'));
Object.assign(process.env, { XDG_RUNTIME_DIR: dir, HOME: dir, PULSE_SERVER: 'unix:' + dir + '/pulse/native' }); delete process.env.XDG_CONFIG_HOME;
fs.mkdirSync(dir + '/.config/pulse', { recursive: true }); fs.writeFileSync(dir + '/.config/pulse/daemon.conf', 'remixing-use-all-sink-channels = no\n');
const Pulse = require('../app/pulse-linux.js'), DSP = require('../app/dsp.js'), CC = require('../app/camilla.js');
const MAP = ['front-left', 'front-right', 'front-center', 'lfe', 'rear-left', 'rear-right', 'side-left', 'side-right'];
let bad = 0; const ok = (c, m) => { console.log((c ? '  ok  ' : '  NO  ') + m); if (!c) bad++; }, kids = [];
const raw = p => path.join(dir, p), args = (n) => ['--rate=48000', '--channels=' + n, '--channel-map=' + MAP.slice(0, n).join(','), '--raw'];
async function tone(src, k, f, out) {   // un tono sul canale k; restituisce i dB di ogni uscita rispetto all'ingresso
  const n = 48000 * 4, b = Buffer.alloc(n * src * 2), amp = 0.1; for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(32767 * amp * Math.sin(2 * Math.PI * f * i / 48000)), (i * src + k) * 2); fs.writeFileSync(raw('in'), b);
  const fd = fs.openSync(raw('out'), 'w'), rec = spawn('parec', ['-d', 'dac.monitor', ...args(out), '--format=float32le', '--latency-msec=40'], { stdio: ['ignore', fd, 'ignore'] }); await sleep(400);
  const pl = spawn('pacat', ['-p', '-d', 'roomcurve', ...args(src), '--format=s16le', '--latency-msec=100', raw('in')], { stdio: 'ignore' }); await sleep(3000); rec.kill(); pl.kill(); await sleep(200); fs.closeSync(fd);
  const o = fs.readFileSync(raw('out')), t = Math.floor(o.length / 4 / out), L = 24000, r = []; if (t < L) return null;
  for (let c = 0; c < out; c++) { let x = 0, y = 0; for (let i = 0; i < L; i++) { const v = o.readFloatLE(((t - L + i) * out + c) * 4), w = 2 * Math.PI * f * i / 48000; x += v * Math.cos(w); y += v * Math.sin(w); } r.push(20 * Math.log10(2 * Math.hypot(x, y) / L / amp + 1e-7)); }
  return r;
}
async function cam(layout, chOut) {
  const v = await Pulse.virtual(true, null, layout === '7.1' ? 8 : 6); ok(v.ok && v.map && v.ch === (layout === '7.1' ? 8 : 6) && v.out === 'dac', layout + ': scheda virtuale da ' + v.ch + ' canali, uscita ' + v.out);
  const p = DSP.defPreset(); p.bm = { ...p.bm, on: false }; p.upmix = 'off'; p.ch[1].gain = -3; p.ch[4].gain = -6; p.ch[3].gain = 2;
  const o = CC.pulseOpts({ samplerate: 48000, chunksize: 1024, capture: { type: 'Pulse', device: 'roomcurve.monitor', channels: v.ch }, playback: { type: 'Pulse', device: v.out, channels: chOut }, inOrder: 'wav', outOrder: 'wav' }, v.map);
  fs.writeFileSync(raw('c.yml'), CC.toYaml(CC.build(DSP.engineConfig(p, { layout, fs: 48000 }), o), 'prova'));
  const c = spawn(process.env.CDSP || 'camilladsp', [raw('c.yml')], { env: Pulse.camEnv(raw('cam')), stdio: ['ignore', fs.openSync(raw('log'), 'w'), 'ignore'] }); kids.push(c); await sleep(1800); return { c, gain: layout === '7.1' ? [0, -3, 0, 2, 0, 0, -6, 0] : [0, -3, 0, 2, -6, 0] };   // nel 7.1 i surround (Ls Rs) sono i laterali, canali 7 e 8
}
(async () => {
  if (process.env.PW) { fs.writeFileSync(raw('pw.sh'), 'pipewire & sleep 1; wireplumber & sleep 1; pipewire-pulse & wait\n'); kids.push(spawn('dbus-run-session', ['--', 'bash', raw('pw.sh')], { stdio: 'ignore', detached: true })); }
  else kids.push(spawn('pulseaudio', ['-n', '--exit-idle-time=-1', '--daemonize=no', '--load=module-native-protocol-unix'], { stdio: 'ignore' }));
  for (let i = 0; i < 20; i++) { await sleep(700); if ((await Pulse.sinks()).ok) break; }
  for (const [layout, n] of [['5.1', 6], ['7.1', 8]]) {
    const dac = execFileSync('pactl', ['load-module', 'module-null-sink', 'sink_name=dac', 'rate=48000', 'channels=' + n, 'channel_map=' + MAP.slice(0, n).join(',')]).toString().trim();
    const { c, gain } = await cam(layout, n);
    for (let k = 0; k < n; k++) { const r = await tone(n, k, k === 3 ? 50 : 700, n); const others = r ? Math.max(...r.filter((_, j) => j !== k)) : 0;
      ok(r && Math.abs(r[k] - gain[k]) < 0.3 && others < -60, `${layout} ${MAP[k]}: esce solo dalla sua cassa (${r ? r[k].toFixed(1) : '-'} dB, attesi ${gain[k]}; altre casse ${others.toFixed(0)})`); }
    const s = await tone(2, 0, 700, n); ok(s && Math.abs(s[0]) < 0.3 && Math.max(...s.slice(1)) < -60, layout + ': la musica stereo resta davanti');
    Pulse.stop(c); await sleep(1200); ok(c.exitCode !== null || c.signalCode !== null, 'CamillaDSP si chiude'); execFileSync('pactl', ['unload-module', dac]);
  }
  // il controllo dell'uscita con il CamillaDSP vero: lo riconosce, e lo riporta sulla scheda scelta se il sistema lo mette altrove
  for (const [layout, n] of [['5.1', 6], ['7.1', 8]]) {
    const sink = name => execFileSync('pactl', ['load-module', 'module-null-sink', 'sink_name=' + name, 'rate=48000', 'channels=' + n, 'channel_map=' + MAP.slice(0, n).join(',')]).toString().trim(), dac = sink('dac');
    const { c } = await cam(layout, n), other = sink('altra'), a = await Pulse.route('dac');
    ok(a.ok && a.attached && a.streams.length === 1, layout + ': il flusso di CamillaDSP è riconosciuto sulla scheda scelta');
    if (a.streams[0]) execFileSync('pactl', ['move-sink-input', String(a.streams[0].id), 'altra']); await sleep(300); const b = await Pulse.route('dac'), d = await Pulse.route('dac', true), e = await Pulse.route('dac');
    ok(b.present && !b.attached && d.attached && e.attached, layout + ': spostato su un\'altra scheda, viene riportato su quella scelta');
    Pulse.stop(c); await sleep(1200); execFileSync('pactl', ['unload-module', other]); execFileSync('pactl', ['unload-module', dac]);
  }
  ok(await (async () => !(await Pulse.sinks()).spreads)(), 'avviso «stereo su tutte le casse» solo quando serve');
  for (const k of kids) try { if (k.spawnargs[0] === 'dbus-run-session') process.kill(-k.pid); else k.kill(); } catch (e) {}
  console.log(bad ? 'pulse-audio: ' + bad + ' ERRORI' : 'pulse-audio: PASS'); setTimeout(() => process.exit(bad ? 1 : 0), 500);
})().catch(e => { console.error(e); process.exit(1); });
