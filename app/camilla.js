/* RoomCurve - traduzione della configurazione del motore in una configurazione CamillaDSP (v4)
   Translates the engine configuration (the same object the Windows engine receives) into a CamillaDSP config.
   Stessi coefficienti dei biquad del motore di Windows (tipo Free), quindi lo stesso suono.
   Pipeline: ingresso -> matrice -> (upmix) -> gestione bassi (copie dei canali verso il sub) -> livello, ritardo,
             PEQ, FIR, limitatore per canale -> ordine dei canali della scheda d'uscita. */
(function (root) {
  const RC = ['L', 'R', 'C', 'LFE', 'Ls', 'Rs', 'Lr', 'Rr', 'S2', 'S3', 'S4', 'S5', 'S6'];
  // ordine dei canali delle schede: per ogni posizione del dispositivo, quale canale RoomCurve (0 L,1 R,2 C,3 LFE,4 Ls,5 Rs,6 Lr,7 Rr)
  // wav = Windows, macOS, PulseAudio/PipeWire (FL FR FC LFE BL BR SL SR); alsa = ALSA "hw" (FL FR RL RR FC LFE SL SR)
  const ORDERS = {
    wav: { 2: [0, 1], 3: [0, 1, 3], 4: [0, 1, 4, 5], 6: [0, 1, 2, 3, 4, 5], 8: [0, 1, 2, 3, 6, 7, 4, 5] },
    alsa: { 2: [0, 1], 3: [0, 1, 3], 4: [0, 1, 4, 5], 6: [0, 1, 4, 5, 2, 3], 8: [0, 1, 6, 7, 2, 3, 4, 5] }
  };
  const PULSE_MAP = 'front-left,front-right,front-center,lfe,rear-left,rear-right,side-left,side-right';
  function orderOf(kind, n) {
    const o = (ORDERS[kind] || ORDERS.wav)[n];
    if (o) return o;
    return Array.from({ length: n }, (_, i) => i < 8 ? i : -1);
  }
  const r6 = v => Math.round(v * 1e6) / 1e6;
  const db = g => 20 * Math.log10(Math.max(1e-9, Math.abs(g)));
  const free = c => ({ type: 'Biquad', parameters: { type: 'Free', a1: c[4], a2: c[5], b0: c[0], b1: c[1], b2: c[2] } });

  /* cfg: la configurazione del motore (app.js compile()); o: {
       samplerate, chunksize, capture:{type,device,channels}, playback:{type,device,channels},
       inOrder:'wav'|'alsa', outOrder:'wav'|'alsa', firPath:(k)=>percorso del FIR del canale k (null = nessun FIR), spkFirPath:(k)=>lo stesso per la correzione della cassa, title } */
  function build(cfg, o) {
    const used = cfg.Layout >= 8 ? 8 : 6, nIn = o.capture.channels, nOut = o.playback.channels;
    const inOrd = orderOf(o.inOrder, nIn), outOrd = orderOf(o.outOrder, nOut);
    const devPos = k => inOrd.indexOf(k);           // posizione sul dispositivo d'ingresso del canale RoomCurve k (-1 se non c'è)
    const filters = {}, mixers = {}, processors = {}, pipeline = [];
    const addF = (name, f, chs) => { filters[name] = f; pipeline.push({ type: 'Filter', channels: chs, names: [name] }); };
    // correzione della cassa: sul segnale completo di ogni cassa, anche in passante (misura e «Prima»)
    const addSpk = () => { for (let k = 0; k < used; k++) { if (!((cfg.Ch || [])[k] || {}).Spk) continue; const fp = o.spkFirPath && o.spkFirPath(k);
      if (!fp) throw new Error('manca il file del filtro della correzione della cassa (' + RC[k] + ')');
      addF(`rc_${RC[k]}_cassa`, { type: 'Conv', parameters: { type: 'Wav', filename: fp } }, [k]); } };
    // canali interni: 8, oppure 13 se ci sono sub in più (S2..S6 = 8..12)
    const NI = (cfg.Sup || []).some(x => x.Ch >= 8) ? 13 : 8; let chN = 8, artSum = null;
    const upOn = !cfg.Bypass && (cfg.Upmix === 'on' || cfg.Upmix === 'fill');
    // 1) ingresso -> 8 canali RoomCurve, con la matrice (passante, riduzione 7.1->5.1, All Channels stereo o riempimento 5.1->7.1)
    const M = cfg.Bypass ? null : (cfg.Upmix === 'on' ? cfg.MatUp : cfg.Upmix === 'fill' ? (cfg.MatFill || cfg.MatPass) : cfg.MatPass);
    // Normalize Downmix: plain stereo uses the untouched matrix, multichannel uses the normalized one.
    const dmScale = cfg.DmNorm > 1 && cfg.DmStereo === true ? cfg.DmNorm : 1;
    const map = [];
    for (let k = 0; k < 8; k++) {
      const src = [];
      if (k < used) {
        if (M) { for (let j = 0; j < 8; j++) { const g = ((M[k] || [])[j] || 0) * dmScale, p = devPos(j); if (g !== 0 && p >= 0) src.push({ channel: p, gain: r6(Math.abs(g)), inverted: g < 0, scale: 'linear' }); } }
        else { // DSP spento: passante, con i posteriori dentro i surround se l'impianto è 5.1 (come il motore)
          const p = devPos(k); if (p >= 0) src.push({ channel: p, gain: 1, inverted: false, scale: 'linear' });
          if (used === 6 && (k === 4 || k === 5)) { const q = devPos(k + 2); if (q >= 0) src.push({ channel: q, gain: 0.7071, inverted: false, scale: 'linear' }); }
        }
      }
      if (src.length) map.push({ dest: k, sources: src });
    }
    mixers.rc_ingresso = { description: 'Ingresso -> canali RoomCurve / input -> RoomCurve channels (' + RC.join(' ') + ')', channels: { in: nIn, out: 8 }, mapping: map };
    pipeline.push({ type: 'Mixer', name: 'rc_ingresso' });
    // ritardo audio generale (sincronia labiale), uguale per tutti i canali
    if (cfg.LipMs > 0) addF('rc_ritardo_audio', { type: 'Delay', parameters: { delay: r6(cfg.LipMs), unit: 'ms', subsample: false } }, Array.from({ length: used }, (_, k) => k));
    if (!cfg.Bypass) {
      // 2) surround creati dall'upmix: ritardo e passa-basso, come nel motore
      if (upOn) {
        const sur = [4, 5, 6, 7].filter(k => k < used);
        // ritardi diversi a sinistra e a destra: i due surround non suonano identici (più ampiezza, niente effetto "in testa")
        for (const k of sur) { const d = cfg.UpDelayMs ? cfg.UpDelayMs[k] : cfg.UpPostDelayMs; if (d) addF('rc_upmix_ritardo_' + RC[k], { type: 'Delay', parameters: { delay: d, unit: 'ms', subsample: false } }, [k]); }
        (cfg.UpPost || []).forEach((c, i) => addF('rc_upmix_lp' + (i + 1), free(c), sur));
      }
      // 3) gestione dei bassi: ogni canale manda una copia filtrata al sub
      const ch = k => (cfg.Ch || [])[k] || {};
      // bassi per canale: ogni canale porta i suoi bassi a più casse, un FIR per ogni coppia canale -> cassa
      const art = cfg.BmOn && cfg.Art && cfg.Art.Taps && o.artFirPath ? cfg.Art : null, pairs = [];
      if (art) art.Taps.forEach((row, j) => (row || []).forEach((t, s) => { if (t && t.length && o.artFirPath(j, s)) pairs.push({ j, s }); }));
      if (art && pairs.length) {
        const srcs = [...new Set(pairs.map(p => p.j))], NP = 16 + pairs.length;
        mixers.rc_copie_bassi = { description: 'Copia dei bassi di ogni canale / per-channel bass copies', channels: { in: 8, out: 16 },
          mapping: [...Array.from({ length: 8 }, (_, k) => k === 3 ? null : { dest: k, sources: [{ channel: k, gain: 0, inverted: false }] }).filter(Boolean),
            ...srcs.map(j => ({ dest: 8 + j, sources: [{ channel: j, gain: 0, inverted: false }] }))] };
        pipeline.push({ type: 'Mixer', name: 'rc_copie_bassi' });
        for (const j of srcs) {
          if (j === 3) (cfg.BmLfe || []).forEach((c, i) => addF('rc_LFE_passa_basso' + (i + 1), free(c), [11]));
          else { (ch(j).BmHp || cfg.BmHp || []).forEach((c, i) => addF(`rc_${RC[j]}_passa_alto${i + 1}`, free(c), [j])); (ch(j).BmLp || cfg.BmLp || []).forEach((c, i) => addF(`rc_${RC[j]}_bassi${i + 1}`, free(c), [8 + j])); }
          (art.Pre || []).forEach((c, i) => addF(`rc_${RC[j]}_bassi_profilo${i + 1}`, free(c), [8 + j]));
        }
        mixers.rc_art_copie = { description: 'Un canale per ogni coppia canale -> cassa / one channel per source -> speaker pair', channels: { in: 16, out: NP },
          mapping: [...Array.from({ length: 8 }, (_, k) => ({ dest: k, sources: [{ channel: k, gain: 0, inverted: false }] })), ...pairs.map((p, i) => ({ dest: 16 + i, sources: [{ channel: 8 + p.j, gain: 0, inverted: false }] }))] };
        pipeline.push({ type: 'Mixer', name: 'rc_art_copie' });
        pairs.forEach((p, i) => addF(`rc_art_${RC[p.j]}_a_${RC[p.s] || ('S' + (p.s - 6))}`, { type: 'Conv', parameters: { type: 'Wav', filename: o.artFirPath(p.j, p.s) } }, [16 + i]));
        artSum = { NP, pairs };
      } else if (cfg.BmOn) {
        const bass = [];
        for (let k = 0; k < used; k++) if (k !== 3 && !ch(k).Large) bass.push(k);
        if (bass.length) {
          mixers.rc_copie_bassi = { description: 'Copia dei canali per il sub / copies for the subwoofer', channels: { in: 8, out: 16 },
            mapping: [...Array.from({ length: 8 }, (_, k) => ({ dest: k, sources: [{ channel: k, gain: 0, inverted: false }] })),
              ...bass.map(k => ({ dest: 8 + k, sources: [{ channel: k, gain: 0, inverted: false }] }))] };
          pipeline.push({ type: 'Mixer', name: 'rc_copie_bassi' });
          for (const k of bass) {
            (ch(k).BmHp || cfg.BmHp || []).forEach((c, i) => addF(`rc_${RC[k]}_passa_alto${i + 1}`, free(c), [k]));
            (ch(k).BmLp || cfg.BmLp || []).forEach((c, i) => addF(`rc_${RC[k]}_al_sub${i + 1}`, free(c), [8 + k]));
          }
          mixers.rc_somma_sub = { description: 'Somma dei bassi nel sub / bass summed into the sub', channels: { in: 16, out: 8 },
            mapping: Array.from({ length: 8 }, (_, k) => ({ dest: k, sources: k === 3
              ? [{ channel: 3, gain: 1, inverted: false, scale: 'linear' }, ...bass.map(b => ({ channel: 8 + b, gain: r6(cfg.BmSubGain ?? 1), inverted: false, scale: 'linear' }))]
              : [{ channel: k, gain: 0, inverted: false }] })) };
        }
        (cfg.BmLfe || []).forEach((c, i) => addF('rc_LFE_passa_basso' + (i + 1), free(c), [3]));
        if (bass.length) pipeline.push({ type: 'Mixer', name: 'rc_somma_sub' });
      }
      // 4) catena di ogni canale: livello e polarità, ritardo, PEQ, FIR
      for (let k = 0; k < used; k++) {
        const c = ch(k), g = c.Gain ?? 1;
        if (g === 0) addF(`rc_${RC[k]}_livello`, { type: 'Gain', parameters: { gain: 0, inverted: false, mute: true, scale: 'dB' } }, [k]);
        else if (g !== 1) addF(`rc_${RC[k]}_livello`, { type: 'Gain', parameters: { gain: r6(db(g)), inverted: g < 0, scale: 'dB' } }, [k]);
        if (c.DelayMs) addF(`rc_${RC[k]}_ritardo`, { type: 'Delay', parameters: { delay: r6(c.DelayMs), unit: 'ms', subsample: false } }, [k]);
        (c.Peq || []).forEach((q, i) => addF(`rc_${RC[k]}_peq${i + 1}`, free(q), [k]));
        const fp = c.Fir && o.firPath ? o.firPath(k) : null;
        if (fp) addF(`rc_${RC[k]}_fir`, { type: 'Conv', parameters: { type: 'Wav', filename: fp } }, [k]);
      }
      // 4a) bassi per canale: le coppie (già filtrate) si sommano nelle casse vere, dopo la catena di ogni cassa (come nel motore)
      if (artSum) {
        const NA = artSum.pairs.some(p => p.s >= 8) ? 13 : 8;
        mixers.rc_art_somma = { description: 'Bassi di ogni canale sommati nelle casse / per-channel bass summed into the speakers', channels: { in: artSum.NP, out: NA },
          mapping: Array.from({ length: NA }, (_, k) => ({ dest: k, sources: [...(k < 8 ? [{ channel: k, gain: 0, inverted: false }] : []), ...artSum.pairs.map((p, i) => p.s === k ? { channel: 16 + i, gain: 0, inverted: false } : null).filter(Boolean)] })).filter(m => m.sources.length) };
        pipeline.push({ type: 'Mixer', name: 'rc_art_somma' });
        chN = NA;
      }
      // 4b) bassi coordinati e sub in più: l'uscita del sub (già corretta) esce anche da altre casse o da altri sub,
      //     con livello, ritardo e polarità propri (i sub in più sono i canali interni 8..12)
      const sup = (cfg.Sup || []).filter(x => (x.Ch < used || x.Ch >= 8) && x.Ch !== 3 && x.Gain);
      if (sup.length) {
        mixers.rc_supporto_copia = { description: 'Copia del sub per le casse di supporto e i sub in più / sub copies', channels: { in: 8, out: NI + sup.length },
          mapping: [...Array.from({ length: 8 }, (_, k) => ({ dest: k, sources: [{ channel: k, gain: 0, inverted: false }] })), ...sup.map((x, j) => ({ dest: NI + j, sources: [{ channel: 3, gain: 0, inverted: false }] }))] };
        pipeline.push({ type: 'Mixer', name: 'rc_supporto_copia' });
        if (cfg.SubOwnDelayMs) addF('rc_LFE_ritardo_proprio', { type: 'Delay', parameters: { delay: r6(cfg.SubOwnDelayMs), unit: 'ms', subsample: false } }, [3]);
        sup.forEach((x, j) => { const n = RC[x.Ch];
          (x.Hp || []).forEach((c, i) => addF(`rc_supporto_${n}_passa_alto${i + 1}`, free(c), [NI + j]));
          const sf = x.Fir && o.supFirPath ? o.supFirPath(x.Ch) : null;
          if (sf) addF(`rc_supporto_${n}_mimo`, { type: 'Conv', parameters: { type: 'Wav', filename: sf } }, [NI + j]);
          if (x.DelayMs) addF(`rc_supporto_${n}_ritardo`, { type: 'Delay', parameters: { delay: r6(x.DelayMs), unit: 'ms', subsample: false } }, [NI + j]);
          addF(`rc_supporto_${n}_livello`, { type: 'Gain', parameters: { gain: r6(db(x.Gain)), inverted: x.Gain < 0, scale: 'dB' } }, [NI + j]); });
        mixers.rc_supporto_somma = { description: 'Bassi sommati nelle casse e nei sub in più / bass summed into speakers and extra subs', channels: { in: NI + sup.length, out: NI },
          mapping: Array.from({ length: NI }, (_, k) => ({ dest: k, sources: [...(k < 8 ? [{ channel: k, gain: 0, inverted: false }] : []), ...sup.map((x, j) => x.Ch === k ? { channel: NI + j, gain: 0, inverted: false } : null).filter(Boolean)] })).filter(m => m.sources.length) };
        pipeline.push({ type: 'Mixer', name: 'rc_supporto_somma' });
        chN = NI;
      }
      addSpk();
      // 5) modalità notte (compressore) e limitatore
      const mains = [...Array.from({ length: used }, (_, k) => k), ...(chN > 8 ? [...new Set([...sup.filter(x => x.Ch >= 8).map(x => x.Ch), ...(artSum ? artSum.pairs.filter(p => p.s >= 8).map(p => p.s) : [])])] : [])];
      if (cfg.Night) {
        processors.rc_notte = { type: 'Compressor', parameters: { channels: chN, attack: 0.01, release: 0.35, threshold: -32, factor: 4, makeup_gain: 0, monitor_channels: mains, process_channels: mains } };
        pipeline.push({ type: 'Processor', name: 'rc_notte' });
      }
      if (cfg.LimOn) addF('rc_limitatore', { type: 'Limiter', parameters: { soft_clip: false, clip_limit: cfg.LimCeilDb ?? -1 } }, mains);
    }
    else addSpk();
    // 6) canali RoomCurve -> ordine della scheda d'uscita; i sub in più sui canali scelti
    const route = new Array(nOut).fill(-1);
    // con PulseAudio/PipeWire via ALSA l'ordine è L R Ls Rs C LFE: le uscite dei sub in più restano quelle scelte (numerate L R C LFE Ls Rs)
    const outAt = d => o.pulse && d >= 2 && d <= 5 && nOut >= 6 ? [4, 5, 2, 3][d - 2] : d;
    for (let j = 0; j < nOut; j++) { const k = outOrd[j]; if (k >= 0 && k < used) route[j] = k; }
    if (chN > 8) for (const [d0, k] of cfg.SubOut || []) { const d = outAt(d0); if (d >= 0 && d < nOut) route[d] = k; }
    // misura di un sub in più (DSP in passante): il segnale LFE esce solo da quel sub
    if (cfg.Bypass && cfg.BypassSub >= 8) { const d0 = (cfg.SubOut || []).find(x => x[1] === cfg.BypassSub), d = d0 && [outAt(d0[0])]; if (d && d[0] < nOut) { for (let j = 0; j < nOut; j++) if (route[j] === 3) route[j] = -1; route[d[0]] = 3; } }
    const omap = route.map((k, j) => k >= 0 ? { dest: j, sources: [{ channel: k, gain: 0, inverted: false }] } : null).filter(Boolean);
    mixers.rc_uscita = { description: 'Canali RoomCurve -> uscita / RoomCurve channels -> output', channels: { in: chN, out: nOut }, mapping: omap };
    pipeline.push({ type: 'Mixer', name: 'rc_uscita' });

    const dev = d => { const x = { type: d.type, channels: d.channels }; if (d.device != null && d.device !== '') x.device = d.device; return x; };
    // PulseAudio/PipeWire: la scheda virtuale va con lo stesso orologio della scheda vera; ALSA Loopback si regola da solo;
    // CoreAudio (BlackHole) e Wasapi (VB-CABLE) hanno un orologio diverso: serve il ricampionatore
    const ownClock = o.capture.type !== 'Pulse' && o.capture.type !== 'Alsa';
    // Optical AC-3/PCM output is a fixed 48 kHz direct ALSA path: keep rate
    // adjust and the resampler active, like a device with its own clock.
    const ac3 = o.bitstream === 'ac3', pcmOpt = o.bitstream === 'pcm', direct = ac3 || pcmOpt;
    const devices = { samplerate: direct ? 48000 : (o.samplerate || 48000), chunksize: o.chunksize || 1024, enable_rate_adjust: direct || (o.capture.type !== 'Pulse' && !o.pulse), capture: dev(o.capture), playback: dev(o.playback) };
    if (direct || ownClock) devices.resampler = { type: 'AsyncSinc', profile: 'Balanced' };
    const out = { title: o.title || 'RoomCurve', description: 'RoomCurve ' + (o.version || '') + ' - ' + new Date().toISOString().slice(0, 10), devices, filters, mixers };
    if (Object.keys(processors).length) out.processors = processors;
    out.pipeline = pipeline;
    return out;
  }

  /* ---------- YAML leggibile (solo quello che serve qui) ---------- */
  function yStr(s) { return /^[A-Za-z0-9_.\/:,+()-][A-Za-z0-9_ .\/:,+()-]*$/.test(s) && !/^(true|false|null|yes|no|on|off|~)$/i.test(s) && isNaN(Number(s)) && !/[:]\s|\s$/.test(s) ? s : JSON.stringify(s); }
  function yScalar(v) { if (v === null || v === undefined) return 'null'; if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '0'; if (typeof v === 'boolean') return String(v); return yStr(String(v)); }
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  function yaml(v, ind) {
    ind = ind || '';
    if (Array.isArray(v)) {
      if (!v.length) return ' []';
      if (v.every(x => !isObj(x) && !Array.isArray(x))) return ' [' + v.map(yScalar).join(', ') + ']';
      return '\n' + v.map(x => { const s = yaml(x, ind + '  '); return ind + '- ' + s.replace(/^\n\s*/, ''); }).join('\n');
    }
    if (isObj(v)) {
      const ks = Object.keys(v).filter(k => v[k] !== undefined);
      if (!ks.length) return ' {}';
      return '\n' + ks.map(k => ind + yStr(k) + ':' + (isObj(v[k]) || Array.isArray(v[k]) ? yaml(v[k], ind + '  ') : ' ' + yScalar(v[k]))).join('\n');
    }
    return ' ' + yScalar(v);
  }
  function toYaml(obj, header) { return (header ? header.replace(/^/gm, '# ') + '\n' : '') + '---' + yaml(obj, '') + '\n'; }

  // WAV float 32 bit mono, per i FIR
  function wavF32(a, fs) {
    const n = a.length, b = new ArrayBuffer(44 + n * 4), v = new DataView(b), w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 3, true); v.setUint16(22, 1, true);
    v.setUint32(24, fs, true); v.setUint32(28, fs * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 32, true); w(36, 'data'); v.setUint32(40, n * 4, true);
    for (let i = 0; i < n; i++) v.setFloat32(44 + i * 4, a[i], true);
    return b;
  }

  // valori consigliati per ogni sistema
  const PRESETS = {
    linux: { capture: { type: 'Pulse', device: 'roomcurve.monitor' }, playback: { type: 'Pulse', device: '' }, inOrder: 'wav', outOrder: 'wav' },
    'linux-alsa': { capture: { type: 'Alsa', device: 'hw:Loopback,1,0' }, playback: { type: 'Alsa', device: 'hw:0,0' }, inOrder: 'alsa', outOrder: 'alsa' },
    mac: { capture: { type: 'CoreAudio', device: 'BlackHole 16ch' }, playback: { type: 'CoreAudio', device: '' }, inOrder: 'wav', outOrder: 'wav' },
    win: { capture: { type: 'Wasapi', device: 'CABLE Output (VB-Audio Virtual Cable)' }, playback: { type: 'Wasapi', device: '' }, inOrder: 'wav', outOrder: 'wav' }
  };

  /* Rilevamento All Channels automatico, stessa logica del motore Windows (Engine.cs DetectStereo):
     ingresso solo stereo da 2 s -> 'stereo' (matrice All Channels); film 5.1 su impianto 7.1 (posteriori muti
     da 2 s) -> 'fill' (posteriori = surround, stesso livello); altrimenti 'native' (canali com'erano).
     inp: picchi lineari [L R C LFE Ls Rs Lr Rr]; layoutCh: 6 o 8. Restituisce il modo e aggiorna state. */
  function detectAllChannels(state, inp, dtMs, layoutCh) {
    const front = Math.max(inp[0] || 0, inp[1] || 0);
    const mid = Math.max(inp[2] || 0, inp[3] || 0, inp[4] || 0, inp[5] || 0);
    const rear = Math.max(inp[6] || 0, inp[7] || 0);
    if (mid >= 1e-4 || rear >= 1e-4) state.stereoMs = 0;
    else if (front > 0.003 && mid < 1e-5 && rear < 1e-5) state.stereoMs = (state.stereoMs || 0) + dtMs;
    if (rear >= 1e-4) state.fillMs = 0;
    else if (layoutCh >= 8 && mid >= 1e-4 && rear < 1e-5) state.fillMs = (state.fillMs || 0) + dtMs;
    state.mode = state.stereoMs >= 2000 ? 'stereo' : state.fillMs >= 2000 ? 'fill' : 'native';
    return state.mode;
  }

  /* Normalize Downmix, come mpv: un ingresso solo stereo (L/R, gli altri canali muti) resta com'è;
     appena c'è un canale multicanale (centrale, LFE o surround) si usa la matrice normalizzata e ci si resta
     anche durante il silenzio e i passaggi di soli L/R; si torna stereo solo dopo 2 s di silenzio su tutti i
     canali seguiti da un ingresso solo L/R (niente salti a metà film o dopo una pausa).
     Like mpv: a stereo-only input (L/R, the other channels silent) stays as it is; as soon as a
     multichannel channel is active (centre, LFE or surround) the normalized matrix is used and stays
     through silence and L/R-only passages; it returns to stereo only after 2 s of all-channel silence
     followed by stereo-only input (no jumps in the middle of a film or after a pause). */
  function detectDownmixStereo(state, inp, dtMs) {
    const front = Math.max(inp[0] || 0, inp[1] || 0);
    const mid = Math.max(inp[2] || 0, inp[3] || 0, inp[4] || 0, inp[5] || 0, inp[6] || 0, inp[7] || 0);
    const any = Math.max(front, mid);
    if (any < 1e-5) { state.silentMs = Math.min(2000, (state.silentMs || 0) + dtMs); return state.stereo !== false; }
    const hadLongSilence = (state.silentMs || 0) >= 2000;
    state.silentMs = 0;
    if (mid >= 1e-4) state.stereo = false;
    else if (state.stereo === false && hadLongSilence && front >= 1e-4 && mid < 1e-5) state.stereo = true;
    return state.stereo !== false;
  }

  /* PulseAudio/PipeWire: CamillaDSP passa dal modulo ALSA «pulse» (app/pulse-linux.js), che mette ogni canale sulla sua cassa.
     Ordine dei canali di ALSA; blocchi da almeno 2048 campioni: con 1024 il computer molto carico poteva interrompere il suono.
     Solo il bridge Toslink attivo (o.bridge, opt-in esplicito) può scendere a 1024, tranne AC3: l'encoder a52 (frame
     libavcodec da 1536 campioni) con blocchi da 1024 va in underrun (Broken pipe) e richiede sempre almeno 2048.
     PulseAudio/PipeWire: CamillaDSP goes through the ALSA "pulse" plugin (app/pulse-linux.js), which maps every channel to
     its speaker. ALSA channel order; blocks of at least 2048 frames because 1024 could drop audio on a loaded machine.
     Only the explicitly enabled Toslink bridge (o.bridge) may drop to 1024, except AC3: the a52 encoder (1536-sample
     libavcodec frames) underruns with 1024 (Broken pipe) and always needs at least 2048. */
  function pulseOpts(o, map) {
    if (!o.capture.device) o.capture.device = 'roomcurve.monitor';
    if (!map) return o;
    const q = d => ({ type: 'Alsa', device: 'rc_pulse:DEV="' + String(d.device || '').replace(/["\\]/g, '') + '"', channels: d.channels, name: d.device });
    const minChunk = o.bridge ? 1024 : 2048;
    // Direct ALSA AC-3 output: rc_a52 encodes 6-channel PCM to IEC 61937.
    if (o.bitstream === 'ac3') {
      return Object.assign(o, { pulse: true, inOrder: 'alsa', outOrder: 'alsa', chunksize: Math.max(2048, o.chunksize || 0), capture: q(o.capture),
        playback: { type: 'Alsa', device: 'rc_a52', channels: 6, name: 'AC3 (ottica / optical)' } });
    }
    // Direct optical PCM: stereo only, used by automatic output when content is stereo.
    if (o.bitstream === 'pcm') {
      return Object.assign(o, { pulse: true, inOrder: 'alsa', outOrder: 'wav', chunksize: Math.max(minChunk, o.chunksize || 0), capture: q(o.capture),
        playback: { type: 'Alsa', device: 'rc_optical', channels: 2, name: 'PCM (ottica / optical)' } });
    }
    return Object.assign(o, { pulse: true, inOrder: 'alsa', outOrder: 'alsa', chunksize: Math.max(minChunk, o.chunksize || 0), capture: q(o.capture), playback: q(o.playback) });
  }

  const api = { build, pulseOpts, toYaml, wavF32, orderOf, PRESETS, PULSE_MAP, RC, detectAllChannels, detectDownmixStereo };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CinemaCamilla = api;
})(typeof window !== 'undefined' ? window : globalThis);
