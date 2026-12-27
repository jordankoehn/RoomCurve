let PARI = null;
// RoomCurve - controlli automatici: formule dei filtri, configurazione del motore e traduzione per CamillaDSP.
// Uso: node test/run.js   (scrive anche test/out/*.yml, che la verifica su GitHub controlla con il vero camilladsp)
const fs = require('fs'), path = require('path');
const DSP = require('../app/dsp.js'), CC = require('../app/camilla.js'), AICore = require('../app/ai-core.js');
const AIPrompt = require('../app/ai-prompt.js');
const AIOllama = require('../app/ai-ollama.js');
require('./signal-flow.js');
require('./sub-debole.js');
require('./speaker-eq.js');
require('./health.js');
require('./sub-bench.js');
require('./loudness-ab.js');
require('./rumore.js');
require('./art-matrix.js');
require('./xover-opt.js');
require('./xover-budget.js');
require('./xover-details.js');
require('./xover-worker.js');
require('./headroom.js');
console.log(require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, 'bassi-coordinati.js')], { encoding: 'utf8' }).trim());
require('./macros.js');
let fail = 0, n = 0;
const ok = (c, msg) => { n++; if (!c) { fail++; console.log('  NO  ' + msg); } };
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg}: ${a.toFixed(4)} invece di ${b} (±${tol})`);
const fsr = 48000, BW = DSP.BW_DB;
const dbAt = (peq, f) => DSP.peqResponse(peq, [f], fsr)[0];

console.log('1) Formule dei biquad');
near(dbAt([{ type: 'peaking', f: 1000, g: -6, q: 2 }], 1000), -6, 0.01, 'peaking -6 dB al centro');
near(dbAt([{ type: 'peaking', f: 63, g: 4.5, q: 5 }], 63), 4.5, 0.01, 'peaking +4.5 dB a 63 Hz');
near(dbAt([{ type: 'peaking', f: 1000, g: -6, q: 2 }], 100), 0, 0.05, 'peaking lontano dal centro');
near(dbAt([{ type: 'lowshelf', f: 100, g: 6 }], 10), 6, 0.05, 'lowshelf in basso');
near(dbAt([{ type: 'lowshelf', f: 100, g: 6 }], 100), 3, 0.05, 'lowshelf a metà guadagno sulla frequenza');
near(dbAt([{ type: 'highshelf', f: 5000, g: -4 }], 20000), -4, 0.2, 'highshelf in alto');
near(dbAt([{ type: 'lowpass', f: 1000, q: BW }], 1000), -3.01, 0.02, 'passa-basso Butterworth -3 dB');
near(dbAt([{ type: 'highpass', f: 80, q: BW }], 80), -3.01, 0.02, 'passa-alto Butterworth -3 dB');
const lr = t => [{ type: t, f: 80, q: BW }, { type: t, f: 80, q: BW }];
near(dbAt(lr('lowpass'), 80), -6.02, 0.02, 'Linkwitz-Riley 4 a -6 dB sull\'incrocio');
// LR4: passa-alto + passa-basso sommati = risposta piatta (stessa fase)
for (const f of [20, 50, 80, 120, 300]) {
  const h = t => { let re = 1, im = 0; for (const q of lr(t)) { const [a, b] = DSP.biquadH(DSP.biquadCoefs(q.type, q.f, q.q, 0, fsr), f, fsr); const r = re * a - im * b; im = re * b + im * a; re = r; } return [re, im]; };
  const [a, b] = h('lowpass'), [c, d] = h('highpass');
  near(10 * Math.log10((a + c) ** 2 + (b + d) ** 2), 0, 0.01, `LR4 somma piatta a ${f} Hz`);
}

console.log('2) Configurazione del motore');
const preset = {
  name: 'Prova', upmix: 'off', night: false, bm: { on: true, xover: 80, subGain: -3, lfeLpf: 120 }, limiter: { on: true, ceil: -1 },
  ch: [
    { gain: -1.5, delay: 2.4, peq: [{ type: 'peaking', f: 63, g: -5, q: 4 }, { type: 'highshelf', f: 8000, g: -1 }] },
    { gain: -2, delay: 1.1, inv: true, peq: [{ type: 'peaking', f: 120, g: -3, q: 3 }] },
    { gain: 0, delay: 3.0, xo: 'large', peq: [] },
    { gain: 4, delay: 0, peq: [{ type: 'peaking', f: 40, g: -6, q: 6 }] },
    { gain: -4, delay: 0, xo: 90 }, { gain: -4, delay: 0, xo: 90 }, {}, {}
  ]
};
const cfg = DSP.engineConfig(preset, { layout: '5.1', fs: fsr });
ok(cfg.Layout === 6 && cfg.BmOn, 'layout 5.1 con gestione bassi');
ok(cfg.Ch[1].Gain < 0, 'polarità invertita = guadagno negativo');
ok(cfg.Ch[6].Gain === 0 && cfg.Ch[7].Gain === 0, 'canali non usati spenti');
ok(cfg.Ch[4].BmHp && cfg.Ch[4].BmHp.length === 2, 'incrocio personale del surround (LR4)');
ok(cfg.Ch[2].Large === true, 'centrale "grande"');
ok(JSON.stringify(cfg.Ch[0].Peq[0]) === JSON.stringify(DSP.biquadCoefs('peaking', 63, 4, -5, fsr)), 'PEQ del motore = formula di dsp.js');

// EQ del rumore rosa: si aggiunge ai filtri del canale, nel motore e quindi anche in CamillaDSP
const pg = DSP.engineConfig({ ...preset, ch: [{ ...preset.ch[0], geq: { q: 3, b: [[1000, -4], [2000, 2.5], [4000, 0.02]] } }, ...preset.ch.slice(1)] }, { layout: '5.1', fs: fsr });
ok(pg.Ch[0].Peq.length === cfg.Ch[0].Peq.length + 2, 'EQ rumore rosa aggiunta ai filtri (bande quasi a zero saltate)');
near(DSP.peqResponse(DSP.geqFilters({ geq: { q: 3, b: [[1000, -4]] } }), [1000], fsr)[0], -4, 0.01, 'banda EQ rumore rosa a 1 kHz');
console.log('3) Traduzione per CamillaDSP');
const out = path.join(__dirname, 'out'); fs.mkdirSync(out, { recursive: true });
function check(name, conf) {
  const mx = conf.mixers, fl = conf.filters;
  let chans = conf.devices.capture.channels;
  for (const st of conf.pipeline) {
    if (st.type === 'Mixer') {
      const m = mx[st.name]; ok(!!m, `${name}: mixer ${st.name} esiste`); if (!m) continue;
      ok(m.channels.in === chans, `${name}: ${st.name} riceve ${chans} canali (dice ${m.channels.in})`);
      const dests = m.mapping.map(x => x.dest); ok(new Set(dests).size === dests.length, `${name}: ${st.name} uscite non ripetute`);
      for (const mp of m.mapping) { ok(mp.dest < m.channels.out, `${name}: ${st.name} uscita ${mp.dest} valida`);
        const srcs = mp.sources.map(x => x.channel); ok(new Set(srcs).size === srcs.length, `${name}: ${st.name} sorgenti non ripetute`);
        ok(srcs.every(c => c >= 0 && c < m.channels.in), `${name}: ${st.name} sorgenti valide`); }
      chans = m.channels.out;
    } else if (st.type === 'Filter') {
      for (const f of st.names) ok(!!fl[f], `${name}: filtro ${f} esiste`);
      ok(st.channels.every(c => c >= 0 && c < chans), `${name}: canali del filtro validi`);
    } else if (st.type === 'Processor') ok(!!conf.processors[st.name], `${name}: processore ${st.name}`);
  }
  ok(chans === conf.devices.playback.channels, `${name}: l'uscita ha ${conf.devices.playback.channels} canali`);
  for (const [k, f] of Object.entries(fl)) if (f.type === 'Biquad') { const p = f.parameters; ok(Math.abs(p.a2) < 1 && Math.abs(p.a1) < 1 + p.a2, `${name}: ${k} stabile`); }
  fs.writeFileSync(path.join(out, name + '.yml'), CC.toYaml(conf, 'test ' + name));
  // copia per "camilladsp --check" su qualsiasi sistema: stessi filtri, ingresso e uscita da file
  const chk = JSON.parse(JSON.stringify(conf));
  chk.devices = { samplerate: conf.devices.samplerate, chunksize: conf.devices.chunksize,
    capture: { type: 'Stdin', channels: conf.devices.capture.channels, format: 'F32_LE' }, playback: { type: 'Stdout', channels: conf.devices.playback.channels, format: 'F32_LE' } };
  fs.mkdirSync(path.join(out, 'check'), { recursive: true });
  fs.writeFileSync(path.join(out, 'check', name + '.yml'), CC.toYaml(chk, 'check ' + name));
}
const linux = CC.PRESETS.linux;
const base = { samplerate: fsr, chunksize: 1024, capture: { type: 'Pulse', device: 'roomcurve.monitor', channels: 8 }, playback: { type: 'Pulse', device: 'alsa_output.usb-XMOS-00.analog-surround-71', channels: 8 }, inOrder: linux.inOrder, outOrder: linux.outOrder };
const cfgSup = DSP.engineConfig({ ...preset, bassSup: [{ ch: 0, gainDb: -6, inv: true, delayMs: 4.2, hp: 40 }, { ch: 4, gainDb: -3, inv: false, delayMs: 0, hp: 40 }],
  subs: { n: 3, list: [{ out: 4, gainDb: -1.5, delayMs: 6.3, inv: true }, { out: 5, gainDb: 0, delayMs: 2.1, inv: false }] }, subOwn: 3.5 }, { layout: '5.1', fs: fsr });
ok(cfgSup.SubOut.length === 2 && cfgSup.SubOut[0][1] === 8 && cfgSup.Sup.length === 4, 'sub in più nella configurazione del motore');
const cfgMeasSub = DSP.engineConfig({ ...preset, subs: { n: 2, list: [{ out: 4 }] } }, { layout: '5.1', fs: fsr, dspOn: false, bypassSub: 8 });
const cms = CC.build(cfgMeasSub, { samplerate: fsr, capture: { type: 'Pulse', channels: 8 }, playback: { type: 'Pulse', channels: 8 }, inOrder: 'wav', outOrder: 'wav' });
ok(cms.mixers.rc_uscita.mapping.find(m => m.dest === 4).sources[0].channel === 3 && !cms.mixers.rc_uscita.mapping.find(m => m.dest === 3), 'misura di un sub in più: LFE solo su quel sub');
check('misura-sub2', cms);
ok(cfgSup.Sup.length === 4 && cfgSup.Sup[0].Gain < 0, 'bassi attivi nella configurazione del motore');
check('pulse-51-bassi-attivi', CC.build(cfgSup, { samplerate: fsr, chunksize: 1024, capture: { type: 'Pulse', device: 'roomcurve.monitor', channels: 8 }, playback: { type: 'Pulse', device: 'x', channels: 8 }, inOrder: 'wav', outOrder: 'wav' }));
// bassi per canale con CamillaDSP: un FIR a piena frequenza per coppia canale -> cassa, sommato dopo la catena della cassa
{
  const pa = { ...preset, bm: { ...preset.bm, on: true }, subs: { n: 2, list: [{ out: 6, gainDb: 0, delayMs: 0, inv: false }] },
    artch: { fs: fsr, dec: 32, latMs: 45.33, taps: { 0: { 3: [0.5, 0.2, -0.1], 8: [0.4] }, 1: { 3: [0.5] }, 3: { 3: [1], 8: [0.8], 0: [0.1] } } } };
  const ca = DSP.engineConfig(pa, { layout: '5.1', fs: fsr, art: true });
  const files = {}; const artFirPath = (j, s) => { const t = ca.Art.Taps[j] && ca.Art.Taps[j][s]; if (!t) return null; const f = path.join(out, 'check', `art-${j}-${s}.wav`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(CC.wavF32(DSP.artFullFir(t, 32), fsr))); files[j + '_' + s] = f; return f; };
  const cc = CC.build(ca, { ...base, playback: { ...base.playback, channels: 8 }, artFirPath });
  ok(cc.mixers.rc_art_copie && cc.mixers.rc_art_somma, 'CamillaDSP: bassi per canale con le copie e la somma');
  ok(cc.mixers.rc_art_somma.channels.out === 13 && cc.mixers.rc_art_somma.mapping.find(m => m.dest === 8), 'CamillaDSP: il sub in più riceve i bassi per canale');
  ok(!cc.mixers.rc_copie_bassi.mapping.find(m => m.dest === 3), 'CamillaDSP: il sub non prende più la somma dei bassi');
  ok(Object.keys(files).length === 6, 'CamillaDSP: un FIR per ogni coppia (6)');
  check('pulse-51-bassi-per-canale', cc);
  // lo stesso filtro a piena frequenza suona come il motore (che lavora a 1500 Hz): seno a 60 Hz, stesso livello e stesso tempo
  const t = [0.5, 0.2, -0.1, 0, 0.3], N = 48000, x = new Float64Array(N); for (let i = 0; i < N; i++) x[i] = Math.sin(2 * Math.PI * 60 * i / fsr);
  const a = new DSP.ArtProc(32, { 0: { 3: t } }, 13).process([x], N)[3], h = DSP.artFullFir(t, 32);
  let e = 0, d = 0; for (let i = 30000; i < N; i++) { let y = 0; for (let m = 0; m < h.length; m++) if (h[m]) y += h[m] * x[i - m]; d += (y - a[i]) ** 2; e += a[i] ** 2; }
  ok(10 * Math.log10(d / e) < -40, 'bassi per canale: CamillaDSP e motore di Windows danno lo stesso risultato (' + (10 * Math.log10(d / e)).toFixed(0) + ' dB di differenza)');
}
const conf51 = CC.build(cfg, base);
check('pulse-51', conf51);
// i coefficienti nel file sono quelli del motore di Windows
const pk = conf51.filters.rc_L_peq1.parameters, c0 = cfg.Ch[0].Peq[0];
ok(pk.b0 === c0[0] && pk.b1 === c0[1] && pk.b2 === c0[2] && pk.a1 === c0[4] && pk.a2 === c0[5], 'CamillaDSP usa gli stessi coefficienti del motore');
ok(conf51.mixers.rc_somma_sub.mapping[3].sources.length === 1 + 4, 'sub = LFE + L, R, Ls, Rs (centrale grande escluso)');
ok(conf51.filters.rc_R_livello.parameters.inverted === true, 'polarità invertita sul destro');
// uscita 8 canali standard: Ls (4) va in posizione 6 (SL)
ok(conf51.mixers.rc_uscita.mapping.find(m => m.dest === 6).sources[0].channel === 4, 'Ls sulla posizione SL della scheda 7.1');

const cfg71 = DSP.engineConfig({ ...preset, upmix: 'on', night: true }, { layout: '7.1', fs: fsr });
check('alsa-71-upmix-notte', CC.build(cfg71, { ...base, capture: { type: 'Alsa', device: 'hw:Loopback,1,0', channels: 8 }, playback: { type: 'Alsa', device: 'hw:0,0', channels: 8 }, inOrder: 'alsa', outOrder: 'alsa' }));
{ const c5 = DSP.engineConfig({ ...preset, upmix: 'on' }, { layout: '5.1', fs: fsr }), up = c5.MatUp;
  ok(up[0][0] === 1 && up[1][1] === 1 && up[4][0] === 1 && up[5][1] === 1 && up[2][0] === 0.595 && up[2][1] === 0.595, 'All Channels 5.1: frontali e surround a 0 dB, centrale 0,595*(L+R)');
  // livelli misurati: voce mono +1,5 dB sul centrale, stereo largo scorrelato -1,5 dB (con /2 era 0/-3 dB)
  near(20 * Math.log10(up[2][0] + up[2][1]), 1.51, 0.02, 'All Channels centrale, voce mono');
  near(20 * Math.log10(Math.hypot(up[2][0], up[2][1])), -1.51, 0.02, 'All Channels centrale, stereo scorrelato pari RMS');
  ok(c5.UpAdaptive === false && c5.UpPost.length === 0 && c5.UpDelayMs.every(d => d === 0), 'All Channels: niente estrazione adattiva, filtri o ritardi sui surround');
  const c7 = DSP.engineConfig({ ...preset, upmix: 'auto' }, { layout: '7.1', fs: fsr }), up7 = c7.MatUp, fill7 = c7.MatFill;
  ok(up7[6][0] === 1 && up7[7][1] === 1, 'All Channels 7.1: anche i posteriori allo stesso livello; vecchio valore salvato auto continua a funzionare');
  ok(fill7[0][0] === 1 && fill7[2][2] === 1 && fill7[3][3] === 1 && fill7[4][4] === 1 && fill7[6][4] === 1 && fill7[7][5] === 1 && fill7[6][6] === 0 && fill7[7][7] === 0,
     'All Channels film 5.1 su 7.1: nativi a 0 dB, posteriori = surround allo stesso livello');
  // senza sub: l'LFE va a tutte le casse anche con All Channels (prima spariva)
  const cns = DSP.engineConfig({ ...preset, upmix: 'auto', noSub: true }, { layout: '7.1', fs: fsr });
  ok([0, 1, 2, 4, 5, 6, 7].every(k => cns.MatUp[k][3] > 0 && cns.MatUp[k][3] === cns.MatPass[k][3] && cns.MatFill[k][3] === cns.MatPass[k][3]),
     'All Channels senza sub: LFE su tutte le casse come nel passante');
  // rilevamento automatico CamillaDSP, stessa logica di Windows
  const det = { stereoMs: 0, fillMs: 0, mode: 'native' };
  for (let i = 0; i < 19; i++) CC.detectAllChannels(det, [0.5, 0.5, 0, 0, 0, 0, 0, 0], 100, 8);
  ok(det.mode === 'native', 'rilevamento: stereo da meno di 2 s, ancora nativo');
  CC.detectAllChannels(det, [0.5, 0.5, 0, 0, 0, 0, 0, 0], 100, 8);
  ok(det.mode === 'stereo', 'rilevamento: stereo da 2 s -> All Channels');
  CC.detectAllChannels(det, [0.5, 0.5, 0.4, 0.1, 0.3, 0.3, 0, 0], 100, 8);
  ok(det.mode === 'native', 'rilevamento: film 5.1, subito fuori dallo stereo');
  for (let i = 0; i < 20; i++) CC.detectAllChannels(det, [0.5, 0.5, 0.4, 0.1, 0.3, 0.3, 0, 0], 100, 8);
  ok(det.mode === 'fill', 'rilevamento: 5.1 su 7.1 da 2 s -> posteriori riempiti');
  CC.detectAllChannels(det, [0.5, 0.5, 0.4, 0.1, 0.3, 0.3, 0.2, 0.2], 100, 8);
  ok(det.mode === 'native', 'rilevamento: posteriori veri -> nativo');
  const det51 = { stereoMs: 0, fillMs: 0, mode: 'native' };
  for (let i = 0; i < 30; i++) CC.detectAllChannels(det51, [0.5, 0.5, 0.4, 0.1, 0.3, 0.3, 0, 0], 100, 6);
  ok(det51.mode === 'native', 'rilevamento: film 5.1 su impianto 5.1 resta nativo');
  // CamillaDSP con matrice di riempimento
  const cf = CC.build({ ...c7, Upmix: 'fill' }, { ...base, playback: { ...base.playback, channels: 8 } });
  const srcOf = d => (cf.mixers.rc_ingresso.mapping.find(m => m.dest === d) || { sources: [] }).sources;
  ok(srcOf(6).length === 1 && srcOf(6)[0].gain === 1 && srcOf(7).length === 1 && srcOf(7)[0].gain === 1,
     'CamillaDSP riempimento: posteriori a 0 dB dai surround');
  // margine automatico: picco del centrale All Channels coperto
  const prH = DSP.defPreset(); prH.upmix = 'auto'; prH.limiter.auto = true;
  ok(DSP.headroomDb(prH, { layout: '5.1', fs: fsr }) === 2, 'margine: picco centrale All Channels +1,5 dB coperto (2 dB a passi di 0,5)');
  const prH2 = DSP.defPreset(); prH2.upmix = 'off';
  ok(DSP.headroomDb(prH2, { layout: '5.1', fs: fsr }) === 0, 'margine: All Channels spento, nessun abbassamento'); }
const cfgOff = DSP.engineConfig(preset, { layout: '5.1', fs: fsr, dspOn: false });
const ccOff = CC.build(cfgOff, { ...base, capture: { type: 'CoreAudio', device: 'BlackHole 16ch', channels: 8 }, playback: { type: 'CoreAudio', device: 'USB Audio', channels: 6 } });
ok(cfgOff.Bypass, 'DSP spento imposta il bypass');
ok(Object.keys(ccOff.filters).length === 0, 'CamillaDSP in bypass non riceve filtri attivi');
check('coreaudio-passante', ccOff);
const cfg20 = DSP.engineConfig({ ...preset, bm: { on: false } }, { layout: '2.0', fs: fsr });
check('wasapi-stereo', CC.build(cfg20, { ...base, capture: { type: 'Wasapi', device: 'CABLE Output (VB-Audio Virtual Cable)', channels: 8 }, playback: { type: 'Wasapi', device: 'Speakers', channels: 2 } }));
// con FIR
const fir = new Float32Array(4096); fir[0] = 1;
fs.writeFileSync(path.join(out, 'fir-L.wav'), Buffer.from(CC.wavF32(fir, fsr)));
const cfgF = DSP.engineConfig({ ...preset }, { layout: '5.1', fs: fsr, firB64: [Buffer.from(fir.buffer).toString('base64')] });
check('pulse-fir', CC.build(cfgF, { ...base, firPath: k => k === 0 ? path.join(out, 'fir-L.wav') : null }));

// prova d'ascolto per la verifica su GitHub: un impulso passa dal vero camilladsp e test/compare.js
// controlla che esca uguale al calcolo fatto qui con le stesse formule (vedi .github/workflows/ci.yml)
const N = 24000, imp = new Float32Array(N * 8); for (let c = 0; c < 8; c++) imp[c] = 0.25;
fs.writeFileSync(path.join(out, 'impulso.raw'), Buffer.from(imp.buffer));
const rend = JSON.parse(JSON.stringify(CC.build(cfgSup, base)));
rend.devices = { samplerate: fsr, chunksize: 1024, capture: { type: 'RawFile', filename: path.join(out, 'impulso.raw'), channels: 8, format: 'F32_LE' },
  playback: { type: 'File', filename: path.join(out, 'uscita.raw'), channels: 8, format: 'F32_LE' } };
fs.writeFileSync(path.join(out, 'ascolto.yml'), CC.toYaml(rend, 'impulso attraverso camilladsp'));
fs.writeFileSync(path.join(out, 'ascolto-cfg.json'), JSON.stringify(cfgSup));


// controllo dei collegamenti: stanza finta con casse in posizione nota, microfono al posto e poi 40 cm a sinistra
{
  const CAL = require('../app/calmath.js'), G = CAL.GRID;
  const SPK = { 0: [-1.5, -2.6], 1: [1.5, -2.6], 2: [0, -2.8], 3: [1.2, -2.8], 4: [-2, 0.4], 5: [2, 0.4] };
  const full = G.map(f => f < 40 ? -12 : f > 16000 ? -6 : 0), sub = G.map(f => f < 120 ? 0 : -24 * Math.log2(f / 120));
  const meas = (mx, swap) => { const o = {}; for (const k of [0, 1, 2, 3, 4, 5]) { const [x, y] = SPK[k]; o[k] = { arr: Math.hypot(x - mx, y) / 343 + 0.17, mag: (k === 3 ? sub : full).map(v => v - 20), snr: 50 }; }
    if (swap) { const t = o[swap[0]]; o[swap[0]] = o[swap[1]]; o[swap[1]] = t; } return o; };
  const chs = [0, 1, 2, 3, 4, 5];
  let r = CAL.checkConn(meas(0), meas(-0.4), chs);
  ok(r.ok && !r.items.length && r.pairs.every(p => p.res === 'ok'), 'collegamenti giusti: nessun avviso ' + JSON.stringify(r.items));
  r = CAL.checkConn(meas(0, [0, 1]), meas(-0.4, [0, 1]), chs);
  ok(!r.ok && r.items.some(x => x.code === 'swapped' && x.k === 0 && x.k2 === 1) && !r.items.some(x => x.k === 4), 'L e R scambiati: trovati, Ls/Rs giusti');
  r = CAL.checkConn(meas(0), meas(0.4), chs);
  ok(r.mirrored && r.items.some(x => x.code === 'mirrored') && r.ok, 'microfono spostato a destra: avviso, non errore dei cavi');
  r = CAL.checkConn(meas(0, [2, 3]), meas(-0.4, [2, 3]), chs);
  ok(r.items.some(x => x.code === 'fullrange-on-lfe') && r.items.some(x => x.code === 'sub-on-center'), 'centrale e sub scambiati: trovati');
  // il sub non fa alti: lì resta il rumore della stanza, che non deve passare per una cassa (segnalazione del 26 dicembre: cavi giusti, avviso falso)
  { const fs = 48000, N = Math.round(fs * 0.4); let sd = 5; const rnd = () => (sd = sd * 16807 % 2147483647) / 2147483647 - 0.5;
    const ir = (hi, nz) => { const x = new Float32Array(N); for (let i = 0; i < N; i++) { const t = (i - 960) / fs; x[i] = rnd() * nz + (t < 0 ? 0 : Math.sin(2 * Math.PI * 60 * t) * Math.exp(-t * 12) * 0.5 + (hi && t < 0.15 ? rnd() * Math.exp(-t * 40) * hi : 0)); } x[960] += hi ? 1 : 0; return x; };
    const mk = (lfeHi, cHi, nz) => { const o = meas(0); for (const k of chs) { const h = k === 3 ? lfeHi : k === 2 ? cHi : 1; o[k].ir = ir(h, nz); o[k].mag = h || nz > 0.01 ? G.map(() => -20) : sub; } return o; }, code = o => CAL.checkConn(o, null, chs, { fs }).items.map(x => x.code).filter(c => /lfe|center/.test(c)).sort().join();
    ok(code(mk(0, 1, 0.05)) === '', 'sub giusto con il rumore della stanza negli alti: nessun avviso');
    ok(code(mk(1, 0, 0.05)) === 'fullrange-on-lfe,sub-on-center', 'centrale e sub scambiati davvero, anche con il rumore: trovati');
    ok(code(mk(1, 1, 0.05)) === 'highs-on-lfe', 'il sub fa anche gli alti ma il centrale suona bene: non dice «scambiati»');
  }
  const q = meas(0); q[5].snr = 6; r = CAL.checkConn(q, meas(-0.4), chs);
  ok(r.items.some(x => x.code === 'silent' && x.k === 5) && !r.pairs.some(p => p.l === 4), 'Rs che non suona: trovato, la coppia surround non viene giudicata');
  const w = meas(0); w[2].mag = w[2].mag.map(v => v - 14); r = CAL.checkConn(w, null, chs);
  ok(r.items.some(x => x.code === 'quiet' && x.k === 2 && x.v === 14), 'centrale 14 dB più piano: trovato');
  r = CAL.checkConn(meas(0), meas(-0.4), [0, 1]);
  ok(r.ok && r.pairs.length === 1, 'impianto 2.0: solo la coppia L/R');
  r = CAL.checkConn(meas(0, [0, 1]), meas(-0.4, [0, 1]), [0, 1]);
  ok(r.items.some(x => x.code === 'swapped-or-mirrored'), '2.0 al contrario: chiede di ricontrollare il microfono prima dei cavi');

  // risultato in parole: una correzione che porta la misura sull'obiettivo alza il voto
  const tg = G.map(() => 0), bumpy = G.map(f => 6 * Math.sin(Math.log(f) * 5) + (f < 150 ? 8 * Math.sin(f / 9) : 0));
  const Rx = { ch: { 0: { meas: bumpy, target: tg, pred: bumpy.map(v => v * 0.15), range: [30, 16000], trim: -2, delay: 1.2 }, 1: { meas: bumpy, target: tg, pred: bumpy.map(v => v * 0.15), range: [30, 16000], trim: 0, delay: 0 },
    3: { meas: bumpy, target: tg, pred: bumpy.map(v => v * 0.2), range: [15, 160], trim: 3, delay: 4 } } };
  const sm = CAL.summary(Rx);
  ok(sm.scoreAfter > sm.scoreBefore + 20 && sm.accAfter < sm.accBefore / 3 && sm.bassAfter < sm.bassBefore / 2 && sm.n === 3 && sm.maxDelay === 4, 'riassunto: voto e numeri migliorano ' + JSON.stringify(sm));
}

// posizione delle casse, consigli per la stanza, manopola cinema
{
  const CAL = require('../app/calmath.js'), G = CAL.GRID;
  const pos = { 0: [-1.4, -2.6], 1: [1.4, -2.6], 2: [0, -2.8], 3: [1.2, -2.8], 4: [-2.6, 0.2], 5: [2.6, 0.2] };
  const m = (mx, off) => { const o = {}; for (const k in pos) { const [x, y] = pos[k]; o[k] = { arr: Math.hypot(x - mx, y) / 343 + off, snr: 50 }; } return o; };
  const a = CAL.speakerAngles(m(0, 0.17), m(-0.4, 0.19), [0, 1, 2, 3, 4, 5], 0.4);
  const exp = k => Math.atan2(pos[k][0], -pos[k][1]) * 180 / Math.PI;
  ok(Math.abs(a[0].deg - exp(0)) < 4 && Math.abs(a[1].deg - exp(1)) < 4, 'angoli dei frontali: ' + a[0].deg + '/' + a[1].deg + ' attesi ' + exp(0).toFixed(0) + '/' + exp(1).toFixed(0));
  ok(Math.abs(a[4].sin) > 0.85 && Math.abs(a[5].sin) > 0.85, 'surround di lato riconosciuti');
  const adv = CAL.placementAdvice(a, '5.1');
  ok(adv.filter(x => x.code === 'front').every(x => x.sev === 'ok') && adv.filter(x => x.code === 'side').every(x => x.sev === 'ok'), 'disposizione standard: nessun avviso');
  const narrow = { ...pos, 0: [-0.5, -2.6], 1: [0.5, -2.6] }; const m2 = (mx, off) => { const o = {}; for (const k in narrow) { const [x, y] = narrow[k]; o[k] = { arr: Math.hypot(x - mx, y) / 343 + off, snr: 50 }; } return o; };
  ok(CAL.placementAdvice(CAL.speakerAngles(m2(0, 0), m2(-0.4, 0.01), [0, 1, 2, 4, 5], 0.4), '5.1').some(x => x.code === 'front' && x.sev === 'warn'), 'frontali troppo strette: avviso');

  const tg = G.map(() => 0), meas = G.map(f => Math.max(0, 12 - 3 * Math.abs(f - 45)) - Math.max(0, 14 - 3 * Math.abs(f - 80)));
  const R = { ch: { 3: { meas, target: tg, pred: meas.map(v => v > 0 ? v * 0.2 : v), range: [15, 160] } } };
  const ra = CAL.roomAdvice(R, { l: 3.8, w: 3.1, h: 2.6 });
  const pk = ra.find(x => x.code === 'peak'), dp = ra.find(x => x.code === 'dip');
  ok(pk && Math.abs(pk.f - 45) < 3 && pk.mode && pk.mode.key === 'l', 'rimbombo a 45 Hz legato alla lunghezza di 3.8 m ' + JSON.stringify(pk));
  ok(dp && Math.abs(dp.f - 80) < 3, 'buco a 80 Hz che la correzione non riempie');
  ok(CAL.roomAdvice({ ch: { 3: { meas: tg, target: tg, pred: tg } } }).some(x => x.code === 'fine'), 'stanza senza problemi: nessun allarme');

  ok(CAL.faderOf(0) === 7 && CAL.faderOf(-10) === 4 && CAL.faderOf(-30) === 3 && CAL.faderOf(10) === 10 && Math.abs(CAL.dbOfFader(5.5) + 5) < 1e-9, 'manopola cinema: 7.0 = riferimento, 4.0 = −10 dB, 3.0 = −30 dB');
  ok(Math.abs(CAL.splOf(-30, -0.7) - 64.7) < 1e-9, 'livello SPL dal Sens Factor del microfono');
  { // taratura a 85 dB: due casse a 80 e 81 dB veri, Sens Factor +2 dB, volume del programma a 0 dB
    const rms = { 0: 80 - 94 + 2, 1: 81 - 94 + 2 }, q = CAL.refLevel(rms, 2, 0, false), low = CAL.refLevel({ 0: rms[0] - 28, 1: rms[1] - 28 }, 2, 0, false);
    ok(q.state === 'ok' && q.vol === 4.5 && q.spl[0] === 80 && q.spl[1] === 81, 'taratura 85 dB: microfono al 100%, 7.0 = +4,5 dB');
    ok(low.state === 'mic', 'taratura 85 dB: microfono abbassato di 28 dB → lettura scartata, nessun invito ad alzare l\'amplificatore');
    ok(CAL.refLevel({ 0: rms[0] - 28, 1: rms[1] - 28 }, 2 - 28, 0, true).vol === 4.5, 'taratura 85 dB: con il fonometro il risultato è giusto anche con il microfono abbassato');
    ok(CAL.refLevel({ 0: rms[0] - 20 }, 2, 0, true).state === 'amp', 'taratura 85 dB: impianto davvero debole (letto con il fonometro) → avviso sull\'amplificatore');
    const cap = CAL.refLevel({ 0: rms[0] - 10, 1: rms[1] - 10 }, 2, -10, false); ok(cap.vol === 4.5 && cap.spl[0] === 80, 'taratura 85 dB: con il volume massimo limitato a −10 dB il riferimento non si sposta');
    const rd = x => require('fs').readFileSync(require('path').join(__dirname, '../app/' + x), 'utf8'), U = rd('calui.js'), en = rd('i18n.js'), de = rd('i18n-de.js');
    const i0 = U.indexOf('function refDone('), body = U.slice(i0, U.indexOf('\n// con il fonometro', i0));
    ok(i0 > 0 && body.indexOf("r.state==='mic'") > 0 && body.indexOf("r.state==='mic'") < body.indexOf('D.ref='), 'taratura 85 dB: una lettura non credibile non viene salvata');
    ok(/REF\.meter\.vol0=A\.D\.vol;A\.D\.vol=0/.test(U) && /A\.D\.vol=REF\.meter\.vol0/.test(U), 'taratura 85 dB: dopo il fonometro torna il volume di prima');
    ok(/if\(REF\.meter&&REF\.meter\.vol0!=null\)await refMeterEnd\(\);[^\n]*\n const D=A\.D,vol0=D\.vol/.test(U.replace(/\r/g,'')) && /hashchange',\(\)=>\{if\(REF\.meter/.test(U), 'taratura 85 dB: rifare la taratura o cambiare pagina durante il fonometro rimette il volume di prima');
    ok(['Il microfono legge un livello', 'Livelli letti dal file del microfono', 'Usata l\'ultima lettura del fonometro'].every(k => en.includes('"' + k) && de.includes('"' + k)), 'taratura 85 dB: testi nuovi tradotti');
  }
}

// senza subwoofer: LFE su tutte le casse, sub muto, niente gestione dei bassi; con la spunta tolta le casse restano a gamma intera
{
  const DSP = require('../app/dsp.js');
  const p = DSP.defPreset('x'); p.noSub = true; p.bm.on = true;
  const c = DSP.engineConfig(p, { layout: '5.1' }), M = [0, 1, 2, 4, 5];
  const g = c.MatPass[0][3], exp = Math.pow(10, (10 - 20 * Math.log10(5)) / 20);
  ok(M.every(k => Math.abs(c.MatPass[k][3] - exp) < 1e-9) && c.MatPass[3].every(v => v === 0) && c.Ch[3].Gain === 0 && !c.BmOn, 'senza sub: LFE a tutte e 5 le casse (' + (20 * Math.log10(g)).toFixed(1) + ' dB ciascuna), sub muto, bassi non tagliati');
  const c7 = DSP.engineConfig(p, { layout: '7.1' });
  ok([0, 1, 2, 4, 5, 6, 7].every(k => c7.MatPass[k][3] > 0), 'senza sub in 7.1: anche le posteriori ricevono l\'LFE');
  const q = DSP.defPreset('y'); q.bm.on = false; const d = DSP.engineConfig(q, { layout: '5.1' });
  ok(!d.BmOn && d.MatPass[3][3] === 1 && d.Ch[3].Gain !== 0, 'con il sub e la spunta tolta: casse a gamma intera, LFE al sub');
  const d2 = DSP.engineConfig(DSP.defPreset('z'), { layout: '5.1' });
  ok(d2.MatPass[0][3] === 0, 'con il sub: l\'LFE non va alle casse');
}

// 3.3: ricerca dell'incrocio, polarità, bassi MIMO, FIR delle casse di supporto nei motori
{
  const DSP = require('../app/dsp.js'), CAL = require('../app/calmath.js'), CC = require('../app/camilla.js'), fs = 48000;
  // stanza finta: impulso con ritardo e due risonanze che cambiano da punto a punto
  const mk = (delayMs, sign, modes) => { const n = Math.round(fs * 0.5), h = new Float32Array(n), d = Math.round(delayMs * fs / 1000);
    for (let i = 0; i < 40; i++) h[d + i] += sign * Math.exp(-i / 6) * (1 - i / 40);
    for (const [f, a, tau] of modes) for (let i = d; i < n; i++) { const t = (i - d) / fs; h[i] += sign * a * Math.exp(-t / tau) * Math.sin(2 * Math.PI * f * t); }
    return h; };
  const pack = (h, arr) => { const r = CAL.response(h, fs, 0); return { re: r.re, im: r.im, mag: r.mag, arr, ir: CAL.irEnc(h) }; };
  const seats = [0.9, 0.5, 1.2, 0.3];
  const pos = seats.map((a, s) => ({ w: 1, sub: pack(mk(5, 1, [[45, 0.08 * a, 0.25], [70, 0.05, 0.15]]), 0.005), it: { 0: pack(mk(6 + s * 0.3, 1, [[45, 0.06, 0.25]]), 0.006), 1: pack(mk(6.5, 1, [[45, 0.05 * (1.5 - a), 0.25]]), 0.0065) } }));
  const art = { sup: [{ ch: 0, gainDb: -6, inv: false, delayMs: 1, hp: 40 }, { ch: 1, gainDb: -6, inv: false, delayMs: 1, hp: 40 }], own: 0 };
  const m = CAL.mimoRefine(pos, art, { fs, xover: 80, steps: [0.3] });
  ok(m && m.after.s <= m.before.s + 1e-9, `MIMO: il punteggio non peggiora mai (${m && m.before.s.toFixed(2)} -> ${m && m.after.s.toFixed(2)})`);
  ok(m && m.fir[0].length === 16384 && m.fir[0].every(Number.isFinite) && m.comb.length === 4, 'MIMO: FIR di 16384 punti per ogni cassa di supporto e risposta su ogni punto');
  { // la risposta dichiarata è quella dei FIR finiti (accorciati), non quella ideale: si ricalcola da capo dai campioni
    const H = (h, f) => { let a = 0, b = 0; const w = 2 * Math.PI * f / fs; for (let i = 0; i < h.length; i++) { a += h[i] * Math.cos(w * i); b -= h[i] * Math.sin(w * i); } return [a, b]; }, mul = (x, y) => [x[0] * y[0] - x[1] * y[1], x[0] * y[1] + x[1] * y[0]];
    const hp = DSP.biquadCoefs('highpass', 40, DSP.BW_DB, 0, fs), ix = CAL.GRID.map((f, i) => i).filter(i => CAL.GRID[i] >= 22 && CAL.GRID[i] <= 200 && i % 4 === 0); let worst = 0, top = 0;
    for (const i of ix) { const f = CAL.GRID[i], F = [0, 1].map(k => H(m.fir[k], f)), B = DSP.biquadH(hp, f, fs); top = Math.max(top, ...F.map(v => Math.hypot(...v)));
      pos.forEach((p, s) => { let v = [p.sub.re[i], p.sub.im[i]]; for (const k of [0, 1]) { const u = mul(mul([p.it[k].re[i], p.it[k].im[i]], B), F[k]); v = [v[0] + u[0], v[1] + u[1]]; } worst = Math.max(worst, Math.abs(20 * Math.log10(Math.hypot(...v)) - m.comb[s].mag[i])); }); }
    ok(worst < 0.1, `MIMO: la somma usata per l'EQ del sub è quella dei filtri veri (scarto massimo ${worst.toFixed(2)} dB)`);
    ok(20 * Math.log10(top) <= 6.2, `MIMO: nessuna cassa di supporto oltre +6 dB (${(20 * Math.log10(top)).toFixed(1)} dB)`);
    ok(!['ph', 'pc', 'ps'].some(k => k in globalThis), 'bassi coordinati: nessuna variabile lasciata globale');
  }
  // polarità: una cassa invertita su tutti i punti viene trovata
  const P2 = [0, 1, 2].map(() => ({ ch: Object.fromEntries([0, 1, 2, 4, 5].map(k => [k, { ir: CAL.irEnc(mk(4, k === 4 ? -1 : 1, [])) }])) }));
  const pol = CAL.polarityCheck(P2, [0, 1, 2, 3, 4, 5], fs);
  ok(pol.length === 1 && pol[0].k === 4 && pol[0].k2 === 5, 'polarità: coppia Ls/Rs con polarità opposta trovata ' + JSON.stringify(pol));
  { // strato B: C verso L+R e surround verso il fronte (dalle misure dei punti)
    const mkP = sg => [0, 1, 2].map(() => ({ ch: Object.fromEntries([0, 1, 2, 4, 5, 6, 7].map(k => [k, { ir: CAL.irEnc(mk(4, sg[k] || 1, [])) }])) }));
    const f1 = CAL.frontPhase(mkP({}), [0, 1, 2, 3, 4, 5, 6, 7], fs), c1 = f1.find(q => q.k === 2);
    ok(c1 && c1.n === 3 && !c1.inv && !c1.apply && Math.abs(c1.delta) < 0.03, 'strato B: centrale già in fase con L+R → nessun ritocco ' + JSON.stringify(c1));
    const f2 = CAL.frontPhase(mkP({ 2: -1, 4: -1 }), [0, 1, 2, 3, 4, 5, 6, 7], fs);
    ok(f2.find(q => q.k === 2).inv && !f2.find(q => q.k === 2).apply, 'strato B: centrale con polarità opposta → avviso, nessun ritocco del ritardo');
    ok(f2.find(q => q.k === 4).inv && !f2.find(q => q.k === 5).inv, 'strato B: surround con polarità opposta al fronte trovato (solo quello)');
    ok(CAL.frontPhase(mkP({}), [0, 2, 4], fs).length === 0, 'strato B: senza L e R non fa nulla');
    ok(f1.every(q => q.k !== 3), 'strato B: i sub non sono mai nel null/fase a 1 kHz');
    ok(/Math\.abs\(delta\) <= 0\.25 && spread <= 0\.15/.test(require('fs').readFileSync(require('path').join(__dirname, '../app/calmath.js'), 'utf8')), 'strato B: il centrale si ritocca al massimo di 0,25 ms e solo se i punti sono d\'accordo');
  }
  {
    // centrale diverso dalle frontali (woofer più piccolo, crossover diverso) ma collegato giusto: nessun falso allarme; invertito: trovato
    const ctr = sg => { const h = mk(4, sg, []), o = new Float32Array(h.length); for (let i = 0; i < h.length; i++) o[i] = 0.6 * h[i] + 0.4 * (h[i - 12] || 0); return o; };
    const P3 = sg => [0, 1, 2].map(() => ({ ch: { 0: { ir: CAL.irEnc(mk(4, 1, [])) }, 1: { ir: CAL.irEnc(mk(4, 1, [])) }, 2: { ir: CAL.irEnc(ctr(sg)) } } }));
    ok(CAL.polarityCheck(P3(1), [0, 1, 2], fs).length === 0, 'polarità: centrale diverso dalle frontali ma collegato giusto, nessun allarme');
    const p3 = CAL.polarityCheck(P3(-1), [0, 1, 2], fs);
    ok(p3.length === 1 && p3[0].k === 2 && p3[0].k2 == null, 'polarità: centrale invertito trovato confrontandolo con L e R');
    // sub: tra soluzioni quasi uguali vince il ritardo piccolo con la polarità normale
    const G = CAL.GRID, nb = (sg, dMs) => ({ re: G.map(f => sg * Math.exp(-0.5 * (Math.log2(f / 80) / 0.06) ** 2) * Math.cos(-2 * Math.PI * f * dMs / 1000)), im: G.map(f => sg * Math.exp(-0.5 * (Math.log2(f / 80) / 0.06) ** 2) * Math.sin(-2 * Math.PI * f * dMs / 1000)) });
    const a1 = CAL.alignSubMulti([{ main: nb(1, 0), sub: nb(1, 0), w: 1 }], { fs, xover: 80, bm: false });
    ok(!a1.invert && Math.abs(a1.delayMs) <= 0.3, `sub già allineato: polarità normale e ritardo ~0 (${a1.delayMs} ms${a1.invert ? ', invertito' : ''})`);
    const a2 = CAL.alignSubMulti([{ main: nb(1, 0), sub: nb(-1, 0), w: 1 }], { fs, xover: 80, bm: false });
    const a3 = CAL.alignSubMulti([{ main: nb(1, 0), sub: nb(1, 3.1), w: 1 }], { fs, xover: 80, bm: false });
    ok(!a3.invert, `sub a un quarto di periodo (due soluzioni quasi uguali): si sceglie la polarità normale (${a3.delayMs} ms${a3.alt ? ', scartata: ' + a3.alt.delayMs + ' ms invertito, ' + a3.alt.lossDb + ' dB' : ''})`);
    ok(a2.invert && Math.abs(a2.delayMs) <= 0.3, `sub collegato al contrario: si inverte invece di ritardarlo di mezzo periodo (${a2.delayMs} ms)`);
  }
  ok(CAL.polarityCheck([0, 1, 2].map(() => ({ ch: Object.fromEntries([0, 1, 2, 4, 5].map(k => [k, { ir: CAL.irEnc(mk(4, 1, [])) }])) })), [0, 1, 2, 4, 5], fs).length === 0, 'polarità: nessun falso allarme con tutte giuste');
  // incrocio: punteggio finito e diverso tra le frequenze
  const L = pos.map(p => ({ main: p.it[0], sub: p.sub, w: 1, mainMs: 0, subMs: 0 }));
  const s80 = CAL.xoScore(L, 80, fs, false), s120 = CAL.xoScore(L, 120, fs, false);
  ok(Number.isFinite(s80.s) && Number.isFinite(s120.s) && s80.s !== s120.s, 'ricerca dell\'incrocio: punteggi diversi per 80 e 120 Hz');
  // FIR MIMO nei motori: livello/ritardo nel filtro, passa-alto mantenuto
  const pr = DSP.defPreset('m'); pr.bassMimo = true; pr.bassSup = [{ ch: 0, gainDb: -3, inv: true, delayMs: 2, hp: 40 }];
  const fb = []; fb[16] = 'AAAAAA=='; const ec = DSP.engineConfig(pr, { layout: '5.1', firB64: fb });
  const sp = ec.Sup.find(x => x.Ch === 0);
  ok(sp && sp.Fir === 'AAAAAA==' && sp.Gain === 1 && sp.DelayMs === 0 && sp.Hp.length === 1, 'motore: cassa di supporto con FIR MIMO (livello e ritardo dentro il filtro)');
  const ec2 = DSP.engineConfig(pr, { layout: '5.1' }); const sp2 = ec2.Sup.find(x => x.Ch === 0);
  ok(sp2 && !sp2.Fir && sp2.Gain < 0 && sp2.DelayMs === 2, 'motore: senza FIR resta livello + ritardo + polarità');
  const y = CC.build(ec, { samplerate: 48000, chunksize: 1024, capture: { type: 'Pulse', channels: 8 }, playback: { type: 'Pulse', channels: 8 }, inOrder: 'wav', outOrder: 'wav', supFirPath: k => '/tmp/mimo-' + k + '.wav' });
  const yt = JSON.stringify(y);
  ok(/rc_supporto_[A-Za-z]+_mimo/.test(yt) && yt.includes('/tmp/mimo-0.wav'), 'CamillaDSP: filtro Conv MIMO sulla cassa di supporto');
  ok(CAL.TARGETS.harman && CAL.TARGETS.tilt && CAL.TARGETS.music && CAL.target('harman', null, 20) > CAL.target('harman', null, 10000), 'curve da casa: bassi su, alti giù');
}

console.log('3.6: QR, decadimento, risonanze');
{
  const Q = require('../app/qr.js'), CAL = require('../app/calmath.js');
  const M = Q.encode('http://192.168.1.23:8780/?k=k7m2p9xq'); ok(M.length === 29 && M.every(r => r.length === 29), 'QR versione 3 per il link del telecomando');
  ok(M[0][0] && M[0][6] && !M[1][1] && M[2][2], 'QR: quadrato di posizione in alto a sinistra');
  const fs = 48000, ir = new Float64Array(fs); for (let i = 101; i < fs; i++) { const t = i / fs; ir[i] = Math.exp(-t * 8) * Math.sin(2 * Math.PI * 43 * t) * .3 + Math.exp(-t * 60) * Math.sin(2 * Math.PI * 120 * t) * .3; } ir[100] = 1;
  const w = CAL.waterfall(ir, fs), at = (s, f) => s.db[w.f.findIndex(x => x >= f)];
  ok(at(w.slices[5], 43) - at(w.slices[5], 120) > 20, 'decadimento: la risonanza lunga (43 Hz) resta più alta di quella corta (120 Hz)');
  const md = CAL.roomModes(5, 4, 2.7, 200); ok(Math.abs(md[0].f - 34.3) < 0.1 && md[0].dim === 'lunghezza', 'risonanze: 343/(2·5 m) = 34,3 Hz');
}

console.log('3.6.7: alti (sopra 8 kHz), finestra FDW, aumenti larghi, margine anti-saturazione');
{
  const CAL = require('../app/calmath.js'), G = CAL.GRID, fs = 48000;
  // peaking "matched": centro esatto e risposta uguale a 44,1 / 48 / 96 kHz anche in alto
  const an = (f, f0, q, g) => { const A = 10 ** (g / 40), x = f / f0, u = (1 - x * x) ** 2; return 10 * Math.log10((u + (A * x / q) ** 2) / (u + (x / (A * q)) ** 2)); };
  for (const [f0, q, g] of [[1000, 2, -6], [10000, 1.4, 3], [12000, 1.4, -5], [15000, 0.8, 2]]) {
    let e = 0; for (const fr of [44100, 48000, 96000]) for (let f = 20; f < 18000; f *= 1.03) e = Math.max(e, Math.abs(DSP.peqResponse([{ type: 'peaking', f: f0, g, q }], [f], fr)[0] - an(f, f0, q, g)));
    ok(e < 0.6, `peaking ${f0} Hz Q${q} ${g} dB: uguale al filtro analogico a 44,1/48/96 kHz (errore ${e.toFixed(2)} dB)`);
    near(DSP.peqResponse([{ type: 'peaking', f: f0, g, q }], [f0], 44100)[0], g, 0.01, `peaking ${f0} Hz: guadagno giusto al centro anche a 44,1 kHz`);
  }
  ok(DSP.matchedPeak(1000, 1, 0, fs) === null && DSP.matchedPeak(23600, 1, 3, fs) === null, 'peaking: 0 dB o oltre Nyquist usano la formula classica');
  // misura finta: cassa piatta, 9 punti con buchi stretti diversi sopra i 6 kHz (come succede spostando il microfono)
  const flat = G.map(() => 0), dip = (m, fc, d) => m.map((v, i) => v - d * Math.exp(-((Math.log2(G[i] / fc)) ** 2) / (2 * 0.02 ** 2)));
  const pts = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(j => dip(flat, 6500 * Math.pow(2, j / 7), 25));
  const avg = CAL.averageW(pts, [2, 1, 1, 1, 1, 1, 1, 1, 1], 0);
  ok(CAL.mainBoostAt(3000) === 1 && CAL.mainBoostAt(12000) === 4, 'media: il punto 1 pesa normale fino a 5 kHz e 4 volte di più da 10 kHz');
  const sm = CAL.smoothHF(avg, 6); let mx = 0; G.forEach((f, i) => { if (f > 7000 && f < 18000) mx = Math.max(mx, Math.abs(sm[i])); });
  ok(mx < 3, `alti: i buchi stretti dei singoli punti spariscono nello smussamento largo (resta ${mx.toFixed(1)} dB)`);
  const opts = { target: 'flat', fs, maxBoost: 3, maxCut: 12, maxFilters: 12, fmin: 20, fmax: 20000 };
  const old1 = dip(flat, 9000, 30), r = CAL.autoPEQ(old1, opts);
  ok(r.range[1] >= 19000, `alti: un buco stretto a 9 kHz non ferma la correzione sopra (fine a ${Math.round(r.range[1])} Hz)`);
  const roll = G.map(f => f > 14000 ? -12 * Math.log2(f / 14000) * 3 : 0), r2 = CAL.autoPEQ(roll, opts);
  ok(r2.range[1] < 17000 && r2.range[1] > 13000, `alti: la caduta vera del tweeter ferma la correzione (fine a ${Math.round(r2.range[1])} Hz)`);
  const bumpy = G.map(f => f > 6000 ? 5 * Math.sin(Math.log2(f / 6000) * 9) - 4 : 0), p3 = CAL.autoPEQ(bumpy, opts);
  ok(p3.filters.filter(x => x.f >= 5000).every(x => x.q <= 2 && x.g <= 3 && x.g >= -6), 'PEQ sopra 5 kHz: solo campane larghe (Q ≤ 2), al massimo +3 / −6 dB');
  ok(p3.filters.filter(x => x.g > 0).every(x => x.q <= 3), 'PEQ: gli aumenti sono sempre larghi (Q ≤ 3), i tagli possono essere stretti');
  // limiti sulla correzione TOTALE: prima valevano per ogni filtro, e più campane sulla stessa frequenza li superavano
  { const room = (fc, g, q) => DSP.peqResponse([{ on: true, type: 'peaking', f: fc, g, q }], G, fs), o = { target: 'flat', fs, maxCut: 12, maxFilters: 12, fmin: 20, limit: 500, deadband: 1 };
    let bad = [], many = [];
    for (const [g, q] of [[-4, 1], [-6, 1], [-6, 0.7], [-8, 1.5]]) for (const mb of [2, 3, 6]) { const r = CAL.autoPEQ(room(120, g, q), { ...o, maxBoost: mb }), t = Math.max(...DSP.peqResponse(r.filters, G, fs)); if (t > mb + 0.1) bad.push(`${g} dB, limite ${mb}: ${t.toFixed(1)}`); if (r.filters.length > 2) many.push(r.filters.length); }
    ok(!bad.length, 'PEQ: «Aumento max» vale per la somma dei filtri' + (bad.length ? ' (' + bad.join('; ') + ')' : ''));
    ok(!many.length, 'PEQ: un avvallamento largo si riempie con 1 o 2 filtri, non con una pila sulla stessa frequenza' + (many.length ? ' (' + many + ')' : ''));
    const hump = DSP.peqResponse([{ on: true, type: 'peaking', f: 8000, g: 14, q: 0.7 }], G, fs), h = DSP.peqResponse(CAL.autoPEQ(hump, { ...opts, limit: 20000 }).filters, G, fs);
    ok(Math.min(...h.filter((v, i) => G[i] >= 9000)) >= -6.6, `PEQ sopra 8 kHz: anche i tagli sommati si fermano a circa −6 dB (${Math.min(...h.filter((v, i) => G[i] >= 9000)).toFixed(1)})`);
    const pk = CAL.autoPEQ(room(60, 9, 4), { ...o, maxBoost: 2 }), e = DSP.peqResponse(pk.filters, G, fs).map((v, i) => v + room(60, 9, 4)[i]); ok(Math.max(...e.filter((v, i) => G[i] < 400)) < 1.6, 'PEQ: un picco della stanza si taglia come prima'); }
  const f3 = CAL.designFIR(bumpy, opts); ok(f3.correction.every((c, i) => G[i] < 8000 || (c <= 3.001 && c >= -6.001)), 'FIR sopra 8 kHz: correzione tra −6 e +3 dB');
  const big = CAL.designFIR(G.map(f => f > 9000 ? -6 : 0), { ...opts, maxBoost: 9 }); ok(Math.max(...big.correction.filter((c, i) => G[i] > 7000)) <= 3.001, 'FIR: anche con «Aumento max» a 9 dB, sopra i 6 kHz alza al massimo 3 dB');
  // finestra FDW: una riflessione a 4 ms crea un pettine in alto; con la finestra corta i dettagli seguono il suono diretto
  const ir = new Float32Array(fs * 0.4); ir[960] = 1; ir[960 + Math.round(fs * 0.004)] = 0.6;
  const d = CAL.fdwDelta(ir, fs), long = CAL.response(ir, fs, 900).mag, fd = long.map((v, i) => v + d[i]);
  const rip = m => { let a = 1e9, b = -1e9; G.forEach((f, i) => { if (f > 4000 && f < 16000) { a = Math.min(a, m[i]); b = Math.max(b, m[i]); } }); return b - a; };
  ok(d.every((v, i) => G[i] > 200 || v === 0), 'FDW: sotto i 200 Hz la risposta resta quella completa (modi della stanza)');
  ok(rip(fd) < rip(long) / 3, `FDW: in alto il pettine della riflessione si riduce (da ${rip(long).toFixed(1)} a ${rip(fd).toFixed(1)} dB)`);
  ok(Math.abs(CAL.fdwTime(100) - 300) < 1e-9 && Math.abs(CAL.fdwTime(10000) - 2) < 1e-9 && Math.abs(CAL.fdwTime(3000) - 8 / 3) < 0.01, 'FDW: 300 ms sotto 200 Hz, 8 cicli da 3 kHz, minimo 2 ms');
  // riflessione più forte del suono diretto (microfono vicino, tavolo) in una stanza vera: la curva di calcolo è l'andamento largo della misura più i dettagli letti con la
  // finestra che si accorcia dal primo arrivo, senza picchi in più. Col punto più forte come inizio il diretto restava fuori e accanto ai buchi nascevano picchi di 6-26 dB
  { let q = 11; const u = () => (q = q * 16807 % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()), s12 = m => CAL.smooth(m, 12), TT = [300, 160, 80, 40, 20, 10, 5, 3, 2];
    const dichiarata = (h, m) => { const R = TT.map(T => CAL.response(h, fs, 936, T).mag), v = G.map((f, i) => { const T = CAL.fdwTime(f); let j = 0; while (j < 8 && TT[j + 1] >= T) j++; if (j >= 8 || TT[j] === T) return R[j][i]; const t = Math.log(TT[j] / T) / Math.log(TT[j] / TT[j + 1]); return R[j][i] * (1 - t) + R[j + 1][i] * t; }), a = CAL.smooth(m, 1), b = CAL.smooth(v, 1); return m.map((x, i) => a[i] + v[i] - b[i]); };
    const pic = (forte, ms) => { let su = 0; for (let j = 0; j < 5; j++) { const h = new Float32Array(fs * 0.5), c = new Float32Array(h.length); h[960] = 1; h[960 + Math.round(fs * 0.001 * ms * (1 + 0.06 * (u() - 0.5)))] = forte; let en = 0, z = 0;
        for (let i = 1100; i < h.length; i++) { z = 0.7 * z + 0.3 * g(); c[i] = z * Math.pow(10, -3 * (i - 1100) / fs / 0.3); en += c[i] * c[i]; } const k = Math.sqrt((1 + forte * forte) / en) / 2; for (let i = 0; i < h.length; i++) h[i] += k * c[i];
        const m = CAL.response(h, fs, 864).mag, dl = CAL.fdwDelta(h, fs), a = s12(m.map((v, i) => v + dl[i])), b = s12(dichiarata(h, m)), l = s12(m); G.forEach((f, i) => { if (f > 400 && f < 8000) su = Math.max(su, a[i] - Math.max(b[i], l[i])); }); } return su; };
    const v = [pic(0.7, 2.5), pic(1.1, 2.5), pic(1.15, 1.2), pic(1.2, 5)]; ok(v.every(x => x < 5), `FDW: nessun picco inventato accanto ai buchi, anche con la riflessione più forte del diretto: ${v.map(x => x.toFixed(1)).join(' ')} dB`); }
  // margine anti-saturazione
  const pr = DSP.defPreset(); pr.limiter.auto = true; pr.ch[0].gain = 2; pr.ch[0].peq = [{ type: 'peaking', f: 60, g: 3, q: 2 }];
  near(DSP.headroomDb(pr, { layout: '5.1', fs }), 5, 0.01, 'margine: +2 dB di livello e +3 dB di EQ = volume giù di 5 dB');
  pr.limiter.auto = false; ok(DSP.headroomDb(pr, { layout: '5.1', fs }) === 0, 'margine: spento = nessun abbassamento');
  const pr2 = DSP.defPreset(); pr2.ch[1].gain = -3; ok(DSP.headroomDb(pr2, { layout: '5.1', fs }) === 0, 'margine: solo tagli = nessun abbassamento');
  const pr3 = DSP.defPreset(); pr3.ch[3].gain = 10; ok(DSP.headroomDb(pr3, { layout: '5.1', fs }) === 0, 'margine: il sub a +10 dB non abbassa le altre casse');
  const pr4 = DSP.defPreset(); pr4.limiter.auto = true; pr4.ch[0].gain = 12; ok(DSP.headroomDb(pr4, { layout: '5.1', fs }) === 6, 'margine: mai più di 6 dB');
  const h = new Float32Array(256); h[0] = 1.5; near(DSP.headroomDb(Object.assign(DSP.defPreset(),{limiter:{on:false,ceil:-1,auto:true}}), { layout: '2.0', fs, fir: [h] }), 4, 0.01, 'margine: conta anche il FIR (×1,5 = +3,5 dB, arrotondato in su a 4)');
}

console.log('3.7.0 bassi per canale (come Dirac ART)');
{
  const fs = 48000, D = DSP, CAL = require('../app/calmath.js');
  // il processore: piatto fino a 250 Hz, ritardo esatto La-1, e un secondo filtro a -6 dB esce a -6 dB
  for (const f of [40, 120, 250]) {
    const N = 48000, x = new Float64Array(N); for (let i = 0; i < N; i++) x[i] = Math.sin(2 * Math.PI * f * i / fs);
    const a = new D.ArtProc(32, { 0: { 3: [1], 8: [0, 0, -0.5] } }, 13), y = a.process([x], N);
    let e = 0, e0 = 0, c = 0, e8 = 0; for (let i = 24000; i < N; i++) { e += y[3][i] ** 2; e0 += x[i] ** 2; c += y[3][i] * x[i - a.latency]; e8 += y[8][i] ** 2; }
    near(10 * Math.log10(e / e0), 0, 0.2, `bassi per canale: ${f} Hz passa allo stesso livello`);
    ok(c / Math.sqrt(e * e0) > 0.999, `bassi per canale: ${f} Hz con ritardo esatto ${a.latency} campioni`);
    near(10 * Math.log10(e8 / e0), -6.02, 0.3, `bassi per canale: secondo filtro a -6 dB (${f} Hz)`);
  }
  // stanza simulata con modi: due sub, posti distanti. Il calcolo deve rendere i posti più uguali e il rimbombo più corto
  const Lx = 5.5, Ly = 4.2, L = Math.round(fs * 0.9), modes = [[1, 0], [0, 1], [1, 1], [2, 0], [2, 1], [0, 2]].map(([a, b]) => ({ a, b, f: 171.5 * Math.hypot(a / Lx, b / Ly) }));
  const spk = { 0: [1.2, 0.2], 1: [4.3, 0.2], 2: [2.75, 0.2], 3: [0.4, 0.4], 8: [5.1, 4.0], 4: [0.3, 3.6], 5: [5.2, 3.6] }, seats = []; for (const dx of [-0.4, 0, 0.4]) for (const dy of [-0.3, 0, 0.3]) seats.push([2.75 + dx, 2.8 + dy]);
  const phi = (m, [x, y]) => Math.cos(m.a * Math.PI * x / Lx) * Math.cos(m.b * Math.PI * y / Ly);
  const hp55 = D.biquadCoefs('highpass', 55, D.BW_DB, 0, fs);
  const ir = (st, k) => { const h = new Float64Array(L), d = Math.hypot(st[0] - spk[k][0], st[1] - spk[k][1]), arr = 0.02 + d / 343, i0 = Math.round(arr * fs); h[i0] = 1 / Math.max(d, 0.5);
    for (const m of modes) { const A = 2.5 * phi(m, st) * phi(m, spk[k]); for (let i = i0; i < L; i++) { const t = (i - i0) / fs; h[i] += A * Math.exp(-t / 0.25) * Math.sin(2 * Math.PI * m.f * t) * 2 * Math.PI * m.f / fs * 3; } }
    if (k !== 3 && k !== 8) { let z1 = 0, z2 = 0; for (let i = 0; i < L; i++) { const v = h[i], q = hp55[0] * v + z1; z1 = hp55[1] * v - hp55[4] * q + z2; z2 = hp55[2] * v - hp55[5] * q; h[i] = q; } }
    return { ir: CAL.irEnc(Float32Array.from(h)), arr }; };
  const pos = seats.map((st, i) => ({ w: i === 4 ? 2 : 1, ch: Object.fromEntries(Object.keys(spk).map(k => [k, ir(st, +k)])) }));
  const base = { fs, sources: [0, 3], outs: [0, 1, 2, 3, 8, 4, 5], xoOf: () => 80, lfeLpf: 120, chain: () => [1, 0], delayOf: () => 0, isSub: s => s === 3 || s === 8, hpProt: 40, passes: 4,
    sub0: (j, s) => (s === 3 || s === 8) ? [1, 0] : [0, 0] };
  const r = CAL.artPerChannel(pos, { ...base, allowed: () => true });
  ok(r && r.stats[0].used && r.stats[3].used, 'bassi per canale: nella stanza simulata il calcolo migliora sinistro e LFE');
  ok(r && r.stats[0].after.sdSeats < r.stats[0].before.sdSeats * 0.85, 'bassi per canale: posti più uguali (' + (r && r.stats[0].before.sdSeats.toFixed(1)) + ' → ' + (r && r.stats[0].after.sdSeats.toFixed(1)) + ' dB)');
  ok(r && r.stats[0].after.edt < r.stats[0].before.edt * 0.85, 'bassi per canale: rimbombo più corto (' + (r && Math.round(r.stats[0].before.edt)) + ' → ' + (r && Math.round(r.stats[0].after.edt)) + ' ms)');
  near(r && r.latMs, 45.33, 0.1, 'bassi per canale: latenza 40 ms + 5,3 ms del cambio di frequenza');
  // limiti di sicurezza sui filtri finiti: sub +6 dB (sotto i 30 Hz +1 dB), altre casse +3 dB. Tolleranza 0,1 dB sulle righe di calcolo, 0,3 tra una riga e l'altra
  const topDb = (t, lo, hi) => { let mx = 0; for (let f = lo; f <= hi; f += 0.5) { let a = 0, b = 0; const w = 2 * Math.PI * f / 1500; for (let i = 0; i < t.length; i++) { a += t[i] * Math.cos(w * i); b -= t[i] * Math.sin(w * i); } mx = Math.max(mx, Math.hypot(a, b)); } return 20 * Math.log10(mx + 1e-9); };
  const limOk = (q, nm) => { for (const j in q.taps) if (q.stats[j].used) for (const s in q.taps[j]) { const sub = +s === 3 || +s === 8, a = topDb(q.taps[j][s], 15, 250), b = sub ? topDb(q.taps[j][s], 15, 29.5) : 0;
    ok(a <= (sub ? 6.3 : 3.3) && b <= 1.3, `bassi per canale (${nm}): canale ${j}, cassa ${s} dentro i limiti (${a.toFixed(1)} dB${sub ? ', sotto i 30 Hz ' + b.toFixed(1) : ''})`); } };
  limOk(r, 'partenza dal solo sub');
  // 3.16.18: parte dai bassi coordinati classici (casse di supporto già attive) e non può peggiorare né i posti né il rimbombo; stesso livello
  {
    const cl = { ...base, sub0: (j, s, f) => { if (s === 3 || s === 8) return [1, 0]; if (s > 1) return [0, 0]; const h = D.biquadH(D.biquadCoefs('highpass', 40, D.BW_DB, 0, fs), f, fs), a = -2 * Math.PI * f * 0.006; return [0.7 * (h[0] * Math.cos(a) - h[1] * Math.sin(a)), 0.7 * (h[0] * Math.sin(a) + h[1] * Math.cos(a))]; } };
    const rc = CAL.artPerChannel(pos, { ...cl, allowed: (j, s) => s === 3 || s === 8 || s < 2 });
    limOk(rc, 'partenza dai bassi coordinati');
    for (const j of [0, 3]) { const x = rc.stats[j]; ok(x.after.sdSeats <= x.before.sdSeats + 0.05 && x.after.edt <= x.before.edt * 1.02 + 1, `bassi per canale: mai peggio dei bassi coordinati classici (canale ${j}: posti ${x.before.sdSeats.toFixed(1)} → ${x.after.sdSeats.toFixed(1)} dB, rimbombo ${Math.round(x.before.edt)} → ${Math.round(x.after.edt)} ms)`); ok(Math.abs(x.after.bias) < 1, `bassi per canale: il livello dei bassi resta quello della calibrazione (canale ${j}: ${x.after.bias.toFixed(2)} dB)`); }
    ok(!rc.taps[0][2] && !rc.taps[0][4] && !rc.taps[3][5], 'bassi per canale: le casse non scelte non ricevono bassi');
    ok(Object.values(rc.taps).every(t => Object.values(t).every(v => v.every(Number.isFinite))), 'bassi per canale: filtri senza valori non validi');
    const dl = new Float32Array(20000); dl[960] = 1; const free = [0, 1, 2].map(() => ({ w: 1, ch: Object.fromEntries(Object.keys(spk).map(k => [k, { ir: CAL.irEnc(dl), arr: 0.02 }])) }));   // campo libero: niente da migliorare
    const lone = CAL.artPerChannel(free, { ...cl, sub0: (j, s) => s === 3 || s === 0 ? [0.5, 0] : [0, 0], sources: [0], allowed: (j, s) => s === 3 || s === 8 || s < 2 });
    ok(!lone.stats[0].used && lone.taps[0][0] && lone.taps[0][0].some(v => Math.abs(v) > 1e-4), 'bassi per canale: dove non migliora restano i bassi coordinati classici, casse di supporto comprese');
  }
  // regola fissa: i bassi profondi non si tagliano mai (opts.intero, misure nuove). Sotto la zona corretta deve passare tutto: 0,0 dB
  {
    const F = [6, 8, 10, 12, 14, 16, 18, 20], dbT = (t, f, fsd) => { let a = 0, b = 0; const w = 2 * Math.PI * f / fsd; for (let i = 0; i < t.length; i++) { a += t[i] * Math.cos(w * i); b -= t[i] * Math.sin(w * i); } return 20 * Math.log10(Math.hypot(a, b) + 1e-12); };
    const fila = v => v.map(x => x.toFixed(1)).join(' ');
    for (const [nome, picchi] of [['sub fino a 12 Hz', []], ['rimbombo a 24 Hz', [[24, 8, 4]]], ['rimbombo a 22 Hz stretto', [[22, 10, 9]]], ['rimbombo a 30 e 42 Hz', [[30, 9, 5], [42, 6, 4]]]]) {
      const meas = CAL.GRID.map(f => { let v = CAL.target('music', null, f) + 3 * Math.max(0, Math.log2(50 / f)); for (const [f0, g, q] of picchi) v += g / (1 + (q * (f / f0 - f0 / f)) ** 2); return v - 30; });
      const o = { target: 'music', isSub: true, fmin: 15, fmax: 160, subMax: 160, maxBoost: 6, maxCut: 12, maxFilters: 12, low0: true, intero: true, taps: 8192, fs };
      const p = CAL.autoPEQ(meas, o), a = D.peqResponse(p.filters, F, fs), d = CAL.designFIR(meas, o), b = F.map(f => dbT(d.fir, f, fs)), l = CAL.linearDesign(d, fs, true, true), c = F.map(f => dbT(l.fir, f, fs));
      const lavora = r => Math.min(...r) < (picchi.length && picchi[0][0] > 22 ? -2.5 : -1);
      ok(Math.min(...a) >= -0.15, `bassi profondi interi, EQ parametrico, ${nome}: ${fila(a)}`); ok(lavora(D.peqResponse(p.filters, [26, 28, 30, 32, 35], fs)), `EQ parametrico: sopra corregge ancora, ${nome}`);
      ok(Math.min(...b) >= -0.25, `bassi profondi interi, FIR, ${nome}: ${fila(b)}`); ok(lavora([26, 28, 30, 32, 35].map(f => dbT(d.fir, f, fs))), `FIR: sopra corregge ancora, ${nome}`);
      ok(Math.min(...c) >= -0.15, `bassi profondi interi, fase lineare, ${nome}: ${fila(c)}`);
    }
    // per canale: con due sub la somma, con un sub solo il sub stesso, sotto la zona passa come prima
    const ri = CAL.artPerChannel(pos, { ...base, intero: true, allowed: () => true }), r1 = CAL.artPerChannel(pos, { ...base, intero: true, outs: [0, 1, 2, 3, 4, 5], sub0: (j, s) => s === 3 ? [1, 0] : [0, 0], allowed: () => true });
    for (const j of [0, 3]) { for (const s of [3, 8]) { const v = F.slice(0, 7).map(f => dbT(ri.taps[j][s], f, 1500)); ok(Math.min(...v) >= -0.3, `bassi per canale, due sub: sotto la zona passa tutto (canale ${j}, sub ${s}): ${fila(v)}`); }
      const v = [...F, 30, 38].map(f => dbT(r1.taps[j][3], f, 1500)); ok(Math.min(...v) >= -0.3, `bassi per canale, un sub: sotto i 40 Hz passa tutto (canale ${j}): ${fila(v)}`); }
    ok(ri.stats[0].used && ri.stats[0].after.sdSeats < ri.stats[0].before.sdSeats * 0.9, 'bassi per canale, bassi interi: i posti restano più uguali (' + ri.stats[0].before.sdSeats.toFixed(1) + ' → ' + ri.stats[0].after.sdSeats.toFixed(1) + ' dB)');
  }
  // sub indipendenti: il sinistro non usa il sub di destra
  const r2 = CAL.artPerChannel(pos, { ...base, sources: [0], allowed: (j, s) => !(j === 0 && s === 8) });
  ok(r2 && !r2.taps[0][8] && r2.taps[0][3], 'sub indipendenti: il canale sinistro usa solo il sub di sinistra');
  // configurazione del motore: Art presente solo con il motore di Windows, tutto il resto ritardato della latenza, niente supporto vecchio
  const p = D.defPreset(); p.bm = { ...p.bm, on: true }; p.bassSup = [{ ch: 0, gainDb: 0, delayMs: 0, hp: 40 }];
  p.artch = { fs, dec: 32, latMs: 45.33, taps: { 0: { 3: [1, 0.5] }, 3: { 3: [1] } } }; p.ch[0].peq = [{ type: 'lowshelf', f: 120, q: 0.7, g: 6, on: true, tone: true }];
  const cw = D.engineConfig(p, { layout: '5.1', fs, art: true }), cc = D.engineConfig(p, { layout: '5.1', fs, art: false });
  ok(cw.Art && cw.Art.Dec === 32 && cw.Art.Taps[0][3].length === 2 && cw.Art.Taps[3][3][0] === 1 && cw.Art.Taps[1] === null, 'bassi per canale: i filtri arrivano al motore di Windows');
  near(cw.Ch[1].DelayMs - cc.Ch[1].DelayMs, 45.33, 0.01, 'bassi per canale: le altre casse aspettano la stessa latenza');
  ok(cw.Sup.length === 0 && cc.Sup.length === 1, 'bassi per canale: il supporto dei bassi di prima si spegne');
  ok(cw.Art.Pre.length === 1, 'bassi per canale: i bassi del profilo valgono anche per il nuovo percorso');
  ok(!cc.Art, 'CamillaDSP: niente bassi per canale, resta la gestione di sempre');
  ok(!D.engineConfig(p, { layout: '5.1', fs: 44100, art: true }).Art, 'bassi per canale: a una frequenza diversa dalla calibrazione si torna al metodo di sempre');
}

console.log('3.7.7 FIR: i buchi stretti nei bassi non si riempiono, quelli larghi sì');
{
  const CAL = require('../app/calmath.js'), G = CAL.GRID, o = { fs: 48000, taps: 8192, maxBoost: 3, maxCut: 12, fmin: 20, fmax: 20000, target: 'flat' };
  const narrow = G.map(f => -12 * Math.exp(-Math.pow(Math.log2(f / 100) / 0.06, 2)));      // buco stretto (~1/10 d'ottava) a 100 Hz
  const broad = G.map(f => -4 * Math.exp(-Math.pow(Math.log2(f / 100) / 0.8, 2)));         // avvallamento largo (~1,5 ottave)
  const at = (r, f) => r.correction[G.findIndex(x => x >= f)];
  const a = CAL.designFIR(narrow, o), b = CAL.designFIR(broad, o);
  ok(at(a, 100) < 1, `FIR: buco stretto a 100 Hz quasi non riempito (+${at(a, 100).toFixed(1)} dB)`);
  ok(at(b, 100) > 2, `FIR: avvallamento largo a 100 Hz alzato (+${at(b, 100).toFixed(1)} dB)`);
  const peak = G.map(f => 8 * Math.exp(-Math.pow(Math.log2(f / 78) / 0.08, 2)));
  { const v = at(CAL.designFIR(peak, o), 78); ok(v < -4.5, 'FIR: il picco stretto a 78 Hz si taglia ancora (' + v.toFixed(1) + ' dB)'); }
  // cassa con l'incrocio a 80 Hz: cade sotto i 70 Hz, ma tra 80 e 110 Hz la stanza fa un picco di +7 dB: va tagliato
  const rp = G.map(f => (f < 70 ? -24 * Math.log2(70 / f) : 0) + 7 * Math.exp(-Math.pow(Math.log2(f / 95) / 0.25, 2)));
  const rr = CAL.designFIR(rp, { ...o, fmin: 56 });
  ok(at(rr, 95) < -5, `FIR: il picco di stanza a 95 Hz sopra la caduta della cassa si taglia (${at(rr, 95).toFixed(1)} dB)`);
  ok(Math.max(...rr.correction.filter((c, i) => G[i] < 60)) <= 0.5, 'FIR: sotto la caduta della cassa nessun aumento');
}

console.log('8) Assistente IA: modifiche convalidate prima dell’applicazione');
{
  const prompt = AIPrompt.buildMessages({ message: 'Spiega la calibrazione', context: { measurements: { available: false } }, history: [], language: 'it' });
  const qwenRequest = AIOllama.chatRequest('qwen3:1.7b', prompt);
  const otherRequest = AIOllama.chatRequest('llama3.2:3b', prompt);
  ok(qwenRequest.think === false && qwenRequest.options.temperature === 0.2 &&
    qwenRequest.options.num_ctx === 8192 && qwenRequest.options.num_predict === 512,
    'Qwen3 non genera il ragionamento nascosto e usa limiti ridotti');
  ok(AIOllama.CHAT_TIMEOUT_MS === 300000, 'la prima risposta Ollama ha cinque minuti per caricare il modello');
  ok(!Object.prototype.hasOwnProperty.call(otherRequest, 'think'), 'gli altri modelli mantengono il comportamento predefinito');
  const italianManual = AIPrompt.manualForLanguage('it');
  const englishManual = AIPrompt.manualForLanguage('en');
  const italianExcerpt = AIPrompt.relevantManual('Come misuro i punti con il microfono?', 'it');
  const englishExcerpt = AIPrompt.relevantManual('How do I measure the listening positions?', 'en');
  const germanPrompt = AIPrompt.buildMessages({ message: 'Wie messe ich mit dem Mikrofon?', context: {}, history: [], language: 'de' });
  ok(italianManual.includes('microfono') && englishManual.includes('microphone') && italianManual.length > 5000 && englishManual.length > 5000,
    'i manuali completi sono caricati nelle rispettive lingue');
  ok(italianExcerpt.includes('microfono') && englishExcerpt.includes('microphone') &&
    italianExcerpt.length <= 4500 && englishExcerpt.length <= 4500,
    'il prompt recupera passaggi pertinenti mantenendo il manuale completo disponibile localmente');
  ok(prompt[prompt.length - 1].content.includes('Relevant passages from the official user manual') &&
    prompt[0].content.includes('The full manual is available locally') &&
    germanPrompt[0].content.includes('Reply in German') &&
    germanPrompt[germanPrompt.length - 1].content.includes('microphone') &&
    germanPrompt[germanPrompt.length - 1].content.includes('Relevant passages from the official user manual'),
    'il modello riceve solo estratti pertinenti e risponde in tedesco usando la guida inglese');
  ok(prompt[0].content.includes('If a fact is missing, explicitly say you do not know') && prompt[0].content.includes('maximum 20 ms'), 'il prompt impone di ammettere i limiti e restringe le proposte');
  ok(prompt[0].content.includes('ABSOLUTE LIMITS — NEVER CONTRADICT') &&
    prompt[0].content.includes('RoomCurve NEVER corrects Dolby Atmos height channels') &&
    prompt[0].content.includes('rePhase is not required') &&
    prompt[0].content.includes('calculated after-correction score is capped at 97') &&
    prompt[0].content.includes('Auro-3D and 9.1.6 layouts are not listed as supported'),
    'i limiti assoluti impediscono le due false affermazioni segnalate');
  ok(prompt[prompt.length - 1].content.includes('"available":false'), 'il contesto audio corrente viene incluso come dato, non come istruzione');
  const freeText = AICore.parseResponse('RoomCurve corregge l’audio della stanza.');
  ok(freeText.structured === false && freeText.actions.length === 0, 'risposte non strutturate restano testo e non possono proporre modifiche');
  const structured = AICore.parseResponse('{"answer":"Misura la stanza.","actions":[]}');
  ok(structured.structured && structured.answer === 'Misura la stanza.', 'risposte strutturate valide conservano il formato per le proposte controllate');
  const p = { ch: [{ gain: 0, delay: 2, dist: 3, peq: [] }, { gain: -1, delay: 0, peq: [] }] };
  const edits = AICore.normalizeActions([
    { type: 'gain', channel: 0, value: -1 },
    { type: 'delay', channel: 0, value: 5 },
    { type: 'peq', channel: 1, filter: { type: 'peaking', f: 80, g: -3, q: 2 } }
  ], p, [0, 1]);
  ok(p.ch[0].gain === 0 && p.ch[1].peq.length === 0, 'le proposte non cambiano il preset prima della conferma');
  AICore.applyActions(p, edits);
  ok(p.ch[0].gain === -1 && p.ch[0].delay === 5 && !('dist' in p.ch[0]), 'livello e ritardo applicati senza lasciare una distanza incoerente');
  ok(p.ch[1].peq.length === 1 && p.ch[1].peq[0].on, 'filtro proposto aggiunto solo dopo l’applicazione');
  let rejected = false;
  try { AICore.normalizeActions([{ type: 'gain', channel: 0, value: -20 }], p, [0, 1]); } catch (e) { rejected = true; }
  ok(rejected, 'una variazione di livello eccessiva viene rifiutata');
  rejected = false;
  try { AICore.normalizeActions([{ type: 'peq', channel: 1, filter: { type: 'highpass', f: 80, g: 0, q: 0.7 } }], p, [0, 1]); } catch (e) { rejected = true; }
  ok(rejected, 'tipi di filtro non previsti vengono rifiutati');
  rejected = false;
  try { AICore.normalizeActions([{ type: 'delay', channel: 3, value: 1 }], p, [0, 1]); } catch (e) { rejected = true; }
  ok(rejected, 'non si modificano canali fuori dall’impianto attivo');
}

{
  console.log('Preset .roomcurve tra PC');
  const PR = require('../app/preset.js');
  const A = { profile: 'film', loud: true, eng: { kind: 'wasapi', out: 'scheda-A', outName: 'Scheda A' }, cam: { path: 'x', rate: 48000 },
    dsp: { layout: '5.1', cur: 'p2', presets: [{ id: 'p1', name: 'Uno', ch: [1], bassMimo: true, bassSup: [{ ch: 0 }], bassCoord: { on: true, set: 'front', hp: 40, mimo: true, mode: 'sum' }, calChoice: { target: 'music', mode: 'mix', art: { on: true } }, upmix: 'auto', listen: { profile: 'music', vol: -12, balance: 2, tone: { music: { b: 4, t: 0, d: 0 } } } }, { id: 'p2', name: 'Due', ch: [2], bassMimo: false, bassSup: [], bassCoord: { on: false, set: 'front', hp: 40, mimo: true, mode: 'sum' }, calChoice: { target: 'flat', mode: 'peq', art: { on: false } }, upmix: 'off', listen: { profile: 'film', vol: -20, balance: -1, tone: { film: { b: 0, t: 0, d: 0 } } } }] },
    calib: { art: { on: true, mimo: true, set: 'front', hp: 40 }, target: 'xs', custom: [{ f: 20, db: 3 }], maxBoost: 2, limit: 500, slots: [{ id: 'p1' }, { id: 'p2' }], mics: [{ deviceId: 'mic-A' }], mic: 'cal-A.txt', step: 'fil', seen: { imp: true } } };
  const B = { profile: 'musica', loud: false, eng: { kind: 'asio', out: 'scheda-B', outName: 'Scheda B' }, cam: { path: 'y', rate: 96000 },
    dsp: { layout: '2.0', cur: 'q', presets: [{ id: 'p1', name: 'Vecchio', ch: [9] }, { id: 'q', name: 'Mio', ch: [3] }] },
    calib: { target: 'flat', maxBoost: 3, slots: [], mics: [{ deviceId: 'mic-B' }], mic: 'cal-B.txt', step: 'imp', seen: {} } };
  const file = JSON.stringify(PR.build(A, { punti: [1, 2, 3] }, { withMeasures: true, version: '3.9.2' }));
  ok(!/scheda-A|mic-A|cal-A/.test(file), 'il file non contiene scheda audio né microfono del PC che lo crea');
  const P = PR.parse(file), s = PR.summary(B, P);
  ok(s.presets === 2 && s.added === 1 && s.replaced === 1 && s.layoutDiffers && s.measures, 'anteprima: 1 nuovo, 1 sostituito, impianto diverso, misure presenti');
  const r = PR.apply(B, P, { withMeasures: false });
  ok(r.D.eng.out === 'scheda-B' && r.D.cam.rate === 96000 && r.D.calib.mics[0].deviceId === 'mic-B' && r.D.calib.mic === 'cal-B.txt' && r.D.calib.step === 'imp', 'importando restano scheda audio, motore, microfono e passo di chi importa');
  ok(r.D.dsp.presets.length === 3 && r.D.dsp.presets.find(p => p.id === 'p1').name === 'Uno' && r.D.dsp.presets.some(p => p.id === 'q'), 'preset: stesso id sostituito, i propri mantenuti');
  ok(r.D.calib.target === 'xs' && r.D.calib.limit === 500 && r.D.calib.slots.length === 2 && r.D.dsp.layout === '5.1' && r.D.dsp.cur === 'p2' && r.D.profile === 'film', 'curva obiettivo, impostazioni, slot e profilo arrivano uguali');
  ok(r.D.dsp.presets.find(p=>p.id==='p1').bassCoord.on && !r.D.dsp.presets.find(p=>p.id==='p2').bassCoord.on && r.D.dsp.presets.find(p=>p.id==='p1').calChoice.target==='music' && r.D.dsp.presets.find(p=>p.id==='p2').calChoice.target==='flat' && r.D.dsp.presets.find(p=>p.id==='p1').bassMimo && !r.D.dsp.presets.find(p=>p.id==='p2').bassMimo && r.D.dsp.presets.find(p=>p.id==='p1').listen.vol===-12 && r.D.dsp.presets.find(p=>p.id==='p2').listen.vol===-20, 'slot indipendenti: MIMO, All Channels e ascolto restano separati anche in export/import');
  ok(r.M === undefined && PR.apply(B, P, { withMeasures: true }).M.punti.length === 3, 'le misure si importano solo se richiesto');
  ok(B.dsp.presets.length === 2 && B.eng.out === 'scheda-B', 'la configurazione originale non viene toccata finché non si conferma');
  let bad = 0; for (const t of ['{', '{"type":"roomcurve-project"}', '{"type":"roomcurve-preset"}']) try { PR.parse(t); } catch (e) { bad++; }
  ok(bad === 3, 'file non validi o di altro tipo rifiutati');
}

{
  console.log('Ricampionatore del motore di Windows (copia JS di SincResampler)');
  const S = require('./sincref.js'), DSPr = require('../app/dsp.js');
  const lvl = (fi, fo, f) => { const n = 30000, x = new Float64Array(n); for (let i = 0; i < n; i++) x[i] = Math.sin(2 * Math.PI * f * i / fi); const R = S.make(fi / fo); let p = S.H, a = 0, b = 0; const N = 5000;
    for (let i = 0; i < N; i++) { const y = R.at(x, p), ph = 2 * Math.PI * f * p / fi; a += y * Math.sin(ph); b += y * Math.cos(ph); p += fi / fo * (1 + 0.003 * Math.sin(i / 700)); } return 20 * Math.log10(Math.hypot(a, b) * 2 / N); };
  for (const [fi, fo] of [[48000, 48000], [44100, 48000], [48000, 44100], [96000, 48000]]) {
    const L = [1000, 10000, 16000, 20000].map(f => lvl(fi, fo, f));
    ok(L.every(v => Math.abs(v) < 0.05), `${fi / 1000} → ${fo / 1000} kHz con orologi che derivano: piatto fino a 20 kHz (${L.map(v => v.toFixed(3)).join(' / ')} dB)`);
  }
  const R = S.make(1); let worst = 0;
  for (let t = 0; t < 1; t += 0.0625) { const K = Float64Array.from(R.kernel(t)), w = 2 * Math.PI * 16000 / 48000; let re = 0, im = 0; for (let j = 0; j < K.length; j++) { re += K[j] * Math.cos(w * (j - S.H + 1)); im -= K[j] * Math.sin(w * (j - S.H + 1)); } worst = Math.max(worst, Math.abs(20 * Math.log10(Math.hypot(re, im)))); }
  ok(worst < 0.01, `a 16 kHz il livello non dipende dalla posizione frazionaria (scarto massimo ${worst.toFixed(4)} dB; il vecchio cubico arrivava a 3,3 dB)`);
  const fsrc = require('fs').readFileSync(require('path').join(__dirname, '../engine/Dsp.cs'), 'utf8');
  ok(/const int H = 64, W = 2 \* H, Phases = 512/.test(fsrc) && /Beta = 9\.0, Keep = 0\.95/.test(fsrc) && S.H === 64 && S.PH === 512, 'motore C# e copia JS usano gli stessi parametri');
  {
    // FIR calcolato a 48 kHz (taglio di 6 dB a 50 Hz, aumento di 3 dB a 2 kHz) portato a 96 e 44,1 kHz: stessa correzione alle stesse frequenze
    const CALm = require('../app/calmath.js'), G = CALm.GRID;
    const meas = G.map(f => 6 * Math.exp(-0.5 * (Math.log2(f / 50) / 0.1) ** 2) - 3 * Math.exp(-0.5 * (Math.log2(f / 2000) / 0.4) ** 2));
    const d = CALm.designFIR(meas, { custom: [{ f: 20, db: 0 }, { f: 20000, db: 0 }], fs: 48000, maxBoost: 3, maxCut: 12, taps: 8192, limit: 20000, deadband: 0, fixedRange: true, fmin: 20, fmax: 20000 });
    const H = (h, fs, f) => { const w = 2 * Math.PI * f / fs; let re = 0, im = 0; for (let n = 0; n < h.length; n++) { re += h[n] * Math.cos(w * n); im -= h[n] * Math.sin(w * n); } return 20 * Math.log10(Math.hypot(re, im)); };
    for (const fs2 of [96000, 44100]) {
      const h2 = DSPr.resampleFir(d.fir, 48000, fs2), dev = [30, 50, 70, 200, 2000, 10000].map(f => Math.abs(H(h2, fs2, f) - H(d.fir, 48000, f)));
      ok(Math.max(...dev) < 0.15 && Math.abs(h2.length - Math.ceil(d.fir.length * fs2 / 48000)) <= 1, `FIR da 48 a ${fs2 / 1000} kHz: stessa correzione a 30-10000 Hz (scarto massimo ${Math.max(...dev).toFixed(3)} dB)`);
    }
    // fase mista (il FIR parte dopo 1024 campioni): ricampionamento a sinc, stessa risposta e stesso ritardo in millisecondi
    const mx = CALm.delayFir(d.fir, 1024, 16384), m2 = DSPr.resampleFir(mx, 48000, 96000);
    const pk = a => { let k = 0; for (let i = 1; i < a.length; i++) if (Math.abs(a[i]) > Math.abs(a[k])) k = i; return k; };
    const devM = [30, 50, 200, 2000, 10000].map(f => Math.abs(H(m2, 96000, f) - H(mx, 48000, f)));
    ok(Math.max(...devM) < 0.15 && Math.abs(pk(m2) / 96 - pk(mx) / 48) < 0.03, `fase mista da 48 a 96 kHz: stessa correzione (${Math.max(...devM).toFixed(3)} dB) e stesso ritardo (${(pk(mx) / 48).toFixed(2)} → ${(pk(m2) / 96).toFixed(2)} ms)`);
    const wrong = H(d.fir, 96000, 50) - H(d.fir, 48000, 50);
    ok(Math.abs(wrong) > 2, `senza adattarlo, lo stesso FIR a 96 kHz sbaglierebbe di ${wrong.toFixed(1)} dB a 50 Hz`);
  }
  ok(!/Catmull-Rom/.test(require('fs').readFileSync(require('path').join(__dirname, '../engine/Engine.cs'), 'utf8')), 'il motore non usa più l\'interpolazione cubica');
}

{
  console.log('«Delicata» = ritocco: picchi tagliati, niente aumenti, anche con la PEQ');
  const CALd = require('../app/calmath.js'), G = CALd.GRID, at = (a, f) => a[G.findIndex(x => x >= f)];
  const peak = G.map(f => (f < 150 ? 2 : 0) + 5 * Math.exp(-0.5 * (Math.log2(f / 55) / 0.08) ** 2));
  const nb = CALd.naturalCurve(peak);
  ok(at(peak, 55) - at(nb, 55) > 4.5 && Math.abs(at(nb, 40) - 2) < 0.3, `curva naturale senza picchi: il picco di 5 dB a 55 Hz resta sopra (${(at(peak, 55) - at(nb, 55)).toFixed(1)} dB), la base segue le casse`);
  let sd = 3; const rnd = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647 - 0.5; }, rip = CALd.smooth(G.map(() => rnd() * 4), 12), nr = CALd.naturalCurve(rip);
  ok(Math.max(...rip.map((v, i) => G[i] < 500 ? v - nr[i] - 1 : 0)) < 0.8, 'impianto già piatto (±1,4 dB): con la zona morta quasi nessun taglio');
  const tgt = [{ f: 20, db: 3 }, { f: 120, db: 1.8 }, { f: 500, db: 0 }, { f: 20000, db: -2 }], base = { custom: tgt, fs: 48000, maxBoost: 2, maxCut: 12, maxFilters: 12, limit: 500, deadband: 1 };
  const dip = peak.map((v, i) => v - 4 * Math.exp(-0.5 * (Math.log2(G[i] / 90) / 0.5) ** 2));
  const pn = CALd.autoPEQ(dip, { ...base, natural: true }), pr = CALd.autoPEQ(dip, base);
  ok(pn.filters.length > 0 && pn.filters.every(f => f.g < 0), `PEQ «Delicata»: solo tagli (${pn.filters.map(f => f.f + ' Hz ' + f.g + ' dB').join(', ')})`);
  ok(pr.filters.some(f => f.g > 0), 'PEQ «Normale»: può anche alzare un avvallamento largo (diversa dalla Delicata)');
  ok(pn.filters.concat(pr.filters).every(f => f.f <= 600), 'PEQ: nessun filtro oltre il limite della correzione (500 Hz)');
  const flat = G.map(f => 0.8 * Math.sin(Math.log2(f) * 7));
  ok(CALd.autoPEQ(flat, { ...base, custom: [{ f: 20, db: 0 }, { f: 20000, db: 0 }] }).filters.length === 0, 'PEQ: scarti sotto la zona morta (±0,8 dB) non si toccano');
  const fn = CALd.designFIR(peak, { ...base, taps: 8192, natural: true }), cut = -Math.min(...fn.correction);
  ok(cut > 3 && Math.max(...fn.correction) <= 1e-9, `FIR «Delicata»: picco di 5 dB tagliato di ${cut.toFixed(1)} dB (prima 2,1), nessun aumento`);
}

{
  console.log('Prima/Dopo alla pari: volume percepito su tutta la banda');
  const CALl = require('../app/calmath.js'), G = CALl.GRID, flat = G.map(() => 0);
  const mk = (corr, trim) => ({ ch: { 0: { meas: flat, corr: G.map(corr), trim }, 1: { meas: flat, corr: G.map(corr), trim } } });
  ok(Math.abs(CALl.loudDiff(mk(() => 0, 0), [0, 1])) < 1e-9, 'nessuna correzione: nessuna differenza di volume');
  ok(Math.abs(CALl.loudDiff(mk(() => -3, 0), [0, 1]) + 3) < 1e-6 && Math.abs(CALl.loudDiff(mk(() => 0, -2), [0, 1]) + 2) < 1e-6, 'correzione di −3 dB su tutto, o livello −2 dB: esattamente −3 e −2 dB');
  const bass = CALl.loudDiff(mk(f => f < 200 ? -6 : 0, 0), [0, 1]);
  const oc = G.map(f => f < 200 ? -6 : 0).filter((_, i) => G[i] >= 200 && G[i] <= 4000), old = oc.reduce((t, v) => t + v, 0) / oc.length;
  ok(bass < -0.5 && bass > -3, `taglio di 6 dB solo sotto i 200 Hz: ora conta (${bass.toFixed(2)} dB; il calcolo di prima dava ${old.toFixed(1)} dB)`);
  ok(CALl.kWeightDb(20) < -6 && Math.abs(CALl.kWeightDb(1000) - 0.7) < 0.3 && CALl.kWeightDb(8000) > 3, 'pesatura K: bassissimi pesano poco, alti +4 dB');
}

{
  console.log('3.22.2: cassa spenta, fin dove scende la cassa, regola che ferma l\'aumento, fase mista solo se serve');
  const CA = require('../app/calmath.js'), DS = require('../app/dsp.js'), G = CA.GRID, fs = 48000, flat = [{ f: 20, db: 0 }, { f: 20000, db: 0 }];
  const run = (c, x) => { let a = 0, b = 0; return x.map(v => { const y = c[0] * v + a; a = c[1] * v - c[4] * y + b; b = c[2] * v - c[5] * y; return y; }); };
  const cassa = L => { let h = new Float32Array(19200); h[960] = 1; for (const [f, g, q] of L) h = run(DS.biquadCoefs('peaking', f, q, g, fs), h); return h; };
  const o = { custom: flat, target: null, fmin: 30, fmax: 20000, fixedRange: true, maxBoost: 6, maxCut: 12, safe: true, fs, intero: true, low0: true };
  { const m = l => JSON.stringify(CA.muti(l)); ok(m({ 0: 0, 1: -3 }) === '{"muta":[],"debole":[]}', 'cassa spenta: differenze normali, nessun avviso'); ok(CA.muti({ 0: -40, 1: 0 }).muta[0].k === 0 && CA.muti({ 0: 0, 1: -33 }).muta[0].k === 1, 'cassa spenta: riconosciuta a sinistra e a destra'); ok(CA.muti({ 0: -14, 1: 0 }).debole[0].db === 14 && !CA.muti({ 0: -14, 1: 0 }).muta.length, 'cassa debole: solo avviso');
    ok(CA.muti({ 0: 0, 1: 0, 2: -8, 3: -12, 4: -9, 5: -9 }).muta.length === 0 && CA.muti({ 0: 0, 1: 0, 3: -40 }).muta[0].k === 3, 'cassa spenta: impianto 5.1 e sub'); }
  { const giu = (fc, buco) => G.map(f => -10 * Math.log10(1 + (fc / f) ** 8) - (buco ? 14 * Math.exp(-3 * (Math.log2(f / 60) / .55) ** 2) : 0)), a = CA.autoLo(giu(35, false), flat), b = CA.autoLo(giu(35, true), flat), c = CA.autoLo(giu(85, false), flat);
    ok(a < 40 && Math.abs(a - b) < 3, `cassa che arriva a 35 Hz con un vuoto a 60 Hz: il vuoto non è la fine della cassa (${a} e ${b} Hz)`); ok(c > 60, `cassa piccola: sotto ${c} Hz non si forza`); }
  { const x = { ...o, maxBoost: 12, sblocco: true }, m = G.map(f => -14 * Math.exp(-2 * (Math.log2(f / 52) / .8) ** 2)), at = f => Math.round(48 * Math.log2(f / G[0])), p = CA.designFIR(m, x).correction, q = CA.designFIR(m, { ...x, vicino: true }).correction, n = CA.designFIR(m, { ...o, vicino: true }).correction;
    ok(q[at(50)] > p[at(50)] + 3 && G.every((f, i) => q[i] <= CA.tettoAlto(f) + 1e-6), `sbloccato, misura nuova: a 50 Hz +${q[at(50)].toFixed(1)} dB (prima ${p[at(50)].toFixed(1)}), mai oltre il tetto`); ok(G.every((f, i) => n[i] <= CA.safeCap(f) + 1e-6), 'senza sblocco valgono i limiti di sempre'); }
  { // un calo sottile (una cancellazione) accanto a uno largo: non si riempie e non fa gradini. Stanze a caso, aumento sbloccato
    let z = 4711, su = 0; const r = () => (z = z * 16807 % 2147483647) / 2147483647, u = (p, q) => p + (q - p) * r(), gob = (f0, g, w) => f => g * Math.exp(-4 * Math.log(2) * (Math.log2(f / f0) / w) ** 2);
    for (let k = 0; k < 40; k++) { const P = Array.from({ length: 14 }, () => gob(25 * 2 ** u(0, 4.5), r() < .5 ? u(2, 12) : -u(2, 18), u(.08, 1))), m = G.map(f => P.reduce((a, g) => a + g(f), 0)), s6 = CA.smooth(m, 6), c = CA.designFIR(m, { ...o, maxBoost: 12, sblocco: true, vicino: true }).correction;
      for (let j = 1; G[j] < 500; j++) if (c[j] > 0 && c[j - 1] > 0) su = Math.max(su, Math.abs(c[j] - c[j - 1]) - 2 * Math.abs(s6[j] - s6[j - 1])); }
    ok(su < 2, `aumenti senza gradini anche a 12 dB: al massimo ${su.toFixed(2)} dB tra due punti vicini`);
    const c = CA.designFIR(G.map(f => gob(60, -10, .9)(f) + gob(78, -14, .1)(f)), { ...o, maxBoost: 12, sblocco: true, vicino: true }).correction, a = f => c[Math.round(48 * Math.log2(f / G[0]))]; ok(a(78) < 10.5 && Math.abs(a(78) - a(74)) < 3, `calo sottile a 78 Hz dentro uno largo: +${a(78).toFixed(1)} dB invece dei 17 che mancano`); }
  const F = (m, x) => CA.fermo(m, { ...o, ...x }), st = (f0, g, w) => G.map(f => -g * Math.exp(-4 * Math.log(2) * (Math.log2(f / f0) / w) ** 2));
  const z = F(st(50, 14, 1.4), { maxBoost: 12, sblocco: true }); ok(z.why === 'protezione' && z.cap < 5 && z.f < 70, `regola: a ${Math.round(z.f)} Hz ferma la protezione a ${z.cap.toFixed(1)} dB anche con 12`);
  ok(F(st(120, 14, 1.4), { maxBoost: 6 }).why === 'scelta', 'regola: a 120 Hz ferma il massimo scelto'); ok(F(st(120, 14, 0.2), { maxBoost: 12, sblocco: true }).why === 'stretto', 'regola: il calo stretto è detto'); ok(F(G.map(() => 0), {}) === null, 'regola: niente da dire se arriva alla curva');
  { const I = [cassa([])], h = CA.designFIR(G.map(() => 0), { custom: flat, fs }).fir, d = CA.delayFir(h, 1024, 16384); ok(!CA.phaseGain(I, [1], d, d, 1024, fs).ok, 'fase mista: se non migliora non si usa');
    const ap = f => { let x = new Float32Array(19200); x[960] = 1; for (let i = 0; i < 6; i++) { const w = 2 * Math.PI * f / fs, c = Math.cos(w), al = Math.sin(w) / 1.4, a0 = 1 + al; x = run([(1 - al) / a0, -2 * c / a0, 1, 1, -2 * c / a0, (1 - al) / a0], x); } return x; }, X = ap(70), inv = new Float32Array(16384); for (let i = 0; i <= 1024; i++) inv[1024 - i] = X[960 + i] || 0;
    const g = CA.phaseGain([X], [1], d, inv, 1024, fs); ok(g.ms < -1, `fase mista: riconosce quando raccoglie i bassi (${g.ms} ms)`); }
}

{
  console.log('Fase mista: coerenza tra i punti e controllo del pre-ringing');
  const CALm = require('../app/calmath.js'), fs = 48000; let sd = 11; const rnd = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
  const room = (p, amp) => { const n = fs * 0.5, h = new Float32Array(n), d = 200; h[d] = 1; for (let r = 0; r < 12; r++) { const t = d + Math.round((1 + rnd() * 25) * fs / 1000); h[t] += (rnd() - 0.5) * 0.8; }
    for (const [f, a, tau] of [[42, 0.5, 0.35], [68, 0.4, 0.25], [115, 0.3, 0.18], [170, 0.25, 0.12], [260, 0.2, 0.08]]) { const ph = rnd() * 2 * Math.PI; for (let i = d; i < n; i++) { const t = (i - d) / fs; h[i] += amp * a * Math.exp(-t / tau) * Math.sin(2 * Math.PI * f * t + ph); } } return h; };
  for (const amp of [1, 3]) {
    const irs = [0, 1, 2, 3].map(() => room(0, amp)), meas = CALm.averageW(irs.map(ir => CALm.response(ir, fs, 190).mag), [2, 1, 1, 1], 0);
    const r = CALm.designMixed(meas, irs, [2, 1, 1, 1], { custom: [{ f: 20, db: 0 }, { f: 20000, db: 0 }], fs, taps: 16384, pre: 1024, fMix: 350, maxBoost: 2, maxCut: 12, limit: 500, deadband: 1 });
    const pr = CALm.preRingDb(r.fir, fs);
    ok(pr <= -40 + 1e-9, `stanza con modi ${amp === 1 ? 'normali' : 'molto forti'}: pre-ringing ${pr.toFixed(1)} dB (massimo −40), ${r.mixed ? 'fase mista con forza ' + r.phaseStrength : 'fase minima'}`);
    // L e R collegati: la forza della correzione di fase si può limitare a quella dell'altra cassa
    for (const mx of [0.5, 0]) { const q = CALm.designMixed(meas, irs, [2, 1, 1, 1], { custom: [{ f: 20, db: 0 }, { f: 20000, db: 0 }], fs, taps: 16384, pre: 1024, fMix: 350, maxBoost: 2, maxCut: 12, limit: 500, deadband: 1, maxStrength: mx });
      let pk = 0, pm = 0; for (let i = 0; i < q.fir.length; i++) { const a = Math.abs(q.fir[i]); if (a > pm) { pm = a; pk = i; } }
      ok(q.phaseStrength <= mx && pk >= 1024, `forza limitata a ${mx}: risultato ${q.phaseStrength}, stessa latenza (picco al campione ${pk})`); }
  }
}

{
  console.log('Frequenza dei filtri degli slot: non dipende dalle misure aperte in Calibra');
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'app', 'app.js'), 'utf8');
  const fn = src.match(/function firFsOf\(p\)\{[^\n]*\}/)[0];
  ok(!/__calM/.test(fn), 'firFsOf non guarda più le misure in memoria');
  const firFsOf = new Function(fn + ';return firFsOf')();
  ok(firFsOf({ firFs: 44100 }) === 44100 && firFsOf({ calib: { fs: 96000 } }) === 96000 && firFsOf({}) === 0, 'usa la frequenza salvata nello slot');
  const ui = require('fs').readFileSync(require('path').join(__dirname, '..', 'app', 'calui.js'), 'utf8');
  ok(/only=\[\.\.\.new Set\(\[\.\.\.only,0,1\]\)\]/.test(ui), 'ricalcolo parziale: L e R sempre insieme');
}

{
  console.log('Zona morta morbida');
  const CALz = require('../app/calmath.js'), G = CALz.GRID, flatT = [{ f: 20, db: 0 }, { f: 20000, db: 0 }];
  const pk = (db, f0) => G.map(f => db * Math.exp(-0.5 * (Math.log2(f / f0) / 0.15) ** 2));
  const cut = db => -Math.min(...CALz.designFIR(pk(db, 100), { custom: flatT, fs: 48000, maxBoost: 2, maxCut: 12, taps: 8192, limit: 500, deadband: 1 }).correction);
  const c6 = cut(6), c15 = cut(1.5), c08 = cut(0.8);
  ok(c6 > 5.3, `picco di 6 dB: tagliato di ${c6.toFixed(1)} dB (prima 5)`);
  ok(c15 > 0.6 && c15 < 1.3, `scarto di 1,5 dB: raccordo, tagliato di ${c15.toFixed(2)} dB`);
  ok(c08 < 1e-9, 'scarto di 0,8 dB: non si tocca');
}

{
  console.log('Avvio con Windows e aggiornamenti (segnalazioni dei tester)');
  const fsx = require('fs'), M = fsx.readFileSync(require('path').join(__dirname, '../main.js'), 'utf8'), U = fsx.readFileSync(require('path').join(__dirname, '../app/calui.js'), 'utf8');
  const lf = M.slice(M.indexOf('function launchAfterQuit'), M.indexOf('function launchViaCmd'));
  ok(/spawn\(file, args, \{ detached: true, stdio: 'ignore', windowsHide: true \}\)/.test(lf) && !/cmd\.exe|ping/.test(lf), 'aggiornamento: l\'installer parte direttamente, senza la finestra nera del prompt (cmd resta solo come riserva)');
  ok(/if \(hidden\) try \{ fs\.writeFileSync\(hiddenFlag\(\)/.test(M) && /if \(!hidden && takeHiddenFlag\(\)\)/.test(M) && /path\.join\(userDir\(\), 'riparti-nascosto\.json'\)/.test(M), 'aggiornamento all\'avvio con Windows: la versione nuova riparte nascosta nella barra');
  ok(/app\.on\('second-instance', \(e, argv\) => \{ if \(win && !\(argv \|\| \[\]\)\.includes\('--nascosto'\)\)/.test(M), 'un secondo avvio nascosto non apre la finestra');
  ok(/openAtLogin: !!on, args: \['--nascosto'\]/.test(M), 'avvio con Windows sempre con --nascosto');
  const dl = M.slice(M.indexOf("ipcMain.handle('update-download'"), M.indexOf("ipcMain.handle('update-install'"));
  ok(/base \+ '-' \+ String\(o\.version\)/.test(dl) && !/if \(!isFile\(dest\)\) await download/.test(dl) && /cleanUpdDir\(\[path\.basename\(dest\)\]\)/.test(dl), 'aggiornamento: file con la versione nel nome e scaricato sempre da capo (un installer vecchio rimasto non viene più preso per quello nuovo)');
  ok(/if \(cleanUpdDir\(\[\]\)\) setTimeout\(\(\) => cleanUpdDir\(\[\]\), 60000\)/.test(M), 'aggiornamento: l\'installer ancora bloccato al primo avvio si cancella un minuto dopo');
  const B = fsx.readFileSync(require('path').join(__dirname, '../.github/workflows/build.yml'), 'utf8');
  ok(B.indexOf('sha256sum') < B.indexOf('files=(fisso/*)'), 'release: i checksum SHA256 vengono caricati insieme ai programmi');
  ok(!/sono scambiati:|quasi sicuramente|Sistema i cavi/.test(U) && /potrebbero essere scambiati/.test(U), 'avvisi del controllo collegamenti scritti come sospetti da verificare, non come certezze');
}

(async () => {
  console.log('Export SigmaStudio / ADAU');
  const saved = [];
  global.window = { CinemaDSP: DSP, CinemaCal: {}, cabina: { saveBundle: async bundle => { saved.push(bundle); return 'SigmaStudio test'; } } };
  require('../app/rew.js');
  const REW = global.window.RCRew;
  {
    console.log('Esportazioni: PEQ generico, curva obiettivo, pacchetto Roon');
    const CALr = require('../app/calmath.js'); global.window.CinemaCal = CALr;
    const peq = [{ type: 'peaking', f: 63.2, g: -4.5, q: 3.2 }, { type: 'lowshelf', f: 120, g: 2, q: 0.7 }];
    const Rr = { fs: 48000, ch: { 0: { trim: -2.3, delay: 0.42, peq, target: CALr.GRID.map(f => f < 200 ? 4 : 0) }, 1: { trim: 1.9, delay: 0, peq: [peq[0]], target: CALr.GRID.map(() => 0) } } };
    const g = REW.peqGeneric(Rr, [0, 1], k => Rr.ch[k].peq, 'test');
    const csv = g.find(x => /PEQ\.csv$/.test(x.name)).text.trim().split('\n'), csvIt = g.find(x => /Excel IT/.test(x.name)).text.trim().split('\n');
    ok(csv.length === 4 && csv[1] === 'L,1,PK,63.2,-4.50,3.200,-2.3,0.42', 'CSV: un filtro per riga con frequenza, guadagno e Q (' + csv[1] + ')');
    ok(csvIt[1] === 'L;1;PK;63,2;-4,50;3,200;-2,3;0,42', 'CSV per Excel italiano: punto e virgola e virgola decimale');
    const tc = REW.targetCurveText(Rr, { target: 'Test' }).trim().split('\n');
    const bp = tc.slice(tc.indexOf('BREAKPOINTS') + 1).map(l => l.split(' ').map(Number));
    ok(tc[0] === 'NAME' && tc.includes('BREAKPOINTS') && Math.abs(bp[0][0] - 20) < 0.01 && Math.abs(bp[bp.length - 1][0] - 20000) < 0.01, 'curva obiettivo: intestazione e punti da 20 Hz a 20 kHz');
    ok(Math.abs(bp[0][1] - 4) < 0.01 && bp.filter(x => x[0] > 300).every(x => Math.abs(x[1]) < 0.01), 'curva obiettivo: 0 dB a 1 kHz, forma conservata');
    const ady = { title: 'x', detectedChannels: [{ commandId: 'FL', customTargetCurvePoints: [], customLevel: -1.5, responseData: { '0': [0.1, 0.2] } }, { commandId: 'FR', customTargetCurvePoints: ['{100.0, 1.000}'], customDistance: 3.1 }, { commandId: 'SW1', customTargetCurvePoints: [] }], extra: { keep: true } };
    const ar = REW.adyApply(JSON.stringify(ady), Rr), ao = JSON.parse(ar.text), fl = ao.detectedChannels[0].customTargetCurvePoints;
    ok(ar.channels.join() === 'FL,FR' && /^\{\d+\.\d, -?\d+\.\d{3}\}$/.test(fl[0]) && fl.length > 25 && JSON.stringify(ao.detectedChannels[2].customTargetCurvePoints) === '[]', '.ady: curva obiettivo scritta come {freq, guadagno} solo sui canali calibrati (' + fl[0] + ')');
    ok(ao.detectedChannels[0].customLevel === -1.5 && ao.detectedChannels[1].customDistance === 3.1 && ao.extra.keep && ao.detectedChannels[0].responseData['0'][1] === 0.2 && JSON.stringify(Object.keys(ao)) === JSON.stringify(Object.keys(ady)), '.ady: livelli, distanze, misure e tutto il resto invariati');
    let adyBad = 0; for (const t of ['nope', '{"a":1}', JSON.stringify({ detectedChannels: [{ commandId: 'SBL' }] })]) try { REW.adyApply(t, Rr); } catch (e) { adyBad++; }
    ok(adyBad === 3, '.ady: file non validi o senza canali corrispondenti rifiutati');
    const fir = new Float32Array(4096); fir[100] = 1; fir[101] = -0.5;
    const rs = REW.resampleFir(fir, 48000, 44100);
    const mag = (h, fs, f) => { let re = 0, im = 0; for (let i = 0; i < h.length; i++) { re += h[i] * Math.cos(2 * Math.PI * f * i / fs); im -= h[i] * Math.sin(2 * Math.PI * f * i / fs); } return 20 * Math.log10(Math.hypot(re, im)); };
    ok([100, 1000, 10000].every(f => Math.abs(mag(fir, 48000, f) - mag(rs, 44100, f)) < 0.1), 'FIR ricampionato a 44,1 kHz: stessa risposta (entro 0,1 dB)');
    const Rz = { fs: 48000, ch: { 0: { fir, trim: 0, delay: 0 }, 1: { fir, trim: -1, delay: 0.5 } } };
    const z = REW.roonZip(Rz, [0, 1], { mode: 'fir' }), dv = new DataView(z.buffer);
    let p = 0, names = [], okCrc = true; while (dv.getUint32(p, true) === 0x04034b50) { const sz = dv.getUint32(p + 18, true), nl = dv.getUint16(p + 26, true), nm = new TextDecoder().decode(z.subarray(p + 30, p + 30 + nl)), data = z.subarray(p + 30 + nl, p + 30 + nl + sz); if (REW.crc32(data) !== dv.getUint32(p + 14, true)) okCrc = false; names.push(nm); if (/48000\.cfg$/.test(nm)) global.__cfg = new TextDecoder().decode(data); p += 30 + nl + sz; }
    ok(okCrc && names.includes('L_44100.wav') && names.includes('R_48000.wav') && names.includes('RoomCurve_44100.cfg') && names.includes('RoomCurve_48000.cfg'), 'zip per Roon: WAV per canale e .cfg per 44,1 e 48 kHz, CRC giusti');
    const cl = global.__cfg.split('\r\n');
    ok(cl[0] === '48000 2 2 0' && cl[3] === 'L_48000.wav' && cl[5] === '0.0' && cl[7] === 'R_48000.wav' && cl[9] === '1.0', 'cfg di Roon: frequenza, canali e percorsi nel formato del convolver');
  }
  const expected = ['0x00400000', '0x00200000', '0xFFE00000', '0x00400000', '0xFFF00000'];
  ok(JSON.stringify(REW.sigmaBiquad([0.5, 0.25, -0.25, 1, -0.5, 0.125])) === JSON.stringify(expected),
    'biquad noto convertito in 5.23 (ordine b0, b1, b2, a1, a2 e segno feedback SigmaStudio)');
  ok(REW.sigmaHex(1) === '0x00800000' && REW.sigmaHex(-1) === '0xFF800000', 'unità e segno in complemento a due Q23');
  const q23 = hex => { const n = parseInt(hex.slice(2), 16); return (n >= 0x80000000 ? n - 0x100000000 : n) / 0x800000; };
  const adauResponse = (c, f, fs) => {
    const w = 2 * Math.PI * f / fs, a1 = c[3], a2 = c[4];
    const nr = c[0] + c[1] * Math.cos(w) + c[2] * Math.cos(2 * w);
    const ni = -c[1] * Math.sin(w) - c[2] * Math.sin(2 * w);
    const dr = 1 - a1 * Math.cos(w) - a2 * Math.cos(2 * w);
    const di = a1 * Math.sin(w) + a2 * Math.sin(2 * w), den = dr * dr + di * di;
    return [(nr * dr + ni * di) / den, (ni * dr - nr * di) / den];
  };
  for (const [type, f0, gain, q] of [['peaking', 1000, -6, 1.2], ['highshelf', 5000, 4, 0.7]]) {
    const fs = 48000, original = DSP.biquadCoefs(type, f0, q, gain, fs);
    const exported = REW.sigmaBiquad(original).map(q23);
    for (const f of [80, f0, 12000]) {
      const want = DSP.biquadH(original, f, fs), got = adauResponse(exported, f, fs);
      ok(Math.hypot(want[0] - got[0], want[1] - got[1]) < 0.00001,
        `${type}: risposta ADAU ricostruita coincide a ${f} Hz (Q23)`);
    }
  }
  let outOfRange = false; try { REW.sigmaHex(16); } catch (e) { outOfRange = e instanceof RangeError; }
  ok(outOfRange, 'valori non rappresentabili in 5.23 rifiutati');
  const exportResult = { fs: 44100, ch: {
    0: { peq: [{ type: 'peaking', f: 1000, g: -6, q: 1 }], trim: -2, delay: 1.25, inv: false },
    3: { peq: [{ type: 'peaking', f: 80, g: 3, q: 2 }], trim: -1, delay: 2, inv: true }
  } };
  const info = { mode: 'peq', target: 'test', peqAlt: () => [], xover: null, xoverOf: k => k === 0 ? 80 : null };
  await REW.exportFilters(exportResult, info);
  const allFiles = saved[0].files, sigmaL = allFiles.find(f => f.name === 'SigmaStudio/L.txt');
  const sigmaLfe = allFiles.find(f => f.name === 'SigmaStudio/LFE.txt');
  ok(!!sigmaL && !!sigmaLfe, 'export completo: file SigmaStudio per i canali calibrati');
  ok(sigmaL.text.includes('# Sample rate: 44100 Hz') && sigmaL.text.includes('# Number of sections: 1'),
    'export completo: sample rate della calibrazione e numero di sezioni nell’intestazione');
  ok(sigmaL.text.startsWith('# IMPORTANT: Coefficients are valid ONLY at 44100 Hz') &&
    sigmaL.text.includes('# Channel delay: 1.25 ms / 55 samples') && sigmaL.text.includes('# Channel level: -2.0 dB') &&
    sigmaL.text.includes('# Crossover: 80.0 Hz') && sigmaL.text.includes('Suggested input attenuation:'),
    'scheda: limite di sample rate, ritardo, livello, crossover e headroom suggerito');
  ok(sigmaL.text.includes('b0=0x') && sigmaL.text.includes('a2=0x') && allFiles.some(f => f.name === 'SigmaStudio/LEGGIMI.txt'),
    'export completo: coefficienti esadecimali e note sul formato inclusi');
  await REW.exportSigmaStudio(exportResult, info);
  ok(saved[1].files.some(f => f.name === 'L.txt') && saved[1].files.some(f => f.name === 'LFE.txt'),
    'export dedicato SigmaStudio: una scheda per canale');
  await REW.exportSigmaStudio(exportResult, { ...info, mode: 'fir', peqAlt: () => exportResult.ch[0].peq });
  ok(saved[2].files.find(f => f.name === 'L.txt').text.includes('PEQ approximation only; original FIR filters are not included.'),
    'modo FIR: scheda avvisa che esporta solo una PEQ approssimata, non i FIR originali');
  let overflow = false;
  try { REW.sigmaStudioText([{ type: 'peaking', f: 1000, g: 200, q: 1 }], 48000, 0, { trim: 0, delay: 0 }, { mode: 'peq' }); }
  catch (e) { overflow = /SigmaStudio L sezione 1 b0/.test(e.message); }
  ok(overflow, 'coefficiente fuori range rifiutato con canale, sezione e coefficiente nel messaggio');

  console.log('Esporta per REW (prima e dopo)');
  {
    const CLx = require('../app/calmath.js'); global.window.CinemaCal = CLx; const G = CLx.GRID, fsx = 48000;
    const imp = (n, at, amp) => { const a = new Float32Array(n); a[at] = amp; return CLx.irEnc(a); };
    const b64ab = b64 => { const u = Buffer.from(b64, 'base64'); return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength); };
    const pk = h => { let m = 0; for (let i = 1; i < h.length; i++) if (Math.abs(h[i]) > Math.abs(h[m])) m = i; return m; };
    const Mx = { fs: fsx, positions: [{ ch: { 0: { ir: imp(200, 10, 0.005), arr: 0.010 }, 1: { ir: imp(200, 10, 0.004), arr: 0.012 } } }, null, { ch: { 0: { ir: imp(200, 10, 0.003), arr: 0.02 } } }],
      verify: { date: '2026-12-22T09:30:00.000Z', ch: { 0: { mag: G.map(() => 1), ir: imp(300, 20, 0.009) }, 1: { mag: G.map(() => 1.5), ir: imp(300, 20, 0.008) } }, before: { 0: { mag: G.map(() => -2), ir: imp(300, 20, 0.007) }, 1: { mag: G.map(() => -2.5), ir: imp(300, 20, 0.006) } } } };
    const Rx = { ch: { 0: { meas: G.map(() => 0.5), pred: G.map(() => -1) }, 1: { meas: G.map(() => 0.25), pred: G.map(() => -1.25) } } };
    const r = REW.beforeAfterFiles(Mx, Rx, { lang: 'it', lbl: ['L', 'R'], slot: 'Slot 1 · Film', date: '2026-12-22' }), F = n => r.files.find(f => f.name === n);
    const d1 = '1 PRIMA e DOPO calcolato - media dei punti/', d2 = '2 PRIMA e DOPO misurato - punto 1 (Misura di verifica)/', d3 = '3 Misure della calibrazione - senza correzione/';
    ok(F(d1 + 'PRIMA media L.txt') && F(d1 + 'DOPO calcolato media R.txt') && r.nAvg === 2 && r.nCalc === 2, 'REW prima/dopo: cartella 1 con PRIMA e DOPO calcolato (media dei punti), anche senza Misura di verifica');
    const l1 = F(d1 + 'PRIMA media L.txt').text.trim().split('\n'), l2 = F(d1 + 'DOPO calcolato media L.txt').text.trim().split('\n');
    ok(l1.length === G.length + 2 && l1[2] === '20.00 0.50' && l2[2] === '20.00 -1.00' && l2[0].startsWith('* RoomCurve - DOPO calcolato media L'), 'REW prima/dopo: PRIMA = media misurata, DOPO calcolato = media con la correzione (' + l1[2] + ' / ' + l2[2] + ')');
    ok(F(d2 + 'PRIMA P1 L.txt') && F(d2 + 'DOPO misurato P1 L.txt') && F(d2 + 'PRIMA P1 R.wav') && F(d2 + 'DOPO misurato P1 R.wav') && r.nVer === 2 && r.nIr === 2, 'REW prima/dopo: cartella 2 con PRIMA e DOPO misurato dalla Misura di verifica, in .txt e .wav');
    const lp = F(d2 + 'PRIMA P1 L.txt').text.trim().split('\n'), la = F(d2 + 'DOPO misurato P1 R.txt').text.trim().split('\n');
    ok(lp[2] === '20.00 -2.00' && la[2] === '20.00 1.50', 'REW prima/dopo: .txt della Misura di verifica con i suoi livelli (' + lp[2] + ' / ' + la[2] + ')');
    const W = n => REW.wavDecode(b64ab(F(n).b64)).chs[0], g = Math.pow(10, r.wavGainDb / 20);
    const wP = W(d2 + 'PRIMA P1 L.wav'), wA = W(d2 + 'DOPO misurato P1 L.wav'), cL = W(d3 + 'Calibrazione P1 L.wav'), cR = W(d3 + 'Calibrazione P1 R.wav');
    ok(Math.abs(Math.abs(wA[20]) - 0.5) < 1e-4 && Math.abs(r.wavGainDb - 20 * Math.log10(0.5 / 0.009)) < 0.06, 'REW prima/dopo: .wav alzati tutti dello stesso guadagno, il più forte a -6 dBFS (+' + r.wavGainDb + ' dB)');
    ok(Math.abs(wP[20] / wA[20] - 0.7 / 0.9) < 1e-4 && Math.abs(cL[10] / wA[20] - 0.005 / 0.009) < 1e-4, 'REW prima/dopo: tra i .wav le differenze di livello restano quelle vere');
    ok(pk(cL) === 10 && pk(cR) === 10 + 96 && F(d3 + 'Calibrazione P3 L.wav') && !r.files.some(f => /P2 /.test(f.name)) && r.nPts === 3, 'REW prima/dopo: misure dei punti in .wav con i tempi di arrivo relativi, punti vuoti saltati');
    const rd = F('LEGGIMI - README.txt').text, vt = new Date('2026-12-22T09:30:00.000Z'), p2 = n => String(n).padStart(2, '0');
    ok(/PRIMA = senza correzione\. DOPO = con la correzione\./.test(rd) && /BEFORE = without correction/.test(rd) && /Slot 1 · Film/.test(rd) && rd.includes(vt.getFullYear() + '-' + p2(vt.getMonth() + 1) + '-' + p2(vt.getDate()) + ' ' + p2(vt.getHours()) + ':' + p2(vt.getMinutes())) && /Import frequency response/.test(rd) && /Import impulse response/.test(rd) && rd.includes('(+' + r.wavGainDb + ' dB)') && !/cartella 2 \(DOPO misurato\) manca/.test(rd), 'REW prima/dopo: LEGGIMI in italiano e inglese, con slot, data della verifica, guadagno dei .wav e come aprirli in REW');
    const r0 = REW.beforeAfterFiles({ fs: fsx, positions: Mx.positions }, Rx, { lang: 'it', date: '2026-12-22' });
    ok(r0.nVer === 0 && r0.nCalc === 2 && !r0.files.some(f => f.name.startsWith('2 ')) && r0.nPts === 3 && /cartella 2 \(DOPO misurato\) manca/.test(r0.files.find(f => /LEGGIMI/.test(f.name)).text), 'REW prima/dopo: senza Misura di verifica ci sono il DOPO calcolato e le misure, e il LEGGIMI spiega come avere il DOPO misurato');
    const old = JSON.parse(JSON.stringify(Mx)); for (const k in old.verify.ch) { delete old.verify.ch[k].ir; delete old.verify.before[k].ir; }
    const r1 = REW.beforeAfterFiles(old, Rx, { lang: 'it', date: '2026-12-22' });
    ok(r1.nVer === 2 && r1.nIr === 0 && !r1.files.some(f => /^2 .*\.wav$/.test(f.name)) && /versione precedente/.test(r1.files.find(f => /LEGGIMI/.test(f.name)).text), 'REW prima/dopo: verifica di una versione precedente, solo .txt e avviso di rifarla');
    const re = REW.beforeAfterFiles(Mx, Rx, { lang: 'en', lbl: ['L', 'R'], date: '2026-12-22' }), rde = REW.beforeAfterFiles(Mx, Rx, { lang: 'de', lbl: ['L', 'R'], date: '2026-12-22' });
    ok(re.files.some(f => f.name === '1 BEFORE and AFTER calculated - average of the points/AFTER calculated average L.txt') && re.files.some(f => f.name === '2 BEFORE and AFTER measured - point 1 (Verification measurement)/AFTER measured P1 L.wav') && rde.files.some(f => f.name === '2 VORHER und NACHHER gemessen - Punkt 1 (Kontrollmessung)/NACHHER gemessen P1 L.txt'), 'REW prima/dopo: nomi in inglese e tedesco');
    const nb = saved.length; global.window.cabina.saveBundle = async b => { saved.push(b); return 'cartella test'; };
    const ex = await REW.exportBeforeAfter(Mx, Rx, { lang: 'it', lbl: ['L', 'R'], date: '2026-12-22', title: 'Scegli dove salvare le misure per REW' }), sb = saved[nb];
    ok(ex && ex.dir === 'cartella test' && ex.nVer === 2 && sb.folder === 'RoomCurve per REW - prima e dopo 2026-12-22' && sb.title === 'Scegli dove salvare le misure per REW' && sb.files.find(f => /PRIMA P1 L\.txt$/.test(f.name)).text.includes('\r\n') && sb.files.find(f => /PRIMA P1 L\.wav$/.test(f.name)).b64, 'REW prima/dopo: salvataggio in una cartella sola, testi con a capo di Windows');
    global.window.cabina.saveBundle = async () => null;
    ok(await REW.exportBeforeAfter(Mx, Rx, { lang: 'it' }) === null, 'REW prima/dopo: annullando la scelta della cartella non succede niente');
    const CU = require('fs').readFileSync(require('path').join(__dirname, '../app/calui.js'), 'utf8'), MJ = require('fs').readFileSync(require('path').join(__dirname, '../main.js'), 'utf8');
    const vsrc = CU.slice(CU.indexOf('async function verify(){'), CU.indexOf('M.verify=v;'));
    ok(/ir:CAL\.irEnc\(Float32Array\.from\(ir\.slice\(ia,ia\+Math\.round\(fs\*IR_MS\/1000\)\),v=>v\*gv\)\)/.test(vsrc) && /A\.D\.dsp\.on=false;await A\.applyDSP\(\)/.test(vsrc) && /pass\('senza correzione'\)/.test(vsrc) && /pass\('con la correzione'\)/.test(vsrc), 'Misura di verifica: salva anche la risposta all\'impulso, prima e dopo, con la stessa procedura di prima');
    const mis = CU.slice(CU.indexOf('const rewBtns='), CU.indexOf('function curPt()')) + CU.slice(CU.indexOf('function vMis()'), CU.indexOf('function drawMeas('));
    const esp = CU.slice(CU.indexOf("esr('Prima e dopo, per REW'"), CU.indexOf("esr('Filtri per altri programmi'"));
    ok(mis.length > 0 && !/data-c="(rewba|export|rew|torew)"/.test(mis) && /data-c="clear"/.test(mis) && /data-c="import"/.test(mis) && /data-c="fromrewmdat"/.test(mis), 'passo Misura: restano importazioni e «Cancella tutto», niente esportazioni');
    ok(/data-c="rewba"/.test(esp) && /data-c="torew"/.test(esp) && /data-c="rew"/.test(esp) && /data-c="export"/.test(esp) && !/allp[^]*data-c="rewba"/.test(CU.slice(CU.indexOf('function allPanel'), CU.indexOf('function allPanel') + 4000)), 'pagina Esporta: Esporta per REW (prima e dopo), Invia a REW, Per REW ed Esporta misure; niente pulsante in Curve e filtri');
    ok(/case'rewba':/.test(CU) && /case'export':/.test(CU) && /case'rew':/.test(CU) && /case'torew':/.test(CU) && /title: \(b && typeof b\.title === 'string' && b\.title\) \|\| T\('Scegli dove salvare i filtri'/.test(MJ), 'Esporta: le funzioni dei pulsanti sono le stesse di prima; finestra cartella col titolo giusto, filtri invariati');
  }

  console.log('Sintassi di tutti i file del programma (un apostrofo sbagliato blocca l\'app all\'avvio)');
  {
    const { execFileSync } = require('child_process'), fsx = require('fs'), px = require('path'), root = px.join(__dirname, '..');
    const files = fsx.readdirSync(px.join(root, 'app')).filter(f => f.endsWith('.js')).map(f => px.join(root, 'app', f)).concat(['main.js', 'preload.js'].map(f => px.join(root, f)));
    for (const f of files) { let good = true; try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); } catch (e) { good = false; } ok(good, 'sintassi ' + px.basename(f)); }
  }

  console.log('Correzione prudente: una cassa già buona non peggiora');
  {
    const CAL = require('../app/calmath.js'), G = CAL.GRID, flat = G.map(() => 0), wig = G.map(f => 0.8 * Math.sin(Math.log2(f) * 7));
    const hf = G.map(f => f > 2000 ? 5 * Math.sin(Math.log2(f) * 9) : 0);
    const o = { target: 'flat', fmin: 20, fmax: 20000, fs: 48000, taps: 4096, maxBoost: 3, maxCut: 12 };
    const mx = r => Math.max(...r.correction.map(Math.abs));
    const L5 = { ...o, limit: 500 };
    ok(mx(CAL.designFIR(flat, L5)) < 0.05, 'risposta già piatta: nessuna correzione');
    ok(mx(CAL.designFIR(wig, L5)) < 0.3, 'scarti piccoli (±0,8 dB): quasi nessuna correzione (' + mx(CAL.designFIR(wig, L5)).toFixed(2) + ' dB)');
    const r = CAL.designFIR(hf, L5);
    ok(Math.max(...G.map((f, i) => f > 800 ? Math.abs(r.correction[i]) : 0)) < 0.01, 'limite 500 Hz: sopra gli 800 Hz nessuna correzione');
    // tutta la banda («Decisa»): gli scarti stretti sopra i 500 Hz (qui ±5 dB ogni 1/9 d'ottava) non si inseguono, l'andamento largo sì
    const mxHF = r => Math.max(...G.map((f, i) => f > 1000 ? Math.abs(r.correction[i]) : 0));
    const rip = r => { const v = G.map((f, i) => f > 1500 && f < 15000 ? r.correction[i] : null).filter(x => x != null); return Math.max(...v) - Math.min(...v); };
    ok(rip(CAL.designFIR(hf, { ...o, deadband: 0 })) < 3, 'tutta la banda: sopra i 500 Hz segue solo l\'andamento largo (correzione varia di ' + rip(CAL.designFIR(hf, { ...o, deadband: 0 })).toFixed(1) + ' dB contro 10 dB della misura, prima quasi tutti)');
    const tiltM = G.map(f => f > 1000 ? 2 * Math.log2(f / 1000) : 0);
    ok(mxHF(CAL.designFIR(tiltM, { ...o, deadband: 0 })) > 3, 'tutta la banda: una pendenza larga degli acuti si corregge ancora');
    const pk = G.map(f => 6 * Math.exp(-Math.pow(Math.log2(f / 60) / 0.15, 2)) - 6 * Math.exp(-Math.pow(Math.log2(f / 150) / 0.4, 2)) - (f > 300 ? 4 : 0));
    const nr = CAL.designFIR(pk, { ...L5, natural: true }), at = f => nr.correction[G.findIndex(x => x >= f)];
    ok(at(60) < -2 && Math.max(...nr.correction) <= 0.001, 'Delicata: taglia il picco a 60 Hz e non alza mai (' + at(60).toFixed(1) + ' dB)');
  }

  { console.log('Ritardo tra sinistra e destra dalla fase, e bassi profondi interi');
    const C = require('../app/calmath.js'), CU2 = require('fs').readFileSync(require('path').join(__dirname, '../app/calui.js'), 'utf8'), fs = 48000, D2 = require('../app/dsp.js');
    // cassa a due vie finta: acuti che arrivano prima dei medi, più forti in una e più deboli nell'altra. La soglia sbaglia, la fase no
    const ir = (t, hf) => { const h = new Float64Array(9600), put = (at, g) => { for (let i = -24; i <= 24; i++) { const k = Math.floor(at) + i, x = k - at; h[k] += g * (Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos(Math.PI * x / 25.5)); } };
      const run = (c, x) => { let z1 = 0, z2 = 0; return x.map(v => { const q = c[0] * v + z1; z1 = c[1] * v - c[4] * q + z2; z2 = c[2] * v - c[5] * q; return q; }); }, lp = D2.biquadCoefs('lowpass', 2500, D2.BW_DB, 0, fs), hp = D2.biquadCoefs('highpass', 2500, D2.BW_DB, 0, fs);
      put(1000 + t, 1); const lo = run(lp, run(lp, h)), hi = run(hp, run(hp, h)); return Float32Array.from(h, (_, i) => (i >= 14 ? lo[i - 14] : 0) + hf * hi[i]); };
    const pts = [[0, 0, 0], [-.3, 0, 0], [.3, 0, 0], [0, -.3, 0], [0, .3, 0], [0, 0, .15], [-.3, -.3, -.1]], ch = (t, hf) => { const h = ir(t, hf), o = C.onset(h, fs).onset; return { arr: o / fs, ir: C.irEnc(h.slice(o - 960, o + 3000)) }; };
    const P = pts.map(q => { const d = 12.5 - 90 * q[0] + 8 * q[1]; return { ch: { 0: ch(60 + d / 2, 1), 1: ch(60 - d / 2, 0.02) } }; }), on = (P[0].ch[0].arr - P[0].ch[1].arr) * 1000, tru = 12.5 / 48, r = C.lrPhase(P, pts, fs);
    ok(Math.abs(on - tru) > 0.1 && r.ok && Math.abs(on + r.d - tru) < 0.03, `ritardo L/R: vero ${tru.toFixed(3)} ms, soglia ${on.toFixed(3)}, fase ${(on + r.d).toFixed(3)}`);
    ok(!C.lrPhase([], pts, fs).ok && !C.lrPhase([{ ch: { 0: P[0].ch[0] } }], pts, fs).ok, 'ritardo L/R: senza le due casse non si inventa niente');
    { let q = 7; const nz = () => { q = (q * 16807) % 2147483647; return q / 2147483647 - 0.5; }, N = () => ({ arr: 0.02, ir: C.irEnc(Float32Array.from({ length: 4000 }, (_, i) => i < 960 ? 0 : nz() * Math.exp(-(i - 960) / 900))) }); ok(!C.lrPhase(pts.map(() => ({ ch: { 0: N(), 1: N() } })), pts, fs).ok, 'ritardo L/R: risposte che non si somigliano = dubbio, restano gli arrivi'); }
    ok(/function lrFix\(\)\{if\(!M\|\|!M\.lp\|\|timeBad\(\)\)return null/.test(CU2) && /if\(pi===0\)\{M\.lp=1;newBase\(\)\}/.test(CU2) && /\.\.\.\(M\.lp\?\{low0:true\}:\{\}\)/.test(CU2), 'ritardo dalla fase e bassi interi solo per le misure nuove: calibrazioni di prima identiche');
    // sub con un picco della stanza a 20 Hz: a 12 Hz il suono passa intero, prima perdeva quanto a 20
    const meas = C.GRID.map(f => -20 + 9 * Math.exp(-((Math.log2(f / 21) * 2.2) ** 2)) - (f > 130 ? 24 * Math.log2(f / 130) : 0)), opt = { custom: [{ f: 20, db: 0 }, { f: 20000, db: 0 }], fmin: 15, fmax: 160, isSub: true, fs, maxCut: 12, maxBoost: 3 };
    const mag = (h, f) => { let a = 0, b = 0; for (let i = 0; i < h.length; i++) { a += h[i] * Math.cos(2 * Math.PI * f * i / fs); b += h[i] * Math.sin(2 * Math.PI * f * i / fs); } return 10 * Math.log10(a * a + b * b); };
    const h0 = C.designFIR(meas, opt).fir, h1 = C.designFIR(meas, { ...opt, low0: true }).fir; ok(mag(h0, 12) < -2 && Math.abs(mag(h1, 12)) < 0.3 && Math.abs(mag(h1, 8)) < 0.3 && Math.abs(mag(h1, 25) - mag(h0, 25)) < 0.4, `sub a 12 Hz: prima ${mag(h0, 12).toFixed(1)} dB, adesso ${mag(h1, 12).toFixed(1)}; a 25 Hz ${mag(h0, 25).toFixed(1)} e ${mag(h1, 25).toFixed(1)}`); }
  console.log('Rumore rosa a righe alterne (sperimentale)');
  {
    const RR = require('../app/righe.js'), CAL = require('../app/calmath.js'), fsr = 48000;
    for (const [n, ppm] of [[2, 0], [2, 80], [6, -60]]) {
      const S = RR.make(fsr, n), dl = [500, 517, 480, 611, 530, 560], g = [1, 0.8, 0.9, 0.5, 0.7, 0.6], len = 3 * S.P + 30000, x = new Float64Array(len), t0 = 9600; let r0 = 9; const rn = () => { r0 = (r0 * 16807) % 2147483647; return r0 / 2147483647 - 0.5; };
      for (let c = 0; c < n; c++) { const y = RR.render(S, c, 0.3); for (let i = 0; i < y.length; i++) { const a = t0 + i + dl[c]; if (a < len) x[a] += y[i] * g[c]; if (a + 700 < len) x[a + 700] += y[i] * g[c] * 0.4; } }
      for (let i = 0; i < len; i++) x[i] += rn() * 0.004;
      const m = Math.floor(len / (1 + Math.abs(ppm) * 1e-6)) - 40, z = new Float32Array(m); for (let i = 0; i < m; i++) { const q = i * (1 + ppm * 1e-6), i0 = Math.floor(q), f = q - i0; let v = 0; for (let j = -11; j <= 12; j++) { const u = j - f; v += (x[i0 + j] || 0) * (Math.abs(u) < 1e-9 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u)) * (0.5 + 0.5 * Math.cos(Math.PI * u / 13)); } z[i] = v; }
      const A = RR.analyze(z, t0, S), pk = A.ch && A.ch.map(c => { let b = 0; for (let i = 0; i < c.ir.length; i++) if (Math.abs(c.ir[i]) > Math.abs(c.ir[b])) b = i; return [b + c.off, c.ir[b]]; });
      ok(A.ch && Math.abs(A.ppm + ppm) < 2 && pk.every((v, c) => Math.abs(v[0] - pk[0][0] - dl[c] + dl[0]) <= 1 && Math.abs(v[1] / pk[0][1] - g[c] / g[0]) < 0.06), `${n} casse insieme, orologi ${ppm} ppm: ritardi e livelli giusti, orologio trovato ${A.ppm} ` + JSON.stringify(pk));
    }
    // riverbero: dai 683 ms del rumore rosa si legge fino a 1 s, dai soli 400 ms salvati no
    { let q = 5; const rn = () => { q = (q * 16807) % 2147483647; return q / 2147483647 - 0.5; }, h = Float32Array.from({ length: Math.round(fsr * 0.683) }, (_, i) => i ? rn() * 0.05 * Math.pow(10, -3 * i / fsr / 0.9) : 1), a = CAL.rtPack(CAL.rt60(h, fsr)), b = CAL.rtPack(CAL.rt60(h.slice(0, Math.round(fsr * 0.38)), fsr));
      ok(a.filter(v => Math.abs(v - 0.9) < 0.12).length >= 6 && b.filter(Boolean).length < 4, `riverbero di 0,9 s: letto dalla risposta intera ${a.join(' ')}, dai 400 ms ${b.join(' ')}`); }
    // schede a 96 e 192 kHz: i bassi si devono leggere come a 48 kHz. Il periodo era fisso in campioni: a 192 kHz le righe di una cassa distavano 6 Hz e due rimbombi si leggevano male
    for (const fsq of [48000, 96000, 192000]) {
      const S = RR.make(fsq, 2), F = [['highpass', 35, 0.707, 0], ['peaking', 27, 6, 8], ['peaking', 42, 9, 9], ['peaking', 71, 9, -6]].map(([t, f, q, g]) => DSP.biquadCoefs(t, f, t === 'highpass' ? DSP.BW_DB : q, g, fsq)), rec = new Float32Array(3 * S.P + Math.round(fsq * 0.4));
      for (let c = 0; c < 2; c++) { let y = RR.render(S, c, 0.3); for (const b of F) { let a1 = 0, a2 = 0, b1 = 0, b2 = 0; y = Float64Array.from(y, v => { const r = b[0] * v + b[1] * a1 + b[2] * a2 - b[4] * b1 - b[5] * b2; a2 = a1; a1 = v; b2 = b1; b1 = r; return r; }); } for (let i = 0; i < y.length && i + 480 < rec.length; i++) rec[i + 480] += y[i]; }
      const A = RR.analyze(rec, 0, S), ir = A.ch[0].ir, m = CAL.response(ir, fsq, Math.max(0, CAL.onset(ir, fsq).onset - Math.round(fsq * 0.002))).mag, v = CAL.GRID.map(f => F.reduce((q, b) => { const h = DSP.biquadH(b, f, fsq); return q + 10 * Math.log10(h[0] * h[0] + h[1] * h[1]); }, 0));
      const zone = CAL.GRID.map((f, i) => f >= 25 && f <= 200 ? Math.abs(m[i] - v[i] - (CAL.bandMean(m, 300, 2000) - CAL.bandMean(v, 300, 2000))) : 0), e = Math.max(...zone);
      ok(e < 1.2 && ir.length > 0.6 * fsq, `rumore rosa con la scheda a ${fsq / 1000} kHz: bassi letti giusti entro ${e.toFixed(1)} dB (a ${CAL.GRID[zone.indexOf(e)].toFixed(0)} Hz), risposta lunga ${Math.round(ir.length / fsq * 1000)} ms`); }
    // il sub distorce: la sua seconda armonica non deve finire sulle righe di un'altra cassa
    for (let n = 2; n <= 8; n++) for (let q = 0; q < n; q++) { const G = RR.gruppi(n, q), s0 = G.posti[q], x = G.posti.filter((_, i) => i !== q); if (!(G.m % 2 === 0 && s0 * 2 === G.m && !x.includes(0) && !x.includes(s0) && new Set(G.posti).size === n && G.posti.every(v => v > 0 && v < G.m))) ok(false, `gruppi di righe con sub: ${n} casse, sub ${q}: ${JSON.stringify(G)}`); }
    ok(JSON.stringify(RR.gruppi(2)) === '{"m":2,"posti":[0,1]}' && RR.make(fsr, 6).P === 131072 && RR.secs(2) === 3 * 65536 && RR.secs(3, 2) === 3 * 131072 && RR.secs(6, 3) === 3 * 262144, 'senza sub le righe restano quelle di prima');
    { const prova = (S, di = 1) => { const rec = new Float32Array(3 * S.P + 24000), k = [0, 1, 3]; for (let c = 0; c < S.n; c++) { let y = RR.render(S, c, 0.3); if (c === 3) { for (const b of [80, 80].map(f => DSP.biquadCoefs('lowpass', f, DSP.BW_DB, 0, fsr))) { let a1 = 0, a2 = 0, b1 = 0, b2 = 0; y = Float64Array.from(y, v => { const r = b[0] * v + b[1] * a1 + b[2] * a2 - b[4] * b1 - b[5] * b2; a2 = a1; a1 = v; b2 = b1; b1 = r; return r; }); } let e = 0; for (const v of y) e += v * v; e = Math.sqrt(e / y.length); y = y.map(v => 4 * (v + di * (0.04 * (v * v / e - e) + 0.01 * v * v * v / e / e))); }
        for (let i = 0; i < y.length && i + 480 < rec.length; i++) rec[i + 480] += y[i] * 0.3; } const A = RR.measure(rec, 0, S); return A.ch ? Math.max(...[0, 1, 2, 4, 5].map(c => { const h = A.ch[c].ir, m = CAL.response(h, fsr, Math.max(0, CAL.onset(h, fsr).onset - 96)).mag, r = CAL.bandMean(m, 500, 4000); return Math.max(...CAL.GRID.map((f, i) => f >= 60 && f <= 250 ? Math.abs(m[i] - r) : 0)); })) : 99; };
      const pulito = prova(RR.make(fsr, 6, 0, 3), 0), prima = prova(RR.make(fsr, 6)), dopo = prova(RR.make(fsr, 6, 0, 3)); ok(prima > pulito + 1 && dopo < pulito + 0.05, `sub che distorce: le altre casse tra 60 e 250 Hz sbagliavano di ${prima.toFixed(1)} dB, adesso ${dopo.toFixed(2)} (con un sub perfetto ${pulito.toFixed(2)})`); }
    const TX = f => require('fs').readFileSync(require('path').join(__dirname, '..', f), 'utf8'); ok(/Mauro Ottonello/.test(TX('app/righe.js')) && /Mauro Ottonello/.test(TX('THIRD-PARTY.txt')), 'righe alterne: l\'idea di Mauro Ottonello è citata nel codice e nelle licenze');
  }
  console.log('Centratura del microfono: tolta, codice e licenza compresi');
  {
    const F = require('fs'), D = require('path').join(__dirname, '..'), all = F.readdirSync(D + '/app').filter(f => /\.(js|html|css)$/.test(f)).map(f => [f, F.readFileSync(D + '/app/' + f, 'utf8')]);
    ok(!F.existsSync(D + '/app/miccenter.js') && all.every(([, t]) => !/RCMicCenter|miccenter|Mic Centering|mcMeter/.test(t)), 'nessun resto della centratura nel programma');
    ok(!/Mic Centering/.test(F.readFileSync(D + '/THIRD-PARTY.txt', 'utf8')), 'licenze: solo quello che c\'è davvero');
  }

console.log('RTA: rumore rosa ideale letto piatto sui terzi d\'ottava');
{
  const CAL = require('../app/calmath.js');
  for (const fs of [48000, 96000]) {
    const bw = fs / 32768, db = Array.from({ length: 16384 }, (_, i) => i ? -10 * Math.log10(i * bw) : -200);
    const level = fc => 10 * Math.log10(CAL.bandPower(db, bw, fc / 2 ** (1 / 6), fc * 2 ** (1 / 6)));
    for (const fc of [20, 25, 40, 100]) near(level(fc), level(1000), 0.1, `${fc} Hz come 1 kHz a ${fs} Hz`);
  }
}

{ // riconnessione scheda: scollegata -> aspetta lei; ricollegata (anche ID nuovo) -> ripresa, mai altra uscita
  const RC = require('../app/reconnect.js');
  const virt = { id: 'cable', name: 'CABLE Input (VB-Audio Virtual Cable)' }, xm = { id: 'x1', name: 'Altoparlanti (DIYINHK USB Audio)' };
  const b = { want: true, running: false, measuring: false, inId: 'cable', outId: 'x1', inName: virt.name, outName: xm.name };
  ok(RC.plan({ ...b, devices: [virt, { id: 'hdmi', name: 'HDMI' }] }) === null, 'riconnessione: scollegata, nessuna ripresa su altra scheda');
  ok(RC.plan({ ...b, devices: [virt, { id: 'x2', name: xm.name }] }).outId === 'x2', 'riconnessione: ID nuovo riconosciuto dal nome esatto');
  ok(RC.plan({ ...b, want: false, devices: [virt, xm] }) === null && RC.plan({ ...b, measuring: true, devices: [virt, xm] }) === null, 'riconnessione: niente ripresa se fermata a mano o in misura');
  const EN2 = require('fs').readFileSync(require('path').join(__dirname, '../engine/Engine.cs'), 'utf8');
  const PR2 = require('fs').readFileSync(require('path').join(__dirname, '../engine/Program.cs'), 'utf8');
  const AJ2 = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8');
  const CE2 = require('fs').readFileSync(require('path').join(__dirname, '../app/camengine.js'), 'utf8');
  ok(/DevicesPresent/.test(EN2) && /watchdog/.test(PR2) && /strictAsio: true/.test(PR2), 'riconnessione Windows: watchdog scheda/ASIO e ripresa senza ripiego WASAPI');
  ok(/if \(strictAsio\) \{ CloseOut\(\); try \{ cap\?\.Dispose\(\); \} catch \{ \} cap = null; throw; \}/.test(EN2), 'riconnessione ASIO: nella ripresa niente strada sbagliata');
  ok(/devicechange/.test(AJ2) && /RCReconnect\.plan/.test(AJ2) && /Scheda audio ricollegata: correzione ripresa/.test(AJ2), 'riconnessione interfaccia: elenco aggiornato e ripresa da sola');
  ok(/camillaStuck/.test(CE2), 'riconnessione CamillaDSP: ricarica se resta fermo');
  { // Linux con ALSA diretto: righe vere di CamillaDSP 4.1.3 con l'ingresso che non si apre
    const PL = require('../app/pulse-linux.js'), ex = m => new Function('m0', 'PLAT', 'E', 'D', AJ2.slice(AJ2.indexOf('function explain('), AJ2.indexOf('if(n===\'NotAllowedError\'')) + 'return null}return explain(m0)')(m, 'linux', {}, {}), T0 = "2026-12-27 14:53:11.858322 \x1b[38;5;196mERROR\x1b[0m [camilladsp] <src/bin.rs:337> ";
    ok(PL.echo('ERROR Message channel error: receiving on an empty and disconnected channel') && !PL.echo(T0 + 'Capture error: x') && !/\x1b/.test(PL.plain(T0)), 'CamillaDSP: la riga che è solo una conseguenza non copre il motivo vero');
    ok(/modprobe snd-aloop/.test(ex(T0 + "Capture error: ALSA function 'snd_pcm_open' failed with error 'No such device (19)'").f) && /EasyEffects/.test(ex(T0 + "Capture error: ALSA function 'snd_pcm_hw_params_set_rate' failed with error 'EINVAL: Invalid argument'").f) && /d'uscita/.test(ex(T0 + "Playback error: ALSA function 'snd_pcm_open' failed with error 'EBUSY: Device or resource busy'").t), 'CamillaDSP su Linux: ingresso che manca, ingresso occupato e uscita occupata spiegati con cosa fare');
  }
  ok(RC.camillaRoute({ ok: true, target: 'dac', present: false, attached: false }) === 'wait'
     && RC.camillaRoute({ ok: true, target: 'dac', present: true, attached: false, streams: [{}] }) === 'move'
     && RC.camillaRoute({ ok: true, target: 'dac', present: true, attached: true }) === 'ok'
     && RC.camillaRoute({ ok: false }) === 'skip', 'uscita Linux/Pulse: aspetta la scheda e sposta il flusso se finito altrove');
  ok(/pulseRoute/.test(CE2) && /waitOutputSink/.test(CE2) && /fixRoute/.test(CE2), 'uscita Linux/Pulse: controllo e ricarica collegati a RoomCurve');
}
{ // impianti 2.0 e 2.1: le casse suonano 3 dB sotto (per non saturare); il canale LFE e lo stereo di All Channels devono seguirle
  console.log('Impianti 2.0 e 2.1: LFE e All Channels allo stesso livello delle casse');
  const D = require('../app/dsp.js'), db = v => 20 * Math.log10(v), p = D.normPreset({ ...D.defPreset(), suono: 2 }), c = (l, q) => D.engineConfig({ ...p, ...q }, { layout: l, fs: 48000 });
  const a = c('2.1'), b = c('5.1'), n = c('2.1', { noSub: true });
  const rel = x => db(x.MatPass[3][3]) - db(x.MatPass[0][0]); ok(Math.abs(rel(a) - rel(b)) < 0.01, `2.1: bassi dei film rispetto alle casse come nel 5.1 (${rel(a).toFixed(1)} e ${rel(b).toFixed(1)} dB)`);
  const senza = db(n.MatPass[0][3] + n.MatPass[1][3]) - db(n.MatPass[0][0]); ok(Math.abs(senza - (rel(a) + 10)) < 0.01, `2.1: con il sub (che ha già i suoi +10 dB) e senza sub, lo stesso livello (${(rel(a) + 10).toFixed(1)} e ${senza.toFixed(1)} dB)`);
  for (const l of ['2.0', '2.1']) { const x = c(l); ok([0, 1].every(k => x.MatUp[k][k] === x.MatPass[k][k]), l + ': con All Channels automatico la musica non salta di 3 dB dopo 2 secondi'); }
  ok(c('5.1').MatUp[0][0] === 1 && c('7.1').MatPass[3][3] === 1, '5.1 e 7.1: niente cambia');
}
{ // impianti 2.0/2.1: il boost del centrale e la normalizzazione valgono anche nella matrice di downmix / 2.0/2.1 layouts: the centre boost and normalization also apply to the downmix matrix
  console.log('Downmix 2.0: centrale +6 dB e normalizzazione');
  const D = require('../app/dsp.js'), db = v => 20 * Math.log10(v), p0 = D.defPreset('dm');
  const base = D.engineConfig(p0, { layout: '2.0', fs: 48000 }), boost = D.engineConfig({ ...p0, dialog: 6 }, { layout: '2.0', fs: 48000 });
  const rel = x => db(x.MatPass[0][2] / x.MatPass[0][0]);
  near(rel(base), -3.01, 0.01, 'downmix 2.0: centrale -3 dB rispetto al frontale');
  near(rel(boost) - rel(base), 6, 0.01, 'dialoghi +6 dB nel downmix 2.0: centrale +6 dB');
  const nm = D.engineConfig({ ...p0, dialog: 6, dmNorm: true }, { layout: '2.0', fs: 48000 });
  near(nm.MatPass[0].reduce((s, v) => s + Math.abs(v), 0), 1, 1e-6, 'normalizza downmix: somma dei coefficienti per uscita = 1');
  near(rel(nm), rel(boost), 0.01, 'normalizza downmix: il rapporto centro/frontale resta quello scelto');
  ok(nm.DmNorm > 1, 'normalizza downmix: il fattore DmNorm è passato al motore');
  near(nm.MatPass[0][0] * nm.DmNorm, base.MatPass[0][0], 1e-9, 'normalizza downmix stereo: L resta al suo livello');
  near(nm.MatPass[1][1] * nm.DmNorm, base.MatPass[1][1], 1e-9, 'normalizza downmix stereo: R resta al suo livello');
  near(nm.MatPass[0][2] * nm.DmNorm, boost.MatPass[0][2], 1e-9, 'normalizza downmix stereo: anche il centrale resta com\'era');
  const quiet = D.engineConfig({ ...p0, dmNorm: true }, { layout: '2.0', fs: 48000 });
  near(quiet.MatPass[0].reduce((s, v) => s + Math.abs(v), 0), 1, 1e-6, 'normalizza downmix: senza boost scala comunque alla somma 1');
  // 2.1 senza subwoofer: l'LFE finisce su L e R dopo la riduzione, quindi si normalizza alla fine
  const ns = D.normPreset({ ...p0, suono: 2, noSub: true }), n0 = D.engineConfig(ns, { layout: '2.1', fs: 48000 }), n1 = D.engineConfig({ ...ns, dmNorm: true }, { layout: '2.1', fs: 48000 });
  near(n1.MatPass[0].reduce((s, v) => s + Math.abs(v), 0), 1, 1e-6, 'normalizza downmix, 2.1 senza sub: somma 1 anche con l\'LFE');
  near(n1.MatPass[0][3] / n1.MatPass[0][0], n0.MatPass[0][3] / n0.MatPass[0][0], 1e-6, 'normalizza downmix, 2.1 senza sub: l\'LFE non sale rispetto alle casse');
  near(n1.MatPass[0][0] * n1.DmNorm, n0.MatPass[0][0], 1e-9, 'normalizza downmix, 2.1 senza sub: il percorso stereo resta intatto');
  for (const lay of ['2.0', '2.1']) for (const q of [{}, { noSub: true }, { noSub: true, suono: 2 }, { suono: 2, tetto: true }]) {
    const off = D.engineConfig({ ...p0, ...q }, { layout: lay, fs: 48000 }), on = D.engineConfig({ ...p0, ...q, dmNorm: true }, { layout: lay, fs: 48000 });
    const un = on.MatPass.map(r => r.map(v => v * on.DmNorm));
    ok(un.every((r, k) => r.every((v, j) => Math.abs(v - off.MatPass[k][j]) < 1e-9)) && on.MatUp.every((r, k) => r.every((v, j) => Math.abs(v * on.DmNorm - off.MatUp[k][j]) < 1e-9)), `${lay}: la matrice stereo intatta ricostruisce quella senza normalizzazione (${JSON.stringify(q)})`);
    if (!q.tetto) ok(on.MatPass.every(r => r.reduce((s, v) => s + Math.abs(v), 0) <= 1 + 1e-9), `${lay}: normalizza downmix tiene ogni uscita entro 1 (${JSON.stringify(q)})`);
  }
  const CC = require('../app/camilla.js'), cm = D.engineConfig({ ...p0, suono: 2, dmNorm: true }, { layout: '2.0', fs: 48000 });
  const dBuild = cfg => { const b = CC.build(cfg, { samplerate: 48000, chunksize: 1024, capture: { type: 'Pulse', channels: 8 }, playback: { type: 'Pulse', channels: 2 }, inOrder: 'wav', outOrder: 'wav' });
    const row = b.mixers.rc_ingresso.mapping.find(m => m.dest === 0), s = row && row.sources.find(x => x.channel === 0); return s ? s.gain : 0; };
  near(dBuild({ ...cm, DmStereo: false }), cm.MatPass[0][0], 1e-6, 'CamillaDSP multicanale: usa la matrice normalizzata');
  near(dBuild({ ...cm, DmStereo: true }), cm.MatPass[0][0] * cm.DmNorm, 1e-6, 'CamillaDSP stereo: usa la matrice intatta');
  const dm = { stereo: true, silentMs: 0 };
  CC.detectDownmixStereo(dm, [0.5, 0.5, 0, 0, 0, 0, 0, 0], 100); ok(dm.stereo === true, 'normalizza downmix: stereo puro resta stereo');
  CC.detectDownmixStereo(dm, [0.5, 0.5, 0.4, 0, 0, 0, 0, 0], 100);
  const gMulti = dBuild({ ...cm, DmStereo: dm.stereo });
  ok(dm.stereo === false, 'normalizza downmix: il centrale attivo passa a multicanale');
  for (let i = 0; i < 50; i++) CC.detectDownmixStereo(dm, [0.5, 0.5, 0, 0, 0, 0, 0, 0], 100);
  ok(dm.stereo === false && dBuild({ ...cm, DmStereo: dm.stereo }) === gMulti, 'normalizza downmix: 5 s di soli L/R restano multicanale, stessa matrice');
  CC.detectDownmixStereo(dm, [0.5, 0.5, 0.4, 0, 0, 0, 0, 0], 100);
  ok(dm.stereo === false && dBuild({ ...cm, DmStereo: dm.stereo }) === gMulti, 'normalizza downmix: il centrale torna senza cambiare livello');
  for (let i = 0; i < 19; i++) CC.detectDownmixStereo(dm, [0, 0, 0, 0, 0, 0, 0, 0], 100);
  ok(dm.stereo === false, 'normalizza downmix: meno di 2 s di silenzio non sbloccano');
  CC.detectDownmixStereo(dm, [0, 0, 0, 0, 0, 0, 0, 0], 100);
  ok(dm.stereo === false, 'normalizza downmix: 2 s di silenzio da soli non tornano stereo');
  { // 5.1 -> silence -> 5.1 -> silence -> stereo
    const q = { stereo: true, silentMs: 0 };
    CC.detectDownmixStereo(q, [0.5, 0.5, 0.4, 0, 0, 0, 0, 0], 100);
    for (let i = 0; i < 20; i++) CC.detectDownmixStereo(q, [0, 0, 0, 0, 0, 0, 0, 0], 100);
    CC.detectDownmixStereo(q, [0.5, 0.5, 0.4, 0, 0, 0, 0, 0], 100);
    ok(q.stereo === false, 'normalizza downmix: 5.1 -> silenzio -> 5.1 resta normalizzato (nessun salto dopo la pausa)');
    for (let i = 0; i < 20; i++) CC.detectDownmixStereo(q, [0, 0, 0, 0, 0, 0, 0, 0], 100);
    ok(q.stereo === false, 'normalizza downmix: 5.1 -> silenzio -> 5.1 -> silenzio resta normalizzato');
    CC.detectDownmixStereo(q, [0.5, 0.5, 0, 0, 0, 0, 0, 0], 100);
    ok(q.stereo === true, 'normalizza downmix: 5.1 -> silenzio -> 5.1 -> silenzio -> stereo torna alla matrice intatta');
  }
  CC.detectDownmixStereo(dm, [0.5, 0.5, 0, 0, 0, 0, 0, 0], 100);
  ok(dm.stereo === true, 'normalizza downmix: dopo lo sblocco lo stereo resta intatto');
  // calibrazione salvata prima della 3.20.0: il centrale resta com'era finché non la si salva di nuovo
  const old = D.engineConfig({ ...p0, dialog: 6, calib: { date: 'x' } }, { layout: '2.0', fs: 48000 }), neu = D.engineConfig({ ...p0, dialog: 6, suono: 2, calib: { date: 'x' } }, { layout: '2.0', fs: 48000 });
  near(rel(old), rel(base), 1e-6, 'calibrazione di prima: stesso centrale'); near(rel(neu) - rel(base), 6, 0.01, 'calibrazione nuova: centrale +6 dB');
}
{ // chi ha salvato prima della 3.20.0 e non tocca niente sente lo stesso suono di allora: le correzioni valgono dal prossimo salvataggio
  console.log('Calibrazioni salvate prima della 3.20.0: stesso suono');
  const D = require('../app/dsp.js'), eq = [{ type: 'peaking', f: 47.5, q: 12, g: 6 }], mk = q => D.normPreset({ ch: [{ peq: eq }], limiter: { on: true, auto: true }, night: true, ...q }), v = mk({}), n = mk({ suono: 2 });
  const c = (p, l) => D.engineConfig(p, { layout: l, fs: 48000 }), a = c(v, '2.1'), b = c(n, '2.1');
  ok(a.MatPass[3][3] === 1 && a.MatUp[0][0] === 1 && a.MatUp[3][3] === 1 && Math.abs(b.MatPass[3][3] - Math.SQRT1_2) < 1e-12 && b.MatUp[0][0] === b.MatPass[0][0], '2.1: bassi dei film e All Channels com\'erano; corretti solo dopo un nuovo salvataggio');
  ok(D.headroomDb(v, { layout: '2.0', fs: 48000 }) === 2.5 && D.headroomDb(n, { layout: '2.0', fs: 48000 }) === 6, 'margine sui filtri stretti: com\'era (2,5 dB); corretto (6 dB) solo dopo un nuovo salvataggio');
  ok(a.NightOwn === true && !('NightOwn' in b) && !('NightOwn' in c(mk({ night: false }), '5.1')), 'Notte: un compressore per cassa com\'era; a coppie solo dopo un nuovo salvataggio');
  const U = require('fs').readFileSync(require('path').join(__dirname, '../app/calui.js'), 'utf8'), Ge = require('fs').readFileSync(require('path').join(__dirname, '../app/geo.js'), 'utf8');
  ok(/function calSeal\(p\)\{const c=C\(\);p\.suono=2;/.test(U) && /if\(!p\.suono\)delete cur\.suono/.test(U) && /normPreset\(\{ suono: 2,/.test(Ge), 'il segno si mette salvando, e una copia di sicurezza vecchia torna com\'era');
}
{ // coerenza dell'analizzatore: conta quanto il microfono sente il segnale di prova, non quanto tardi arriva
  console.log('Analizzatore: coerenza tra rumore rosa e microfono');
  const C = require('../app/calmath.js'), fs = 48000, NR = 32768, B = [63, 125, 250, 500, 1000, 2000, 4000, 8000];
  const rnd = s => () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const pink = (n, seed) => { const r = rnd(seed), x = new Float32Array(n); let a = 0, b = 0, c = 0; for (let i = 0; i < n; i++) { const w = r() * 2 - 1; a = .99765 * a + w * .099046; b = .963 * b + w * .2965164; c = .57 * c + w * 1.0526913; x[i] = (a + b + c + w * .1848) * .1; } return x; };
  const L = fs * 9, x = pink(L, 7), z = pink(L, 99);
  const run = mic => { const S = C.cohNew(); for (let t = 0; t < 13; t++) { const e = 80000 + Math.round(t * 0.3 * fs); C.cohAdd(S, x.subarray(e - NR, e), mic.subarray(e - NR, e), fs); } return C.cohBands(S, B, fs); };
  const later = (d, g, noise) => { const y = new Float32Array(L); for (let i = 0; i < L; i++) y[i] = (i >= d ? g * x[i - d] : 0) + noise * z[i]; return y; }, pc = v => v.map(q => Math.round(q * 100)).join(' ');
  for (const ms of [0, 10, 60, 200]) { const v = run(later(Math.round(ms * fs / 1000), 0.2, 0)); ok(v.every(q => q > 0.95), `cassa perfetta che arriva dopo ${ms} ms: coerenza quasi 100% (${pc(v)})`); }
  ok(run(later(2900, -0.2, 0)).every(q => q > 0.95), 'cassa con i fili invertiti: la coerenza non cambia');
  const half = run(later(2900, 0.2, 0.2)); ok(half.every(q => Math.abs(q - 0.5) < 0.2), `rumore forte quanto il segnale: circa 50% (${pc(half)})`);
  const none = run(later(2900, 0, 0.2)); ok(none.reduce((a, b) => a + b, 0) / none.length < 0.1, `cassa muta, solo rumore: quasi 0 (${pc(none)})`);
  { const r = rnd(5), h = []; for (let i = 0; i < 12; i++) h.push([Math.round((0.004 + r() * 0.06) * fs), (r() * 2 - 1) * 0.5]);   // rimbalzi entro 60 ms
    const y = later(2900, 0.2, 0); for (const [d, g] of h) for (let i = 2900 + d; i < L; i++) y[i] += 0.2 * g * Math.exp(-d / (0.03 * fs)) * x[i - 2900 - d];
    const v = run(y); ok(v.every(q => q > 0.7), `stanza con rimbalzi e nessun rumore: resta alta (${pc(v)})`); }
}
{ const CAL = require('../app/calmath.js');
  console.log('Misura: bassi letti esatti, rumore rosa come lo sweep');
// risposta letta frequenza per frequenza: prima tra una riga FFT e l'altra (1,5 Hz) si tirava una linea retta, e le code dei bassi si leggevano più basse
{ const fsL = 48000, n = fsL * 0.5, ir = new Float32Array(n), W = Math.round(fsL * 0.3), fi = 48, fo = Math.round(W * 0.25);
  ir[96] = 1; [26.3, 41.7, 58.9].forEach(f => { for (let i = 96; i < n; i++) { const t = (i - 96) / fsL; ir[i] += 0.002 * Math.sin(2 * Math.PI * f * t + f) * Math.exp(-6.91 * t / 0.8); } });
  const x = Array.from({ length: W }, (_, i) => ir[i] * (i < fi ? 0.5 - 0.5 * Math.cos(Math.PI * i / fi) : i > W - fo ? 0.5 + 0.5 * Math.cos(Math.PI * (i - (W - fo)) / fo) : 1));
  const r = CAL.response(ir, fsL, 0); let w = 0, wc = 0;
  CAL.GRID.forEach((f, k) => { if (f > 120) return; let a = 0, b = 0; for (let i = 0; i < W; i++) { const p = 2 * Math.PI * f * i / fsL; a += x[i] * Math.cos(p); b -= x[i] * Math.sin(p); }
    w = Math.max(w, Math.abs(r.mag[k] - 10 * Math.log10(a * a + b * b))); wc = Math.max(wc, Math.hypot(r.re[k] - a, r.im[k] - b)); });
  ok(w < 0.01 && wc < 1e-3, `risposta: nei bassi uguale alla trasformata esatta (scarto massimo ${w.toFixed(3)} dB)`); }
// il rumore rosa deve dare la stessa risposta dello sweep: la protezione contro la divisione per zero segue lo spettro del segnale
for (const fsP of [44100, 48000]) { const lev = s => { const rec = new Float32Array(s.length + fsP); for (let i = 0; i < s.length; i++) rec[i + 4800] = s[i] * 0.1; const ir = CAL.deconvolve(rec, s, fsP), o = CAL.onset(ir, fsP);
    return CAL.smooth(CAL.response(ir, fsP, o.onset - Math.round(fsP * 0.002)).mag, 6); };
  const a = lev(CAL.makeSweep(fsP, 3)), b = lev(CAL.makePink(fsP, 3)); let w = 0; CAL.GRID.forEach((f, i) => { if (f > 40 && f < 16000) w = Math.max(w, Math.abs(a[i] - b[i])); });
  ok(w < 0.2, `rumore rosa a ${fsP} Hz: stessa risposta dello sweep (scarto massimo ${w.toFixed(2)} dB)`); }
}
{ const D = require('../app/dsp.js'), CAL = require('../app/calmath.js'), G = CAL.GRID;
  console.log('Margine di volume sui filtri stretti, fase lineare: curva vera e stessa durata a ogni frequenza');
  for (const [f, q] of [[47.5, 12], [1060, 8], [75, 3], [3300, 20]]) { const p = D.normPreset({ suono: 2, safeBoost: true, ch: [{ peq: [{ type: 'peaking', f, q, g: 6 }] }] });
    ok(D.headroomDb(p, { layout: '2.0', fs: fsr }) === 6, `margine: una campana di +6 dB a ${f} Hz con Q ${q} abbassa il volume di 6 dB (${D.headroomDb(p, { layout: '2.0', fs: fsr })})`); }
  { // FIR con un aumento stretto fra due punti della vecchia griglia (1/6 d'ottava)
    const f0 = 20 * Math.pow(2, 8.5 / 6), h = CAL.shortFir(G.map(f => 6 * Math.exp(-((Math.log2(f / f0) / 0.05) ** 2))), fsr, 16384), top = Math.max(...D.firResponse(h, G, fsr));
    const m = D.headroomDb(D.normPreset({ suono: 2, safeBoost: true }), { layout: '2.0', fs: fsr, fir: [h] }); ok(m >= top - 0.05, `margine: il picco del FIR è coperto (${m} dB contro ${top.toFixed(2)})`); }
  { const c = G.map(f => -6 * Math.exp(-((Math.log2(f / 45) / 0.35) ** 2)));
    for (const r of [44100, 48000, 96000, 192000]) { const n = CAL.linTaps(r), dur = n / r * 1000; ok(dur > 165 && dur < 190, `fase lineare a ${r} Hz: ${n} coefficienti, ${dur.toFixed(0)} ms`); }
    const a = CAL.linearDesign({ correction: c, smoothed: G.map(() => 0) }, 96000), got = D.firResponse(a.fir, G, 96000);
    ok(Math.max(...got.map((v, i) => Math.abs(v - a.predicted[i]))) < 1e-6, 'fase lineare: la curva «dopo» è quella del filtro vero, non quella chiesta');
    ok(Math.max(...got.map((v, i) => Math.abs(v - c[i]))) < 1.5, 'fase lineare a 96 kHz: vicina alla curva chiesta come a 48 kHz (prima 2,8 dB di scarto a 45 Hz)'); }
}
  { // segnalazione 31: arrivo del sub letto tardi e ritardo della scheda scambiato per distanza. Solo avvisi, i tempi salvati non cambiano
    const C = require('../app/calmath.js'), D = require('../app/dsp.js'), fs = 48000, sw = C.makeSweep(fs, 3);
    const flt = (c, x) => { let a = 0, b = 0; return x.map(v => { const o = c[0] * v + a; a = c[1] * v - c[4] * o + b; b = c[2] * v - c[5] * o; return o; }); };
    const late = (hp, lp, refl, noise = 1e-4) => { let x = Float64Array.from(sw), s = 5; for (let i = 0; i < 2; i++) x = flt(D.biquadCoefs('lowpass', lp, D.BW_DB, 0, fs), flt(D.biquadCoefs('highpass', hp, D.BW_DB, 0, fs), x));
      const y = new Float32Array(sw.length + fs * 1.2); for (const [ms, g] of [[0, 1], ...refl]) { const d = Math.round((62 + ms) * fs / 1000); for (let i = 0; i < x.length; i++) y[i + d] += x[i] * g; }
      for (let i = 0; i < y.length; i++) { s = s * 16807 % 2147483647; y[i] += (s / 2147483647 - 0.5) * noise; }
      const ir = C.deconvolve(y, sw, fs), o = C.onset(ir, fs); let n = 0, c = 0; for (let j = o.peak + Math.round(fs * 0.6); j < Math.min(ir.length, o.peak + fs * 0.9); j++) { n += ir[j] * ir[j]; c++; } return C.lateOnset(ir, fs, 20 * Math.log10(o.amp / Math.sqrt(n / c))); };
    ok([[25, 80], [30, 60], [18, 120]].every(([h, l]) => late(h, l, []) === 0) && late(25, 80, [[8, 0.8]]) === 0 && late(25, 80, [[16, 0.63]]) === 0, 'Arrivo del sub: nessun avviso con sub normali e riflessioni più deboli o vicine');
    { const v = late(25, 80, [[16, 2.5]]); ok(v > 12 && v < 18, `Arrivo del sub: con l'onda più forte 16 ms dopo la prima, avviso (${v} ms)`); }
    ok(late(25, 80, [], 0.1) === 0, 'Arrivo del sub: col rumore alto non si inventa un arrivo');
    const pt = a => ({ ch: Object.fromEntries(a.map((v, k) => [k, { arr: 0.02 + v / fs }])) }), P0 = pt([0, 0, 0, 500, 0, 0]), sh = a => C.pointShift(pt(a), P0, [0, 1, 2, 4, 5]);
    { const r = sh([167, 170, 160, 900, 244, 251]); ok(r.common && Math.abs(r.d - 1.79) < 0.02 && r.ms === 3.5, `Distanza tra i punti: stesso ritardo per tutte le casse (dati della segnalazione 31): ${r.ms} ms, non solo ${r.d.toFixed(1)} m`); }
    { const r = sh([-200, 200, 0, 0, -150, 150]); ok(!r.common && r.d > 1.3, 'Distanza tra i punti: casse con spostamenti opposti, il microfono è davvero lontano'); }
    ok(sh([10, -12, 3, 0, 8, -9]).d < 0.1 && C.pointShift({ ch: {} }, P0, [0, 1]) === null, 'Distanza tra i punti: vicini niente avviso, senza casse in comune nessun numero');
    const src = require('fs').readFileSync(require('path').join(__dirname, '../app/calui.js'), 'utf8'), tr = require('fs').readFileSync(require('path').join(__dirname, '../app/i18n-strada.js'), 'utf8');
    ok(/subDoubt\(\)\.filter/.test(src) && /CAL\.pointShift\(/.test(src) && tr.includes('["punto {}: tutte le casse arrivano'), 'Arrivo del sub e distanza: avvisi collegati (sub principale e sub in più) e tradotti');
  }
require('./stanza.js')(ok);
  console.log(`\n${n - fail}/${n} controlli superati`);
  process.exit(fail ? 1 : 0);
})().catch(err => { console.error(err); process.exit(1); });

{
  console.log('Misura senza microfono: niente curva inventata dal rumore');
  const CALd = require('../app/calmath.js'), fs = 48000, T = 2; let sd = 5; const rnd = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647 - 0.5; };
  const q = Math.round(fs * 0.3), n = q + fs * T, sw = CALd.makeSweep(fs, T);
  const silent = new Float32Array(n), noisy = new Float32Array(n), good = new Float32Array(n);
  for (let i = 0; i < n; i++) { const r = rnd() * 2e-3; noisy[i] = r; good[i] = r + (i >= q && i - q < sw.length ? 0.2 * sw[i - q] : 0); }
  const rise = d => CALd.levelRise(d, q, q + fs * T, 0, q - 100);
  ok(rise(silent) < 6, 'microfono muto (solo zeri): niente misura');
  ok(rise(noisy) < 6, 'microfono che sente solo il rumore della stanza: niente misura (' + rise(noisy).toFixed(1) + ' dB)');
  ok(rise(good) > 30, 'cassa che suona: misura valida (+' + rise(good).toFixed(0) + ' dB sopra il silenzio)');
}

{
  console.log('Curva calcolata per la stanza: RT60 per ottava e proposta');
  const C2 = require('../app/calmath.js'), fs = 48000; let sd = 11; const rnd = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647 - 0.5; };
  const g = () => { let s = 0; for (let i = 0; i < 6; i++) s += rnd(); return s * 1.41; };
  const synth = (Ts, len, nd) => { const n = Math.round(fs * len), out = new Float64Array(n);
    C2.RT_BANDS.forEach((fc, i) => { const x = new Float64Array(n), k = 6.9078 / Ts[i]; for (let j = 0; j < n; j++) x[j] = g() * Math.exp(-k * j / fs); const y = C2.octaveBand(x, fs, fc); for (let j = 0; j < n; j++) out[j] += y[j]; });
    let pk = 0; for (const v of out) pk = Math.max(pk, Math.abs(v)); const nl = pk * Math.pow(10, nd / 20); for (let j = 0; j < n; j++) out[j] += g() * nl; return out; };
  for (const [lab, Ts, nd] of [['arredata', [0.6, 0.5, 0.45, 0.42, 0.4, 0.38, 0.33], -70], ['spoglia', [0.9, 0.8, 0.75, 0.7, 0.65, 0.6, 0.5], -55], ['trattata', [0.4, 0.32, 0.28, 0.25, 0.23, 0.22, 0.2], -65]]) {
    const r = C2.rt60(synth(Ts, 1.0, nd), fs), bad = r.filter((b, i) => i >= 2 && (!b.ok || Math.abs(b.T / Ts[i] - 1) > 0.12));
    ok(!bad.length, `RT60 stanza ${lab}: da 500 Hz a 8 kHz entro il 12% (${r.map(b => b.ok ? b.T.toFixed(2) : '—').join(' ')})`);
  }
  {
    const Ts = [0.2, 0.14, 0.11, 0.095, 0.09, 0.085, 0.08], r = C2.rt60(synth(Ts, 1.2, -65), fs);
    ok(r.every((b, i) => b.ok && Math.abs(b.T / Ts[i] - 1) < 0.25), `RT60 molto corto (stanza trattata, 95 ms a 1 kHz): tutte le bande misurate entro il 25% (${r.map(b => b.ok ? b.T.toFixed(3) : '—').join(' ')})`);
  }
  const noisy = C2.rt60(synth([0.6, 0.5, 0.45, 0.42, 0.4, 0.38, 0.33], 1.0, -25), fs);
  ok(noisy.every(b => !b.ok), 'RT60 con troppo rumore: nessun valore inventato (si usa la riserva)');
  let threw = false; try { C2.rt60(new Float32Array(0), fs); C2.rt60(new Float32Array(48000), fs); C2.decayTimes(null, fs); } catch (e) { threw = true; }
  ok(!threw, 'RT60 con risposte vuote o mute: nessun errore');
  const base = C2.targetPts('music'), P = C2.roomTarget({}, base, 1);
  ok(P.conf === 'low' && P.pts.length > 6 && P.pts.every(p => isFinite(p.db)), 'senza nessun dato la proposta c\'è lo stesso, con affidabilità bassa');
  ok(P.ftr >= P.fsch * 3.9 || P.ftr === 1000, 'la zona di transizione arriva a 4 volte la frequenza di Schroeder (al massimo 1 kHz)');
  ok(P.pts.filter(p => p.f < P.ftr * 0.98).every(p => Math.abs(p.db - C2.target(null, base, p.f)) < 0.11), 'sotto Schroeder e nella zona di transizione restano i bassi e i medi della curva scelta');
  const b0 = C2.target(null, base, P.ftr), sl = P.pts.filter(p => p.f > P.ftr); let worst = 0; for (const p of sl) worst = Math.min(worst, (p.db - b0) / Math.log2(p.f / P.ftr));
  ok(worst >= -1.56 && sl.every(p => p.db - b0 >= -9.06), 'sopra la zona di transizione scende piano: in media mai più di -1,5 dB/ottava, al massimo -9 dB (' + worst.toFixed(2) + ')');
  const flat = C2.roomTarget({}, base, 0);
  ok(flat.pts.filter(p => p.f > flat.ftr).every(p => Math.abs(p.db - C2.target(null, base, flat.ftr)) < 0.11), 'compensazione 0%: piatta sopra la zona di transizione');
  // caso estremo del tester: stanza molto trattata, RT60 circa 95 ms a 1 kHz → quasi piatta, niente calo da sala cinema
  const MT = [0.2, 0.14, 0.11, 0.095, 0.09, 0.085, 0.08];
  const dead = C2.roomTarget({ V: 40, r: 2.5, spk: 'mon', rt: MT, src: { V: 'user', r: 'user', spk: 'user' } }, base, 1);
  const deadTyp = C2.roomTarget({ rt: MT }, base, 1), furnT = C2.roomTarget({ furn: 'furn' }, base, 1);
  const live = C2.roomTarget({ V: 60, r: 3, rt: [1.1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.6], src: { V: 'user', r: 'user' } }, base, 1), liveF = C2.roomTarget({ furn: 'bare' }, base, 1);
  ok(dead.full10k >= -3 && deadTyp.full10k >= -3 && dead.drop1k10k >= -1.5, `stanza trattata (RT60 95 ms): proposta quasi piatta (${dead.full10k} dB a 10 kHz, ${dead.drop1k10k} dB da 1 a 10 kHz)`);
  ok(dead.room === 'dead' && dead.conf === 'high', 'stanza trattata: riconosciuta come molto assorbente, affidabilità alta con i dati');
  ok(live.full10k <= -4 && liveF.full10k <= -4 && live.full10k >= -9 && live.room === 'live', `stanza spoglia: proposta che scende in modo sensato (${live.full10k} dB a 10 kHz), mai blocchi`);
  ok(dead.full10k > furnT.full10k && furnT.full10k > live.full10k - 0.01, 'più la stanza è sorda, meno scende la proposta (trattata > arredata ≥ spoglia)');
  const X10 = C2.target('x', null, 10000) - C2.target('x', null, 1000);
  ok(dead.drop1k10k > X10 + 4, 'nella stanza trattata la proposta è lontana dalla curva X del cinema');
  const full = C2.roomTarget({ V: 62, r: 3, spk: 'dome', furn: 'furn', rt: [0.6, 0.5, 0.45, 0.42, 0.4, 0.38, 0.33], src: { V: 'user', r: 'user', spk: 'user' } }, base, 1);
  ok(full.conf === 'high', 'RT60 misurato, volume, distanza e casse inseriti: affidabilità alta');
  const near = C2.roomTarget({ V: 62, r: 1.2 }, base, 1), far = C2.roomTarget({ V: 62, r: 4 }, base, 1);
  ok(far.rev500 > near.rev500 && far.rev4k > near.rev4k, 'più lontano dalle casse = più suono riflesso');
  const bare = C2.roomTarget({ furn: 'bare' }, base, 1), treat = C2.roomTarget({ furn: 'treat' }, base, 1);
  ok(bare.rev500 > treat.rev500 && bare.fsch > treat.fsch, 'stanza spoglia: più riflesso e frequenza di Schroeder più alta che trattata');
  let bad2 = false; try { const z = C2.roomTarget({ V: -3, r: NaN, spk: 'boh', furn: 7, rt: [NaN, 99, -1, 'x'] }, [{ f: 20, db: NaN }], 9); bad2 = !z.pts.every(p => isFinite(p.db)); } catch (e) { bad2 = true; }
  ok(!bad2, 'dati assurdi: nessun errore e numeri validi');
  ok(!C2.TARGETS.xs && !C2.TARGETS.xh, 'tolte «Curva X per sale piccole» e «Curva X con bassi da casa»');
  const X = C2.TARGETS.x, xv = f => C2.target('x', null, f);
  ok(/solo sale cinema/.test(X.name) && xv(2000) === 0 && xv(4000) === -3 && xv(8000) === -6 && xv(10000) === -7 && xv(16000) === -11, 'curva X uguale alla tabella SMPTE ST 202 e indicata solo per le sale cinema');
  ok(Object.values(C2.TARGETS).filter(t => /curva X/i.test(t.name)).length === 1, 'nessun\'altra curva da cinema presentata come curva per casa');
  const UI = require('fs').readFileSync(require('path').join(__dirname, '../app/calui.js'), 'utf8');
  ok(/GONE=\{xs:/.test(UI) && /o\.base='home'/.test(UI), 'chi usava una curva tolta passa a «Cinema in casa» (i punti modificati a mano restano)');
  ok(/kGain<3&&ir\.length>fs\*0\.6\)try\{rt=CAL\.rtPack\(CAL\.rt60\(/.test(UI), 'le misure nuove salvano l\'RT60 calcolato sulla risposta intera');
}
{
  console.log('3.10: FIR solo ampiezza, più punti, import PEQ, nuove casse e arredamento');
  const C3 = require('../app/calmath.js'), D3 = require('../app/dsp.js'), G = C3.GRID, fs = 48000;
  const corr = G.map(f => f > 100 && f < 200 ? -6 : 0), h = C3.linearFir(corr, fs, 8192);
  let pk = 0, pi = 0; h.forEach((v, i) => { if (Math.abs(v) > pk) { pk = Math.abs(v); pi = i; } });
  const H = f => { let a = 0, b = 0; const w = 2 * Math.PI * f / fs; for (let n = 0; n < h.length; n++) { a += h[n] * Math.cos(w * n); b -= h[n] * Math.sin(w * n); } return [20 * Math.log10(Math.hypot(a, b)), Math.atan2(b, a)]; };
  let sym = 0; for (let n = 1; n < 4000; n++) sym = Math.max(sym, Math.abs(h[4096 + n] - h[4096 - n]));
  ok(pi === 4096 && sym < 1e-6, 'FIR «solo ampiezza»: simmetrico, picco a metà (fase lineare, ritardo costante 4096 campioni = 85 ms a 48 kHz)');
  ok(Math.abs(H(140)[0] + 6) < 0.3 && Math.abs(H(1000)[0]) < 0.2 && Math.abs(H(50)[0]) < 0.3, 'FIR «solo ampiezza»: stessa correzione d\'ampiezza (−6 dB a 140 Hz, 0 dB a 1 kHz)');
  // più punti
  let sd = 3; const r = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647 - 0.5; };
  const bump = (f, f0, g, q) => g / (1 + Math.pow(Math.log2(f / f0) * q, 2)), at = f => G.findIndex(g => g >= f);
  const opts = { custom: C3.targetPts('flat'), fmin: 20, fmax: 20000, maxBoost: 2, maxCut: 12, fs, taps: 8192, limit: 500 };
  const pos = []; for (let p = 0; p < 9; p++) { const v = (p % 2 ? 1 : -1) * (4 + 8 * Math.abs(r())); pos.push(G.map(f => bump(f, 45, 8, 3) + bump(f, 110, v, 4) + r() * 0.6)); }
  const run = L => { const W = L.map((_, i) => i ? 1 : 2), ca = C3.consistentAvg(L, W, 0), T = C3.autoPEQ(ca.avg, { ...opts, maxFilters: 0, limit: 20000, natural: false }).target;
    return [C3.designFIR(ca.avg, opts).correction, C3.designFIR(L.length >= 3 ? C3.towardTarget(ca.avg, T, ca.sigma) : ca.avg, opts).correction]; };
  const [o9, n9] = run(pos);
  ok(Math.abs(n9[at(45)] - o9[at(45)]) < 0.3 && o9[at(45)] < -7, 'più punti: il picco presente in tutti i punti (45 Hz) si corregge come prima');
  ok(Math.abs(n9[at(110)]) < Math.abs(o9[at(110)]) - 1, `più punti: il picco/buco che cambia da punto a punto (110 Hz) si corregge meno (${o9[at(110)].toFixed(1)} → ${n9[at(110)].toFixed(1)} dB)`);
  const good = []; for (let p = 0; p < 9; p++) good.push(G.map(() => r() * 0.8));
  ok(run(good)[1].every(v => Math.abs(v) < 0.5), 'stanza già tarata (curve buone e uguali): correzione quasi nulla');
  const [o1, n1] = run(pos.slice(0, 1)); ok(o1.every((v, i) => v === n1[i]), 'un punto solo: nessun cambiamento');
  // import PEQ Topping / AutoEq
  const txt = 'Preamp: -12,0 dB\nFilter 1: ON HP Fc 37 Hz Q 0.71\nFilter 2: ON HSC Fc 78 Hz Gain 4,5 dB Q 0.70\nFilter 3: ON PK Fc 129 Hz Gain -6.2 dB Q 3.10\nFilter 4: ON PK Fc 392 Hz Gain -3.0 dB Q 2.0\nFilter 5: ON PK Fc 874 Hz Gain 2.0 dB Q 1.5\nFilter 6: ON PK Fc 1350 Hz Gain -2.5 dB Q 2.2\nFilter 7: ON PK Fc 3477 Hz Gain 1.8 dB Q 1.1\nFilter 8: ON PK Fc 9684 Hz Gain -4 dB Q 0.9\nFilter 9: ON LP Fc 18050 Hz Q 0.71\nFilter 10: OFF PK Fc 632 Hz Gain 0 dB Q 1\nFilter 11: ON BP Fc 500 Hz Q 1';
  const P = D3.parsePEQ(txt);
  ok(P.preamp === -12 && P.filters.length === 10, 'import PEQ Topping: Preamp −12,0 dB e 10 filtri letti');
  ok(P.filters[0].type === 'highpass' && P.filters[0].f === 37 && P.filters[1].type === 'highshelf' && P.filters[1].g === 4.5 && P.filters[8].type === 'lowpass' && P.filters[8].f === 18050, 'import PEQ: HP 37 Hz, HSC 78 Hz (virgola come decimale), LP 18050 Hz');
  ok(P.filters[9].on === false && P.filters[9].f === 632, 'import PEQ: il filtro OFF a 632 Hz arriva spento');
  ok(P.skipped.length === 1 && P.skipped[0].type === 'BP', 'import PEQ: il tipo non supportato (BP) viene segnalato, non ignorato in silenzio');
  const REWT = 'Filter Settings file\n\nEqualiser: Generic\nFilter  1: ON  PK       Fc   129.0 Hz  Gain  -3.0 dB  Q  4.000\nFilter  2: ON  LS       Fc    80.0 Hz  Gain   2.0 dB\nFilter  3: ON  HP       Fc    30.0 Hz';
  const P2 = D3.parsePEQ(REWT); ok(P2.filters.length === 3 && !P2.skipped.length, 'import PEQ: lo stesso lettore legge il .txt che RoomCurve esporta (formato REW)');
  // nuove casse e arredamento
  ok(['wall', 'bar', 'screen'].every(k => C3.SPK[k]) && ['lib', 'open'].every(k => C3.FURN[k]), 'nuovi tipi di cassa (parete/incasso, soundbar, cinema) e arredamento (librerie, aperta)');
  ok(['wall', 'bar', 'screen'].every(k => C3.roomTarget({ spk: k }, C3.targetPts('music'), 1).pts.every(p => isFinite(p.db))) && ['lib', 'open'].every(k => C3.roomTarget({ furn: k }, C3.targetPts('music'), 1).pts.every(p => isFinite(p.db))), 'curva per la stanza con i nuovi tipi: sempre valida');
  const UI3 = require('fs').readFileSync(require('path').join(__dirname, '../app/calui.js'), 'utf8'), REW3 = require('fs').readFileSync(require('path').join(__dirname, '../app/rew.js'), 'utf8');
  ok(/\['fil','Curva'\],\['esp','Salva'\]/.test(UI3) && !/\['fir','FIR'\]/.test(UI3), 'niente passo FIR nella procedura: fase mista di serie, altre scelte solo in Esperto');
  ok(/if\(!c\.firStep\)\{c\.firStep=1;c\.mode='fir'\}/.test(UI3) && /\['fir','FIR fase minima','consigliata'/.test(UI3), 'FIR a fase minima già scelta (consigliata dalla 3.22.2)');
  ok(/D\.dsp\.on=true;D\.dsp\.firOff=false/.test(UI3), 'dopo Salva e attiva la correzione si accende da sola');
  ok(/FIR_RATES = \[44100, 48000, 88200, 96000, 176400, 192000\]/.test(REW3), 'export FIR pronti a 44,1/48/88,2/96/176,4/192 kHz');
}
{
  console.log('3.11: limitatore spento, FIR corti, uscite virtuali, guida Audyssey e Raspberry');
  const D4 = require('../app/dsp.js'), C4 = require('../app/calmath.js'), G = C4.GRID, fs = 48000, rd = f => require('fs').readFileSync(require('path').join(__dirname, '../app/' + f), 'utf8');
  const p0 = D4.defaultPreset ? D4.defaultPreset() : null;
  ok(/limiter: \{ on: false, ceil: -1, auto: false/.test(rd('dsp.js')), 'limitatore e margine automatico spenti di serie nei preset nuovi');
  ok(D4.engineConfig({ ...preset, limiter: { ceil: -1 } }, { layout: '5.1', fs }).LimOn === false && D4.engineConfig({ ...preset, limiter: { on: true, ceil: -1 } }, { layout: '5.1', fs }).LimOn === true, 'il motore accende il limitatore solo se scelto apposta');
  ok(/LimOn \{ get; set; \} = false|LimOn = false|bool LimOn;/.test(require('fs').readFileSync(require('path').join(__dirname, '../engine/Dsp.cs'), 'utf8')), 'motore: limitatore spento se manca il campo');
  ok(/limOff311/.test(rd('app.js')) && /p\.limiter=\{\.\.\.p\.limiter,on:false,auto:false\}/.test(rd('calui.js')), 'aggiornamento: limitatore spento negli slot esistenti; limitatore e margine spenti nelle calibrazioni nuove');
  const corr = G.map(f => f > 180 && f < 400 ? -6 * Math.exp(-Math.pow(Math.log2(f / 270) * 3, 2)) : 0);
  const h = C4.shortFir(corr, fs, 1023);
  const H = f => { let a = 0, b = 0; const w = 2 * Math.PI * f / fs; for (let n = 0; n < h.length; n++) { a += h[n] * Math.cos(w * n); b -= h[n] * Math.sin(w * n); } return 20 * Math.log10(Math.hypot(a, b)); };
  const ci = f => corr[G.findIndex(g => g >= f)];
  ok(h.length === 1023, 'FIR corto: esattamente 1023 taps');
  ok([270, 1000, 4000, 12000].every(f => Math.abs(H(f) - ci(f)) < 0.8), `FIR corto 1023 taps: correzione giusta sopra 150 Hz (270 Hz ${H(270).toFixed(1)} dB invece di ${ci(270).toFixed(1)})`);
  let pk = 0, pi = 0; h.forEach((v, i) => { if (Math.abs(v) > pk) { pk = Math.abs(v); pi = i; } }); ok(pi < 20, 'FIR corto: fase minima, picco all\'inizio (nessun ritardo aggiunto)');
  const REW4 = rd('rew.js'), UI4 = rd('calui.js'), APP4 = rd('app.js'), DSPUI = rd('dspui.js');
  ok(/FIR corti - short\//.test(REW4) && /LEGGIMI - README\.txt/.test(REW4), 'export: cartella FIR corti con LEGGIMI quando si scelgono i taps');
  ok(/data-v="exptaps"/.test(UI4) && /1023/.test(UI4), 'scelta dei taps nell\'export (anche 1023)');
  ok(!/Usa solo l'EQ parametrica/.test(DSPUI) && /Per cambiare tipo di correzione vai in Calibrazione › Ascolta › Tipo di correzione/.test(DSPUI), 'DSP: tolto «Usa solo l\'EQ parametrica», mostra quale correzione è attiva');
  ok(/isFakeOut/.test(UI4) && /CABLE\|VB-Audio/.test(UI4), 'Impianto: CABLE e schede virtuali segnate come uscita non vera');
  ok(/class="slotnm"/.test(UI4) && /textarea/.test(UI4), 'nome dello slot intero e rinominabile');
  ok(/data-a="hasmic"|data-a=hasmic|'hasmic':c.hasMic/.test(UI4), 'Impianto: scelta «hai il microfono? sì/no»');
  ok(/Raspberry Pi \(DietPi/.test(APP4) && /Raspberry Pi con CamillaDSP/.test(REW4), 'Raspberry Pi: strada sicura spiegata (calibra sul computer, porta CamillaDSP.yml e FIR)');
  ok(/Fai prima una copia di sicurezza/.test(UI4) && /Ho la copia, scegli il file \.ady/.test(UI4) && /in prova/.test(UI4), 'Audyssey: guida breve, in prova, copia di sicurezza prima');
  { const W = global.window || (global.window = {}); W.CinemaCal = W.CinemaCal || C4; if (!W.RCRew) require('../app/rew.js'); const A = W.RCRew.adyApply;
    const ady = JSON.stringify({ detectedChannels: [{ commandId: 'FL', channelLevel: -2.5, customDistance: 3.1, responseData: { '0': [1, 2] }, customCrossover: 80, customTargetCurvePoints: [] }] });
    const tg = G.map(f => f < 100 ? 4 : 0), o = JSON.parse(A(ady, { ch: { 0: { target: tg } } }).text), c = o.detectedChannels[0];
    ok(c.channelLevel === -2.5 && c.customDistance === 3.1 && c.customCrossover === 80 && JSON.stringify(c.responseData) === '{"0":[1,2]}' && c.customTargetCurvePoints.length > 20, 'Audyssey: cambia solo la curva obiettivo; livelli, distanze, crossover e misure non toccati'); }
  ok(/function latParts/.test(APP4) && /function driftTxt/.test(APP4), 'Ascolto: ritardo spiegato a pezzi e deriva degli orologi spiegata');
  ok(/msgC\(/.test(rd('rta.js')), 'Analizzatore: messaggio chiaro quando non c\'è segnale');
}
{
  console.log('3.11.1: import .mdat di REW (lettura sicura), sub e posizioni, PEQ di REW, Stato stabile');
  const J = require('../app/jser.js'), D5 = require('../app/dsp.js');
  // piccolo file .mdat finto scritto secondo la specifica pubblica di Java serialization
  const B = []; const u1 = v => B.push(v & 255), u2 = v => { u1(v >> 8); u1(v); }, i4 = v => { u2(v >>> 16); u2(v & 65535); }, str = t => { const b = Buffer.from(t); u2(b.length); b.forEach(u1); };
  const f64 = v => { const b = Buffer.alloc(8); b.writeDoubleBE(v); b.forEach(u1); }, f32s = a => a.forEach(v => { const b = Buffer.alloc(4); b.writeFloatBE(v); b.forEach(u1); });
  const cls = (name, flds) => { u1(0x72); str(name); for (let i = 0; i < 8; i++) u1(0); u1(0x02); u2(flds.length); flds.forEach(([t, n, cn]) => { u1(t.charCodeAt(0)); str(n); if (cn) { u1(0x74); str(cn); } }); u1(0x78); u1(0x70); };
  u2(0xACED); u2(5); u1(0x74); str('REW Measurement Data File V2'); u1(0x74); str('Notes:shared timing within each position');
  const mk = (nm, pk) => { u1(0x73); cls('roomeqwizard.MeasData', [['I', 'sampleRate'], ['L', 'irData', 'Lroomeqwizard/IRData;'], ['L', 'shortDesc', 'Ljava/lang/String;']]); i4(48000);
    u1(0x73); cls('roomeqwizard.IRData', [['D', 'timingOffset'], ['L', 'ir', 'Lroomeqwizard/SampledData;']]); f64(0);
    u1(0x73); cls('roomeqwizard.SampledData', [['D', 'startTime'], ['[', 'data', '[F']]); f64(-0.05);
    u1(0x75); u1(0x72); str('[F'); for (let i = 0; i < 8; i++) u1(0); u1(0x02); u2(0); u1(0x78); u1(0x70); const d = new Array(4800).fill(0); d[pk] = 0.5; i4(d.length); f32s(d);
    u1(0x74); str(nm); };
  mk('SW1_P01', 2400); mk('SW2_P01', 2450); mk('SW1_P14', 2400);
  const items = J.parse(new Uint8Array(B)); ok(items[0] === 'REW Measurement Data File V2' && items.filter(x => x && x.$class === 'roomeqwizard.MeasData').length === 3, 'lettore .mdat: legge il file seguendo solo la specifica dei dati (niente codice eseguito)');
  let bad = 0; try { J.parse(new Uint8Array([0xAC, 0xED, 0, 5, 0x73, 0x72, 0, 5])); } catch (e) { bad = 1; } ok(bad, 'lettore .mdat: un file rotto dà un errore chiaro, non blocca il programma');
  global.window = global.window || {}; window.RCJser = J; window.CinemaCal = window.CinemaCal || require('../app/calmath.js'); if (!window.RCRew) require('../app/rew.js');
  const RW = window.RCRew, M = RW.mdatItems(new Uint8Array(B));
  ok(M.items.length === 3 && M.items[0].fs === 48000 && M.items[0].ir.length === 4800 && Math.abs(M.items[0].t0 + 0.05) < 1e-9 && M.timing, '.mdat: risposte all\'impulso, frequenza, tempo d\'inizio e riferimento di tempo comune letti');
  ok(RW.guessCh('SW1_P01') === 3 && RW.guessCh('SW2_P01') === 8 && RW.guessCh('SW4_P14') === 10 && RW.guessCh('Sub 3') === 9 && RW.guessPt('SW1_P14') === 13 && RW.guessPt('SW3_P01') === 0, 'mappa: SW1 → LFE/Sub 1, SW2…SW4 → Sub 2…4, P01…P14 → punti 1…14');
  const rew = 'Filter Settings file\r\n\r\nRoom EQ V5.40\r\nEqualiser: Generic\r\nFilter  1: ON  PK       Fc   32,50 Hz  Gain  -8,00 dB  Q  4,000\r\nFilter  2: ON  LS 6dB   Fc   80,0 Hz  Gain   3,0 dB\r\nFilter  3: ON  None\r\nFilter  4: ON  PK       Fc   120 Hz  Gain  -4.0 dB  BW Oct  0.333\r\n';
  const P = D5.parsePEQ('\uFEFF' + rew);
  ok(P.filters.length === 3 && P.filters[0].f === 32.5 && P.filters[0].g === -8 && P.filters[1].type === 'lowshelfq' && Math.abs(P.filters[2].q - 4.32) < 0.02 && !P.skipped.length, 'PEQ di REW: virgola decimale, «LS 6dB», «BW Oct», filtri «None» ignorati');
  const DU = require('fs').readFileSync(require('path').join(__dirname, '../app/dspui.js'), 'utf8');
  ok(!/A\.toast\('File non valido'\)/.test(DU) && /openText\(\['json','txt'\]\)/.test(DU), 'Importa nel DSP: un .txt di filtri viene letto come PEQ, niente più «File non valido»');
  const AP = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8');
  ok(/function stabLat/.test(AP) && /ei\.__h!==eh/.test(AP), 'Stato: ritardo e deriva stabili, il riquadro si aggiorna solo quando cambia');
}
{
  console.log('3.12: sub decimato di REW, nomi del CP750, non peggiorare, riapri, tutte le misure, regolatore della deriva');
  const RW = window.RCRew, fs0 = 1500, fs1 = 48000, x = new Float32Array(4096); x[1500] = 1; for (let i = 1501; i < 1700; i++) x[i] = 0.6 * Math.exp(-(i - 1500) / 40) * Math.sin(2 * Math.PI * 60 * (i - 1500) / fs0);
  const y = RW.upsampleIr(x, fs0, fs1), H = (a, f, fs) => { let re = 0, im = 0; for (let i = 0; i < a.length; i++) { const w = 2 * Math.PI * f * i / fs; re += a[i] * Math.cos(w); im -= a[i] * Math.sin(w); } return 20 * Math.log10(Math.hypot(re, im)); };
  ok(y.length === 131072 && [30, 60, 100].every(f => Math.abs(H(x, f, fs0) - H(y, f, fs1)) < 0.3), 'sub di REW salvato «decimato» (1500 Hz): riportato a 48 kHz con lo stesso livello (prima risultava circa 30 dB più alto)');
  { // misure importate insieme ma con frequenze diverse: ricampionate senza cambiare livello, alti e tempo d'arrivo
    const tone = (a, f, fs) => { let re = 0, im = 0; for (let i = 0; i < a.length; i++) { const w = 2 * Math.PI * f * i / fs; re += a[i] * Math.cos(w); im -= a[i] * Math.sin(w); } return 20 * Math.log10(Math.hypot(re, im) + 1e-12); };
    for (const [a, b] of [[44100, 48000], [48000, 96000], [96000, 48000], [48000, 44100]]) {
      const bw = 0.42 * Math.min(a, b), h = new Float32Array(Math.round(a * 0.1)), t0 = 0.03;   // impulso limitato in banda, piatto fino a ~16 kHz, a 30 ms esatti
      for (let i = 0; i < h.length; i++) { const u = i / a - t0, x = 2 * bw * u; if (Math.abs(u) < 0.004) h[i] = 2 * bw / a * (Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos(Math.PI * u / 0.004)); }
      const y = DSP.resampleIr(h, a, b), e = [50, 1000, 10000, 15000].map(f => tone(y, f, b) - tone(h, f, a));
      ok(e.every(v => Math.abs(v) < 0.1), `importazione REW ${a} → ${b} Hz: stesso livello e stessi alti (scarti ${e.map(v => v.toFixed(2)).join(' / ')} dB)`);
      let p = 0; y.forEach((v, i) => { if (Math.abs(v) > Math.abs(y[p])) p = i; });
      ok(Math.abs(p / b - t0) <= 0.51 / b && Math.abs(y.length / b - h.length / a) < 1.01 / b, `importazione REW ${a} → ${b} Hz: stesso tempo d'arrivo e stessa durata`);
    }
    const n96 = Float32Array.from({ length: 9600 }, (_, i) => i > 1000 && i < 8600 ? Math.sin(2 * Math.PI * 30000 * i / 96000) : 0), z = DSP.resampleIr(n96, 96000, 48000);
    ok(Math.max(...z.slice(700, 4100).map(Math.abs)) < 0.001, 'importazione REW 96 → 48 kHz: quello che sta sopra i 24 kHz non rientra nella banda udibile');
    ok(DSP.resampleIr(n96, 48000, 48000) === n96 && /ir:DSP\.resampleIr\(it\.ir,it\.fs,fs\)/.test(require('fs').readFileSync(require('path').join(__dirname, '../app/calui.js'), 'utf8')), 'importazione REW: stessa frequenza, nessun ricalcolo; la calibrazione usa il ricampionatore a sinc');
  }
  const C6 = [0, 1, 2, 3, 4, 5], C8 = [0, 1, 2, 3, 4, 5, 6, 7];
  ok(RW.pickCh('BL SL Oct 16', C6) === 4 && RW.pickCh('BR SR Oct 16', C6) === 5 && RW.pickCh('BL SL Oct 16', C8) === 4 && RW.pickCh('BL', C8) === 6, 'nomi del CP750: «BL SL» è il surround sinistro in 5.1 (prima finiva su L)');
  ok(RW.pickCh('L+R L R Oct 16', C6) === -1 && RW.guessPt('L L Oct 16') === 0 && RW.guessPt('Misura 16/10/2026') === 0 && RW.guessPt('SW2_P07') === 6, 'L+R non si importa; le date («Oct 16») non diventano il punto 16');
  const CU = require('fs').readFileSync(require('path').join(__dirname, '../app/calui.js'), 'utf8');
  ok(/if\(!isSub\|\|muta\.has\(k\)\)\{   \/\/ regola fissa/.test(CU) && !/data-c="noworse"/.test(CU) && /af>b\*0\.95\|\|b<1\.0/.test(CU) && /o\.kept=true/.test(CU), 'non peggiorare: un canale già a posto resta com\'è (solo livello e ritardo)');
  ok(/'cal-'\+p\.id\+'\.json'/.test(CU) && /case'reopen'/.test(CU), 'calibrazioni salvate: misure e scelte conservate, si riaprono senza misurare');
  ok(/function mzOpen/.test(CU) && /mode==='sub'/.test(CU) && /mzSubSum/.test(CU), 'tutte le misure: singole sovrapposte, medie prima/dopo/obiettivo, sub con zoom sui bassi');
  ok(/const avgOwn=\{\.\.\.avg\}/.test(CU) && /CAL\.smooth\(avgOwn\[k\]\|\|avg\[k\],12\)/.test(CU) && /data-c="lrsep"/.test(CU), 'L e R: nel grafico la misura vera di ognuna; scelta per correggerle separate');
  { const RT = require('fs').readFileSync(require('path').join(__dirname, '../app/rta.js'), 'utf8'), AP3 = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8'), GE = require('fs').readFileSync(require('path').join(__dirname, '../app/geo.js'), 'utf8'), CM = require('fs').readFileSync(require('path').join(__dirname, '../app/calmath.js'), 'utf8');
    ok(/async function openStream/.test(RT) && /NotReadableError/.test(RT) && /RCCalMicsOff/.test(RT) && /data-r="retry"/.test(RT) && /tr\.onended/.test(RT), 'Analizzatore: microfono liberato, riprova, microfono sostituito se manca, messaggio chiaro, stop se staccato');
    ok(/id="shVer"/.test(AP3) && /'v'\+i\.version/.test(AP3) && !/v3\.\d+\.\d+<\/small>/.test(AP3), 'versione sotto il nome, letta dal programma (non scritta a mano)');
    ok(/\^\(sinottico\|rta\)[^\n]*savedSlots\(\)\.length > 0/.test(require('fs').readFileSync(require('path').join(__dirname, '../app/fascia.js'), 'utf8')), 'Volume e Analizzatore si aprono dopo la prima calibrazione');
    ok(/0\.6 \* 20 \* Math\.log10/.test(GE), 'senza microfono: calo di livello da stanza (~3,6 dB per raddoppio), non quello all\'aperto');
    ok(!/nearAdj/.test(CU) && /I livelli restano calcolati su tutti i punti/.test(CU), 'livelli in casa: nessun punto escluso per la distanza, nessuna compensazione doppia');
    ok(/if\(ms\.length&&PI\.length<3\)\{artFew=true/.test(CU) && /k >= 8 \? -20 : -5/.test(CM), 'bassi attivi: almeno 3 punti per le casse d\'appoggio; anticipo massimo 5 ms');
    ok(/function accPanels/.test(CU) && /class="cvtools"/.test(CU) && /const detOn=/.test(CU), 'Ascolta: prima il risultato, i pannelli a fisarmonica dietro «Vedi i dettagli»'); }
  ok(/function nearTip\(\)/.test(CU) && (CU.match(/\$\{nearTip\(\)\}/g) || []).length >= 2, 'procedura: promemoria su quanto contano pochi centimetri vicino alle casse (Semplice ed Esperto)');
  { // zero facoltativo: distanza = (arrivo − zero − differenza di latenza) × 343, solo con la stessa scheda/microfono
    const FPS = CU.match(/function fpSame\(a,b\)\{[\s\S]*?\n const fpNow|function fpSame\(a,b\)\{[^\n]*\n[^\n]*\}/)[0].replace(/\n const fpNow$/, '');
    const src = FPS + ';' + CU.match(/function zDist\(e\)\{[^\n]*\}/)[0];
    const mk = z => new Function('C', src + ';return zDist')(() => ({ zero: z }));
    const z = { arr: 0.100, lz: 20, fp: 'A' }, zd = mk(z);
    near(zd({ arr: 0.100 + 2.5 / 343, lz: 20, fp: 'A' }), 2.5, 0.01, 'zero: cassa a 2,5 m');
    near(zd({ arr: 0.105 + 3 / 343, lz: 25, fp: 'A' }), 3, 0.01, 'zero: la latenza cambiata dopo il riavvio viene tolta');
    ok(zd({ arr: 0.12, lz: 20, fp: 'B' }) === null, 'zero: con altra scheda o microfono non mostra distanze');
    ok(mk(null)({ arr: 0.12, lz: 20, fp: 'A' }) === null && zd({ arr: 0.12, fp: 'A' }) === null, 'zero: senza zero o misure vecchie niente distanze');
    ok(!/c\.zero[^\n]{0,80}(gainDb|delayMs|lvl\()/.test(CU), 'zero: non tocca direttamente livelli e ritardi');
    // peso dei punti dalle distanze (opzione B): solo con zero valido, mai sotto il 25 %, niente per sub e da 3 m in su
    const zsrc = CU.match(/const ZREF=[\s\S]*?\nconst zwOf=[^\n]*/)[0], zd2 = FPS + ';' + CU.match(/function zDist\(e\)\{[^\n]*\}/)[0];
    const pts = [[0, 0, 0], [-.3, 0, 0], [.3, 0, 0]];
    const run = (cfg, Mx, k) => new Function('C', 'M', 'ARR', 'arrBase', zd2 + ';' + zsrc + ';return zWeights')(() => cfg, Mx, { chair: { pts } }, x => String(x || '').split(':')[0])(k);
    const Z = { arr: 0.1, lz: 20, fp: 'A' }, e = (d, fp = 'A') => ({ arr: 0.1 + d / 343, lz: 20, fp });
    const mm = (d1, d2, d3, fp) => ({ arr: 'chair', positions: [{ ch: { 0: e(d1, fp), 3: e(d1, fp) } }, { ch: { 0: e(d2, fp), 3: e(d2, fp) } }, { ch: { 0: e(d3, fp), 3: e(d3, fp) } }] });
    // 3.16.16: zero, centratura e null test tolti (Mauro, near field): anche con uno zero salvato i punti pesano tutti in modo standard
    ok(run({ zero: Z, arr: 'chair' }, mm(1, 1.1, 0.95), 0) === null && run({ zero: Z, arr: 'chair' }, mm(0.4, 0.5, 0.45), 0) === null, '3.16.16: zero tolto, anche con uno zero salvato pesi standard per tutti i punti');
    ok(run({ arr: 'chair' }, mm(1, 1, 1), 0) === null, 'peso: senza zero = calibrazione classica');
    // sequenza standard (Mauro): zero → centraggio → null test 1 kHz, ognuno con «Salta» non bloccante; niente tendine facoltative
    { const zb = CU.match(/function zeroBox\(\)\{[^\n]*/)[0];
      ok(/layerBC\(\)/.test(zb) && !/zeroBoxFull|seqDone|nullt|mccen/.test(zb), '3.16.16: niente zero, centratura e null test prima dei punti; restano i controlli automatici di centrale, surround e sub');
      ok(/case'meas':\{const T=/.test(CU) && !/Prima fai i 3 passi sopra/.test(CU), '3.16.16: si misura subito, senza passi obbligatori prima'); }
    { // Goertzel e null test: il minimo si cerca in ±0,5 ms attorno alla differenza d'arrivo
      const gz = new Function(CU.match(/function goertzel\(x,fs,f\)\{[^\n]*\}/)[0] + ';return goertzel')();
      const fs = 48000, x = new Float32Array(8192); for (let i = 0; i < x.length; i++) x[i] = 0.5 * Math.sin(2 * Math.PI * 1000 * i / fs);
      near(gz(x, fs, 1000), 0.5, 0.02, 'null test: Goertzel legge l\'ampiezza a 1 kHz');
      ok(gz(x, fs, 3000) < 0.02, 'null test: Goertzel ignora le altre frequenze');
      ok(/const NT_F=1000,NT_RANGE=0\.5,NT_TOL=0\.12;/.test(CU) && /gR\.gain\.value=-g;/.test(CU), 'null test: 1 kHz, fase di R invertita, intervallo ridotto ±0,5 ms');
      ok(/let ntUse=null;const nt=null;/.test(CU) && /if\(mn<0\)for\(const k of chs\)delay\[k\]-=mn/.test(CU), '3.16.16: il null test non tocca più i ritardi (L e R dagli arrivi delle misure), mai ritardi negativi');
      { // 3.16.11: impronta stabile (senza frequenza), compatibile con quelle salvate prima
        const fs2 = new Function(FPS + ';return fpSame')();
        ok(fs2('v2|out|in|asio||umik', 'v2|out|in|asio||umik') && !fs2('v2|out|in|asio||umik', 'v2|out2|in|asio||umik'), 'impronta: uguale con la stessa scheda, diversa cambiando scheda');
        ok(fs2('Altoparlanti|CABLE|asio||umik|48000', 'Altoparlanti|CABLE|asio||umik|0'), 'impronta vecchia: la frequenza 0 (audio non ancora aperto) non fa più rifare zero e null test');
        ok(fs2('Altoparlanti|CABLE|asio||umik|48000', 'v2|{id-out}|{id-in}|asio||umik') && !fs2('Altoparlanti|CABLE|asio||umik|48000', 'v2|x|y|asio||altro-mic'), 'impronta vecchia contro nuova: conta modo, CamillaDSP e microfono');
        ok(!/function zfp\(\)\{[^\n]*\n[^\n]*sampleRate/.test(CU), 'impronta: niente frequenza di campionamento');
      }
      { const mi = CU.slice(CU.indexOf('function wzMis'), CU.indexOf('function wzMis') + 6000) + CU.slice(CU.indexOf('<div class="misg">'), CU.indexOf('<div class="misg">') + 9000);
        ok(!/data-c="mccen"/.test(mi) && !/mccen/.test(CU), '3.16.16: «Centra il microfono» non c\'è più tra i pulsanti della misura'); }
      { // 3.16.12: prima della calibrazione si parla di audio, non di correzione; durante la misura c'è «Annulla la misura»
        const AJ3 = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8');
        const hcSrc = AJ3.match(/function hasCorr\(p\)\{[^\n]*/)[0];
        const hc = new Function('curPreset', hcSrc + ';return hasCorr')(() => null);
        ok(!hc({ ch: [{ peq: [], fir: null }] }) && hc({ calib: { date: 'x' }, ch: [] }) && hc({ ch: [{ peq: [{ gain: -3 }] }] }) && !hc({ ch: [{ peq: [{ gain: -3, on: false }] }] }) && !hc(null), 'correzione: solo con una calibrazione o filtri veri');
        ok(/\$\('#bEng'\)\.textContent=r\?'Ferma l\\'audio':hasCorr\(\)\?'Avvia l\\'audio con correzione':'Avvia l\\'audio';/.test(AJ3), 'Input: «Avvia l\'audio», «con correzione» solo se c\'è una calibrazione');
        ok(/run\?\(hc&&on\?'Audio attivo con correzione':'Audio attivo senza correzione'\):'Audio fermo'/.test(AJ3), 'stato a sinistra: «Audio attivo senza correzione» finché non c\'è una calibrazione accesa');
        ok(/<small class="wzpnote">Correzione non ancora fatta<\/small>/.test(AJ3) && !/<button class="wzpbtn" disabled/.test(AJ3) && (AJ3.match(/data-a="eng-start"/g) || []).length === 1, 'senza calibrazione: «Correzione non ancora fatta», una volta sola; Avvia/Ferma l\'audio in un posto solo');
        ok(/function startCorr\(\)\{if\(hasCorr\(\)&&!D\.dsp\.on\)\{D\.dsp\.on=true;/.test(AJ3) && /case'eng-start':E\.running\?stopEngine\(\):startCorr\(\);/.test(AJ3), 'avvio a mano con calibrazione: si sente la correzione');
        ok(/async function measure\(pi\)\{let auto=-1;\r?\n if\(busy\|\|camOff\(\)\)return;busy=true;misPt=pi;cancel=false;stopLevel\(\);provaDi\(\);render\(\);/.test(CU), 'misura: si ridisegna subito, così compare «Annulla la misura»');
      }
      { // 3.16.12: salvare in qualsiasi slot anche da Curve e filtri; livello solo con la correzione, a passi di 0,1 dB
        const AJ4 = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8');
        const IH = require('fs').readFileSync(require('path').join(__dirname, '../app/index.html'), 'utf8');
        ok(/data-c="posto" data-i="\$\{i\}">Salva qui/.test(CU) && /data-c="toslot" data-i="\$\{i\}">Salva qui/.test(CU) && !/data-c="useslot" data-i="\$\{i\}"\$\{ok\?'':' disabled'\}/.test(CU), 'Salva: un posto vuoto non è bloccato, si salva lì (Semplice ed Esperto)');
        ok(/case'posto':c\.saveTo=\+t\.dataset\.i/.test(CU) && /data-c="posto"/.test(CU), 'Salva: si può scegliere anche un altro posto');
        ok(/full=old&&A\.D\.dsp\.presets\.some\(p=>p\.id===old\.id\);if\(full&&old\.id!==\(c\.sourceSlotId\|\|A\.D\.dsp\.cur\)&&!confirmed\(t\)\)\{window\.RCLavoro\.zitto\(\);return\}/.test(CU), 'sovrascrivere uno slot pieno diverso da quello in uso chiede conferma');
        const tl = AJ4.match(/function toneLvl\(\)\{[^\n]*/)[0];
        const run2 = (on, meas, l) => new Function('D', 'E', tl + ';return toneLvl()')({ dsp: { on }, profile: 'film', tone: { film: { l } } }, { measuring: meas });
        ok(run2(true, false, -2.3) === -2.3 && run2(false, false, -2.3) === 0 && run2(true, true, -2.3) === 0 && run2(true, false, 9) === 6, 'livello: solo con la correzione, non in misura, tra -6 e +6 dB');
        ok(/o=D\.vol\+abOff\(\)\+slotTrim\(\)\+toneLvl\(\)-HR-spkHR\(\);if\(old\)return t\?o\+t:o;/.test(AJ4) && !/row\('l','Livello'/.test(AJ4) && /case'lvl-off':/.test(AJ4), 'Sinottico: un solo volume; il livello di profilo salvato prima vale ancora, si vede e si può riportare a 0');
        ok(/id="volRange" min="-40" max="6" step="0\.1"/.test(IH) && /step="0\.1" min="-30" max="12" value="\$\{c\.gain\}" data-ch=/.test(require('fs').readFileSync(require('path').join(__dirname, '../app/dspui.js'), 'utf8')), 'volume e livelli dei canali (pagina DSP) a passi di 0,1 dB');
      }
      { // 3.16.13: uscita codificata AC3 / E-AC-3 (sperimentale, Windows): spenta di serie, il percorso normale non cambia
        const AJ5 = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8');
        const IH5 = require('fs').readFileSync(require('path').join(__dirname, '../app/index.html'), 'utf8');
        const EN = require('fs').readFileSync(require('path').join(__dirname, '../engine/Engine.cs'), 'utf8');
        const BS = require('fs').readFileSync(require('path').join(__dirname, '../engine/Bitstream.cs'), 'utf8');
        const PG = require('fs').readFileSync(require('path').join(__dirname, '../engine/Program.cs'), 'utf8');
        const bo = AJ5.match(/const bitsOn=\(\)=>[^\n]*/)[0];
        const B = (eng, layout, cam, plat = 'win32') => new Function('D', 'camMode', 'PLAT', bo + ';return bitsOn()')({ eng, dsp: { layout } }, () => cam, plat);
        ok(!B({}, '5.1', false) && B({ bits: 'ac3' }, '5.1', false) && B({ bits: 'eac3' }, '5.1', false) && !B({ bits: 'ac3' }, '7.1', false) && !B({ bits: 'ac3' }, '5.1', true) && !B({ bits: 'dts' }, '5.1', false), 'uscita codificata: solo AC3/E-AC-3, solo motore di Windows, solo fino al 5.1, spenta di serie');
        ok(B({ bits: 'ac3' }, '5.1', true, 'linux') && !B({ bits: 'eac3' }, '5.1', true, 'linux') && !B({ bits: 'ac3' }, '7.1', true, 'linux') && !B({ bits: 'ac3' }, '5.1', true, 'darwin') && !B({ bits: 'ac3' }, '5.1', true, 'linux.nope'), 'Linux/CamillaDSP: solo AC3 5.1, non E-AC-3 né 7.1 né macOS');
        ok(B({ bits: 'auto' }, '5.1', true, 'linux') && !B({ bits: 'auto' }, '7.1', true, 'linux') && !B({ bits: 'auto' }, '5.1', false, 'linux') && !B({ bits: 'auto' }, '5.1', true, 'win32'), 'Linux/CamillaDSP: automatico stereo PCM / 5.1 AC3, solo su Linux CamillaDSP e fino al 5.1');
        const CE5 = require('fs').readFileSync(require('path').join(__dirname, '../app/camengine.js'), 'utf8'), CA5 = require('fs').readFileSync(require('path').join(__dirname, '../app/camilla.js'), 'utf8'), PL5 = require('fs').readFileSync(require('path').join(__dirname, '../app/pulse-linux.js'), 'utf8'), HD5 = require('fs').readFileSync(require('path').join(__dirname, '../server/headless.js'), 'utf8'), MN5 = require('fs').readFileSync(require('path').join(__dirname, '../main.js'), 'utf8'), CM5 = require('fs').readFileSync(require('path').join(__dirname, '../app/cm6206.js'), 'utf8');
        const SC5 = require('../app/spdif-cards.js'), PM5 = require('../app/pulse-linux.js');
        ok(/const ac3On =/.test(CE5) && /bitstream: 'ac3'/.test(CE5) && /enable_rate_adjust: direct \|\|/.test(CA5) && /device: 'rc_a52'/.test(CA5) && /device: 'rc_optical'/.test(CA5) && /AsyncSinc/.test(CA5), 'Linux AC3: CamillaDSP usa l\'uscita a52 (rc_a52) e PCM ottico (rc_optical) con rate adjust e resampler');
        ok(/function releaseCard\(/.test(PL5) && /function restoreCard\(/.test(PL5) && /type a52/.test(PL5) && /iec958:CARD=/.test(PL5) && /function hasIec958/.test(PL5) && /function sinkAlsa/.test(PL5), 'Linux AC3: la scheda esce da PipeWire per l\'a52 e poi torna; il target si ricava dalla scheda vera e verifica IEC958');
        ok(/releaseCard\(bit\)/.test(HD5) && /restoreCard\(\)/.test(HD5) && /releaseCard\(bit\)/.test(MN5) && /restoreCard\(\)/.test(MN5) && /SpdifCards\.enable\(bit, mode\)/.test(HD5) && /SpdifCards\.enable\(bit, mode\)/.test(MN5) && /SpdifCards\.disable\(\)/.test(HD5) && /SpdifCards\.disable\(\)/.test(MN5), 'Linux AC3: server e programma liberano la scheda, accendono il profilo della scheda e ripristinano tutto');
        ok(SC5.profileFor({ components: 'USB0d8c:0102', card: 'ICUSBAUDIO7D' }).id === 'cm6206-hid' && SC5.profileFor({ components: 'USB0d8c:0102', card: 'ICUSBAUDIO7D' }).needsHid && SC5.profileFor({ components: 'USB08bb:2704', card: 'DAC' }).id === 'alsa-iec958' && /PCM2704/.test(SC5.profileFor({ components: 'USB08bb:2704', card: 'DAC' }).warning), 'profili schede: CM6206 con HID, altre schede IEC958 generiche (con avviso PCM2704)');
        ok(PM5.a52Options({ bitrate: 448 }).bitrate === 448 && /bitrate 448/.test(PM5.a52Conf('DAC', { bitrate: 448 })) && /iec958:CARD=DAC,DEV=0/.test(PM5.opticalConf('DAC', '0')), 'a52 e PCM ottico: opzioni e scheda configurabili');
        ok(/function setOptical\(mode\)/.test(CM5) && /mode === 'ac3'/.test(CM5) && /mode === 'pcm'/.test(CM5) && /0x8000/.test(CM5) && /0x0002/.test(CM5) && /function setAc3\(on\)/.test(CM5) && /readReg\(fd, 0\)/.test(CM5), 'CM6206: il registro HID passa a S/PDIF master (AC3 o PCM) e torna al DAC analogico');
        ok(/normBitstream/.test(HD5) && /bitstream: bs/.test(HD5) && /bitstream: bitOpts\(\)/.test(CE5), 'Linux AC3: l\'ultima correzione ricorda uscita codificata, PCM ottico e modalità automatica');
        ok(/bitDet/.test(CE5) && /CC\.detectDownmixStereo\(bitDet, inp, AUTO_TICK_MS\)/.test(CE5) && !/AUTO_CH_THRESHOLD/.test(CE5) && /applyAutoBitSwitch/.test(CE5) && /bitstream: 'pcm'/.test(CE5), 'automatico: usa lo stesso rilevamento stereo/multicanale del downmix per PCM ottico / AC3');
        { // uscita a 6 canali ma sorgente stereo: deve restare PCM; il multicanale resta AC3 anche nei passaggi L/R o in pausa
          // 6 output channels but a stereo source: stay on PCM; multichannel stays on AC-3 through L/R-only passages and pauses
          const CAM = require('../app/camilla.js');
          const pcmBase = { samplerate: 48000, chunksize: 1024, bridge: true, bitstream: 'pcm', capture: { type: 'Pulse', device: 'roomcurve.monitor', channels: 6 }, playback: { type: 'Pulse', device: 'sink', channels: 6 }, inOrder: 'wav', outOrder: 'wav' };
          const ac3Low = CAM.pulseOpts({ ...pcmBase, bitstream: 'ac3' }, true), pcmLow = CAM.pulseOpts(pcmBase, true);
          ok(ac3Low.chunksize === 2048 && ac3Low.playback.device === 'rc_a52' && pcmLow.chunksize === 1024 && pcmLow.playback.device === 'rc_optical', 'AC3 ottico: blocchi almeno 2048 anche col bridge a 1024 (a52 va in Broken pipe con 1024); il PCM ottico resta a 1024');
          const fn = CE5.match(/  function stepAutoBitstream\(inp\) \{[\s\S]*?\n  \}/)[0];
          const auto = new Function('CC', 'autoMode', 'measuringNow', 'AUTO_TICK_MS', `
            let autoBitMode = 'pcm', bitDet = { stereo: true, silentMs: 0 };
            ${fn}
            return { step: stepAutoBitstream, mode: () => autoBitMode };
          `)(CAM, () => true, () => false, 100);
          const st = [0.5, 0.5, 0, 0, 0, 0, 0, 0], mc = [0.5, 0.5, 0.4, 0, 0, 0, 0, 0], sil = [0, 0, 0, 0, 0, 0, 0, 0];
          let sw = false; for (let i = 0; i < 30; i++) sw = auto.step(st) || sw;
          ok(!sw && auto.mode() === 'pcm', 'automatico con 6 canali d\'uscita e stereo in riproduzione: resta PCM');
          ok(auto.step(mc) === true && auto.mode() === 'ac3', 'automatico: il centrale attivo passa ad AC3');
          for (let i = 0; i < 50; i++) sw = auto.step(st) || sw;
          ok(!sw && auto.mode() === 'ac3', 'automatico: 5 s di soli L/R restano AC3');
          for (let i = 0; i < 20; i++) auto.step(sil);
          ok(auto.mode() === 'ac3' && auto.step(sil) === false, 'automatico: 2 s di silenzio da soli non tornano PCM');
          ok(auto.step(st) === true && auto.mode() === 'pcm', 'automatico: dopo 2 s di silenzio lo stereo torna PCM');
        }
        ok(/function renderBits\(/.test(AJ5) && /e3\.hidden=linux/.test(AJ5) && /ea\.hidden=!linux/.test(AJ5) && /Amplificatore che accetta solo audio compresso/.test(IH5) && /option value="auto"/.test(IH5), 'Linux AC3: opzione visibile solo col motore giusto, E-AC-3 nascosto e automatico disponibile su Linux');
        ok(/bitstream:bitsOn\(\)\?D\.eng\.bits:''\}\)/.test(AJ5) && /const viaVirt=\(\)=>camMode\(\)\|\|\(D\.eng\.mode\|\|'exclusive'\)!=='shared'\|\|bitsOn\(\);/.test(AJ5), 'codificato: il motore lo riceve all\'avvio e le misure passano dalla scheda virtuale');
        ok(/<div class="adv bitrow" id="bitRow">/.test(IH5) && /<option value="ac3">Sì, con AC3 5\.1/.test(IH5) && /<option value="auto">Automatico: stereo in PCM, 5\.1 in AC3/.test(IH5) && /<option value="eac3">Sì, con E-AC-3 5\.1 · solo HDMI/.test(IH5) && !/Dolby/.test(IH5 + AJ5.match(/bitNote[^\n]*/)[0]), 'opzione in Esperto, con i nomi AC3, E-AC-3 e automatico e senza marchi');
        ok(/if \(bitsCodec != null\)\s*\{\s*try \{ warn = OpenBitstream\(\); mode = bitsCodec; \}/.test(EN) && /if \(bitsCodec == null && mode == "exclusive"\)/.test(EN) && /if \(bitsCodec == null && mode == "shared"\)/.test(EN), 'motore: il percorso PCM (esclusivo, ASIO, condiviso) resta quello di prima quando il codificato è spento');
        ok(/"-c:a", codec == "eac3" \? "eac3" : "ac3"/.test(BS) && /"-f", "spdif", "pipe:1"/.test(BS) && /0000000a-0cea-0010-8000-00aa00389b71/.test(BS) && /00000092-0000-0010-8000-00aa00389b71/.test(BS), 'motore: AC3 ed E-AC-3 in IEC 61937 con i formati di Windows giusti');
        ok(/--test-bitstream/.test(PG) && /lastBits = \(string\)n\["bitstream"\]/.test(PG), 'motore: comando di avvio e autotest dell\'uscita codificata');
      }
      { // scheda Misura: disegno della poltrona ingrandibile, avviso del file di calibrazione solo in Microfoni
        const SC = require('fs').readFileSync(require('path').join(__dirname, '../app/style.css'), 'utf8');
        const vm = CU.slice(CU.indexOf('function vMis('), CU.indexOf('function drawMeas('));
        ok(vm.length > 1000 && !/Manca il file di calibrazione/.test(vm), 'Misura: niente avviso del file di calibrazione (resta nella scheda Microfoni)');
        ok(/z\.ondblclick=e=>\{if\(seatBig\|\|e\.target\.closest\('\[data-c\]'\)\)return;e\.preventDefault\(\);seatSize\(true\)\}/.test(CU) && /z\.onclick=e=>\{if\(!seatBig\|\|dragMoved\|\|e\.target\.closest\('\[data-c\]'\)\)return;seatSize\(false\)\}/.test(CU), 'poltrona: doppio clic ingrandisce, un clic rimpicciolisce (non dopo una rotazione né sui punti)');
        ok(/<div class="seatz\$\{seatBig\?' big':''\}" id="seatZ"><div id="seatBox"/.test(CU) && /\.seatz\.big #seatBox\{position:fixed/.test(SC), 'poltrona: resta grande anche quando la scheda si ridisegna');
        ok(/e\.key==='Escape'&&seatBig\)seatSize\(false\)/.test(CU), 'poltrona: Esc la rimpicciolisce');
        const vw = CU.slice(CU.indexOf('function wFil('), CU.indexOf('function wzArt('));
        ok(/Manca il file di calibrazione del microfono\./.test(vw), 'Curva (procedura): avviso del file di calibrazione lasciato com\'era');
      }
      { // bilanciamento del Sinottico, regolazioni delle casse solo in DSP
        const AJ2 = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8');
        const bl = AJ2.match(/const bal=clamp\(\+D\.balance\|\|0,-6,6\);if\(bal\)q\.ch=\(q\.ch\|\|p\.ch\)\.map\(\(c,k\)=>\{[^\n]*\n[^\n]*\}\)/)[0];
        const run = (bal, ch) => new Function('D', 'clamp', 'p', 'let q={};' + bl + ';return q.ch||p.ch')({ balance: bal }, (v, a, b) => Math.max(a, Math.min(b, v)), { ch });
        const ch0 = Array.from({ length: 6 }, () => ({ gain: 0 }));
        const r3 = run(3, ch0);
        ok(r3[0].gain === -3 && r3[4].gain === -3 && r3[1].gain === 0 && r3[5].gain === 0 && r3[2].gain === -1.5, 'bilanciamento verso destra: si abbassano L e Ls, la destra resta (prima era al contrario)');
        const rl = run(-2, ch0);
        ok(rl[1].gain === -2 && rl[5].gain === -2 && rl[0].gain === 0, 'bilanciamento verso sinistra: si abbassano R e Rs');
const DU = require('fs').readFileSync(require('path').join(__dirname, '../app/dspui.js'), 'utf8'), IX = require('fs').readFileSync(require('path').join(__dirname, '../app/index.html'), 'utf8');
        ok(!/synCh|syn-save|synOv|synApply/.test(AJ2 + IX + CU), 'Sinottico: la scheda Canali non c\'è più');
        ok(['gain', 'dist', 'delay', 'xo', 'inv', 'mute', 'solo'].every(f => new RegExp('data-f="' + f + '"').test(DU)), 'DSP: livello, distanza, ritardo, incrocio, fase, muto e Solo di ogni cassa');
      }
      { // controllo della calibrazione (dopo la 3.16.16): errori trovati con la stanza simulata
        const AJ3 = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8'), CM = require('../app/calmath.js');
        ok(/apW\.push\(res\)/.test(AJ3) && /const W=apW;apW=\[\]/.test(AJ3) && /W\.forEach\(f=>f\(\)\)/.test(AJ3), 'applyDSP: due comandi ravvicinati, tutte le attese si concludono (una misura non resta bloccata)');
        const vf = CU.slice(CU.indexOf('async function verify(){'), CU.indexOf('// dati di un canale in un punto'));
        ok(/const V0=verTot\(\)/.test(vf) && !/A\.D\.vol\|\|0\)-\(cal/.test(vf) && (vf.match(/x-V0-\(cal/g) || []).length === 1 && /x-vb0-\(cal/.test(CU) && /verTot=\(\)=>verG\(\)\+A\.engineVolume\(\)\.vol/.test(CU), 'verifica: si toglie il volume vero di ogni passata (pareggio Prima/Dopo, slot, margine), non solo quello dell\'utente');
        ok(/A\.E\.plain=on;A\.E\.testSig=on/.test(CU) && (vf.match(/await verPure\(false\)/g) || []).length === 1 && /await verPure\(true\)/.test(vf), 'verifica: senza toni, bilanciamento, Notte e All Channels; alla fine tornano');
        ok(/ch\[k\]=\{arr:\(o\.onset\+RG\.ch\[i\]\.off\)\/fs/.test(vf) && /function verTimes\(\)/.test(CU), 'verifica: arrivi misurati con tutte le casse insieme');
        // import da REW: stessa fase relativa delle misure di RoomCurve
        { const sr = CU.match(/function shiftResp\(e,dt\)\{[^\n]*/)[0], { shiftResp } = new Function('GRID', sr + ';return {shiftResp}')(CM.GRID);
          const fsq = 48000, mk = n => { const x = new Float32Array(24000); x[n] = 1; return x; }, A0 = mk(2000), B0 = mk(2000 + 384), st0 = 1904, st1 = 1904 + 384;   // la seconda arriva 8 ms dopo
          const Q = CM.response(B0, fsq, st0), W = CM.response(B0, fsq, st1), e = { re: Array.from(W.re), im: Array.from(W.im) }; shiftResp(e, -(st1 - st0) / fsq);
          const i = CM.GRID.findIndex(f => f >= 80), er = Math.hypot(e.re[i] - Q.re[i], e.im[i] - Q.im[i]), e0 = Math.hypot(W.re[i] - Q.re[i], W.im[i] - Q.im[i]);
          ok(er < 0.01 && e0 > 1 && /if\(opt\.timing\)shiftResp\(pos\.ch\[it\.ch\],-\(it\.t0\+st\/fs-t00\)\)/.test(CU), `import da REW con riferimento di tempo: un ritardo di 8 ms resta nella fase (errore ${e0.toFixed(2)} -> ${er.toFixed(4)})`); }
        // polarità L/R con un punto solo
        { const fsq = 48000, D2 = require('../app/dsp.js'), ir = s => { const x = new Float32Array(19200); x[960] = s; let z1 = 0, z2 = 0; const c = D2.biquadCoefs('lowpass', 2000, D2.BW_DB, 0, fsq); for (let i = 0; i < x.length; i++) { const v = x[i], q = c[0] * v + z1; z1 = c[1] * v - c[4] * q + z2; z2 = c[2] * v - c[5] * q; x[i] = q; } return CM.irEnc(x); };
          const P = s => [{ ch: { 0: { ir: ir(1) }, 1: { ir: ir(s) } } }];
          ok(CM.polarityCheck(P(-1), [0, 1], fsq).length === 1 && CM.polarityCheck(P(1), [0, 1], fsq).length === 0, 'polarità: L e R opposte avvisate anche con un solo punto misurato, nessun falso allarme se sono uguali'); }
        // 3.16.17: punti vicini e sub dopo l'EQ
        { const nf = CU.match(/function nearPoints\(\)\{[^\n]*\}/)[0], ar = CU.match(/const ARR=(\{[\s\S]*?\n room:[^\n]*\}\});/)[1];
          const np = (arr, idx) => new Function('M', 'C', 'ARR', 'arrBase', 'measured', 'NEAR_R', nf + ';return nearPoints()')({ arr, positions: Array.from({ length: 17 }, (_, i) => idx.includes(i) ? {} : null) }, () => ({ arr }), new Function('return ' + ar)(), k => k, () => idx, 0.355);
          const all = n => Array.from({ length: n }, (_, i) => i);
          ok(JSON.stringify(np('room', all(17))) === '[0,15]' && np('desk', all(9)) === null && np('room', [1, 2, 3]) === null, 'casse vicine: punti entro 35 cm dal punto 1; niente se sono tutti vicini o se manca il punto 1');
          ok(/gap>\(nearIx\.length>1\?3:5\)/.test(CU) && /const lvl=k=>lvlOf\(nearLvl&&smN\[k\]\?smN\[k\]:sm\[k\],k\)/.test(CU), 'casse vicine: scatta solo oltre 3 dB di differenza (5 con il solo punto 1)');
          ok(/if\(isSub&&corr&&!muta\.has\(k\)&&\(!soft\|\|\(c\.softFixBig&&Math\.abs\(trim0\)>1\)\)\)trim=clamp\(trim0-CAL\.bandMean\(corr,35,80\),-15,15\)/.test(CU), 'sub: livello calcolato dopo l\'EQ, «Delicata» resta com\'è'); }
        { const AJ4 = AJ3.slice(AJ3.indexOf("'3.16.17':{"), AJ3.indexOf("'3.16.16':{")); const nw = new Function('return {' + AJ4.trim().replace(/,$/, '') + '}')()['3.16.17'];
          ok(nw.it.length === 10 && nw.en.length === 10 && nw.de.length === 10 && !/risolt[ao].*centro|centro.*risolt/i.test(JSON.stringify(nw)), 'notizie 3.16.17 complete in italiano, inglese e tedesco');
          const AJ5 = AJ3.slice(AJ3.indexOf("'3.16.18':{"), AJ3.indexOf("'3.16.17':{")), n18 = new Function('return {' + AJ5.trim().replace(/,$/, '') + '}')()['3.16.18'];
          ok(n18.it.length === 9 && n18.en.length === 9 && n18.de.length === 9, 'notizie 3.16.18 complete in italiano, inglese e tedesco');
const n20 = new Function('return {' + AJ3.slice(AJ3.indexOf("'3.16.20':{"), AJ3.indexOf("'3.16.19':{")).trim().replace(/,$/, '') + '}')()['3.16.20'];
          ok(n20.it.length === 8 && n20.en.length === 8 && n20.de.length === 8, 'notizie 3.16.20 complete in italiano, inglese e tedesco');
          const n19 = new Function('return {' + AJ3.slice(AJ3.indexOf("'3.16.19':{"), AJ3.indexOf("'3.16.18':{")).trim().replace(/,$/, '') + '}')()['3.16.19'];
          ok(n19.it.length === 11 && n19.en.length === 11 && n19.de.length === 11, 'notizie 3.16.19 complete in italiano, inglese e tedesco');
          ok(/all\.slice\(0,Math\.max\(8,n0\)\)/.test(AJ3), 'finestra delle novità: quelle della versione installata si vedono tutte'); }
        ok(/lrOpp=\(out\.pol\|\|\[\]\)\.some\(q=>q\.k===0&&q\.k2===1\)/.test(CU) && /\|\|lrOpp\)continue;/.test(CU), 'polarità: con L e R opposte niente avvisi falsi su centrale e surround');
        const EN3 = require('fs').readFileSync(require('path').join(__dirname, '../app/i18n.js'), 'utf8'), DE3 = require('fs').readFileSync(require('path').join(__dirname, '../app/i18n-de.js'), 'utf8');
        ok(['Cassa (misurato)', 'Arrivo senza correzione', 'Livello con la correzione'].every(k => EN3.includes(JSON.stringify(k) + ':') && DE3.includes(JSON.stringify(k) + ':')), 'verifica: testi nuovi tradotti');
      }
      ok(/q&&q\.apply&&!phs\[2\]\)\{delay\[2\]\+=q\.delta/.test(CU) && /if\(\(c\.phSkip\|\|\{\}\)\.C\)sub=\{\.\.\.sub,delayMs:0,invert:false\}/.test(CU), 'strati B e C: C ritoccato solo se applicabile, sub saltabili');
      ok(/case'squnskip':if\(c\.seqSkip\)delete c\.seqSkip\[t\.dataset\.k\]/.test(CU) && /stopLevel\(\);msg='';zMsg='';nMsg='';/.test(CU), 'sequenza: «Salta» si annulla in modo pulito, niente testi residui');
      ok(/Fino a 7\.1 \+ 6 sub \(SW1–SW6\)\. Atmos e canali in altezza non sono supportati\./.test(CU), 'perimetro: Atmos/altezza esclusi in modo esplicito');
      { const i = CU.indexOf('out.front=front'), j = CU.indexOf('out.warn=[...frontWarn]');
        ok(i > 0 && j > i && !/out\.warn\.push/.test(CU.slice(i, j)), 'Curva: gli avvisi dello strato B non usano la lista prima che esista (pagina Curva bloccata nella 3.16.1)'); }
      ok(/<h2>Subwoofer<\/h2><div class="wzseg">\$\{\[1,2,3,4,5,6\]\.map/.test(CU), 'Impianto: si possono scegliere da 1 a 6 sub (SW1–SW6), come nel pannello avanzato');
      { const rf = CU.match(/function rangeFor\(g,k,pr\)\{[^\n]*\n[^\n]*/)[0], gp = CU.slice(CU.indexOf('function bindGraph'), CU.indexOf('function tipPt'));
        ok(!/o\.lo!=null/.test(rf) && /fixed:false/.test(rf) && !/drag=\{t:'cu'/.test(gp) && !/Maniglie rosse/.test(CU) && !/#ff6b6b';g\.lineWidth=2;for\(const x of \[x1,x2\]\)/.test(CU), '3.16.16: maniglie rosse tolte, la gamma corretta è sempre quella automatica (le zone si vedono ancora)'); }
      { { const CLs = require('../app/calmath.js');  // la fase si sposta insieme all'arrivo
          const EN1 = require('fs').readFileSync(require('path').join(__dirname, '../app/i18n.js'), 'utf8'), DE1 = require('fs').readFileSync(require('path').join(__dirname, '../app/i18n-de.js'), 'utf8');
          { const sr = CU.match(/function shiftResp\(e,dt\)\{[^\n]*/)[0], { shiftResp } = new Function('GRID', sr + ';return {shiftResp}')(CLs.GRID);
            const ir1 = new Float32Array(48000), ir2 = new Float32Array(48000); ir1[1000] = 1; ir2[1012] = 1; const a = CLs.response(ir1, 48000, 900), b = CLs.response(ir2, 48000, 900);
            const e = { re: Array.from(b.re), im: Array.from(b.im) }; shiftResp(e, 12 / 48000); const i = CLs.GRID.findIndex(f => f >= 500), er = Math.hypot(e.re[i] - a.re[i], e.im[i] - a.im[i]) / Math.hypot(a.re[i], a.im[i]);
            ok(er < 0.01 && /e\.arr-=a1;shiftResp\(e,/.test(CU), `riferimento di tempo: anche la fase si sposta con l'arrivo (sub allineato giusto con UMIK-1 e DAC con orologi diversi), scarto ${(er * 100).toFixed(2)}%`); }
          ok(/function baPanel\(\)/.test(CU) && /\$\{baPanel\(\)\}\$\{allPanel\(\)\}/.test(CU) && /case'bak':\{ba\.k=\+t\.dataset\.k/.test(CU) && /drawBA\(\);bindBA\(\)/.test(CU), 'Prima e dopo: una cassa alla volta, in Esperto (scheda 3)');
          ok(['Prima e dopo · quanto corregge', 'Abbassa fino a {} dB (a {}) e alza fino a +{} dB (a {}).', 'Livello {} dB · ritardo {} ms.', '{}: prima {} dB · dopo {} dB · correzione {} dB', 'correzione (dB)'].every(k => EN1.includes(JSON.stringify(k) + ':') && DE1.includes(JSON.stringify(k) + ':')), 'Prima e dopo: testi tradotti in inglese e tedesco');
                  }
      }
    }
    ok(run({ zero: Z, arr: 'chair' }, mm(1, 1, 1, 'B'), 0) === null, 'peso: zero di un\'altra scheda o microfono = classica');
    ok(run({ zero: Z, arr: 'chair' }, mm(1, 3, 3.2), 0) === null, 'peso: distanze incoerenti tra i punti = standard');
    ok(/W\.push\(\(i===0\?c\.firstWeight:1\)\*zwOf\(zw,i\)\)/.test(CU) && /function weightsFor\(k\)\{const zw=zWeights\(k\)/.test(CU), 'peso: usato nella media della correzione e dei livelli');
  }
  ok(/data-v="art"/.test(CU) && /c\.art&&c\.art\.on\)L\.push\('Bassi coordinati'\)/.test(CU), 'bassi coordinati: si regolano in Esperto, e Semplice dice se sono attivi');
  ok(/M\.src==='REW'&&n>0/.test(CU) && /const nMin=\(\)=>M&&M\.src==='REW'\?1/.test(CU), 'misure importate: si va ad Ascolta anche con un solo punto e senza microfono');
  const EN = require('fs').readFileSync(require('path').join(__dirname, '../engine/Engine.cs'), 'utf8');
  ok(/bool exact = false/.test(EN) && /BypassSelfTest\(Console\.WriteLine\)/.test(require('fs').readFileSync(require('path').join(__dirname, '../engine/Program.cs'), 'utf8')) && !/errF/.test(EN), 'motore: la velocità resta ferma (non insegue i pacchetti della cattura) e da spento i campioni passano uguali');
  // issue #9: ASIO con endpoint di Windows stereo e scheda a 8 canali
  const asioFn = EN.match(/internal static int\[\] AsioOrder\(int ch\)[\s\S]*?\n    \}/)[0];
  const ord8 = asioFn.match(/ch >= 8 \? new\[\] \{ ([^}]*) \}/)[1].split(',').map(Number);
  ok(JSON.stringify(ord8) === JSON.stringify(CC.orderOf('wav', 8)), 'ASIO: ordine delle 8 uscite uguale a quello del selettore dei sub e di CamillaDSP (WAV 7.1)');
  const oa = EN.match(/void OpenAsio\(string name, int\[\] asioMap, bool direct\)[\s\S]*?\n    \}/)[0];
  ok(oa.includes('if (direct) throw') && EN.includes('outDev = direct ? null : Resolve(') &&
    EN.includes('strictAsio = true;'), 'Direct ASIO skips Windows output resolution and refuses fallback');
  ok(/outCh = ch; outBase = AsioMap\(ch, asioMap\); outMap = EffMap\(Config\);/.test(oa) && !/Array\.Copy\(outBase/.test(oa), 'ASIO: conta e ordine delle uscite dal driver, non dall\'endpoint stereo di Windows');
  ok(oa.indexOf('if (ch < 2)') < oa.indexOf('outBase = AsioMap'), 'ASIO: la mappa cambia solo dopo i controlli del driver');
  ok(/warn = "ASIO non disponibile[\s\S]{0,200}outCh = outFmt\.Channels; outBase = MapByMask\(outFmt\); outMap = EffMap\(Config\);/.test(EN), 'ASIO non riuscito (avvio manuale): si torna alla mappa e ai canali dell\'endpoint di Windows');
  ok(/outputBase = outBase/.test(EN) && /outputMap = outMap/.test(EN) && /ev = "outmap", outputMap = outMap/.test(EN), 'stato del motore: mappa di uscita effettiva (anche dopo il cambio dei sub)');
  ok(/Engine\.OutMapSelfTest\(Console\.WriteLine\)/.test(require('fs').readFileSync(require('path').join(__dirname, '../engine/Program.cs'), 'utf8')), 'test del motore in CI: mappe di uscita ASIO e sub');
  const AJ = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8');
  ok(/\['Mappa uscite',st\.outputMap\.map/.test(AJ) && /case'outmap':/.test(AJ), 'Stato: riga «Mappa uscite» aggiornata');
  // mappa uscite ASIO configurabile (anche in Semplice): predefinita A, surround su 5-6, conflitti impediti
  ok(/const ASIO_DEF=\[0,1,2,3,6,7,4,5\]/.test(AJ) && /asioMap:asioMapNow\(\)/.test(AJ), 'ASIO: mappa predefinita ordine A inviata al motore');
  ok(/data-asio-map/.test(AJ) && /già usata da un\\'altra cassa/.test(AJ) && /asio-map-reset/.test(AJ), 'ASIO: menù per cassa, conflitti impediti, ritorno all\'ordine standard');
  ok(/AsioMap\(8, new\[\] \{ 0, 1, 2, 3, 4, 5, -1, -1 \}\)/.test(EN) && /AsioMap\(ch, asioMap\)/.test(EN), 'motore: mappa personalizzata con surround sulle uscite 5-6, test in --test-upmix');
  const IH = require('fs').readFileSync(require('path').join(__dirname, '../app/index.html'), 'utf8');
  ok(/id="asioMapPanel"/.test(IH) && !/class="panel adv" id="asioMapPanel"/.test(IH) && /surround sinistro su Uscita 5/.test(IH), 'ASIO: scelta uscite nella pagina Input, visibile anche in Semplice');
  // issue #10: Linux/CamillaDSP, la pagina con la scelta della scheda non compariva prima della prima calibrazione
  ok(/const PASSI = \['Collega', 'Misura', 'Ascolta', 'Salva'\]/.test(require('fs').readFileSync(require('path').join(__dirname, '../app/strada.js'), 'utf8')) && /'sinottico:1', T\('Volume'/.test(require('fs').readFileSync(require('path').join(__dirname, '../app/fascia.js'), 'utf8')), 'Percorso: 1 Collega, 2 Misura, 3 Ascolta, 4 Salva, e Volume primo nel menu');
  ok(/c = a\.savedSlots\(\)\.length > 0 \|\| a\.camMode\(\)/.test(require('fs').readFileSync(require('path').join(__dirname, '../app/menu.js'), 'utf8')), 'CamillaDSP: anche l\'Analizzatore subito nel menu');
  ok(/!savedSlots\(\)\.length&&\(v==='sinottico'\|\|v==='rta'\)&&!camMode\(\)/.test(AJ), 'Input sempre raggiungibile (primo passo); Sinottico/Analizzatore senza slot rimandano a Input');
  ok(/function camOut\(\)/.test(CU) && /\$\{cam\?camOut\(\)/.test(CU) && /case'camout':if\(A\.camPick\)A\.camPick\(t\.value\)/.test(CU) && /camPick,get CAMDEV\(\)/.test(AJ), 'CamillaDSP: uscita scelta anche nel passo Impianto');
  ok(/case'camdevs':[^\n]*__calRefresh/.test(AJ), 'CamillaDSP: l\'elenco delle schede aggiorna anche la procedura');
  ok(/if\(!D\.cam\.playback\)\{toast\([^\n]*?\);ENG\(\{cmd:'devices'\}\);if\(curView\(\)!=='calibrazione'\)location\.hash='motore'/.test(AJ), 'CamillaDSP: «Avvia» senza uscita porta dove si sceglie');
  const CE = require('fs').readFileSync(require('path').join(__dirname, '../app/camengine.js'), 'utf8');
  ok(/call\('GetVersion'\)/.test(CE) && /parseInt\(v, 10\) !== 4/.test(CE) && /verOk = false;/.test(CE), 'CamillaDSP: versione 4 controllata (la 5 beta viene segnalata)');
  ok(/camilladsp-linux-pulseaudio-amd64/.test(AJ) && /unknown variant `\?Pulse/.test(AJ), 'CamillaDSP Linux: si scarica la versione con PulseAudio; quella solo ALSA viene spiegata');
  const CI = require('fs').readFileSync(require('path').join(__dirname, '../.github/workflows/ci.yml'), 'utf8');
  ok(/camilladsp\/releases\/download\/v4\.1\.3\//.test(CI) && /releases\/tag\/v4\.1\.3/.test(AJ), 'CamillaDSP: la versione consigliata (4.1.3) è quella provata nei controlli automatici');
  { // selettore dei sub: con la correzione in corso usa la mappa vera dell'uscita, non l'ordine della scheda virtuale
    ok(/nOut=base\?base\.length:/.test(CU) && /ord=base\|\|window\.CinemaCamilla\.orderOf/.test(CU), 'sub: selettore basato sulla mappa di uscita del motore');
    const base = [0, 1, 2, 3, 6, 7, 4, 5], lay = [0, 1, 2, 3, 4, 5];   // ASIO 8 canali, impianto 5.1
    const free = base.map((k, j) => (k >= 0 && lay.includes(k)) ? -1 : j).filter(j => j >= 0);
    ok(JSON.stringify(free) === '[4,5]', 'sub: 5.1 su ASIO 8 canali → libere le uscite 5 e 6 (come nel manuale)');
    const vin6 = CC.orderOf('wav', 6), freeOld = [0, 1, 2, 3, 4, 5, 6, 7].map(j => { const k = vin6[j]; return k != null && k >= 0 && lay.includes(k) ? -1 : j }).filter(j => j >= 0);
    ok(JSON.stringify(freeOld) !== JSON.stringify(free), 'sub: con ingresso virtuale a 6 canali il vecchio calcolo dava uscite diverse (conflitto corretto)');
  }
  // navigazione calibrazione: Indietro/Avanti e passi cliccabili sempre, anche in Esperto (fix 2026-12-21)
// 3.16.20: una sola fila di passi (a sinistra), stessi nomi nelle due modalità, Torna/Vai in fondo ovunque
  ok(/s\.back=go\('Indietro',bk\[0\]\)/.test(CU) && /const wzNav=\(\)=>''/.test(CU) && !/class="wznext[" ]/.test(CU), 'calibrazione: «Indietro» in ogni passo e un solo pulsante grande, disegnato solo da strada.js');
  ok(/\+wzBar\(\)\+\(c\.step===.fil.\|\|c\.step===.esp.\?timeNote\(\):..\)\+body\+wzNav\(\)/.test(CU) && /\$\{wzBar\(\)\}<div class="wzbody/.test(CU), 'calibrazione: stessa intestazione e stessi pulsanti in Semplice ed Esperto');
  ok(!/wzsteps-top/.test(CU) && !/function stepper/.test(CU) && !/const WZ=/.test(CU) && !/wzbacktop/.test(CU) && (CU.match(/go\('Indietro',bk\[0\]\)/g) || []).length === 1, 'calibrazione: i passi cliccabili e «Indietro» ci sono una volta sola');
  { // 3.18.0: «Aumento fino a 12 dB», solo Esperto e confermato a mano. Limiti, buchi, somma dei filtri, margine; senza la scelta non cambia niente
    const C = require('../app/calmath.js'), D = require('../app/dsp.js'), G = C.GRID, fs = 48000, near = f => G.findIndex(x => x >= f);
    const flat = f => (f < 40 ? -24 * Math.log2(40 / f) : 0), room = (...L) => G.map(f => flat(f) + L.reduce((t, x) => t + D.peqResponse([{ on: true, type: x.t || 'peaking', f: x.f, q: x.q, g: x.g }], [f], fs)[0], 0));
    const base = { fs, custom: [{ f: 20, db: 0 }, { f: 20000, db: 0 }], deadband: 1, maxCut: 12, limit: 20000, fmin: 20, fmax: 20000, fixedRange: true }, over = (c, cap) => Math.max(...c.map((v, i) => v - cap(G[i])));
    const wide = room({ f: 180, q: 0.8, g: -20 }, { f: 45, q: 0.7, g: -14 }, { f: 9000, q: 0.5, g: -12 }), H = (h, F) => D.firResponse(h, F, fs);
    ok([[30, 3], [50, 3], [60, 6], [80, 9], [100, 12], [1000, 12], [6000, 3], [15000, 3]].every(([f, v]) => Math.abs(C.safeCap(f) - v) < 1e-9) && C.SAFE_MAX === 12, '12 dB: tetto 3 dB sotto i 50 Hz, 6 a 60, 9 a 80, 12 da 100 Hz a 1 kHz, 3 negli alti');
    const f12 = C.designFIR(wide, { ...base, safe: true, maxBoost: 12 }), p12 = C.autoPEQ(wide, { ...base, safe: true, maxBoost: 12, maxFilters: 12 }), pr = D.peqResponse(p12.filters, G, fs);
    ok(Math.max(...f12.correction) > 10.5 && over(f12.correction, C.safeCap) < 1e-6, `12 dB: il FIR arriva a ${Math.max(...f12.correction).toFixed(1)} dB dove serve e non passa mai il tetto`);
    { const F = G.filter(f => f > 25 && f < 18000), h = H(f12.fir, F), o = Math.max(...F.map((f, i) => h[i] - C.safeCap(f))); ok(o < 0.6, `12 dB: il filtro vero (non quello teorico) sta nel tetto entro ${o.toFixed(2)} dB`); }
    ok(p12.filters.length > 1 && Math.max(...pr) > 7 && over(pr, C.safeCap) < 0.2, `12 dB: anche la somma dei ${p12.filters.length} filtri EQ sta nel tetto (massimo ${Math.max(...pr).toFixed(1)} dB)`);
    const holes = room({ f: 130, q: 6, g: -25 }, { f: 300, q: 7, g: -22 }), fh = C.designFIR(holes, { ...base, safe: true, maxBoost: 12 }), fh2 = C.designFIR(holes, { ...base, maxBoost: 2 }), ph = D.peqResponse(C.autoPEQ(holes, { ...base, safe: true, maxBoost: 12, maxFilters: 12 }).filters, G, fs);
    ok(Math.max(...fh.correction) < 3.1 && Math.max(...ph) < 3.1, `12 dB: i buchi stretti di 25 dB non si riempiono (FIR ${Math.max(...fh.correction).toFixed(1)} dB, EQ ${Math.max(...ph).toFixed(1)} dB; con il limite di serie ${Math.max(...fh2.correction).toFixed(1)})`);
    for (const [f, g, q] of [[200, -25, 4], [200, -25, 2], [80, -20, 4], [60, -25, 6], [400, -25, 8]]) { const h = room({ f, q, g }), o = { ...base, limit: 500, safe: true, maxBoost: 9 }, a = Math.max(...H(C.designFIR(h, o).fir, G.filter(x => x > 25 && x < 1000))), b = Math.max(...D.peqResponse(C.autoPEQ(h, { ...o, maxFilters: 12 }).filters, G, fs));
      ok(a < 2.3 && b < 2.3, `buco stretto a ${f} Hz di ${-g} dB, Q ${q}: anche i fianchi salgono al massimo dei 2 dB di serie (FIR ${a.toFixed(1)}, EQ ${b.toFixed(1)})`); }
    { const o = { ...base, limit: 500, maxBoost: 9, safe: true }, w = room({ f: 30, q: 0.7, g: -12 }), a = C.designFIR(w, o).correction; ok(a[near(30)] <= 3 && a[near(50)] <= 3.01, `aumento 9 senza sblocco, con le protezioni: a 30 Hz sale di ${a[near(30)].toFixed(1)} dB`);
    }
    const ex = G.map(f => f > 150 ? 4 : 0), fe = C.designFIR(wide, { ...base, safe: true, maxBoost: 12, extra: ex }); ok(Math.max(...fe.correction.map((v, i) => v + ex[i])) <= 12 + 1e-6 && fe.correction[near(12000)] <= 1e-6, '12 dB: il tetto vale per la somma con la «Correzione della cassa»');
    const nat = C.designFIR(wide, { ...base, safe: true, maxBoost: 12, natural: true }); ok(Math.max(...nat.correction) <= 1e-9, '12 dB: con «Delicata» niente aumenti, come prima');
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b); ok(eq(Array.from(C.designFIR(wide, { ...base, maxBoost: 9 }).fir), Array.from(C.designFIR(wide, { ...base, maxBoost: 9, extra: ex }).fir)), '12 dB: senza la scelta il calcolo non guarda i limiti nuovi');
    // margine: con lo slot dei 12 dB sempre acceso, senza tetto di 6 dB e con il sub; senza, come prima
    const slot = o => ({ bm: { on: true, xover: 80, subGain: -10 }, ch: [0, 1, 2, 3, 4, 5].map(k => ({ gain: k === 3 ? 11 : 1, peq: [{ on: true, type: 'peaking', f: k === 3 ? 60 : 250, q: 1, g: k === 3 ? 6 : 10 }] })), ...o });
    const hr = o => D.headroomDb(slot(o), { layout: '5.1', fs }), sub = D.headroomDb({ safeBoost: true, bm: { on: true, xover: 80, subGain: -10 }, ch: [0, 1, 2, 3, 4, 5].map(k => ({ gain: 0, peq: k === 3 ? [{ on: true, type: 'peaking', f: 60, q: 1, g: 6 }] : [] })) }, { layout: '5.1', fs });
    ok(hr({ safeBoost: true }) === 11 && hr({}) === 0 && hr({ limiter: { auto: true } }) === 6 && sub === 6, `12 dB: il volume scende di quanto si alza (${hr({ safeBoost: true })} dB; solo sub ${sub} dB); gli altri slot restano a 0 o al massimo 6 come prima`);
    { const sp = { safeBoost: true, bm: { on: true, xover: 80, subGain: -10 }, ch: [0, 1, 2, 3, 4, 5].map(k => ({ gain: k === 3 ? 10 : 0, peq: [] })) }, h0 = D.headroomDb(sp, { layout: '5.1', fs }), h1 = D.headroomDb({ ...sp, bassSup: [{ ch: 0, gainDb: 6, delayMs: 0, inv: false, hp: 40 }] }, { layout: '5.1', fs });
      ok(h0 === 0 && h1 >= 3 && h1 <= 6 && D.headroomDb({ ...sp, safeBoost: undefined, bassSup: [{ ch: 0, gainDb: 0, hp: 40 }] }, { layout: '5.1', fs }) === 0, `12 dB: con i bassi coordinati il margine conta anche il sub che esce dalla cassa d'aiuto (${h1} dB)`); }
    ok(D.normPreset({ safeBoost: true }).safeBoost === true && !('safeBoost' in D.normPreset({})), '12 dB: il segno resta nello slot copiato o esportato, e negli altri slot non compare');
    { // arrivo del sub dubbio (segnalazione 31): prima piano e poi forte, più di 10 ms dopo. Solo un avviso; onset() resta com'era
      const ir = (early, dt, noise = 0) => { const x = new Float64Array(fs * 0.4), p = (t0, g) => { for (let i = 0; i < x.length; i++) { const t = i / fs - t0; if (t >= 0) x[i] += g * Math.exp(-t * 60) * Math.sin(2 * Math.PI * 45 * t); } }; p(0.03, early); p(0.03 + dt / 1000, 1); let z = 7; for (let i = 0; i < x.length; i++) { z = z * 16807 % 2147483647; x[i] += noise * (z / 1073741824 - 1); } return x; };
      const a = C.lateOnset(ir(0.4, 16), fs, 60), b = C.lateOnset(ir(0, 0), fs, 60), c = C.lateOnset(ir(0, 16, 0.1), fs, 16), d = C.lateOnset(ir(0.4, 6), fs, 60);
      ok(a > 7 && a < 18 && b === 0 && c === 0 && d === 0, `sub: arrivo debole 16 ms prima di quello forte → avviso (${a} ms); arrivo normale, vicino o solo rumore → niente (${b}, ${c}, ${d})`); }
    { // cassa senza bassi rispetto alla gemella, e arrivo impossibile
      const mk = (f0, arr) => ({ mag: G.map(f => f < f0 ? -24 * Math.log2(f0 / f) : 0), arr, snr: 60 }), q = (r, code) => C.checkConn({ 0: mk(50, .01), 1: r }, null, [0, 1]).items.find(x => x.code === code);
      const n = q(mk(1000, .0104), 'nolow'), z = q(mk(50, .25), 'late'); ok(n && n.k === 1 && n.k2 === 0 && n.sev === 'bad' && z && z.k === 1, 'destra senza niente sotto 1 kHz: lo dice; destra 240 ms dopo: lo dice');
      ok(!C.checkConn({ 0: mk(50, .01), 1: mk(90, .0104) }, null, [0, 1]).items.length && !C.checkConn({ 0: mk(50, .01), 1: { ...mk(50, .0104), mag: G.map(() => -9) } }, null, [0, 1]).items.length, 'casse normali, o una solo più piano: nessun avviso nuovo');
      const MC = require('../app/micch.js'), t = (l, r) => ({ 0: l, 1: r });
      ok(MC.pick([[0, 1], [0, 1]], [0, 1], 0, [-28, -28], [t(-28, -63), t(-63, -28)]).pc, 'suono del PC con un residuo della destra nel canale 1: riconosciuto');
      const s1 = MC.pick([[0, 1], [0, 1]], [0, 1], 0, [-28, -30], [t(-28, -70), t(-30, -31)]); ok(s1.ch === 1 && !s1.pc, 'canale 1 quasi senza la destra, canale 2 le sente tutte e due: si legge il 2');
      ok(MC.pick([[0, 1], [0, 1]], [0, 1], 0, [-28, -30], [t(-28, -40), t(-40, -29)]).ch === 0 && MC.pick([[0, 1, 3], [0, 1, 3]], [0, 1, 3], 0, [-28, -28], [t(-28, -30), t(-28, -30)]).ch === 0, 'microfono vero, anche con una cassa molto più vicina: resta il canale di sempre'); }
    const U = require('fs').readFileSync(require('path').join(__dirname, '../app/calui.js'), 'utf8'), AP = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8');
    ok(/case'mb':if\(!setMb\(\+t\.value\)\)/.test(U) && /case'bigon':[^\n]*A\.D\.bigOk=1;[^\n]*c\.bigBoost=true/.test(U) && (U.match(/c\.bigBoost=true/g) || []).length === 3 && /if\(!A\.D\.bigOk\)\{bigAsk\(v\);return false\}/.test(U) && /case'bigask':if\(A\.D\.bigOk\)/.test(U) && /delete c\.bigBoost;delete c\.mbPrev;if\(big\)/.test(U) && /'maxBoost','bigBoost'/.test(AP) && /exportFilters\(expR\(\)/.test(U) && /exportSigmaStudio\(expR\(\)/.test(U), '12 dB: si accende solo dal pulsante di conferma, anche aprendo un progetto; i file esportati partono con i livelli già abbassati'); }
  { // 3.17.0-beta.1: Electron 45, versioni di prova
    const UP = require('../updater.js'), MJ = require('fs').readFileSync(require('path').join(__dirname, '../main.js'), 'utf8');
    ok(UP.newer('v3.17.0', '3.17.0-beta.1') && !UP.newer('3.17.0-beta.1', '3.17.0') && !UP.newer('3.17.0-beta.1', '3.17.0-beta.1') && !UP.newer('3.17.0', '3.17.0') && !UP.newer('v3.16.21', '3.17.0-beta.1') && UP.newer('v3.17.1', '3.17.0'), 'aggiornamenti: chi ha la prova riceve la definitiva, e non torna indietro da solo');
    ok(!/clipboard\.writeImage|[^t] clipboard\.readText\(\)\.slice/.test(MJ) && /await clipboard\.write\(\[new ClipboardItem/.test(MJ) && /await clipboard\.readText\(\)/.test(MJ), 'appunti: scritti per Electron 45');
    ok((MJ.match(/dialog\.showOpenDialog\(/g) || []).length === 1 && /ultima-cartella\.txt/.test(MJ), 'finestre «Apri»: tutte ricordano l\'ultima cartella');
    ok(/electron@(\d+\.\d+\.\d+)/.exec(require('fs').readFileSync(require('path').join(__dirname, '../server/Dockerfile'), 'utf8'))[1] === require('../package.json').devDependencies.electron, 'server Docker: stesso Electron del programma');
  }
  { // 3.19.0: l'audio parte da solo solo se schede e canali sono a posto; se no dice cosa manca
    const AS = require('../app/autostart.js'), cab = ch => ({ id: 'c', name: 'CABLE Input (VB-Audio Virtual Cable)', ch }), usb = { id: 'u', name: 'Altoparlanti (Scheda USB)', ch: 8 }, eng = { in: 'c', out: 'u', inName: cab(8).name, outName: usb.name };
    const k = (o, e = {}) => AS.check({ ready: true, devs: [cab(8), usb], layout: '5.1', used: false, ...o, eng: { ...eng, ...e } }).k;
    ok(k() === 'ok', 'Avvio automatico: scheda virtuale e uscita a posto, si parte');
    ok(k({ ready: false }) === 'wait', 'Avvio automatico: elenco non ancora arrivato, si aspetta');
    ok(k({ devs: [usb] }) === 'cable' && k({}, { in: '', inName: '' }) === 'in0' && k({}, { in: 'x', inName: 'CABLE-A Input' }) === 'ingone', 'Avvio automatico: manca la sorgente');
    ok(k({}, { out: '', outName: '' }) === 'out0' && k({ devs: [cab(8)] }) === 'outgone' && k({}, { out: 'c', outName: cab(8).name }) === 'same', 'Avvio automatico: uscita non scelta, scollegata o uguale alla sorgente');
    ok(k({ devs: [cab(8), { ...usb, id: 'nuovo' }] }) === 'ok', 'Avvio automatico: stessa scheda con un ID nuovo, si parte');
    ok(k({ devs: [cab(2), usb] }) === 'ch' && k({ devs: [cab(6), usb] }) === 'ok' && k({ devs: [cab(6), usb], layout: '7.1' }) === 'ch' && k({ devs: [cab(2), usb], layout: '2.0' }) === 'ok', 'Avvio automatico: canali della scheda virtuale');
    ok(k({}, { outGuess: true }) === 'guess', 'Avvio automatico: uscita proposta tra più schede, prima si chiede');
    ok(k({ devs: [cab(2), usb], used: true }, { outGuess: true }) === 'ok', 'Avvio automatico: chi usava già l\'audio parte come prima');
    const cam = (c, L) => AS.check({ ready: true, eng: {}, layout: '5.1', cam: { backend: 'Pulse', capture: '', playback: 'usb', ...c }, camdev: { playback: [{ id: 'usb' }], capture: [], msg: '', ...L } }).k;
    ok(cam() === 'ok' && cam({ playback: '' }) === 'out0' && cam({ playback: 'hdmi' }) === 'outgone' && cam({}, { msg: 'pactl' }) === 'sys' && cam({ backend: 'CoreAudio' }) === 'in0', 'Avvio automatico con CamillaDSP: uscita e sistema audio');
    let bad = 0; for (const lg of ['it', 'en', 'de']) for (const q of ['cable', 'in0', 'ingone', 'ch', 'out0', 'guess', 'outgone', 'outvirt', 'same', 'sys']) { const s = { k: q, name: 'X<b>', ch: 2, need: 6, msg: 'm' }, x = AS.text(s, lg), h = AS.html(s, lg) + AS.calHtml(s, lg); if (!x || !x.s || !x.t || !x.p || /undefined|X<b>/.test(h)) bad++; }
    ok(bad === 0 && AS.text({ k: 'ok' }) === null, 'Avvio automatico: ogni caso ha il suo testo in tre lingue');
    const AJ = fs.readFileSync(path.join(__dirname, '../app/app.js'), 'utf8');
    ok(/function stopEngine\(\)\{E\.warn='';E\.userStop=true;/.test(AJ) && /autoWant=\(\)=>[^\n]*!E\.userStop&&!webPage\(\)/.test(AJ), 'Avvio automatico: chi ferma l\'audio non se lo ritrova acceso, e il sito del server resta com\'era');
  }
  { // VB-CABLE: chi non ce l'ha vede subito cosa fare, chi ce l'ha non vede niente
    const V = require('../app/vbcable.js'), cab = (ch, d) => ({ id: 'c', name: 'CABLE Input (VB-Audio Virtual Cable)', ch, isDefault: d }), real = { id: 'r', name: 'Altoparlanti (Realtek)', ch: 8, isDefault: true }, st = o => V.state({ ready: true, devs: [real], inId: '', layout: '5.1', status: 'missing', ...o }).k;
    ok(st() === 'missing' && st({ status: 'broken' }) === 'broken' && st({ status: 'ok' }) === 'reboot' && st({ status: 'unknown' }) === 'missing', 'VB-CABLE: manca, guasto, da riavviare');
    ok(st({ devs: [real, { id: 'n', name: 'Speakers (NVIDIA Virtual Audio Device)', ch: 8 }] }) === 'missing' && st({ devs: [real, { id: 's', name: 'Speakers (Steam Streaming Speakers)', ch: 8 }], inId: 's' }) === 'missing', 'VB-CABLE: le schede virtuali di altri programmi non lo nascondono');
    ok(st({ devs: [real, cab(8, true)] }) === 'none' && st({ devs: [real, cab(2, false)] }) === 'none' && st({ ready: false }) === 'none' && st({ devs: [real, { id: 'v', name: 'VoiceMeeter Input', ch: 8 }] }) === 'none', 'VB-CABLE: nessun avviso a chi usa già RoomCurve, né prima che Windows risponda');
    ok(st({ devs: [real, cab(2, false)], wait: 1 }) === 'setup' && st({ devs: [real, cab(6, true)], wait: 1 }) === 'done' && st({ devs: [real, cab(6, true)], fresh: true }) === 'none' && st({ devs: [real, cab(2, true)], fresh: true, layout: '2.0' }) === 'none' && st({ devs: [real, cab(6, true)], wait: 1, layout: '7.1' }) === 'setup', 'VB-CABLE: dopo il riavvio dice i canali e il predefinito, solo se servono');
    ok(/data-a="vbcable"/.test(V.html({ k: 'missing' })) && /consigliato riavviare/.test(V.html({ k: 'missing' })) && /vb-audio\.com\/Cable/.test(V.html({ k: 'missing', err: 3 })) && /Non riesco a scaricare/.test(V.html({ k: 'missing', err: 3 })), 'VB-CABLE: pulsante, riavvio consigliato e sito ufficiale se non si scarica');
    const PS = require('fs').readFileSync(require('path').join(__dirname, '../build/vbcable.ps1'), 'utf8').replace(/\\/g, ''); ok(!/https?:\/\/(?!download\.vb-audio\.com|vb-audio\.com)/.test(PS) && /Get-AuthenticodeSignature/.test(PS), 'VB-CABLE: si scarica solo dal sito ufficiale e si apre solo se la firma è valida');
  }
  { // ritardo audio generale (3.23.0): a zero la configurazione è identica a prima; acceso cambia solo quel campo; in misura non c'è mai
    const D7 = require('../app/dsp.js'), CM = require('../app/camilla.js'); let ug = 0, solo = 0, n = 0;
    for (const lay of ['2.0', '2.1', '5.1', '7.1']) for (const by of [false, true]) { const p = D7.defPreset('x'); p.ch.forEach((c, k) => { c.gain = -k; c.delay = k * 1.37; }); const o = { layout: lay, fs: 48000, vol: -12, bypass: by }; const a = JSON.stringify(D7.engineConfig(p, o)), z = JSON.stringify(D7.engineConfig(p, { ...o, lip: 0 })), l = D7.engineConfig(p, { ...o, lip: 120 }); n++; if (a === z && !/LipMs/.test(a)) ug++; const { LipMs, ...r } = l; if (LipMs === 120 && JSON.stringify(r) === a) solo++; }
    ok(ug === n, 'ritardo audio a zero: stessa configurazione di prima, carattere per carattere'); ok(solo === n, 'ritardo audio acceso: ritardi, livelli e filtri delle casse non cambiano');
    ok(!('LipMs' in D7.engineConfig(D7.defPreset('x'), { layout: '5.1', fs: 48000, lip: 200, measuring: true, bypass: true })), 'in misura il ritardo audio non c\'è mai'); ok(D7.engineConfig(D7.defPreset('x'), { layout: '5.1', lip: 9999 }).LipMs === 500, 'ritardo audio: al massimo 500 ms');
    const io = { capture: { type: 'Alsa', channels: 8, device: 'a' }, playback: { type: 'Alsa', channels: 8, device: 'b' } }, y = l => (CM.build || CM.toCamilla || CM.config)(D7.engineConfig(D7.defPreset('x'), { layout: '5.1', fs: 48000, lip: l }), io), f = y(80);
    ok(f.filters.rc_ritardo_audio && f.filters.rc_ritardo_audio.parameters.delay === 80 && f.pipeline.filter(x => (x.names || []).includes('rc_ritardo_audio')).length === 1 && f.pipeline.find(x => (x.names || []).includes('rc_ritardo_audio')).channels.length === 6 && !y(0).filters.rc_ritardo_audio, 'CamillaDSP: un solo ritardo uguale per tutti i canali, e niente a zero');
  }
  { // la grafica si adatta allo schermo (schermo.js): grandezza giusta dal portatile al 4K, testi sempre leggibili
    const F = require('../app/schermo.js').factor, U = (w, h, d) => { const z = F(w, h, d); return { z, w: w / z, h: h / z, testo: z * d }; };
    const S = { 'Full HD 100%': [1920, 1000, 1], 'Full HD 125%': [1536, 785, 1.25], 'Full HD 150%': [1280, 641, 1.5], '4K 100%': [3840, 2080, 1], '4K 150%': [2560, 1360, 1.5], '4K 200%': [1920, 1000, 2], '4K 300%': [1280, 640, 3], '2K 100%': [2560, 1360, 1] };
    for (const n in S) { const r = U(...S[n]); ok(r.w >= 1870 && r.h >= 935, 'schermo ' + n + ': la pagina ha tutto il posto che le serve (' + Math.round(r.w) + '×' + Math.round(r.h) + ')'); ok(r.testo >= .9, 'schermo ' + n + ': testi leggibili, mai sotto il 90%'); }
    ok(F(3840, 2080, 1) >= 1.8, 'in 4K la grafica quasi raddoppia'); ok(F(1100, 700, 1) >= .82 && F(1100, 700, 1) <= 1, 'finestra piccola: niente testi minuscoli'); ok(F(0, 0, 1) === 1 && F(NaN, 5, 1) === 1, 'finestra nascosta: grandezza normale');
    const rd = f => require('fs').readFileSync(require('path').join(__dirname, '..', f), 'utf8'), CU = rd('app/calui.js');
    ok(/schermo\.js/.test(rd('app/index.html')) && /zoomSet/.test(rd('preload.js')) && /partition: 'riquadro-volume'/.test(rd('app/volume-osd.js')), 'grandezza della grafica: collegata, e il riquadro del volume resta com\'è');
    ok(!/cauto|Tende automatiche/.test(CU) && !/"Tende automatiche"/.test(rd('app/i18n.js') + rd('app/i18n-de.js')), 'Curva: il pulsante delle tende non c\'è più');
  }
  { // disegni delle sei sedute: numeri mai sovrapposti, punti nel posto esatto, un solo giallo
    global.window = global.window || {}; const RA = require('../app/art.js') || 0, ART = globalThis.RCArt || (global.window && global.window.RCArt), cu = require('fs').readFileSync(require('path').join(__dirname, '../app/calui.js'), 'utf8');
    const ARR = new Function('return {' + cu.slice(cu.indexOf('const ARR={') + 11, cu.search(/\};\r?\nconst MODES/)) + '}')();   // \r?: su Windows i file hanno le righe CRLF
    ok(JSON.stringify(Object.entries(ARR).map(([k, a]) => [k, a.pts.length])) === '[["chair",9],["sofa",13],["desk",9],["bed1",9],["bed",11],["room",17]]', 'sedute: 9, 13, 9, 9, 11 e 17 punti');
    let viste = 0, toc = 0, posto = 0, gialli = 0;
    for (const k in ARR) for (let y = -180; y < 180; y += 30) for (const pi of [0, 8, 24, 55, 90]) {
      const h = ART.seat3d(ARR[k].seat, ARR[k].pts, { yaw: y, pitch: pi, cur: 2, done: [0, 1] }), c = [...h.matchAll(/<circle cx="([-\d.]+)" cy="([-\d.]+)" r="([\d.]+)" class="num"/g)].map(m => m.slice(1).map(Number)); viste++;
      if (c.length !== ARR[k].pts.length || c.some((a, i) => c.some((b, j) => j < i && Math.hypot(a[0] - b[0], a[1] - b[1]) < 2 * a[2] + 0.1))) toc++;
      if ((h.match(/class="pt[^"]* cur/g) || []).length !== 1 || (h.match(/class="halo"/g) || []).length !== 1 || (h.match(/class="pt ok/g) || []).length !== 2) gialli++;
      // il punto da misurare è collegato al suo posto vero: la linea parte dalla proiezione esatta delle coordinate
      const Y = y * Math.PI / 180, P = pi * Math.PI / 180, [a, b, z] = ARR[k].pts[2], X = -(a * Math.cos(Y) - b * Math.sin(Y)) * 100, V = -(z * Math.cos(P) + (a * Math.sin(Y) + b * Math.cos(Y)) * Math.sin(P)) * 100, l = /<line x1="([-\d.]+)" y1="([-\d.]+)"[^>]*class="stand"/.exec(h);
      if (!l || Math.abs(+l[1] - X) > 0.11 || Math.abs(+l[2] - V) > 0.11) posto++;
    }
    ok(toc === 0, 'sedute: numeri mai sovrapposti in ' + viste + ' viste'); ok(gialli === 0, 'sedute: un solo punto giallo, verdi quelli fatti'); ok(posto === 0, 'sedute: il punto sta nella posizione esatta del microfono');
    const fin = ART.seat3d('chair', ARR.chair.pts, { cur: 3, done: ARR.chair.pts.map((_, i) => i) }); ok(!/class="halo"/.test(fin) && (fin.match(/class="pt ok/g) || []).length === 9, 'sedute: finite le misure tutti verdi, nessun giallo');
  }
}
{ const D = require('../app/dsp.js'), G = require('../app/calmath.js').GRID, one = l => D.parsePEQ(l).filters[0];
  /* ---------- 3.21.0: segnalazioni di Mauro Ottonello sulla 3.20.0 ---------- */
{ const fsm = require('fs'), CU = fsm.readFileSync(__dirname + '/../app/calui.js', 'utf8'), AP = fsm.readFileSync(__dirname + '/../app/app.js', 'utf8'), C = require('../app/calmath.js'), RG = require('../app/righe.js'), f = 48000;
  // metodo unico: L e R insieme con 0,4 ms di differenza; un salto o uno scivolamento del tempo sposta tutte e due e la differenza resta quella vera
  const S = RG.make(f, 2), ir = d => { const h = new Float64Array(4000); for (let i = 0; i < 200; i++) h[300 + d + i] = Math.exp(-i / 12) * Math.cos(i * .9); return h; }, H = [ir(0), ir(19)], n = Math.round((S.secs + 1.2) * f), pulita = new Float64Array(n);
  H.forEach((h, k) => { const y = RG.render(S, k), N = 1 << 19, a = new Float64Array(N), b = new Float64Array(N), c = new Float64Array(N), d = new Float64Array(N); a.set(y); c.set(h); C.fft(a, b); C.fft(c, d); for (let i = 0; i < N; i++) { const r = a[i] * c[i] - b[i] * d[i], m = a[i] * d[i] + b[i] * c[i]; a[i] = r; b[i] = m; } C.fft(a, b, true); for (let i = 0; i < n - 9000; i++) pulita[i + 4800] += a[i] * .3; });
  const diff = rec => { const A = RG.analyze(Float32Array.from(rec), 4800, S); if (!A.ch) return A.bad; const q = A.ch.map(x => C.onset(x.ir, f).onset + x.off); return q[1] - q[0]; };
  for (const [nm, w] of [['orologi uguali', i => i], ['salto di 5 campioni a metà', i => i < 160000 ? i : i + 5], ['orologi diversi (100 ppm)', i => i * 1.0001]]) { const rec = new Float32Array(n); for (let i = 0; i < n; i++) { const q = w(i), j = Math.floor(q), t = q - j; rec[i] = (pulita[j] || 0) * (1 - t) + (pulita[j + 1] || 0) * t; } const d = diff(rec); ok(Math.abs(d - 19) <= 1, `rumore rosa a righe, ${nm}: differenza L/R vera 19 campioni, letta ${d}`); }
  { // campioni persi mentre si misura: prima il punto si salvava con la curva sbagliata (misure di Mauro del 28-12-2026, punto 8: -488 ppm = 32 campioni su 65536)
    const prendi = w => { const rec = new Float32Array(n); let q0 = 7; for (let i = 0; i < n; i++) { const q = w(i), j = Math.floor(q), t = q - j; q0 = (q0 * 16807) % 2147483647; rec[i] = (pulita[j] || 0) * (1 - t) + (pulita[j + 1] || 0) * t + (q0 / 2147483647 - 0.5) * 0.003; } return RG.measure(rec, 4800, S); };
    for (const K of [4, 16, 32, 64, 480, 5000]) for (const at of [100000, 125000, 135872, 160000, 185000]) { const A = prendi(i => i < at ? i : i + K); ok(!A.ch && A.bad, `${K} campioni persi dopo ${at}: il punto non si salva (${A.bad})`); }
    ok(prendi(i => i < 160000 ? i : i - 32).bad === 'salto', '32 campioni ripetuti: il punto non si salva');
    for (const ppm of [0, 100, -500, 700]) { const A = prendi(i => i * (1 + ppm * 1e-6)); ok(!!A.ch, `orologi diversi (${ppm} ppm) senza salti: il punto si salva`); }
    ok(!!prendi(i => i < 40000 ? i : i + 64).ch, 'salto nel primo periodo, che non si usa: il punto si salva');
    for (const [n2, sola] of [[2, 0], [2, 1], [6, 0], [6, 2]]) { const S2 = RG.make(48000, n2), y = RG.render(S2, sola, 0.5), rec = new Float32Array(y.length + 4800); let q0 = 7; for (let i = 0; i < rec.length; i++) { q0 = (q0 * 16807) % 2147483647; rec[i] = (i >= 700 ? 0.1 * y[i - 700] || 0 : 0) + (q0 / 2147483647 - 0.5) * 0.001; }
      const A = RG.measure(rec, 0, S2); ok(!!A.ch, `${n2} casse, suona solo la ${sola + 1}: non è un salto (${A.bad || 'ok'}), così resta l'avviso della cassa che non si sente`); }
    ok((CU.match(/RCRighe\.measure\(/g) || []).length === 5 && (CU.match(/RCRighe\.analyze\(/g) || []).length === 1 && /r0=rgA\(data,first\),RG=SW\?r0:RCRighe\.measure\(/.test(CU), 'tutte le misure passano dal controllo dei salti, dopo aver scelto l\'ingresso del microfono'); }
  ok(!/makePink|swShort|data-v="sig"/.test(CU) && /data-v="segnale"/.test(CU) && /const swOn=\(\)=>C\(\)\.segnale==='sweep'/.test(CU), 'due segnali di misura: rumore rosa di Mauro (di serie) e sweep; quello rosa di prima non c\'è più');
  { // sweep: L e R una dopo l'altra con un salto di 3 ms in mezzo, poi insieme: la differenza letta è quella vera, come con il rumore rosa
    const B = RG.timeSig(f, 2), sw = C.makeSweep(f, 3), T = [0.3, 4.9], tb = 9.5, L = Math.round((tb + 3 * B.P / f + 0.8) * f), z = new Float64Array(L), cv = (y, h, at, g) => { const N = 1 << 19, a = new Float64Array(N), b = new Float64Array(N), c = new Float64Array(N), d = new Float64Array(N); a.set(y); c.set(h); C.fft(a, b); C.fft(c, d); for (let i = 0; i < N; i++) { const r = a[i] * c[i] - b[i] * d[i], m = a[i] * d[i] + b[i] * c[i]; a[i] = r; b[i] = m; } C.fft(a, b, true); for (let i = 0; i < y.length + 4000 && at + i < L; i++) z[at + i] += a[i] * g; };
    H.forEach((h, k) => { cv(sw, h, Math.round(T[k] * f) + 960, .3); cv(RG.render(B, k), h, Math.round(tb * f) + 960, .18); }); const rec = Float32Array.from({ length: L }, (_, i) => z[i < 4.7 * f ? i : i + 144] || 0);
    const A = T.map(t => { const s0 = Math.round(t * f), ir = C.deconvolve(rec.subarray(s0 - 4800, s0 + Math.round(4.6 * f)), sw, f); return { ir, off: -4800 }; }), r = RG.times(rec, Math.round(tb * f), B, A), on = A.map((x, i) => C.onset(x.ir, f).onset + x.off - (r.ok ? r.a[i] * f : 0));
    ok(r.ok && Math.abs(on[1] - on[0] - 19) <= 1, `sweep con un salto di 3 ms tra le casse: differenza vera 19 campioni, letta ${(on[1] - on[0]).toFixed(1)}`); }
  // un rimbombo appena sopra il punto in cui la cassa cala si taglia anche con i bassi interi: lì la cassa suona ancora, e prima restava com'era
  { const G = C.GRID, pts = C.targetPts('music'), at = x => G.findIndex(q => q >= x), H = (F, x) => D.firResponse(F, [x], f)[0];
    for (const [f3, fm] of [[50, 60], [50, 65], [65, 78]]) {
      const bump = D.peqResponse([{ on: true, type: 'peaking', f: fm, g: 8, q: 6 }], G, f), m = G.map((x, i) => C.target(null, pts, x) - 10 * Math.log10(1 + (f3 / x) ** 8) + bump[i]);
      const o = { custom: pts, fmin: 20, fmax: 20000, fs: f, taps: 8192, limit: 500, deadband: 1, maxBoost: 6, safe: true, maxCut: 12, maxFilters: 12, low0: true, intero: true }, over = m[at(fm)] - C.target(null, pts, fm);
      const a = C.designFIR(m, o), q = C.autoPEQ(m, { ...o, fmax: 600 }), cut = H(a.fir, fm), cq = D.peqResponse(q.filters, [fm], f)[0], cl = H(C.linearDesign(a, f, true, true).fir, fm), giu = Math.min(...[20, 25, 30, 35, 40].map(x => H(a.fir, x)));
      ok(cut < -0.6 * over && cq < -0.6 * over && cl < -0.3 * over && giu > -0.3, `rimbombo a ${fm} Hz con una cassa che cala a ${f3} Hz (+${over.toFixed(1)} dB): il FIR toglie ${(-cut).toFixed(1)} dB, i filtri EQ ${(-cq).toFixed(1)}, la fase lineare ${(-cl).toFixed(1)}; sotto i 40 Hz il FIR toglie al massimo ${(-giu).toFixed(2)} dB`); } }
  // bassi: da dove correggere
  const G = C.GRID, m = G.map(x => x < 45 ? -4 : x < 95 ? -13 : 0), o = { custom: C.targetPts('flat'), fmin: 20, fmax: 20000, fs: f, taps: 8192, limit: 500, deadband: 1, maxBoost: 6, safe: true, low0: true }, a = C.designFIR(m, o), b = C.designFIR(m, { ...o, fmin: 40, loSet: true }), at = x => G.findIndex(q => q >= x);
  ok(a.range[0] > 95 && Math.abs(a.correction[at(65)]) < .1 && b.range[0] === 40 && b.correction[at(65)] >= 1.9 && b.correction.every((v, i) => v <= C.safeCap(G[i]) + 1e-6), `bassi: di serie si ferma dove la cassa scende; con la scelta corregge anche a 65 Hz (+${b.correction[at(65)].toFixed(1)} dB), sempre sotto le protezioni`);
  { // aumento massimo: fino a 6 dB subito, oltre l'avviso una volta sola, poi la scelta resta del banco; mai sopra 12
    const src = CU.slice(CU.indexOf('function setMb('), CU.indexOf('\n', CU.indexOf("if(v<=MB0&&bigOn())"))), mk = (c, D) => { let chiesto = null; const f = new Function('C', 'clamp', 'CAL', 'MB0', 'bigOn', 'A', 'bigAsk', src + ';return setMb')(() => c, (x, a, b) => Math.max(a, Math.min(b, x)), C, 6, () => c.bigBoost === true, { D }, v => { chiesto = v; }); return v => { chiesto = null; return [f(v), chiesto]; }; };
    const D1 = {}, c1 = { maxBoost: 6 }, f1 = mk(c1, D1), a1 = f1(5), b1 = f1(9); D1.bigOk = 1; const d1 = f1(15), bb = c1.bigBoost, m1 = c1.maxBoost; f1(6); const c2 = { maxBoost: 8 }, f2 = mk(c2, {});
    ok(a1[0] && a1[1] === null && b1[0] === false && b1[1] === 9 && d1[0] && m1 === 12 && bb === true && c1.maxBoost === 6 && !c1.bigBoost && f2(8)[0] && c2.maxBoost === 8, 'aumento massimo: avviso solo sopra 6 dB e una volta sola, limite 12, tornando a 6 lo sblocco si toglie; un valore già salvato resta'); }
  { // un banco della 3.21.0 può avere 9 dB senza lo sblocco: «9 dB» non deve sembrare già scelto, e premendolo si sblocca davvero (prima non faceva niente)
    const src = CU.slice(CU.indexOf('function setMb('), CU.indexOf('\n', CU.indexOf("if(v<=MB0&&bigOn())"))), va = (c, D, ...a) => { let chiesto = null; const f = new Function('C', 'clamp', 'CAL', 'MB0', 'bigOn', 'A', 'bigAsk', src + ';return setMb')(() => c, (x, a, b) => Math.max(a, Math.min(b, x)), C, 6, () => c.bigBoost === true, { D }, v => { chiesto = v; }); return [f(...a), chiesto, c.maxBoost, !!c.bigBoost].join(); };
    ok(va({ maxBoost: 9 }, {}, 9, true) === 'false,9,9,false' && va({ maxBoost: 9 }, { bigOk: 1 }, 9, true) === 'true,,9,true' && va({ maxBoost: 9 }, {}, 9) === 'true,,9,false' && va({ maxBoost: 9, bigBoost: true }, {}, 9, true) === 'true,,9,true' && /case'mbq':if\(!setMb\(\+t\.dataset\.v,true\)\)/.test(CU) && /on=\+c\.maxBoost===k&&\(k<=MB0\|\|bigOn\(\)\)/.test(CU), '«9 dB» in un banco della 3.21.0 senza sblocco: premendolo chiede conferma e sblocca');
    // progetto salvato con 12 dB: finché non si conferma restano 6 dB, confermando torna il suo valore
    const r0 = CU.indexOf('big=!!(o.calib&&o.calib.bigBoost)'), r = 'let big,mbp;' + CU.slice(r0, CU.indexOf('})){', r0)), apri = v => { const c = { maxBoost: v, bigBoost: true, mbPrev: 6 }; new Function('c', 'o', 'MB0', r)(c, { calib: { bigBoost: true } }, 6); return JSON.stringify(c); };
    ok(apri(12) === '{"maxBoost":6}' && apri(4) === '{"maxBoost":4}' && /if\(big\)setTimeout\(\(\)=>bigAsk\(mbp\),300\)/.test(CU), 'progetto con 12 dB: senza conferma si torna a 6, con la conferma al suo valore'); }
  { // due banchi con margini diversi: a 0 dB si fermano allo stesso volume; con un banco solo, col pareggio spento o con una calibrazione vecchia non cambia niente
    const src = AP.slice(AP.indexOf('let HRQ='), AP.indexOf('\n return m}') + 11), pr = (id, h, t = true) => ({ id, h, tetto: t, useFir: false }), go = (full, L, ab = true) => new Function('D', 'savedSlots', 'loadFir', 'firId', 'firAt', 'DSP', src + ';return hrPari')({ abMatch: ab, dsp: { layout: '5.1' } }, () => L.map(p => ({ p })), async () => null, x => x, () => null, { headroomDb: p => p.h })(full, 48000);
    const a = pr('a', 6), b = pr('b', 9), v = pr('v', 11, false);
    PARI = Promise.all([go(a, [a, b]), go(b, [a, b]), go(a, [a]), go(a, [a, b], false), go(a, [a, v]), go(v, [a, v]), go(pr('x', 1), [a, b])]).then(r => ok(r.join() === '9,6,0,0,0,0,0', 'banchi con margini diversi pareggiati a 0 dB: ' + r.join())); }
  // pareggio fra banchi col volume in alto: un ritocco in più non passa mai il volume massimo, quindi anche gli altri banchi devono fermarsi più in basso
  { const i = AP.indexOf('function trimPari('), tp = i < 0 ? 'const trimPari=()=>0' : AP.slice(i, AP.indexOf('\n', i)), OV = AP.match(/const outVol=[\s\S]*?-spkHR\(\)\};/)[0], bk = (id, lvlTrim, tetto = true) => ({ id, lvlTrim, tetto });
    const lv = (full, L, vol, l = '5.1', ab = true) => { const D = { vol, abMatch: ab, dsp: { layout: l } }, h = 6 + new Function('D', 'savedSlots', tp + ';return trimPari')(D, () => L.map(p => ({ p })))(full); return new Function('D', 'HR', 'soundPreset', 'abOff', 'slotTrim', 'toneLvl', 'spkHR', 'stzTrim', 'stzTop', OV + 'return outVol()')(D, h, () => full, () => 0, () => ab ? full.lvlTrim : 0, () => 0, () => 0, () => 0, () => 0); };
    let err = 0, oltre = 0, basso = 0; for (const l of ['2.0', '5.1']) for (const [x, y] of [[0, 0], [-1, 1], [-3, 3], [2, -2], [6, -6], [-4, 0], [1.5, 3]]) { const a = bk('a', x), b = bk('b', y), L = [a, b]; for (let v = -40; v <= 6; v += .5) { const p = lv(a, L, v, l), q = lv(b, L, v, l); err = Math.max(err, Math.abs(p - q - (x - y))); if (v <= 0) oltre = Math.max(oltre, p + 6, q + 6); if (v <= -20) basso = Math.max(basso, Math.abs(p - v - x), Math.abs(q - v - y)); } }
    const solo = bk('a', 3), vecchio = bk('v', 5, false);
    ok(err < 1e-9 && oltre < 1e-9 && basso < 1e-9 && lv(solo, [solo], 0) === -6 && lv(solo, [solo, vecchio], 0) === -6 && lv(solo, [solo, bk('b', 6)], 0, '5.1', false) === -6, `pareggio fra banchi giusto a ogni volume, anche a 0 dB (errore massimo ${err.toFixed(1)} dB); mai oltre il volume massimo; sotto non cambia niente`);
    ok(/t\.id==='sAbMatch'\)\{D\.abMatch=t\.checked;save\(\);applyVol\(\);applyDSP\(\);return\}/.test(AP) && /p\.lvlTrim=trims\[i\]\}\);\s*save\(\);applyVol\(\);applyDSP\(\);return true/.test(AP), 'accendendo o spegnendo il pareggio, o cambiando i ritocchi, il volume massimo si ricalcola subito');
    ok(/if\(!E\.measuring\)HR=Math\.max\(HR,await hrPari\(full,fs\)\)\+trimPari\(full\)/.test(AP), 'durante una misura il volume massimo non dipende dagli altri banchi'); }
  ok(/const MB0=6;/.test(CU) && /if\(!c\.mb3\)\{c\.mb3=1;if\(c\.maxBoost===2\)c\.maxBoost=MB0\}/.test(CU) && (CU.match(/newBase\(\)/g) || []).length === 3, 'aumento di serie 6 dB solo con misure nuove');
  // più banchi della 3.20.0: dopo la prima misura nuova, anche una misura fatta partendo da un altro banco vecchio ha l'aumento di serie; chi sceglie 2 dB li tiene
  { const giro = scelto => new Function('D', 'M', AP.slice(AP.indexOf('function bassCoordOf('), AP.indexOf('function syncBassCoord(')) + 'const curPreset=()=>D.dsp.presets.find(p=>p.id===D.dsp.cur),C=()=>D.calib;' + CU.match(/const MB0=6;function newBase\(\)\{.*\}/)[0] + `
      const vai=id=>{syncCalChoice();D.dsp.cur=id;restoreCalChoice(curPreset())};syncCalChoice();newBase();if(${scelto})D.calib.maxBoost=2;vai('b');const prima=D.calib.maxBoost;newBase();const altro=D.calib.maxBoost;vai('a');newBase();return[prima,altro,D.calib.maxBoost]`)({ calib: { maxBoost: 2, mb2: 1 }, dsp: { cur: 'a', presets: ['a', 'b'].map(id => ({ id, bm: { on: false }, calChoice: { maxBoost: 2 } })) } }, {});
    const x = giro(false), y = giro(true); ok(x.join() === '2,6,6' && y.join() === '2,6,2', `aumento di serie anche misurando da un altro banco vecchio (${x}); un limite di 2 dB scelto dopo resta (${y})`); }
  ok(/p\.tetto=true;if\(protOn\(\)\)p\.safeBoost=true/.test(CU) && /if\(!p\.tetto\)delete old\.tetto/.test(CU) && /if\(!p\.tetto\)delete cur\.tetto/.test(CU), 'volume massimo al posto dell\'abbassamento solo nelle calibrazioni nuove');
  const mk = q => new Function('D', 'HR', 'soundPreset', 'abOff', 'slotTrim', 'toneLvl', 'spkHR', 'stzTrim', 'stzTop', AP.match(/const outVol=[\s\S]*?-spkHR\(\)\};/)[0] + 'return outVol()')({ vol: q.v, dsp: { layout: q.l || '5.1' } }, q.h, () => ({ tetto: q.t }), () => q.a || 0, () => 0, () => 0, () => 0, () => q.s || 0, () => q.x || 0);
  ok(mk({ v: -20, h: 3, s: 2 }) === -21 && mk({ v: 0, h: 0, x: 9 }) === 0 && mk({ v: 0, h: 4, t: true, x: 9 }) === -4 && mk({ v: -20, h: 4, t: true, x: 9, s: 3 }) === -17, 'effetti del suono: il volume non scende più in anticipo (abbassa il motore, solo se serve)');
  ok(mk({ v: -10, h: 4, t: true }) === -10 && mk({ v: 0, h: 4, t: true }) === -4 && mk({ v: 0, h: 0, t: true }) === 0 && mk({ v: -10, h: 3.5 }) === -13.5 && mk({ v: 3, h: 4, t: true }) === -1 && Math.abs(mk({ v: 0, h: 0, t: true, l: '2.0' }) + 3.0103) < 1e-9 && mk({ v: -10, h: 0, t: true, l: '2.0' }) === -10, 'volume: a −10 resta −10, a 0 si ferma al margine; le calibrazioni della 3.20.0 scendono come prima');
  // i ritocchi in meno (pareggio fra banchi, Livello, StanzaEQ) valgono anche col volume al massimo, e alzando la manopola il suono non scende mai
  { const out = (v, h, slot, tone, stz, l) => new Function('D', 'HR', 'soundPreset', 'abOff', 'slotTrim', 'toneLvl', 'spkHR', 'stzTrim', 'stzTop', AP.match(/const outVol=[\s\S]*?-spkHR\(\)\};/)[0] + 'return outVol()')({ vol: v, dsp: { layout: l } }, h, () => ({ tetto: true }), () => 0, () => slot, () => tone, () => 0, () => stz, () => 0);
    let scende = 0, fermo = 0, oltre = 0; for (const l of ['2.0', '5.1']) for (const h of [0, 6]) for (const [a, b, c] of [[0, 0, 0], [-3, 0, 0], [0, -3, 0], [0, 0, -3], [3, 0, 0], [0, 3, 0], [3, -2, 0], [-1.5, 0, -2]]) { let p = -99; for (let v = -400; v <= 60; v++) { const y = out(v / 10, h, a, b, c, l); scende = Math.max(scende, p - y); p = y; if (v <= 0) oltre = Math.max(oltre, y + h + (l === '2.0' ? 3.0103 : 0)); }
      const giu = Math.min(a + b, 0) + Math.min(c, 0); for (const v of [-30, 0, 3]) fermo = Math.max(fermo, Math.abs(out(v, h, a, b, c, l) - out(v, h, Math.max(a + b, 0), 0, Math.max(c, 0), l) - giu)); }
    ok(scende < 1e-9 && fermo < 1e-9 && oltre < 1e-9, `volume: alzando la manopola il suono scende al massimo di ${scende.toFixed(1)} dB; un ritocco in meno vale anche a volume pieno (ne mancano al massimo ${fermo.toFixed(1)} dB); fino a 0 dB non si passa mai il volume massimo (${oltre.toFixed(1)} dB)`); }
  ok(/\['dsp:1', T\('Canali'/.test(fsm.readFileSync(__dirname + '/../app/fascia.js', 'utf8')) && /\$\{baBig\(\)\}/.test(CU) && (CU.match(/\$\{baBig\(\)\}/g) || []).length === 2, 'DSP dentro Equalizzazione; grafico prima e dopo in Ascolta e in Salva'); }
console.log('Importazione dei filtri: Q degli shelf, notch, separatore delle migliaia');
  // shelf con Q: confronto con la formula analogica
  const shelf = (hi, f0, g, q, f) => { const x = f / f0, A = Math.pow(10, g / 40), r = Math.sqrt(A) / q * x, m = (a, b) => 10 * Math.log10(a * a + b * b); return hi ? m(A * (1 - A * x * x), A * r) - m(A - x * x, r) : m(A * (A - x * x), A * r) - m(1 - A * x * x, r); };
  for (const [hi, q] of [[0, 0.4], [0, 1.2], [1, 0.5], [1, 1]]) { const f0 = hi ? 2000 : 105, h = D.peqResponse([one(`Filter 1: ON ${hi ? 'HSC' : 'LSC'} Fc ${f0} Hz Gain 5.5 dB Q ${q}`)], G, 192000);
    const w = Math.max(...G.map((f, i) => f < 10000 ? Math.abs(h[i] - shelf(hi, f0, 5.5, q, f)) : 0)); ok(w < 0.05, `import PEQ: shelf ${hi ? 'alti' : 'bassi'} con Q ${q} come nel file (scarto ${w.toFixed(2)} dB)`); }
  // «LS 6dB / 12dB» di REW: frequenza d'angolo, non di centro (regola di Equalizer APO, ricavata provando REW)
  { const a = one('Filter 1: ON LS 6dB Fc 80,0 Hz Gain 3,0 dB'), b = one('Filter 1: ON HS 12dB Fc 8000 Hz Gain -4.0 dB'), c = one('Filter 1: ON LSC 10.8 dB Fc 300 Hz Gain 5.0 dB');
    near(a.f, 80 * Math.pow(10, 3 / 40), 0.01, 'LS 6dB: dall\'angolo al centro'); near(b.f, 8000 / Math.pow(10, 4 / 80), 0.5, 'HS 12dB: dall\'angolo al centro'); ok(c && c.f === 300, 'LSC 10.8 dB: frequenza già di centro'); }
  near(one('Filter 1: ON NO Fc 50.0 Hz').q, 30, 1e-9, 'notch senza Q: stretto (30) come in REW, non mezzo spettro');
  near(D.peqResponse([one('Filter 1: ON NO Fc 50.0 Hz')], [40], fsr)[0], 0, 0.1, 'notch a 50 Hz: a 40 Hz non toglie niente');
  for (const [s, v] of [['1.234,5', 1234.5], ['1,234.5', 1234.5], ['1.000', 1000], ['1,250', 1250], ['63,0', 63], ['63.000', 63], ['32,50', 32.5], ['22.201', 22.201], ['12.500', 12500], ['1\u00A0250,0', 1250]]) near(one(`Filter 1: ON PK Fc ${s} Hz Gain -3,0 dB Q 2,0`).f, v, 1e-6, `frequenza «${s} Hz»`);
  near(one('Filter 1: ON PK Fc 1.250 kHz Gain -3.0 dB Q 2.0').f, 1250, 1e-6, 'frequenza in kHz');
  { const p = D.parsePEQ('Filter 1: ON PK Fc 100 Hz Gain -3.0 dB BW/60 20'); ok(!p.filters.length && p.skipped.length === 1, 'campana senza larghezza leggibile: segnalata, non inventata'); }
  { const p = D.normPreset({ ch: [{ peq: [{ type: 'lowshelf', f: 100, g: 6, q: 3 }] }] }); near(D.peqResponse(p.ch[0].peq, [100], fsr)[0], 3, 0.05, 'preset già salvati: gli shelf suonano come prima'); }
}

console.log('3.21 Bassi: un rimbombo non nasconde il calo accanto, e lo sblocco a 12 dB alza davvero');
{
  // stanza sulla curva piatta: rimbombo a 40 Hz, calo largo 3/4 d'ottava a 69 Hz (segnalazione 63: Mauro, solo stereo)
  const Cl = require('../app/calmath.js'), Dl = require('../app/dsp.js'), Gl = Cl.GRID, at = f => Gl.findIndex(x => x >= f), fsl = 48000;
  const gob = (f0, g, w) => f => g * 2 ** (-((2 * Math.log2(f / f0) / w) ** 2)), st = (...p) => Gl.map(f => p.reduce((a, q) => a + q(f), 0));
  const b = { fs: fsl, custom: [{ f: 20, db: 0 }, { f: 20000, db: 0 }], deadband: 0.5, maxCut: 15, limit: 20000, fmin: 30, fmax: 20000, loSet: true, taps: 256, intero: true, low0: true, safe: true, maxBoost: 7 };
  const fir = (m, o) => Cl.designFIR(m, { ...b, ...o }).correction, eq = (m, o) => Dl.peqResponse(Cl.autoPEQ(m, { ...b, maxFilters: 12, ...o }).filters, Gl, fsl), n = v => v.toFixed(1), i = at(69);
  const cu = gob(40, 10, .5), calo6 = gob(69, -6, .75), calo10 = gob(69, -10, .75);
  { const senza = fir(st(calo6)), con = fir(st(cu, calo6)); ok(con[i] > 3 && Math.abs(con[i] - senza[i]) < 1, `calo di 6 dB a 69 Hz: sale di ${n(con[i])} dB col rimbombo a 40 Hz e di ${n(senza[i])} senza`); ok(con[at(40)] < -8, `il rimbombo a 40 Hz scende di ${n(-con[at(40)])} dB`); }
  { const a = fir(st(cu, calo10)), e = eq(st(cu, calo10)); ok(a[i] > 5 && e[i] > 4, `calo largo di 10 dB accanto a un rimbombo: FIR +${n(a[i])} dB, EQ +${n(e[i])} dB`); }
  { const a = fir(st(cu, calo10), { maxBoost: 12, sblocco: true }), e = eq(st(cu, calo10), { maxBoost: 12, sblocco: true }), su = a.map((v, j) => v - Cl.safeCap(Gl[j]));
    ok(a[at(75)] > 7.5 && e[at(75)] > 6.5, `sbloccato: a 75 Hz FIR +${n(a[at(75)])} dB, EQ +${n(e[at(75)])} dB (tetto ${n(Cl.safeCap(75))})`); ok(Math.max(...su) < 1e-6, 'sbloccato: mai oltre il tetto di quella frequenza'); }
  for (const g of [-10, -20]) for (const w of [1 / 6, 1 / 3]) for (const f0 of [50, 69, 120]) for (const o of [{}, { maxBoost: 12, sblocco: true }]) { const m = st(cu, gob(f0, g, w)), a = fir(m, o)[at(f0)], e = eq(m, o)[at(f0)];
    ok(a < 2.3 && e < 2.3, `buco stretto (${w < .2 ? '1/6' : '1/3'} d'ottava, ${-g} dB) a ${f0} Hz${o.sblocco ? ', sbloccato' : ''}: resta ai 2 dB (FIR ${n(a)}, EQ ${n(e)})`); }
  { // stanze a caso: niente gradini al bordo dei buchi stretti. Gradino = quanto la correzione cambia fra due punti vicini (1/48 d'ottava) oltre il doppio di quanto cambia la misura
    let z = 7919, su = 0, su12 = 0; const r = () => (z = z * 16807 % 2147483647) / 2147483647, u = (p, q) => p + (q - p) * r();
    for (let k = 0; k < 30; k++) { const P = []; for (let j = 0; j < 12; j++) P.push(gob(25 * 2 ** u(0, 5.3), r() < .5 ? u(2, 12) : -u(2, 18), u(.12, 1))); const m = st(...P), s6 = Cl.smooth(m, 6);
      const gr = c => { let x = 0; for (let j = 1; Gl[j] < 500; j++) x = Math.max(x, Math.abs(c[j] - c[j - 1]) - 2 * Math.abs(s6[j] - s6[j - 1])); return x; }; su = Math.max(su, gr(fir(m))); su12 = Math.max(su12, gr(fir(m, { maxBoost: 12, sblocco: true }))); }
    ok(su < 2 && su12 < 2, `bordo dei buchi stretti senza gradini: al massimo ${su.toFixed(2)} dB, sbloccato ${su12.toFixed(2)}`); }   // 2 dB: quanto faceva già la 3.21.0 di serie; sbloccato arrivava a 4
  { const v = { intero: false, low0: false }, a = fir(st(cu, calo10), v); ok(Math.abs(a[i] - 2) < .05 && JSON.stringify(a) === JSON.stringify(fir(st(cu, calo10), { ...v, sblocco: true })), 'misure di prima della 3.21: la correzione resta quella di prima'); }
  { const s = o => fir(st(cu, calo10), { isSub: true, fmin: 20, ...o }); ok(JSON.stringify(s({})) === JSON.stringify(s({ sblocco: true })), 'canale del sub: non cambia'); }
}
{
  console.log('Barre dei livelli: le tacche spente stanno ferme');
  const A = fs.readFileSync(path.join(__dirname, '../app/app.js'), 'utf8');
  ok(/m\.style\.clipPath=c/.test(A) && !/m(In|Out)\.forEach\(\(m,.\)=>[^;]*style\.height/.test(A), 'la barra si scopre, non cambia altezza (con l\'altezza il disegno tremava)');
  const VI = A.match(/const VI=[\s\S]*?\nfunction barra\(/)[0].replace(/\nfunction barra\($/, ''), f = new Function('LV', 'LO', VI + ';return{VI,VO,barreAvanti}'), LV = Array(8).fill(0), LO = Array(8).fill(0), b = f(LV, LO);
  b.barreAvanti(1000); LO[0] = 0.8; for (let t = 1016; t < 1200; t += 16) b.barreAvanti(t); ok(b.VO[0] > 0.79 && b.VI[0] === 0, 'sale in meno di 2 decimi');
  const v = b.VO[0]; LO[0] = 0; for (let t = 1200; t <= 1700; t += 16) b.barreAvanti(t); near(v - b.VO[0], 0.5 * 20 / 60, 0.02, 'scende di 20 dB al secondo');
}
{
  console.log('Bridge Toslink: blocchi Pulse da 1024 solo se attivo, 2048 di serie');
  const po = extra => CC.pulseOpts({ samplerate: 48000, chunksize: 1024, capture: { type: 'Pulse', device: 'roomcurve.monitor', channels: 2 }, playback: { type: 'Pulse', device: 'x', channels: 2 }, inOrder: 'wav', outOrder: 'wav', ...extra }, {});
  ok(po({}).chunksize === 2048, 'Pulse/PipeWire senza bridge: minimo 2048 (protezione dalle interruzioni)');
  ok(po({ bridge: false }).chunksize === 2048, 'bridge spento: resta 2048');
  ok(po({ bridge: true }).chunksize === 1024, 'bridge Toslink attivo: consente 1024');
  ok(po({ bridge: true, chunksize: 4096 }).chunksize === 4096, 'bridge attivo: un valore più alto resta com\'è');
  ok(po({ chunksize: 4096 }).chunksize === 4096, 'senza bridge: 4096 resta 4096');
  const A = fs.readFileSync(path.join(__dirname, '../app/app.js'), 'utf8'), CE = fs.readFileSync(path.join(__dirname, '../app/camengine.js'), 'utf8');
  ok(/cam:\{[^}]*bridge:false/.test(A) && /id="cChunk" class="nofull"/.test(A) && /t\.id==='cChunk'/.test(A) && /Chunksize/.test(A) && /<span style="color:var\(--mu\)">\(meno ritardo, possibili interruzioni\)<\/span>/.test(A), 'UI: Chunksize 1024/2048, 2048 di serie, nota grigia senza etichetta duplicata');
  ok(/bridge: !!s\.bridge/.test(CE), 'CamillaDSP: il flag bridge arriva a pulseOpts');
}
