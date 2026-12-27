/* RoomCurve - motore CamillaDSP: lo avvia, gli manda la configurazione dal websocket e legge i livelli.
   Accetta gli stessi comandi del motore di Windows ({cmd:'start'|'stop'|'config'|'volume'|'devices'}) e
   risponde con gli stessi eventi (status, meters, error), così il resto del programma non cambia.
   CamillaDSP engine adapter: same commands and events as the Windows engine. */
(function () {
  const X = window.cabina, CC = window.CinemaCamilla;
  let ws = null, wsOpen = false, cfg = null, running = false, want = false, vol = { db: 0, mute: false }, listeners = [], pend = {}, poll = null, slow = null, st = null, firCache = {}, stuckN = 0, lastHeal = 0, lastErr = '', lastErrAt = 0;
  let det = { stereoMs: 0, fillMs: 0, mode: 'native' };   // All Channels automatico (come il motore Windows)
  let dmDet = { stereo: true, silentMs: 0 };   // Normalizza downmix: sorgente stereo (matrice intatta) o multicanale (normalizzata e bloccata fino a silenzio + solo stereo) / Downmix normalization: stereo source (untouched matrix) or multichannel (normalized, latched until silence + stereo only)
  let autoBitMode = 'pcm', bitDet = { stereo: true, silentMs: 0 }, autoSwitching = false, lastBitsMode = '', pollKey = '';
  // Automatic optical mode uses the same stereo/multichannel detection as downmix normalization.
  const AUTO_TICK_MS = 100;
  const S = () => (window.__app && window.__app.D && window.__app.D.cam) || {};
  // Linux/CamillaDSP encoded-output helpers: forced AC-3, automatic stereo
  // PCM / multichannel AC-3, and optical PCM fallback during measurements.
  const rawBits = () => { const a = window.__app, D = a && a.D; return (D && D.eng && D.eng.bits) || ''; };
  const linuxCam = () => { const a = window.__app, D = a && a.D; return !!(a && a.PLAT === 'linux' && D && D.dsp && D.dsp.layout !== '7.1'); };
  const forcedAc3 = () => linuxCam() && rawBits() === 'ac3';
  const autoMode = () => linuxCam() && rawBits() === 'auto';
  const measuringNow = () => { const a = window.__app, E = a && a.E || {}; return !!(E.measuring || E.testSig); };
  const autoAc3 = () => autoMode() && autoBitMode === 'ac3' && !measuringNow();
  const ac3On = () => forcedAc3() || autoAc3();
  const opticalPcmOn = () => autoMode() && !ac3On();
  // Optional ALSA a52 bitrate from the CamillaDSP audio settings, if valid.
  const a52Cfg = () => { const s = S(), a = s.ac3 || s.a52; if (!a || typeof a !== 'object') return null; const o = {}; if (a.bitrate != null && isFinite(+a.bitrate)) o.bitrate = +a.bitrate; return Object.keys(o).length ? o : null; };
  // Options passed to camStart/main for the current optical output mode; null
  // means ordinary PCM through PipeWire/Pulse.
  const bitOpts = () => {
    const s = S(), backend = s.backend || 'Pulse', target = s.playback || '';
    if (ac3On()) { const o = { bitstream: 'ac3', backend, target }; if (autoMode()) o.auto = true; const a = a52Cfg(); if (a) o.a52 = a; return o; }
    if (opticalPcmOn()) return { bitstream: 'pcm', auto: true, backend, target };
    return null;
  };
  // Restart the automatic detector when the selected output mode changes.
  const syncBitsMode = () => {
    const b = rawBits();
    if (b === lastBitsMode) return;
    lastBitsMode = b;
    if (b === 'auto') { autoBitMode = 'pcm'; bitDet = { stereo: true, silentMs: 0 }; }
  };
  const emit = m => listeners.forEach(f => { try { f(m); } catch (e) {} });
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  /* ---------- websocket ---------- */
  function wsUrl(port) {
    const b = window.__RC_BOOT;
    if (b && b.headless && typeof location !== 'undefined' && location.host) {
      const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
      return proto + location.host + '/api/camilla?port=' + encodeURIComponent(port) + '&c=' + encodeURIComponent(b.page || '') + '&k=' + encodeURIComponent(b.key || '');
    }
    return 'ws://127.0.0.1:' + port;
  }
  function connect(port) {
    return new Promise((res, rej) => {
      let w; try { w = new WebSocket(wsUrl(port)); } catch (e) { return rej(e); }
      const to = setTimeout(() => { try { w.close(); } catch (e) {} rej(new Error('timeout')); }, 1500);
      w.onopen = () => { clearTimeout(to); ws = w; wsOpen = true; res(); };
      w.onerror = () => { clearTimeout(to); rej(new Error('websocket')); };
      w.onclose = () => { if (ws === w) { ws = null; wsOpen = false; verOk = false; for (const k in pend) { pend[k].forEach(p => p.rej(new Error('chiuso'))); delete pend[k]; } } };
      w.onmessage = e => { let j; try { j = JSON.parse(e.data); } catch (err) { return; }
        const k = Object.keys(j)[0], q = pend[k]; if (!q || !q.length) return; const p = q.shift(); const r = j[k];
        if (r && r.result === 'Ok') p.res(r.value); else p.rej(new Error(typeof r.result === 'string' ? r.result : JSON.stringify(r.result))); };
    });
  }
  // comando con risposta: {"SetVolume": -10} -> {"SetVolume":{"result":"Ok"}}
  function call(name, arg) {
    if (!ws || !wsOpen) return Promise.reject(new Error('CamillaDSP non collegato'));
    return new Promise((res, rej) => { (pend[name] = pend[name] || []).push({ res, rej }); ws.send(JSON.stringify(arg === undefined ? name : { [name]: arg }));
      setTimeout(() => { const q = pend[name]; const i = q ? q.findIndex(p => p.res === res) : -1; if (i >= 0) { q.splice(i, 1); rej(new Error('nessuna risposta da CamillaDSP')); } }, 5000); });
  }
  // versione: RoomCurve è provato con CamillaDSP 4 (4.1.3 nei controlli automatici). La 5 (beta) cambia il protocollo websocket.
  let verOk = false, camVer = '';
  async function checkVer() {
    if (verOk) return;
    let v = ''; try { v = String(await call('GetVersion')); } catch (e) { throw new Error('questo camilladsp non risponde come la versione 4 (forse è la 5 beta): RoomCurve funziona con CamillaDSP 4 (4.0–4.1.x, consigliata 4.1.3)'); }
    if (parseInt(v, 10) !== 4) throw new Error('versione ' + v + ' trovata: RoomCurve funziona con la versione 4 (4.0–4.1.x, consigliata 4.1.3). La 5 è ancora beta e cambia il protocollo.');
    verOk = true; camVer = v;
  }
  let camStartKey = '';
  // Start or reconnect CamillaDSP. If the optical mode changed (PCM/AC-3/auto),
  // stop the old process first because its ALSA environment and card profile change.
  async function ensure() {
    const so = bitOpts(), key = JSON.stringify(so || null);
    if (wsOpen && camStartKey !== key) {
      try { await X.camStop(); } catch (e) {}
      ws = null; wsOpen = false; verOk = false; camStartKey = '';
    }
    if (wsOpen) { await checkVer(); return true; }
    const s = S(), port = +s.port || 1234;
    try { await connect(port); await checkVer(); camStartKey = key; return true; } catch (e) { if (wsOpen) throw e; }
    const exe = await X.camFind(s.path || '');
    if (!exe) throw new Error('Non trovo il programma camilladsp: scaricalo da github.com/HEnquist/camilladsp (versione 4.1.3; su Linux il file camilladsp-linux-pulseaudio-amd64) e indicalo in Ascolto › Correzione');
    let running = false; try { running = await X.camRunning(); } catch (e) {}
    if (!running || camStartKey !== key) {
      try { await X.camStop(); } catch (e) {}
      const ok = await X.camStart(exe, port, so);
      if (ok === false) throw new Error(so ? (so.bitstream === 'pcm' ? 'Avvio dell\'uscita ottica PCM non riuscito: controlla l\'uscita ottica scelta' : 'Avvio dell\'uscita AC3 non riuscito: controlla l\'uscita ottica scelta') : 'CamillaDSP non avviato');
      camStartKey = key;
    }
    for (let i = 0; i < 25; i++) { await sleep(200); try { await connect(port); } catch (e) { continue; } await checkVer(); return true; }
    throw new Error('CamillaDSP non risponde sulla porta ' + port);
  }

  /* ---------- configurazione ---------- */
  const fromB64 = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Float32Array(u.buffer); };
  const toB64 = ab => { const u = new Uint8Array(ab); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i += 7) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
  // PulseAudio/PipeWire: CamillaDSP passa dal modulo ALSA «pulse» (app/pulse-linux.js), che mette ogni canale sulla sua cassa
  let pmap = false, pout = '', pch = 8;
  function opts() {
    const s = S(), be = s.backend || 'Pulse', bo = bitOpts(), bs = bo && bo.bitstream, ac3 = bs === 'ac3', pcmOpt = bs === 'pcm';
    // Optical PCM/AC-3 paths always run at 48 kHz; direct ALSA playback bypasses PipeWire.
    const o = { samplerate: (ac3 || pcmOpt) ? 48000 : (+s.rate || 48000), chunksize: +s.chunk || 1024, bridge: !!s.bridge, title: 'RoomCurve',
      capture: { type: be, device: s.capture || null, channels: +s.inCh || 8 },
      playback: { type: be, device: s.playback || null, channels: +s.outCh || 8 },
      inOrder: s.inOrder || 'wav', outOrder: s.outOrder || 'wav' };
    if (bs) o.bitstream = bs;
    if (be !== 'Pulse') {
      // rc_a52 outputs 6 channels for AC-3; rc_optical takes stereo PCM.
      if (ac3) { o.playback = { type: 'Alsa', device: 'rc_a52', channels: 6, name: 'AC3 (ottica / optical)' }; o.outOrder = 'alsa'; o.chunksize = Math.max(2048, o.chunksize || 0); }
      else if (pcmOpt) { o.playback = { type: 'Alsa', device: 'rc_optical', channels: 2, name: 'PCM (ottica / optical)' }; o.outOrder = 'wav'; o.chunksize = Math.max(2048, o.chunksize || 0); }
      return o;
    }
    if (!o.playback.device && pout) o.playback.device = pout;   // mai la scheda virtuale su sé stessa
    if (pmap && ownSrc()) o.capture.channels = pch;
    return CC.pulseOpts(o, pmap);
  }
  const ownSrc = () => { const s = S(); return !s.capture || s.capture === 'roomcurve.monitor'; };
  const wantCh = () => { const a = window.__app; return a && a.D && a.D.dsp && a.D.dsp.layout === '7.1' ? 8 : 6; };
  /* Linux/Pulse output guard.
     At boot PipeWire may not have created the selected sink yet, or may attach
     CamillaDSP's stream to the default sink (roomcurve) instead of it. Wait for
     the sink, check the real route, and move the stream if needed. */
  let routeAt = 0;
  const pulseTarget = () => {
    const s = S(); if ((s.backend || 'Pulse') !== 'Pulse' || ac3On() || opticalPcmOn()) return '';
    return s.playback || pout || '';
  };
  async function routeState(target) {
    if (!target || !X.pulseRoute) return null;
    let r; try { r = await X.pulseRoute(target); } catch (e) { return null; }
    if (!r || !r.ok) return null;
    return window.RCReconnect ? RCReconnect.camillaRoute(r) : 'skip';
  }
  async function waitOutputSink(ms) {
    const s = S(); if ((s.backend || 'Pulse') !== 'Pulse' || !X.pulseRoute) return;
    const end = Date.now() + (ms || 15000);
    for (;;) {
      if (!s.playback && !pout && X.pulseSinks) {
        try { const l = await X.pulseSinks(); if (l && l.ok) { const real = l.sinks.filter(x => x.name !== 'roomcurve'); const pick = real.find(x => x.name === l.def) || real[0]; if (pick) pout = pick.name; } } catch (e) {}
      }
      const target = pulseTarget();
      if (!target) return;
      let r = null; try { r = await X.pulseRoute(target); } catch (e) {}
      if (!r || !r.ok || r.present) return;
      if (Date.now() >= end) throw new Error('la scheda d\'uscita scelta non è collegata: ' + target);
      await sleep(250);
    }
  }
  // dopo un avvio il flusso può comparire con un attimo di ritardo, e può essere ancora in apertura:
  // spostarlo mentre CamillaDSP sta aprendo la scheda fa fallire l'apertura (ALSA plugin), quindi si aspetta
  // che sia riuscito prima di toccarlo. Il controllo periodico lo riprende comunque se resta altrove.
  const camRunning = () => call('GetState').then(s => /running/i.test(String(s))).catch(() => null);
  async function fixRoute() {
    const target = pulseTarget(); if (!target || !X.pulseRoute) return;
    for (const end = Date.now() + 2000; ; await sleep(150)) {
      const st = await routeState(target); routeAt = Date.now();
      if (st === 'move') {
        if ((await camRunning()) === false) { if (Date.now() >= end) return; await sleep(150); continue; }
        try { await X.pulseRoute(target, true); } catch (e) {} routeAt = Date.now(); return;
      }
      if (st !== 'wait' || Date.now() >= end) return;
    }
  }
  async function pulseReady() {
    const s = S(); if ((s.backend || 'Pulse') !== 'Pulse') return;
    const r = await X.pulseVirtual(ownSrc() ? s.makeDefault !== false : null, wantCh()); if (!r || !r.ok) throw new Error('Non riesco a creare la scheda virtuale RoomCurve: ' + (r && r.msg || ''));
    pmap = !!r.map; pch = r.ch || 8; if (r.out) pout = r.out;
    if (!pmap && ((+s.inCh || 8) > 2 || (+s.outCh || 8) > 2)) throw new Error('manca il modulo ALSA per PulseAudio: serve per mandare ogni canale alla sua cassa');
  }
  // key/pre: 'Fir' = FIR della stanza, 'Spk' = correzione della cassa
  async function firPaths(c, key = 'Fir', pre = 'fir-') {
    const need = [], names = {};
    (c.Ch || []).forEach((ch, k) => { if (!ch[key]) return; const n = pre + CC.RC[k] + '-' + hash(ch[key]) + '.wav'; names[k] = n; if (!firCache[n]) need.push({ k, n }); });
    if (need.length) {
      const fs = +S().rate || 48000;
      const paths = await X.camFiles(need.map(x => ({ name: x.n, b64: toB64(CC.wavF32(fromB64(c.Ch[x.k][key]), fs)) })));
      need.forEach((x, i) => { firCache[x.n] = paths[i]; });
    }
    return k => names[k] ? firCache[names[k]] : null;
  }
  // filtri dei bassi coordinati dei bassi sulle casse di supporto e sui sub in più
  async function supFirPaths(c) {
    const need = [], names = {};
    (c.Sup || []).forEach(x => { if (!x || !x.Fir) return; const n = 'mimo-' + x.Ch + '-' + hash(x.Fir) + '.wav'; names[x.Ch] = n; if (!firCache[n]) need.push({ x, n }); });
    if (need.length) {
      const fs = +S().rate || 48000;
      const paths = await X.camFiles(need.map(q => ({ name: q.n, b64: toB64(CC.wavF32(fromB64(q.x.Fir), fs)) })));
      need.forEach((q, i) => { firCache[q.n] = paths[i]; });
    }
    return k => names[k] ? firCache[names[k]] : null;
  }
  // bassi per canale: un FIR a piena frequenza per ogni coppia canale -> cassa
  async function artFirPaths(c) {
    const A = c.Art; if (!A || !A.Taps) return null; const need = [], names = {}, D = window.CinemaDSP;
    A.Taps.forEach((row, j) => (row || []).forEach((t, s) => { if (!t || !t.length) return; const n = 'art-' + j + '-' + s + '-' + hash(JSON.stringify(t)) + '.wav'; names[j + '_' + s] = n; if (!firCache[n]) need.push({ t, n }); }));
    if (need.length) {
      const fs = +S().rate || 48000;
      const paths = await X.camFiles(need.map(q => ({ name: q.n, b64: toB64(CC.wavF32(D.artFullFir(q.t, A.Dec), fs)) })));
      need.forEach((q, i) => { firCache[q.n] = paths[i]; });
    }
    return (j, s) => names[j + '_' + s] ? firCache[names[j + '_' + s]] : null;
  }
  async function makeConfig(c) { const o = opts(); o.firPath = await firPaths(c); o.spkFirPath = await firPaths(c, 'Spk', 'cassa-'); o.supFirPath = await supFirPaths(c); o.artFirPath = await artFirPaths(c); return CC.build(c, o); }
  // con All Channels automatico la matrice la sceglie il rilevamento: stereo -> MatUp, 5.1 su 7.1 -> MatFill, film nativo -> passante
  // Normalizza downmix: sorgente stereo -> matrice intatta (DmStereo), multicanale -> matrice normalizzata / Downmix normalization: stereo source -> untouched matrix (DmStereo), multichannel -> normalized matrix
  const effCfg = () => {
    if (!cfg) return cfg;
    let c = cfg;
    if (c.Upmix === 'auto' && !c.Bypass) c = { ...c, Upmix: det.mode === 'stereo' ? 'on' : det.mode === 'fill' ? 'fill' : 'off' };
    if (c.DmNorm > 1 && !c.Bypass) c = { ...c, DmStereo: dmDet.stereo !== false };
    return c;
  };
  const upActive = () => !!cfg && !cfg.Bypass && (cfg.Upmix === 'on' || (cfg.Upmix === 'auto' && det.mode !== 'native'));
  async function upload() {
    if (!cfg || !want) return;
    if (pmap && ownSrc() && pch !== wantCh()) await pulseReady();   // impianto cambiato (5.1 / 7.1)
    const conf = await makeConfig(effCfg());
    await call('SetConfigJson', JSON.stringify(conf));
    const o = opts(), sig = JSON.stringify([o.inOrder, o.outOrder, o.capture.channels, o.playback.channels, o.samplerate, o.chunksize, o.bitstream || '']);
    if (!running || pollKey !== sig) { running = true; status(); startPoll(); }
    await volume(); remember(conf);
    await fixRoute();
  }
  // Apply an automatic PCM/AC-3 transition by restarting with the new output
  // options and uploading the current correction.
  async function applyAutoBitSwitch() {
    if (autoSwitching || !want) return;
    autoSwitching = true;
    try { await ensure(); await upload(); }
    catch (e) { emit({ ev: 'error', msg: 'CamillaDSP: ' + e.message }); }
    finally { autoSwitching = false; }
  }
  // Uscita ottica automatica: stereo -> PCM, multicanale -> AC3, con lo stesso rilevamento del downmix:
  // si resta su AC3 anche nel silenzio e nei passaggi di soli L/R, e si torna a PCM solo dopo 2 s di
  // silenzio su tutti i canali seguiti da un ingresso solo stereo. La configurazione dell'uscita (per
  // esempio 6 canali) non decide: decide il segnale che arriva.
  // Automatic optical output: stereo -> PCM, multichannel -> AC3, using the same detection as downmix
  // normalization; output channel settings do not decide, the incoming signal does.
  // inp uses RoomCurve channel order before upmix/All Channels: L R C LFE Ls Rs Lr Rr.
  function stepAutoBitstream(inp) {
    if (!autoMode()) { autoBitMode = 'pcm'; bitDet = { stereo: true, silentMs: 0 }; return false; }
    if (measuringNow()) return false;
    CC.detectDownmixStereo(bitDet, inp, AUTO_TICK_MS);
    const mode = bitDet.stereo === false ? 'ac3' : 'pcm';
    if (mode === autoBitMode) return false;
    autoBitMode = mode; return true;
  }
  // server leggero: l'ultima correzione resta sul server, così riparte da sola dopo un riavvio (mai durante misure e prove)
  let lastConf = null, remT = null;
  const temp = () => { const a = window.__app, E = a && a.E || {}; return !!(E.measuring || E.plain || E.testSig || (cfg && cfg.BypassSub)); };
  function remember(conf) { if (conf) lastConf = conf; if (!X.camRemember) return; clearTimeout(remT);
    remT = setTimeout(() => { if (want && running && lastConf && !temp()) X.camRemember({ on: true, config: lastConf, vol: vol.db, mute: !!vol.mute, port: +S().port || 1234, bitstream: bitOpts() }); }, 700); }
  async function volume() { if (!wsOpen) return; try { await call('SetVolume', vol.db); await call('SetMute', !!vol.mute); } catch (e) {} }

  /* ---------- stato e livelli ---------- */
  function devName(d) { return d.name || d.device || (d.type === 'Pulse' ? 'predefinita' : 'predefinita'); }
  function status() {
    const o = opts();
    st = { running, input: { name: devName(o.capture), ch: o.capture.channels, rate: o.samplerate }, output: { name: devName(o.playback), ch: o.playback.channels, rate: o.samplerate } };
    emit(Object.assign({ ev: 'status' }, st));
  }
  const lin = d => d > -150 ? Math.pow(10, d / 20) : 0;
  function startPoll() {
    stopPoll(); let clip = 0, state = '';
    const o = opts(), io = CC.orderOf(o.inOrder, o.capture.channels), oo = CC.orderOf(o.outOrder, o.playback.channels);
    pollKey = JSON.stringify([o.inOrder, o.outOrder, o.capture.channels, o.playback.channels, o.samplerate, o.chunksize, o.bitstream || '']);
    const lat = Math.round(o.chunksize * 2 / o.samplerate * 1000);
    poll = setInterval(async () => {
      if (!wsOpen) return;
      try {
        const [a, b] = await Promise.all([call('GetCaptureSignalPeak'), call('GetPlaybackSignalPeak')]);
        const inp = new Array(8).fill(0), outp = new Array(8).fill(0);
        (a || []).forEach((v, i) => { const k = io[i]; if (k >= 0 && k < 8) inp[k] = lin(v); });
        (b || []).forEach((v, i) => { const k = oo[i]; if (k >= 0 && k < 8) outp[k] = lin(v); });
        // All Channels automatico: dai picchi d'ingresso, come Windows; al cambio si ricarica la matrice
        let reload = false;
        if (cfg && cfg.Upmix === 'auto' && !cfg.Bypass) { const before = det.mode;
          CC.detectAllChannels(det, inp, 100, cfg.Layout >= 8 ? 8 : 6);
          if (det.mode !== before) { emit({ ev: 'upmix', active: det.mode !== 'native' }); reload = true; } }
        if (cfg && cfg.DmNorm > 1 && !cfg.Bypass) { const before = dmDet.stereo;
          CC.detectDownmixStereo(dmDet, inp, 100);
          if (dmDet.stereo !== before) reload = true; }
        if (reload) upload().catch(() => {});
        if (stepAutoBitstream(inp)) applyAutoBitSwitch();
        emit({ ev: 'meters', inp, outp, latencyMs: lat, adj: state || '—', under: clip, up: upActive() });
      } catch (e) {}
    }, 100);
    slow = setInterval(async () => {
      // scheda scollegata/ricollegata: CamillaDSP può restare vivo ma fermo, o perdere il websocket.
      // Se la correzione deve suonare, ricarica la stessa configurazione (volume/muto salvati compresi).
      if (!wsOpen) { if (want && Date.now() - lastHeal > 5000) { lastHeal = Date.now(); try { await ensure(); await upload(); } catch (e) {} } return; }
      try { state = await call('GetState'); clip = await call('GetClippedSamples');
        stuckN = want && state && !/running/i.test(String(state)) ? stuckN + 1 : 0;
        const stuck = window.RCReconnect ? RCReconnect.camillaStuck(state, stuckN) : stuckN >= 3;
        if (stuck && Date.now() - lastHeal > 5000) { lastHeal = Date.now(); stuckN = 0; await upload(); }
        // ogni 5 secondi basta: ogni controllo avvia due programmi, e un mini PC è lento
        if (want && Date.now() - routeAt > 5000) { routeAt = Date.now(); const target = pulseTarget(); if (target && (await routeState(target)) === 'move') await X.pulseRoute(target, true); }
      } catch (e) {}
    }, 1000);
  }
  function stopPoll() { clearInterval(poll); clearInterval(slow); poll = slow = null; }

  /* ---------- elenco delle schede (suggerimenti) ---------- */
  async function devices() {
    const s = S(), be = s.backend || 'Pulse', out = { ev: 'camdevs', capture: [], playback: [], msg: '' };
    if (be === 'Pulse') {
      const r = await X.pulseSinks();
      if (!r.ok) out.msg = 'pactl non risponde: ' + (r.msg || '');
      else { out.playback = r.sinks.filter(x => x.name !== 'roomcurve').map(x => ({ id: x.name, name: x.name + ' · ' + x.ch + ' canali', ch: x.ch, rate: x.rate })); out.capture = [{ id: 'roomcurve.monitor', name: 'roomcurve.monitor (scheda virtuale RoomCurve)' }]; out.def = r.def; out.spreads = !!r.spreads; }
    } else {
      try { await ensure();
        const [c, p] = await Promise.all([call('GetAvailableCaptureDevices', be), call('GetAvailablePlaybackDevices', be)]);
        const m = l => (l || []).map(x => ({ id: x[0], name: x[1] ? x[0] + ' · ' + x[1] : x[0] }));
        out.capture = m(c); out.playback = m(p);
      } catch (e) { out.msg = e.message; }
    }
    emit(out);
  }

  async function cmd(o) {
    try {
      switch (o.cmd) {
        case 'devices': await devices(); emit({ ev: 'ready' }); break;
        case 'config': syncBitsMode(); cfg = o.cfg; if (!cfg || cfg.Upmix !== 'auto') det = { stereoMs: 0, fillMs: 0, mode: 'native' }; dmDet = { stereo: true, silentMs: 0 }; if (running) { await ensure(); await upload(); } break;
        case 'volume': vol = { db: o.db || 0, mute: !!o.mute }; await volume(); remember(); break;
        case 'start': {
          want = true; syncBitsMode(); lastErr = '';
          await pulseReady(); await waitOutputSink(15000); await ensure(); await upload(); break;
        }
        case 'stop': want = false; clearTimeout(remT); if (X.camRemember) X.camRemember({ on: false }); running = false; stuckN = 0; det = { stereoMs: 0, fillMs: 0, mode: 'native' }; dmDet = { stereo: true, silentMs: 0 }; autoBitMode = 'pcm'; bitDet = { stereo: true, silentMs: 0 }; lastBitsMode = ''; stopPoll(); if (bitOpts()) { try { await X.camStop(); } catch (e) {} ws = null; wsOpen = false; verOk = false; camStartKey = ''; } else { try { await call('Stop'); } catch (e) {} } status(); break;
        case 'quit': want = false; running = false; camStartKey = ''; stopPoll(); await X.camStop(); break;
      }
      return true;
    } catch (e) {
      if (o.cmd === 'start' || o.cmd === 'config') { running = false; stopPoll(); status(); }
      emit({ ev: 'error', msg: 'CamillaDSP: ' + e.message }); return false;
    }
  }
  X.on('cam', m => {
    if (m.ev === 'exit') { ws = null; wsOpen = false; if (running) { running = false; stopPoll(); status(); } }
    else if (m.ev === 'restarted' && want) setTimeout(() => cmd({ cmd: 'start' }), 800);
    else if (m.ev === 'error' || m.ev === 'log') {   // si ritenta ogni pochi secondi: lo stesso motivo si dice una volta al minuto, non a ogni tentativo
      const msg = 'CamillaDSP: ' + m.msg, k = msg.replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+/, ''); if (k === lastErr && Date.now() - lastErrAt < 60000) return; lastErr = k; lastErrAt = Date.now(); emit({ ev: 'error', msg }); }
  });
  // file .yml con la stessa configurazione, da usare senza RoomCurve
  async function exportYaml(c) {
    const conf = await makeConfig(c), extra = opts().pulse ? '\nPulseAudio/PipeWire: aggiungi a ~/.asoundrc (serve libasound2-plugins o alsa-plugins-pulseaudio)\n  pcm.rc_pulse { @args [ DEV ] @args.DEV { type string default "" } type pulse device $DEV }' : '';
    return CC.toYaml(conf, 'RoomCurve -> CamillaDSP ' + new Date().toLocaleString() + '\nGenerato da RoomCurve: avvia con  camilladsp -p 1234 questo-file.yml' + extra);
  }
  window.CamEngine = { cmd, on: f => listeners.push(f), exportYaml, get running() { return running; } };
})();
