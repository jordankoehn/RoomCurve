// RoomCurve - prova: test e misura usano gli stessi canali e lo stesso ingresso del microfono (caso di Mauro: test a posto, misura solo a sinistra).
// L'uscita del browser torna al microfono finto, con sinistra e destra su ritardi diversi; l'ingresso può essere mono o stereo. Uso: node test/ui-microfono.js
const { chromium } = require('playwright'), { fakeMeasurements, serve } = require('./ui-comune.js'), MC = require('../app/micch.js');
let fail = 0, n = 0; const ok = (c, m) => { n++; if (!c) { fail++; console.log('  NO  ' + m); } };
{ const p = MC.pick, q = (r, ch, pc) => r.ch === ch && r.pc === pc;
  ok(q(p([[0, 1]], [0, 1], 0), 0, false), 'mono: canale 1, come sempre');
  ok(q(p([[0, 1], [0, 1]], [0, 1], 0), 0, false), 'due canali che sentono tutto: resta il primo');
  ok(q(p([[0, 1], [0, 1]], [0, 1], 0, [-30, -24]), 0, false), 'il secondo poco più forte: resta il primo');
  ok(q(p([[0, 1], [0, 1]], [0, 1], 0, [-70, -28]), 1, false), 'nel primo solo un residuo: si passa al secondo');
  ok(q(p([[], [0, 1]], [0, 1], 0), 1, false), 'microfono nell\'ingresso 2'); ok(q(p([[0, 1], []], [0, 1], 0), 0, false), 'microfono nell\'ingresso 1');
  ok(p([[0], [1]], [0, 1], 0).pc && p([[0], [1]], [0, 1, 2, 3], 0).pc, 'sinistra e destra separate: suono del PC'); ok(!p([[0], []], [0, 1], 0).pc, 'destra muta davvero: non è il suono del PC'); ok(!p([[0, 2], [1, 2]], [0, 1, 2], 0).pc, 'una cassa sentita da tutti e due: non è il suono del PC');
  ok(['CABLE Output (VB-Audio Virtual Cable)', 'Loopback (Scarlett 2i2)', 'Missaggio stereo (Realtek)', 'Stereo Mix'].every(MC.pcName) && !['Analogue 1 + 2 (Focusrite USB Audio)', 'Microfono (Umik-1 Gain: 18dB)', 'Microphone (Scarlett 2i2 USB)', 'Voicemeeter Out B1'].some(MC.pcName), 'nomi che portano il suono del PC'); }
const CASI = { mono: {}, in1: { st: 'in1', vol: 1 }, in2: { st: 'in2', vol: 1 }, pc: { st: 'lr', vol: 1 }, escl: { excl: [1] }, sorda: { gR: 0 } };
(async () => {
  const srv = serve(fakeMeasurements()), base = `http://127.0.0.1:${srv.address().port}/index.html`, arg = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
  const br = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, args: arg } : { args: arg });
  const run = async o => { const pg = await br.newPage({ viewport: { width: 1360, height: 900 } }), errs = []; pg.on('pageerror', e => errs.push(String(e.stack || e)));
    await pg.addInitScript(o => { localStorage.setItem('rc-lang', 'it'); window.__noWzBoot = true; window.__startView = 'sinottico'; window.__disk = { cfg: JSON.stringify({ eng: { outName: 'Scheda USB', inName: 'CABLE Input', mode: 'exclusive', modeSet: true }, dsp: { layout: '2.0' }, calib: { step: 'mis', arr: 'chair', firStep: 1, excl: o.excl || [], level: -15, mics: [{ deviceId: 'finto', label: 'finto' }] }, ui: 'expert', seenUi: true, news: '99.0.0' }), blobs: { 'misure.json': 'null' } }; }, o);
    await pg.goto(base); await pg.waitForTimeout(1200);
    const r = await pg.evaluate(async o => { const A = window.__app, W = ms => new Promise(r => setTimeout(r, ms)), C0 = AudioNode.prototype.connect, E = A.E; E.st = { input: { name: 'CABLE Output', ch: 8, rate: 48000 }, output: { name: 'Scheda USB', ch: 2, rate: 48000 } }; E.running = true; E.ready = true;
      // The test is about channel routing and measurement, not the host sound
      // device/clock. Use a real OfflineAudioContext, including the actual
      // AudioWorklet, and advance its virtual sample clock in render quanta.
      // The fake MediaStream is a direct graph connection, with the same
      // mono/stereo track settings, but no second realtime device clock.
      const NativeOffline = window.OfflineAudioContext, resumeOffline = NativeOffline.prototype.resume;
      window.AudioContext = class extends NativeOffline {
        constructor() { super(2, 48000 * 180, 48000); }
        resume() { return Promise.resolve(); }
        createMediaStreamDestination() {
          const node = this.createGain(); node.channelCountMode = 'explicit';
          const track = { label: 'finto', getSettings: () => ({ channelCount: node.channelCount, deviceId: 'finto' }), stop() {} };
          node.stream = { active: true, getAudioTracks: () => [track], getTracks: () => [track], node };
          return node;
        }
        createMediaStreamSource(stream) { return stream.node; }
      };
      let finishClock = false, clockError = null;
      const captures = [];
      A.X.log = async line => { const m = line.match(/mic capture (\{.*\})$/); if (m) captures.push(JSON.parse(m[1])); };
      const waitMeasurement = async () => {
        const deadline = Date.now() + 60000;
        while (E.measuring) { if (clockError) throw Error(clockError); if (Date.now() > deadline) throw Error('offline measurement timeout'); await W(150); }
      };
      const driveClock = async ac => {
        // 9600 is 75 render quanta; suspend at exact sample boundaries.
        const step = 9600, fs = ac.sampleRate; let f = step;
        let paused = ac.suspend(f / fs); ac.startRendering().catch(e => { clockError = String(e); finishClock = true; });
        while (!finishClock) {
          await paused; await W(40); if (finishClock) break;
          f += step; if (f >= ac.length) throw Error('offline test clock exhausted');
          paused = ac.suspend(f / fs); await resumeOffline.call(ac);
        }
      };
      const log = []; let dst = null, mrg = null; AudioNode.prototype.connect = function (t, a, b) { if (t instanceof ChannelMergerNode && b != null) log.push(b);
        if (A.AC && t === A.AC.destination && dst) { if (!(this instanceof ChannelMergerNode)) return C0.call(this, t); const sp = A.AC.createChannelSplitter(this.numberOfInputs); C0.call(this, sp);
          [[0, .5, .0095], [1, o.gR ?? .5, .0099]].forEach(([i, g, d]) => { const G = A.AC.createGain(), D = A.AC.createDelay(1); G.gain.value = g; D.delayTime.value = d; C0.call(sp, G, i); C0.call(G, D); if (o.st) C0.call(D, mrg, 0, o.st === 'lr' ? i : o.st === 'in2' ? 1 : 0); else C0.call(D, dst); }); return t; }
        return a == null ? C0.call(this, t) : b == null ? C0.call(this, t, a) : C0.call(this, t, a, b); };
      A.audio(); await A.AC.resume(); dst = A.AC.createMediaStreamDestination(); dst.channelCount = o.st ? 2 : 1; if (o.st) { mrg = A.AC.createChannelMerger(2); C0.call(mrg, dst); }
      { const s = A.AC.createBufferSource(), b = A.AC.createBuffer(1, 96000, 48000), d = b.getChannelData(0); let seed = 12345; for (let i = 0; i < d.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; d[i] = (seed / 4294967296 * 2 - 1) * 2e-4; } s.buffer = b; s.loop = true; C0.call(s, dst); s.start(); }
      navigator.mediaDevices.getUserMedia = async () => dst.stream; const out = { test: [] };
      driveClock(A.AC).catch(e => { clockError = String(e); finishClock = true; });
      for (const k of [0, 1]) { log.length = 0; await A.test(k); await W(200); out.test.push(log[0]); A.stopTest(); await W(100); }
      const go = async s => { location.hash = '#calibrazione'; await W(300); window.__calGo(s); await W(500); }, msg = () => (document.querySelector('#cMsg') || {}).textContent || '';
      if (o.vol) { await go('vol'); document.querySelector('#avanti [data-c="autovol"]').click(); await W(800); await waitMeasurement(); await W(200); out.vol = msg(); out.read = { ...A.D.calib.volRead }; }
      await go('mis'); out.box = document.querySelector('#calView').innerText;
      const measurePoint = async () => {
        // Chromium's OfflineAudioContext may replay/skip a render quantum across
        // suspend/resume under load. The real capture guard correctly rejects
        // that as lost audio, so retry the UI measurement instead of asserting
        // the browser's virtual clock is perfect.
        for (let attempt = 0; attempt < 4; attempt++) {
          captures.length = 0; log.length = 0;
          document.querySelector('#avanti [data-c="meas"]').click(); await W(1500); await waitMeasurement(); await W(500);
          const last = captures[captures.length - 1];
          if (!last || last.reason !== 'frame gap / transport' || attempt === 3) break;
          await W(100);
        }
      };
      await measurePoint();
      const p = (window.__calM() || { positions: [] }).positions[0]; out.sent = [...new Set(log)].sort(); out.msg = msg(); out.ch = p ? Object.fromEntries(Object.entries(p.ch).map(([k, x]) => [k, { snr: x.snr, arr: x.arr }])) : null; out.sel = A.D.calib.mics[0].ch; out.captures = captures; finishClock = true; if (clockError) throw Error(clockError); return out; }, o);
    r.errs = errs; await pg.close(); return r; };
  // Keep independent contexts serial to bound memory usage.
  const K = Object.keys(CASI), R = {}; for (const k of K) R[k] = await run(CASI[k]);
  const two = r => r.ch && r.ch[0] && r.ch[1] && Math.abs((r.ch[1].arr - r.ch[0].arr) * 1000 - 0.4) < 0.05;
  for (const k of K) {
    ok(!R[k].errs.length, k + ': ' + R[k].errs[0]);
    const c = R[k].captures;
    ok(c.length === 1 && c[0].gap === null && !c[0].reason && c[0].lead >= 0 && c[0].tail >= 0,
      k + ': real worklet captured a complete contiguous point ' + JSON.stringify(c) + ' · ' + R[k].msg);
  }
  ok(two(R.mono) && R.mono.test.join() === '0,1' && R.mono.sent.join() === '0,1', 'mono: test e misura sulle stesse uscite, lette tutte e due con i tempi giusti');
  ok(two(R.in1) && R.in1.sel === 0, 'ingresso stereo, microfono nel 1: lette tutte e due, canale di sempre'); ok(two(R.in2) && R.in2.sel === 1, 'microfono nell\'ingresso 2: lette tutte e due ' + JSON.stringify(R.in2.ch) + ' · ' + R.in2.msg);
  ok(Math.abs(R.in1.read[0] - R.in2.read[0]) < 1.5 && /Livelli a posto/.test(R.in2.vol), 'Livelli legge lo stesso canale della misura');
  ok(/suono del PC, non un microfono/.test(R.pc.vol) && /suono del PC, non un microfono/.test(R.pc.msg) && !R.pc.ch, 'loopback: Livelli e misura dicono la stessa cosa e non si salva niente: ' + R.pc.msg.slice(0, 90));
  ok(/Escluse dalla misura: Destro/.test(R.escl.box) && /Misura anche queste/.test(R.escl.box) && /escluse: Destro/.test(R.escl.msg) && !/✓ Punto fatto/.test(R.escl.msg), 'cassa esclusa: detto prima e dopo la misura: ' + R.escl.msg.slice(0, 90));
  ok(!R.sorda.ch && /non sente Destro/.test(R.sorda.msg), 'destra muta davvero: resta il messaggio di prima');
  await br.close(); srv.close(); console.log(`\nmicrofono e canali: ${n - fail}/${n} prove superate`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error('NO: ' + (e && e.stack || e)); process.exit(1); });
