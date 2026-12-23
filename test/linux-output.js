'use strict';
// Output route and boot of the headless server on Linux, with a fake pactl: no sound card needed.
const cp = require('child_process'), { EventEmitter } = require('events'), fs = require('fs'), os = require('os'), path = require('path'), Module = require('module');
Object.defineProperty(process, 'platform', { value: 'linux' });
process.env.ROOMCURVE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-out-'));
let n = 0, bad = 0; const ok = (c, m) => { n++; if (!c) { bad++; console.log('  NO  ' + m); } };
let sinks, def, inputs, calls, langs;
const pactl = a => {
  const k = a.join(' ');
  if (k === 'list short sinks') return sinks.map(([i, s]) => `${i}\t${s}\tPipeWire\tfloat32le 6ch 48000Hz\tRUNNING\n`).join('');
  if (k === 'get-default-sink') return def + '\n';
  if (k === 'list sink-inputs') return inputs.map(x => `Sink Input #${x.id}\n\tDriver: PipeWire\n\tSink: ${x.sink}\n\tProperties:\n\t\tapplication.name = "${x.app}"\n`).join('\n');
  if (a[0] === 'load-module') { sinks.push([90, 'roomcurve']); return '7\n'; }
  if (a[0] === 'set-default-sink') { def = a[1]; return ''; }
  if (a[0] === 'move-sink-input') { inputs.find(x => x.id === +a[1]).sink = sinks.find(s => s[1] === a[2])[0]; return ''; }
  return '';
};
cp.spawn = (cmd, a, o) => {
  const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {}; calls.push([cmd, ...a].join(' ')); langs.push(o && o.env && o.env.LC_ALL);
  setImmediate(() => { if (cmd === 'pactl') p.stdout.emit('data', pactl(a)); p.emit('exit', 0); }); return p;
};
const reset = o => { sinks = [[41, 'roomcurve'], [52, 'dac'], [53, 'hdmi']]; def = 'roomcurve'; inputs = []; calls = []; langs = []; ({ sinks = sinks, def = def, inputs = inputs } = o || {}); };
const Pulse = require('../app/pulse-linux.js'), R = require('../app/reconnect.js');
const file = path.join(__dirname, '../server/headless.js'), m = new Module(file, module); m.filename = file; m.paths = module.paths;
m._compile(fs.readFileSync(file, 'utf8') + '\n;module.exports.__t = { autoStart, memSave, camDir };', file); const H = m.exports.__t;
(async () => {
  // RoomCurve normally reaches Pulse through ALSA's plugin, which names the stream after the program
  for (const app of ['CamillaDSP', 'ALSA plug-in [camilladsp]']) {
    reset({ inputs: [{ id: 8, sink: 52, app }, { id: 9, sink: 41, app: 'Music' }] });
    let r = await Pulse.route('dac'); ok(r.attached && r.streams.length === 1 && R.camillaRoute(r) === 'ok', app + ': stream already on the chosen output');
    ok(langs.every(l => l === 'C'), 'pactl is read in English whatever the system language');
    inputs[0].sink = 41; r = await Pulse.route('dac'); ok(R.camillaRoute(r) === 'move' && inputs[0].sink === 41, app + ': wrong output is seen, and only looking changes nothing');
    r = await Pulse.route('dac', true); ok(r.attached && inputs[0].sink === 52 && inputs[1].sink === 41, app + ': stream moved to the chosen output, other programs untouched');
  }
  reset(); ok(R.camillaRoute(await Pulse.route('dac')) === 'wait', 'no stream yet: wait'); reset(); ok(R.camillaRoute(await Pulse.route('gone')) === 'wait', 'output missing: wait');
  // boot with the correction off: receivers find the sink, but nothing may be silenced
  H.memSave({ on: false }); fs.mkdirSync(H.camDir(), { recursive: true });
  reset({ sinks: [[52, 'dac']], def: 'dac' }); await H.autoStart(true); ok(sinks.some(s => s[1] === 'roomcurve') && def === 'dac', 'correction off: virtual sink created, default output unchanged');
  reset({ sinks: [[52, 'dac']], def: 'roomcurve' }); await H.autoStart(true); ok(def === 'dac', 'correction off: a default remembered from before goes back to the real card');
  reset({ sinks: [[52, 'dac']], def: 'dac' }); await H.autoStart(false); ok(!calls.length, 'without ensureSink nothing is touched');
  console.log(`linux-output: ${n - bad}/${n} ${bad ? 'NO' : 'ok'}`); fs.rmSync(process.env.ROOMCURVE_DATA_DIR, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
})().catch(e => { console.log(e); process.exit(1); });
