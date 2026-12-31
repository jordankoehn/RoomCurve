/* RoomCurve - formule dei filtri e formato dei preset (nessun audio passa da qui).
   Il suono in tempo reale lo elabora il motore nativo (engine/*.cs su Windows) oppure CamillaDSP (app/camilla.js):
   questo file calcola i coefficienti dei biquad (una sola volta, qui) e il motore li usa così come arrivano.
   Le stesse formule servono ai grafici e alla calibrazione, così quello che vedi è quello che senti.
   Filter formulas and preset format only (no audio runs here): the real-time engines receive these coefficients as-is. */
(function (root) {
  const CH = 13;   // 8 canali (L R C LFE Ls Rs Lr Rr) + 5 sub in più (S2..S6)
  const db2 = d => Math.pow(10, (d || 0) / 20);
  const BW_DB = 20 * Math.log10(Math.SQRT1_2); // Q di Butterworth espresso in dB, come vuole Web Audio per passa-alto/basso
  const MAINS = [0, 1, 2, 4, 5, 6, 7];

  function defChannel() { return { gain: 0, delay: 0, inv: false, mute: false, solo: false, peq: [], fir: null, xo: null }; } // xo: incrocio del canale (null = generale, numero in Hz, 'large' = nessun taglio)
  function defPreset(name) {
    return {
      id: Math.random().toString(36).slice(2, 9), name: name || 'Predefinito',
      ch: Array.from({ length: CH }, defChannel),
      bm: { on: false, xover: 80, subGain: -10, lfeLpf: 120, lfeTrim: 10 },
      limiter: { on: false, ceil: -1, auto: false }, // limitatore e margine automatico spenti di serie per i nuovi profili; le scelte già salvate restano
      night: false, dialog: 0, dmNorm: false, upmix: 'off', listen: null
    };
  }
  function normPreset(p) {
    const d = defPreset(p && p.name);
    const o = { ...d, ...(p || {}) };
    o.bm = { ...d.bm, ...((p && p.bm) || {}) };
    o.limiter = { ...d.limiter, ...((p && p.limiter) || {}) }; if (p && p.limiter && p.limiter.auto === undefined) o.limiter.auto = true; // vecchio profilo salvato: il margine era acceso di serie, non cambiarlo
    o.listen = p && p.listen ? JSON.parse(JSON.stringify(p.listen)) : null;
    o.bassCoord = p && p.bassCoord ? JSON.parse(JSON.stringify(p.bassCoord)) : null;
    o.calChoice = p && p.calChoice ? JSON.parse(JSON.stringify(p.calChoice)) : null;
    o.ch = Array.from({ length: CH }, (_, k) => ({ ...defChannel(), ...(((p && p.ch) || [])[k] || {}) }));
    o.ch.forEach(c => { c.peq = Array.isArray(c.peq) ? c.peq.map(f => ({ on: f.on !== false, type: f.type || 'peaking', f: +f.f || 1000, g: +f.g || 0, q: +f.q || 1, ...(f.tone ? { tone: true } : {}) })) : [];
      c.geq = c.geq && Array.isArray(c.geq.b) ? { q: +c.geq.q || 3, b: c.geq.b.filter(x => Array.isArray(x) && x.length === 2).map(([f, g]) => [+f, +g]) } : null; });
    return o;
  }

  /* --- peaking "matched" (poli come il filtro analogico, zeri scelti per avere il guadagno giusto a 0 Hz, al centro e a Nyquist).
     La formula classica (RBJ, bilineare) stringe e deforma la campana sopra gli 8-10 kHz e cambia con la frequenza di campionamento;
     questa segue il filtro analogico fino quasi a Nyquist, così 44,1, 48 e 96 kHz suonano uguali. Sotto qualche kHz le due coincidono. */
  function matchedPeak(f, q, g, fs) {
    if (!(f > 0 && q > 0 && fs > 0) || !g || f >= fs * 0.49) return null;
    const A = Math.pow(10, g / 40), G2 = Math.pow(10, g / 10), w0 = 2 * Math.PI * f / fs;
    const z = 1 / (2 * q * A); // smorzamento dei poli: denominatore analogico s^2 + s/(A·Q) + 1
    const e = Math.exp(-z * w0), a2 = e * e;
    const a1 = z <= 1 ? -2 * e * Math.cos(w0 * Math.sqrt(1 - z * z)) : -2 * e * Math.cosh(w0 * Math.sqrt(z * z - 1));
    const A0 = (1 + a1 + a2) ** 2, A1 = (1 - a1 + a2) ** 2, A2 = -4 * a2;
    const T = W => { const x = W / w0, u = (1 - x * x) ** 2; return (u + (A * x / q) ** 2) / (u + (x / (A * q)) ** 2); }; // |H analogico|^2
    const p1 = Math.sin(w0 / 2) ** 2, p0 = 1 - p1, p2 = 4 * p0 * p1;
    const B0 = A0, B1 = A1 * T(Math.PI);
    const B2 = (G2 * (A0 * p0 + A1 * p1 + A2 * p2) - B0 * p0 - B1 * p1) / p2;
    const s0 = Math.sqrt(B0), s1 = Math.sqrt(B1), b1 = (s0 - s1) / 2, P = (s0 + s1) / 2, d = P * P + B2;
    if (!(d >= 0) || !isFinite(d)) return null;
    const b0 = (P + Math.sqrt(d)) / 2, b2 = P - b0;
    const c = [b0, b1, b2, 1, a1, a2];
    return c.every(isFinite) ? c : null;
  }

  /* --- risposta in frequenza dei filtri (per grafici e calcoli: è la stessa formula che usa il motore) --- */
  function biquadCoefs(type, f, q, g, fs) {
    const w0 = 2 * Math.PI * f / fs, cw = Math.cos(w0), sw = Math.sin(w0), A = Math.pow(10, g / 40);
    let b0, b1, b2, a0, a1, a2, al;
    switch (type) {
      case 'lowpass': al = sw / (2 * Math.pow(10, q / 20)); b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
      case 'highpass': al = sw / (2 * Math.pow(10, q / 20)); b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
      case 'peaking': { const m = matchedPeak(f, q, g, fs); if (m) return m; al = sw / (2 * q); b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A; break; }
      case 'notch': al = sw / (2 * q); b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
      // gli shelf semplici hanno il Q fisso (0,707) e ignorano quello scritto; «lowshelfq» e «highshelfq» lo usano (filtri importati)
      case 'lowshelf': case 'lowshelfq': { al = type === 'lowshelfq' ? sw / (2 * q) : sw / 2 * Math.SQRT2; const s = 2 * Math.sqrt(A) * al; b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s); a0 = (A + 1) + (A - 1) * cw + s; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s; break; }
      case 'highshelf': case 'highshelfq': { al = type === 'highshelfq' ? sw / (2 * q) : sw / 2 * Math.SQRT2; const s = 2 * Math.sqrt(A) * al; b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s); a0 = (A + 1) - (A - 1) * cw + s; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s; break; }
      default: return [1, 0, 0, 1, 0, 0];
    }
    return [b0 / a0, b1 / a0, b2 / a0, 1, a1 / a0, a2 / a0];
  }
  // risposta complessa [re, im] di un biquad alla frequenza fr
  function biquadH(c, fr, fs) {
    const w = 2 * Math.PI * fr / fs, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const nr = c[0] + c[1] * c1 + c[2] * c2, ni = -(c[1] * s1 + c[2] * s2);
    const dr = 1 + c[4] * c1 + c[5] * c2, di = -(c[4] * s1 + c[5] * s2);
    const den = dr * dr + di * di;
    return [(nr * dr + ni * di) / den, (ni * dr - nr * di) / den];
  }
  // risposta in dB di una lista di filtri PEQ alle frequenze date
  function peqResponse(peq, freqs, fs) {
    const cs = (peq || []).filter(f => f.on !== false).map(f => biquadCoefs(f.type, f.f, f.q, f.g, fs));
    return freqs.map(fr => { let re = 1, im = 0; for (const c of cs) { const [a, b] = biquadH(c, fr, fs); const r = re * a - im * b; im = re * b + im * a; re = r; } return 10 * Math.log10(re * re + im * im + 1e-30); });
  }

  // Import di file PEQ .txt: formato REW, Topping e AutoEq (stesso schema "Filter N: ON|OFF TIPO Fc ... Hz Gain ... dB Q ...")
  // più la riga "Preamp: -12,0 dB". Restituisce anche le righe con tipi non supportati, da mostrare all'utente.
  /* Regole di REW per quello che nel file non è scritto, le stesse di Equalizer APO (BiQuadFilterFactory.cpp, ricavate provando REW):
       · notch senza Q: 30 (stretto);
       · «LS 6dB», «HS 12dB»: la frequenza è quella d'angolo e la pendenza è x/12; qui si passa alla frequenza di centro e al Q;
       · «1.234»: separatore delle migliaia, REW usa quello della lingua del computer. Vale solo se letto come decimale starebbe
         sotto i 20 Hz: «22.201» può essere solo 22 Hz. */
  const NOTCH_Q = 30, Q_STD = 0.707, F_LOW = 20;
  function parseNum(x) {
    let s = String(x); const d = s.lastIndexOf('.'), c = s.lastIndexOf(',');
    if (d >= 0 && c >= 0) s = s.split(d > c ? ',' : '.').join('');   // ci sono tutti e due: quello a destra è il decimale
    return parseFloat(s.replace(',', '.'));
  }
  const parseFreq = (x, kilo) => { const v = parseNum(x), t = v * 1000; return kilo ? t : /^\d{1,3}[.,]\d{3}$/.test(x) && v < F_LOW ? t : v; };
  // pendenza S degli shelf -> Q (R. Bristow-Johnson, Audio EQ Cookbook)
  const slopeQ = (S, g) => { const A = Math.pow(10, g / 40); return 1 / Math.sqrt((A + 1 / A) * (1 / S - 1) + 2); };
  function parsePEQ(text) {
    const T = { PK: 'peaking', PEQ: 'peaking', LS: 'lowshelf', LSC: 'lowshelf', LSQ: 'lowshelf', HS: 'highshelf', HSC: 'highshelf', HSQ: 'highshelf', HP: 'highpass', HPQ: 'highpass', LP: 'lowpass', LPQ: 'lowpass', NO: 'notch' };
    const filters = [], skipped = []; let preamp = null;
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.replace(/(\d)[\u00A0\u202F](?=\d{3})/g, '$1');   // spazio delle migliaia
      const pa = /^\s*Preamp\s*:\s*([-+]?[\d.,]+)\s*dB/i.exec(line); if (pa) { preamp = parseNum(pa[1]); continue; }
      const h = /Filter\s*\d+\s*:\s*(ON|OFF)\s+(\S+)/i.exec(line); if (!h) continue;
      // REW scrive anche «LS 6dB», «HS 12dB», «Fc 1.000 Hz»/«Fc 1000Hz», «Gain -8,00 dB», «Q 4,000» oppure «BW Oct 0,333»
      const m = /Filter\s*\d+\s*:\s*(ON|OFF)\s+(\w+)(?:\s+([\d.,]+)\s*dB)?\s+Fc\s*([\d.,]+)\s*(k?)Hz(?:\s+Gain\s*([-+]?[\d.,]+)\s*dB)?(?:\s+(?:Q\s*([\d.,]+)|BW\s*(?:Oct\s*)?([\d.,]+)))?/i.exec(line);
      const ty = h[2].toUpperCase(), base = m && T[m[2].toUpperCase()], noWidth = base === 'peaking' && !(parseNum(m[7]) > 0 || parseNum(m[8]) > 0);
      if (!base || noWidth) { if (ty === 'NONE') continue; skipped.push({ line: line.trim(), type: ty }); continue; }
      const g = m[6] ? parseNum(m[6]) : 0, bell = base === 'lowshelf' || base === 'highshelf';
      let type = base, f = parseFreq(m[4], m[5]), q = Q_STD;
      if (m[7]) q = parseNum(m[7]); else if (m[8] && !bell) { const t = Math.pow(2, parseNum(m[8])); q = Math.sqrt(t) / (t - 1); } else if (base === 'notch') q = NOTCH_Q;
      if (bell) {
        const S = m[3] ? parseNum(m[3]) / 12 : 0;
        if (S > 0) { q = slopeQ(S, g); if (!/C$/i.test(m[2])) f *= Math.pow(10, (base === 'lowshelf' ? 1 : -1) * Math.abs(g) / 80 / S); }
        if (Math.abs(q - Q_STD) > 0.01) type = base + 'q';   // gli shelf senza Q restano quelli di sempre
      }
      if (type === 'highpass' || type === 'lowpass') q = 20 * Math.log10(q);
      filters.push({ on: m[1].toUpperCase() === 'ON', type, f, g, q });
    }
    return { filters, preamp, skipped };
  }

  /* --- EQ a terzi d'ottava calcolata con il rumore rosa (RTA): una campana per banda, sopra ai filtri del canale --- */
  function geqFilters(c) { return c && c.geq ? c.geq.b.filter(([, g]) => Math.abs(g) >= 0.05).map(([f, g]) => ({ on: true, type: 'peaking', f, g, q: c.geq.q || 3 })) : []; }
  function allPeq(c) { return (c.peq || []).concat(geqFilters(c)); }

  /* --- configurazione per il motore audio (Windows: engine/*.cs, oppure CamillaDSP: camilla.js) ---
     p: preset; o: {layout:'2.0'|'2.1'|'5.1'|'7.1', fs, dspOn, vol, mute, bypass, firB64:[8] (Float32 in base64 o null)} */
  const LAYOUTS = { '2.0': [0, 1], '2.1': [0, 1, 3], '5.1': [0, 1, 2, 3, 4, 5], '7.1': [0, 1, 2, 3, 4, 5, 6, 7] };
  const lr4 = (t, f, fs) => { const c = biquadCoefs(t, f, BW_DB, 0, fs); return [c, c.slice()]; };
  // upStyle: 'full' centrale + ambienza, 'center' solo centrale (voce davanti), 'amb' solo ambienza nei surround
  /* p.suono = 2: calibrazione salvata dalla 3.20.0 in poi. Le tre correzioni che agiscono mentre si ascolta (LFE e All Channels in 2.0/2.1,
     margine sui filtri stretti, Notte a coppie) valgono solo lì. Una calibrazione salvata prima suona identica finché non la si salva di nuovo. */
  const nuovo = p => p.suono === 2;
  function matrices(n7, lay, upStyle, prima, dialogDb) {
    const I = () => Array.from({ length: 8 }, () => new Array(8).fill(0));
    if (lay === '2.0' || lay === '2.1') {
      // riduzione a stereo (come i lettori: centrale e surround a -3 dB sui due lati), poi tutto a -3 dB per non saturare
      const pass = I(), g = Math.SQRT1_2, cm = g * g * Math.pow(10, (dialogDb || 0) / 20);
      pass[0][0] = g; pass[1][1] = g; pass[0][2] = pass[1][2] = cm; pass[0][4] = pass[1][5] = g * g; pass[0][6] = pass[1][7] = g * 0.5;
      if (lay === '2.1') pass[3][3] = prima ? 1 : g; else {   // anche l'LFE scende come le casse: a 0 dB i bassi dei film erano 3 dB troppo forti
        pass[0][3] = pass[1][3] = g * 0.5; }
      // All Channels qui non aggiunge casse: stessa matrice, così il passaggio automatico non alza la musica di 3 dB dopo 2 secondi
      if (prima) { const up = I(); up[0][0] = 1; up[1][1] = 1; if (lay === '2.1') up[3][3] = 1; return { pass, up, fill: pass }; }
      return { pass, up: pass.map(r => r.slice()), fill: pass };
    }
    const pass = I(); for (let k = 0; k < (n7 ? 8 : 6); k++) pass[k][k] = 1;
    if (!n7) { pass[4][6] = Math.SQRT1_2; pass[5][7] = Math.SQRT1_2; }
    // All Channels (Alessandro 2026-12-21): non è un vero 5.1, lo stereo suona su tutte le casse allo stesso livello.
    // L va a L, Ls, Lr; R va a R, Rs, Rr, tutti a 0 dB. Il centrale prende 0,595*(L+R): con (L+R)/2 la voce mono
    // era uguale ai frontali ma lo stereo largo (scorrelato) stava 3 dB sotto; con (L+R)/radice(2) lo stereo largo
    // era uguale ma la voce stava 3 dB sopra e saturava. 0,595 divide l'errore: voce +1,5 dB, stereo largo -1,5 dB
    // (misurato con segnali di prova); il picco possibile +1,5 dB lo copre il margine automatico (headroomDb).
    // Il sub resta fuori: riceve i bassi dalla gestione dei bassi, come ora. Stessa matrice su Windows, Mac e Linux.
    const up = I();
    up[0][0] = 1; up[1][1] = 1; up[2][0] = up[2][1] = 0.595; up[4][0] = 1; up[5][1] = 1;
    if (n7) { up[6][0] = 1; up[7][1] = 1; }
    // film 5.1 su impianto 7.1: i canali nativi restano com'erano a 0 dB e i posteriori, che sarebbero muti,
    // ricevono i surround del loro lato allo stesso livello (All Channels anche per il 5.1, non solo stereo)
    const fill = I(); for (let k = 0; k < (n7 ? 8 : 6); k++) fill[k][k] = 1;
    if (n7) { fill[6][6] = 0; fill[7][7] = 0; fill[6][4] = 1; fill[7][5] = 1; }
    else { fill[4][6] = Math.SQRT1_2; fill[5][7] = Math.SQRT1_2; }
    return { pass, up, fill };
  }
  // sub in più del preset: [{ch: 8.., out: canale della scheda (da 0), gainDb, delayMs, inv}]
  function subsOf(p) { const s = p && p.subs; if (!s || !(s.n > 1)) return []; return (s.list || []).slice(0, s.n - 1).map((x, j) => ({ ch: 8 + j, out: +x.out, gainDb: +x.gainDb || 0, delayMs: +x.delayMs || 0, inv: !!x.inv })).filter(x => x.out >= 0); }
  // filtri dei bassi coordinati dei bassi: salvati con i FIR del preset all'indice 16 + canale (casse di supporto 0..7, sub in più 8..12)
  const supFir = (o, k, p) => (p && p.bassMimo && o.firB64 && o.firB64[16 + k]) || null;
  /* o.spkB64[k]: filtro della «Correzione della cassa» (app/speakerfir.js) in base64, separato dal FIR della stanza: resta anche in passante
     (misura e «Prima»), perché fa parte della cassa. Senza filtro il campo non c'è e la configurazione è quella di sempre. */
  // Per-preset playback cut. Test levels are normalized out of the IR,
  // and are never a second multiplier on the solver's gain.
  function subTrimDb(p, k, out) {
    const t = p.subTrim && p.subTrim[k];
    return t && t.out === out && Number.isFinite(t.db) ? Math.max(-20, Math.min(0, t.db)) : 0;
  }
  function engineConfig(p, o) {
    p = normPreset(p); o = o || {};
    const fs = o.fs || 48000, lay = o.layout || '5.1', n7 = lay === '7.1', CL = LAYOUTS[lay] || LAYOUTS['5.1'];
    const { pass, up, fill } = matrices(n7, lay, p.upStyle || 'full', !nuovo(p), p.calib && !nuovo(p) ? 0 : p.dialog || 0);   // a calibration saved before 3.20.0 keeps sounding the same: no centre boost in the fold
    // senza subwoofer: il canale LFE (+10 dB come da standard) va a tutte le casse, divise in modo che la somma in stanza resti giusta,
    // e le casse restano a gamma intera (niente gestione dei bassi)
    const noSub = !!p.noSub && CL.includes(3);
    if (noSub) { const M = CL.filter(k => k !== 3), sc = lay.startsWith('2') ? Math.SQRT1_2 : 1, g = sc * Math.pow(10, (10 - 20 * Math.log10(M.length)) / 20);
      // l'LFE va a tutte le casse in ogni matrice: prima con All Channels acceso spariva del tutto senza sub
      for (const Mx of [pass, up, fill]) { for (const k of M) Mx[k][3] = g; for (let j = 0; j < 8; j++) Mx[3][j] = 0; } }
    // Normalize volume on downmix like mpv/FFmpeg swresample: scale the whole fold uniformly (L/R included),
    // after the LFE has reached its final coefficient, so every ratio (centre/front, LFE/front) stays chosen.
    // DmNorm is the scale factor so the engines can use the untouched matrices when the source is plain stereo.
    let dmNorm = 1;
    if (p.dmNorm && lay.startsWith('2')) {
      dmNorm = Math.max(...pass.map(r => r.reduce((s, v) => s + Math.abs(v), 0)));
      if (dmNorm > 1) for (const Mx of new Set([pass, up, fill])) for (const r of Mx) for (let j = 0; j < 8; j++) r[j] /= dmNorm;
      else dmNorm = 1;
    }
    // calibrazioni dalla 3.21.0 (p.tetto), impianti stereo: L e R escono a livello pieno, come senza correzione. I 3 dB di margine per i film a più canali
    // riportati su due casse restano, ma come volume massimo (outVol in app.js) e non come abbassamento fisso: con la musica la correzione suonava 3 dB più piano
    if (p.tetto === true && lay.startsWith('2')) for (const Mx of new Set([pass, up, fill])) for (const r of Mx) for (let j = 0; j < 8; j++) r[j] *= Math.SQRT2;
    const anySolo = p.ch.some((c, k) => CL.includes(k) && c.solo), coef = (t, f, q, g) => biquadCoefs(t, f, q, g || 0, fs);
    const ch = p.ch.map((c, k) => {
      let g = Math.pow(10, (c.gain + (k === 2 ? (p.dialog || 0) : 0)) / 20) * (c.inv ? -1 : 1);
      if (c.mute || (anySolo && !c.solo) || !CL.includes(k) || (noSub && k === 3)) g = 0;
      const xo = k === 3 ? null : c.xo, hasX = typeof xo === 'number' && xo >= 20;
      return { Gain: g, DelayMs: +c.delay || 0, Peq: allPeq(c).filter(f => f.on !== false).map(f => coef(f.type, f.f, f.q, f.g)), Fir: o.firB64 && o.firB64[k] ? o.firB64[k] : null,
        BmHp: hasX ? lr4('highpass', xo, fs) : null, BmLp: hasX ? lr4('lowpass', xo, fs) : null, Large: xo === 'large',
        ...(o.spkB64 && o.spkB64[k] && k !== 3 && CL.includes(k) ? { Spk: o.spkB64[k] } : {}) };
    });
    // bassi per canale (solo motore di Windows, stessa frequenza della calibrazione): i bassi di ogni canale escono dalle casse scelte
    // con i loro filtri; tutto il resto aspetta la stessa latenza, e i sub non prendono più la somma dei bassi
    const A = p.artch, artOn = o.art && A && A.taps && A.fs === fs && p.bm && p.bm.on && !noSub && lay !== '2.0' && !o.bypassSub;
    if (artOn) for (let k = 0; k < 8; k++) ch[k].DelayMs += A.latMs;
    const art = artOn ? { Dec: A.dec, Taps: Array.from({ length: 8 }, (_, j) => A.taps[j] ? Array.from({ length: 13 }, (_, s) => A.taps[j][s] ? Array.from(A.taps[j][s]) : null) : null),
      Pre: (p.ch[0] && p.ch[0].peq || []).filter(f => f.tone && f.on !== false && f.type === 'lowshelf').map(f => coef(f.type, f.f, f.q, f.g)) } : null;
    const cfg = { Art: art, Layout: n7 ? 8 : 6, Bypass: o.dspOn === false || !!o.bypass, ...(o.measuring ? { Measuring: true } : {}), Upmix: p.upmix || 'off', ...(dmNorm > 1 ? { DmNorm: dmNorm } : {}), MatPass: pass, MatUp: up, MatFill: fill, UpStyle: p.upStyle || 'full', UpAdaptive: false, UpPost: [], UpPostDelayMs: 0, UpDelayMs: [0, 0, 0, 0, 0, 0, 0, 0]   // All Channels: niente filtri o ritardi sui surround, livelli tutti uguali
      ,BmOn: !!p.bm.on && lay !== '2.0' && !noSub, BmHp: lr4('highpass', p.bm.xover, fs), BmLp: lr4('lowpass', p.bm.xover, fs), BmLfe: lr4('lowpass', p.bm.lfeLpf, fs), BmSubGain: Math.pow(10, p.bm.subGain / 20),
      Ch: ch.map((c, k) => k < 8 ? c : { Gain: 1, DelayMs: 0, Peq: [], Fir: null, BmHp: null, BmLp: null, Large: true }),
      Sup: artOn ? [] : [...(Array.isArray(p.bassSup) && lay !== '2.0' ? p.bassSup : []).filter(x => x && CL.includes(x.ch) && x.ch !== 3 && ch[x.ch].Gain !== 0 && ch[3].Gain !== 0)
        .map(x => supFir(o, x.ch, p) ? { Ch: x.ch, Gain: 1, DelayMs: 0, Hp: [biquadCoefs('highpass', +x.hp || 40, BW_DB, 0, fs)], Fir: supFir(o, x.ch, p) }
          : ({ Ch: x.ch, Gain: Math.pow(10, (+x.gainDb || 0) / 20) * (x.inv ? -1 : 1), DelayMs: +x.delayMs || 0, Hp: [biquadCoefs('highpass', +x.hp || 40, BW_DB, 0, fs)] })),
        // sub in più: ricevono l'uscita del sub principale (già corretta) con livello, ritardo e polarità propri
        ...subsOf(p).filter(x => ch[3].Gain !== 0).map(x => supFir(o, x.ch, p) ? { Ch: x.ch, Gain: 1, DelayMs: 0, Hp: [], Fir: supFir(o, x.ch, p) }
          : ({ Ch: x.ch, Gain: Math.pow(10, (+x.gainDb || 0) / 20) * (x.inv ? -1 : 1), DelayMs: +x.delayMs || 0, Hp: [] }))],
      SubOut: o.subOut || subsOf(p).map(x => [x.out, x.ch]), BypassSub: o.bypassSub || 0, SubOwnDelayMs: artOn ? 0 : +p.subOwn || 0,
      Night: !!p.night, ...(p.night && !nuovo(p) ? { NightOwn: true } : {}), LimOn: !!(p.limiter && p.limiter.on === true), LimCeilDb: p.limiter ? +p.limiter.ceil || -1 : -1, MasterDb: o.vol || 0, Mute: !!o.mute,
      ...(o.lip > 0 && !o.measuring ? { LipMs: Math.min(500, +o.lip) } : {}) };   // ritardo audio generale (sincronia labiale): non è un ritardo delle casse e in misura non c'è mai
    if (!cfg.Bypass && p.subTrim) for (const { ch: k, out } of subsOf(p)) {
      const db = subTrimDb(p, k, out);
      if (!db) continue;
      const scale = Math.pow(10, db / 20);
      if (art) {
        // Taps above are private copies. Never mutate a saved filter.
        for (const row of art.Taps) if (row && row[k]) row[k] = row[k].map(x => x * scale);
      } else {
        const send = cfg.Sup.find(s => s.Ch === k);
        if (send) send.Gain *= scale;
      }
    }
    return cfg;
  }

  /* --- bassi per canale ---
     Ogni canale porta i suoi bassi (sotto l'incrocio) non solo al sub ma a tutte le casse scelte, ciascuna con un suo filtro:
     i filtri sono calcolati sulle misure di tutti i punti perché ogni canale arrivi uguale in tutti i posti, con meno rimbombo.
     Si lavora a frequenza ridotta (48 kHz / 32 = 1500 Hz): filtri lunghi ma poco calcolo. Il motore di Windows usa ArtProc
     (engine/Dsp.cs, uguale a questo); il resto dell'audio viene ritardato della stessa latenza perché tutto resti allineato. */
  const ART_DEC = fs => fs >= 88200 ? 64 : 32;
  function artAa(dec) {   // passa-basso a fase lineare per scendere e risalire di frequenza: piatto fino a ~300 Hz a 48 kHz
    const L = 8 * dec + 1, M = (L - 1) / 2, fc = 0.5 / dec, beta = 7, I0 = x => { let s = 1, t = 1; for (let k = 1; k < 30; k++) { t *= (x / 2 / k) * (x / 2 / k); s += t; } return s; };
    const h = new Float64Array(L); let sum = 0;
    for (let n = 0; n < L; n++) { const x = n - M, sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x), r = x / M; h[n] = sinc * I0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / I0(beta); sum += h[n]; }
    for (let n = 0; n < L; n++) h[n] /= sum; return h;
  }
  // stesso algoritmo del motore: ingressi [sorgente][campioni] (già passati nel passa-basso dell'incrocio) -> uscite [cassa][campioni]
  function ArtProc(dec, taps, nOut) {
    const aa = artAa(dec), La = aa.length, Q = Math.ceil(La / dec) + 1, src = Object.keys(taps).map(Number);
    const T = Math.max(1, ...src.flatMap(j => Object.values(taps[j]).map(t => t.length)));
    const xr = {}, hd = {}; for (const j of src) { xr[j] = new Float64Array(La); hd[j] = new Float64Array(T); }
    const ud = Array.from({ length: nOut }, () => new Float64Array(Q)); let w = 0, ph = dec - 1, hw = 0, uw = 0;
    this.latency = La - 1;
    this.process = (inp, n) => {
      const out = Array.from({ length: nOut }, () => new Float64Array(n));
      for (let i = 0; i < n; i++) {
        for (const j of src) xr[j][w] = inp[j] ? inp[j][i] : 0;
        if (++ph === dec) {
          ph = 0; hw = (hw + 1) % T; uw = (uw + 1) % Q;
          for (const j of src) { let d = 0; for (let m = 0; m < La; m++) d += aa[m] * xr[j][(w - m + La) % La]; hd[j][hw] = d; }
          for (let s = 0; s < nOut; s++) { let u = 0; for (const j of src) { const t = taps[j][s]; if (!t) continue; for (let q = 0; q < t.length; q++) u += t[q] * hd[j][(hw - q + T) % T]; } ud[s][uw] = u; }
        }
        for (let s = 0; s < nOut; s++) { let y = 0; for (let q = 0, m = ph; m < La; q++, m += dec) y += aa[m] * ud[s][(uw - q + Q) % Q]; out[s][i] = y * dec; }
        w = (w + 1) % La;
      }
      return out;
    };
  }

  // per CamillaDSP (non cambia frequenza al suo interno): lo stesso filtro a piena frequenza, con lo stesso ritardo del motore (La-1)
  function artFullFir(t, dec) {
    const aa = artAa(dec), La = aa.length, h = (La - 1) / 2, out = new Float32Array(h + t.length * dec + La);
    for (let q = 0; q < t.length; q++) { const v = t[q]; if (!v) continue; const b = h + q * dec; for (let m = 0; m < La; m++) out[b + m] += v * aa[m]; }
    return out;
  }

  /* livello in dB di un FIR a ogni frequenza chiesta (somma esatta, senza griglia FFT): serve a disegnare quello che il filtro fa davvero */
  const firRc = new WeakMap();
  function firResponse(h, freqs, fs) {
    const c = firRc.get(h); if (c && c.fs === fs && c.freqs === freqs) return c.v;
    const v = freqs.map(f => {
      const w = 2 * Math.PI * f / fs, cr = Math.cos(w), ci = -Math.sin(w); let re = 0, im = 0;
      for (let n = h.length - 1; n >= 0; n--) { const t = re * cr - im * ci + h[n]; im = re * ci + im * cr; re = t; }
      return 10 * Math.log10(re * re + im * im + 1e-30);
    });
    firRc.set(h, { fs, freqs, v }); return v;
  }

  /* --- margine automatico contro la saturazione (headroom) ---
     Somma per ogni cassa livello + EQ + FIR (+ dialoghi sul centrale) e trova il punto più alto sopra 0 dB: il volume generale
     scende di quanto serve perché un segnale a 0 dBFS non saturi mai, prima ancora del limitatore. Si calcola sul profilo completo
     (anche con "Prima" acceso), così il confronto Prima/Dopo resta alla pari. Non conta la somma dei bassi reindirizzati al sub. */
  const HR_F = []; for (let f = 20; f <= 20001; f *= Math.pow(2, 1 / 24)) HR_F.push(f);   // prima 1/6 d'ottava: un picco stretto in mezzo sfuggiva
  const HR_1 = []; for (let f = 20; f <= 20001; f *= Math.pow(2, 1 / 6)) HR_1.push(f);
  const firPk = new WeakMap(), firPk1 = new WeakMap();
  // com'era fino alla 3.19.0, per le calibrazioni salvate allora
  function firPeak1(h, fs) {
    let v = firPk1.get(h); if (v) return v;
    v = HR_1.map(f => { const w = 2 * Math.PI * f / fs; let re = 0, im = 0; for (let n = 0; n < h.length; n++) { const x = h[n]; if (x) { re += x * Math.cos(w * n); im -= x * Math.sin(w * n); } } return 10 * Math.log10(re * re + im * im + 1e-30); });
    firPk1.set(h, v); return v;
  }
  // livello del FIR alle frequenze F: calcolato una volta sola su HR_F, poi letto in mezzo
  function firPeakDb(h, fs, F) {
    if (!h || !h.length) return null; if (F === HR_1) return firPeak1(h, fs); let c = firPk.get(h);
    if (!c || c.fs !== fs) {
      c = { fs, v: HR_F.map(f => { const w = 2 * Math.PI * f / fs, cr = Math.cos(w), ci = -Math.sin(w); let re = 0, im = 0; for (let n = h.length - 1; n >= 0; n--) { const t = re * cr - im * ci + h[n]; im = re * ci + im * cr; re = t; } return 10 * Math.log10(re * re + im * im + 1e-30); }) };
      firPk.set(h, c);
    }
    return F.map(f => { const x = Math.min(HR_F.length - 1, Math.max(0, 24 * Math.log2(f / HR_F[0]))), i = Math.min(HR_F.length - 2, Math.floor(x)); return c.v[i] + (c.v[i + 1] - c.v[i]) * (x - i); });
  }
  function headroomDb(p, o) {
    p = normPreset(p); o = o || {};
    const safe = p.safeBoost === true;   // slot con «Aumento fino a 12 dB»: margine sempre acceso, senza tetto e con il sub
    if (!safe && (!p.limiter || p.limiter.auto !== true)) return 0;
    const fs = o.fs || 48000, CL = LAYOUTS[o.layout || '5.1'] || LAYOUTS['5.1'], anySolo = p.ch.some((c, k) => CL.includes(k) && c.solo);
    // le campane strette possono avere la cima fra due punti della griglia: si aggiunge il centro di ogni filtro
    const F = !nuovo(p) ? HR_1 : [...new Set([...HR_F, ...p.ch.flatMap(c => allPeq(c).filter(f => f.on !== false).map(f => +f.f)).filter(f => f >= 20 && f <= 20000)])].sort((a, b) => a - b);
    let top = 0;
    for (const k of CL) {
      // solo le casse principali: il sub spesso ha un livello alto voluto dalla curva (+10 dB) e il suo limitatore basta;
      // contarlo abbasserebbe di 10 dB tutte le altre casse
      const c = p.ch[k]; if (k === 3 || !c || c.mute || (anySolo && !c.solo)) continue;
      // All Channels: il centrale somma 0,595*L+0,595*R, picco possibile +1,5 dB sopra l'ingresso: il margine lo copre
      const g = (+c.gain || 0) + (k === 2 ? (+p.dialog || 0) + ((p.upmix === 'auto' || p.upmix === 'on') && CL.length >= 6 ? 20 * Math.log10(1.19) : 0) : 0), eq = peqResponse(allPeq(c), F, fs), fr = o.fir && o.fir[k] ? firPeakDb(o.fir[k], fs, F) : null;
      for (let i = 0; i < F.length; i++) top = Math.max(top, g + eq[i] + (fr ? fr[i] : 0));
    }
    if (!safe) return Math.min(HR_MAX, Math.ceil(top * 2) / 2);
    // il sub: quanto alzano i suoi filtri, e il livello con cui riceve i bassi delle casse. Il +10 dB del canale LFE resta fuori: è lo standard
    // dei film e c'era già prima (contarlo abbasserebbe tutto di 10 dB anche senza aumenti)
    const s = p.ch[3];
    if (CL.includes(3) && !p.noSub && s && !s.mute && (!anySolo || s.solo)) {
      const eq = peqResponse(allPeq(s), F, fs), fr = o.fir && o.fir[3] ? firPeakDb(o.fir[3], fs, F) : null, lv = p.bm && p.bm.on ? Math.max(0, (+s.gain || 0) + (+p.bm.subGain || 0)) : 0, more = Math.max(0, ...subsOf(p).map(x => x.gainDb));
      for (let i = 0; i < F.length; i++) top = Math.max(top, lv + more + eq[i] + (fr ? fr[i] : 0));
      // bassi coordinati: alla cassa d'aiuto arrivano i suoi suoni e, sommato, il sub già corretto (qui nel caso peggiore: tutto in fase)
      const db = l => F.map(f => l.reduce((t, c) => { const h = biquadH(c, f, fs); return t + 10 * Math.log10(h[0] * h[0] + h[1] * h[1] + 1e-30); }, 0)), lin = v => Math.pow(10, v / 20);
      if (p.bm && p.bm.on && !p.artch) for (const x of p.bassSup || []) {
        const c = p.ch[x.ch]; if (!x || !CL.includes(x.ch) || x.ch === 3 || !c || c.mute) continue;
        const xo = c.xo === 'large' ? null : typeof c.xo === 'number' && c.xo >= 20 ? c.xo : p.bm.xover, hp = xo ? db(lr4('highpass', xo, fs)) : F.map(() => 0), lp = xo ? db(lr4('lowpass', xo, fs)) : F.map(() => -300);
        const own = peqResponse(allPeq(c), F, fs), ff = o.fir && o.fir[x.ch] ? firPeakDb(o.fir[x.ch], fs, F) : null, sf = p.bassMimo && o.fir && o.fir[16 + x.ch] ? firPeakDb(o.fir[16 + x.ch], fs, F) : null, prot = db([biquadCoefs('highpass', +x.hp || 40, BW_DB, 0, fs)]);
        for (let i = 0; i < F.length; i++) top = Math.max(top, 20 * Math.log10(lin((+c.gain || 0) + own[i] + (ff ? ff[i] : 0) + hp[i]) + lin((+s.gain || 0) + (+p.bm.subGain || 0) + eq[i] + (fr ? fr[i] : 0) + lp[i] + prot[i] + (sf ? sf[i] : (+x.gainDb || 0)))));
      }
      // bassi per canale: i filtri veri di ogni canale verso ogni cassa (tolto l'LFE, come sopra)
      const A = p.artch; if (A && A.taps && A.fs === fs && p.bm && p.bm.on) for (let j = 0; j < 8; j++) if (j !== 3 && A.taps[j]) for (const t of Object.values(A.taps[j])) if (t && t.length) { const w = (nuovo(p) ? HR_F : HR_1).filter(f => f <= 200).map(f => { const a = 2 * Math.PI * f * A.dec / fs; let re = 0, im = 0; for (let n = 0; n < t.length; n++) { re += t[n] * Math.cos(a * n); im -= t[n] * Math.sin(a * n); } return 10 * Math.log10(re * re + im * im + 1e-30); }); top = Math.max(top, ...w); }
    }
    return Math.ceil(top * 2 - 1e-6) / 2;
  }
  const HR_MAX = 6;   // oltre, i picchi rari li prende il limitatore: abbassare di più fa sembrare tutto spento

  /* --- ricampionatore a sinc finestrata (Kaiser): lo stesso del motore di Windows (engine/Dsp.cs, SincResampler) ---
     2H coefficienti, tabella di PH posizioni con interpolazione lineare tra due vicine; piatto entro 0,02 dB fino a 20 kHz. */
  const SR_H = 64, SR_PH = 512, SR_BETA = 9.0, SR_KEEP = 0.95, srCache = {};
  function sincResampler(ratio) {   // ratio = frequenza d'ingresso / frequenza d'uscita
    const key = ratio.toFixed(9); if (srCache[key]) return srCache[key];
    const I0 = x => { let s = 1, t = 1; for (let k = 1; k < 40; k++) { t *= (x / 2 / k) * (x / 2 / k); s += t; } return s; };
    const H = SR_H, PH = SR_PH, W = 2 * H, fc = 0.5 * Math.min(1, 1 / ratio) * SR_KEEP, tab = new Float64Array((PH + 1) * W), ib = I0(SR_BETA);
    for (let p = 0; p <= PH; p++) {
      const t = p / PH; let sum = 0;
      for (let j = 0; j < W; j++) {
        const x = (j - (H - 1)) - t, s = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x), r = x / H;
        const v = s * (Math.abs(r) >= 1 ? 0 : I0(SR_BETA * Math.sqrt(1 - r * r)) / ib); tab[p * W + j] = v; sum += v;
      }
      for (let j = 0; j < W; j++) tab[p * W + j] /= sum;
    }
    const K = new Float64Array(W);
    const R = { H, PH, K,
      kernel(t) { const q = t * PH; let p = Math.floor(q); if (p >= PH) p = PH - 1; if (p < 0) p = 0; const f = q - p, a = p * W, b = a + W; for (let j = 0; j < W; j++) K[j] = tab[a + j] * (1 - f) + tab[b + j] * f; return K; },
      at(x, pos) { const i0 = Math.floor(pos); R.kernel(pos - i0); const s0 = i0 - H + 1; let y = 0; for (let j = 0; j < W; j++) { const i = s0 + j; if (i >= 0 && i < x.length) y += K[j] * x[i]; } return y; } };
    return (srCache[key] = R);
  }
  /* risposta all'impulso misurata a fs1 portata a fs2 (sinc con filtro anti-aliasing). Il fattore fs1/fs2 conserva il livello:
     la risposta in frequenza è la somma dei campioni, e a frequenza doppia i campioni sono il doppio. */
  function resampleIr(x, fs1, fs2) {
    if (fs1 === fs2) return x;
    const r = fs1 / fs2, n = Math.floor(x.length / r), y = new Float32Array(n), R = sincResampler(r);
    for (let i = 0; i < n; i++) y[i] = R.at(x, i * r) * r;
    return y;
  }
  function fftIP(re, im, inv) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) { const a = (inv ? 2 : -2) * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a), h = len >> 1;
      for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < h; k++) { const p = i + k, q = p + h, xr = re[q] * cr - im[q] * ci, xi = re[q] * ci + im[q] * cr; re[q] = re[p] - xr; im[q] = im[p] - xi; re[p] += xr; im[p] += xi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } } }
    if (inv) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
  const p2 = n => { let p = 1; while (p < n) p <<= 1; return p; };
  /* FIR calcolato a fs1 portato a fs2 (es. calibrazione a 48 kHz, scheda a 96 kHz): stessa risposta in frequenza.
     Senza questo un FIR usato alla frequenza sbagliata sposta tutta la correzione (a 96 kHz un taglio a 50 Hz finirebbe a 100 Hz).
     - FIR a fase minima (parte subito, come quelli della calibrazione «FIR»): si rifà a fase minima dalla stessa risposta in
       ampiezza alla nuova frequenza, così resta senza ritardo e senza pre-ringing (con un semplice ricampionamento il suo inizio
       verrebbe tagliato e perderebbe fino a 2,5 dB).
     - FIR che partono più tardi (fase mista, bassi coordinati): ricampionamento a sinc, che conserva anche la fase e il ritardo. */
  const firRsCache = new WeakMap();
  function resampleFir(h, fs1, fs2) {
    if (!h || !fs1 || !fs2 || fs1 === fs2) return h;
    let c = firRsCache.get(h); const key = fs1 + '>' + fs2; if (c && c[key]) return c[key];
    const r = fs1 / fs2, n = Math.ceil(h.length / r); let o;
    let pk = 0, pm = 0; for (let i = 0; i < h.length; i++) { const a = Math.abs(h[i]); if (a > pm) { pm = a; pk = i; } }
    if (pk > SR_H * 2) {
      const R = sincResampler(r); o = new Float32Array(n);
      for (let i = 0; i < n; i++) o[i] = R.at(h, i * r) * r;
    } else {
      const N1 = 4 * p2(h.length), re = new Float64Array(N1), im = new Float64Array(N1); re.set(h); fftIP(re, im);
      const lm = new Float64Array(N1 / 2 + 1); for (let k = 0; k <= N1 / 2; k++) lm[k] = Math.log(Math.hypot(re[k], im[k]) + 1e-12);
      const N2 = 4 * p2(n), cr = new Float64Array(N2), ci = new Float64Array(N2), top = Math.min(fs1, fs2) / 2 * 0.98;
      for (let k = 0; k <= N2 / 2; k++) { const f = Math.min(k * fs2 / N2, top), x = f / fs1 * N1, a = Math.floor(x), t = x - a; cr[k] = lm[a] * (1 - t) + lm[Math.min(N1 / 2, a + 1)] * t; if (k > 0 && k < N2 / 2) cr[N2 - k] = cr[k]; }
      fftIP(cr, ci, true); for (let q = 1; q < N2 / 2; q++) { cr[q] *= 2; ci[q] *= 2; } for (let q = N2 / 2 + 1; q < N2; q++) { cr[q] = 0; ci[q] = 0; } fftIP(cr, ci);
      for (let k = 0; k < N2; k++) { const m = Math.exp(cr[k]), a = ci[k]; cr[k] = m * Math.cos(a); ci[k] = m * Math.sin(a); }
      fftIP(cr, ci, true);
      o = new Float32Array(n); const fo = Math.round(n * 0.1);
      for (let i = 0; i < n; i++) o[i] = cr[i] * (i > n - fo ? 0.5 + 0.5 * Math.cos(Math.PI * (i - (n - fo)) / fo) : 1);
    }
    if (!c) { c = {}; firRsCache.set(h, c); } c[key] = o; return o;
  }

  const api = { firResponse, parsePEQ, sincResampler, resampleIr, resampleFir, SR_H, SR_PH, ART_DEC, artAa, ArtProc, artFullFir, CH, LAYOUTS, matrices, engineConfig, subTrimDb, subsOf, geqFilters, allPeq, defPreset, normPreset, biquadCoefs, biquadH, peqResponse, BW_DB, MAINS, headroomDb, matchedPeak };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CinemaDSP = api;
})(typeof window !== 'undefined' ? window : globalThis);
