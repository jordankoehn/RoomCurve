'use strict';
/* RoomCurve Server: suono di prova e microfono della macchina (Raspberry Pi, mini PC), comandati dalla pagina aperta sul telefono o sul tablet.
   Una sola uscita (pacat, verso la scheda virtuale «roomcurve» e quindi CamillaDSP) e un solo ingresso (parec) restano aperti per tutta la misura:
   i fotogrammi suonati e quelli registrati si contano sempre, quindi la distanza tra i due tempi resta la stessa da una prova all'altra.
   Test signals and microphone of the machine itself, driven by the page on a phone or tablet. */
const { spawn } = require('child_process');
const FS = 48000, MAP = ['front-left', 'front-right', 'front-center', 'lfe', 'rear-left', 'rear-right', 'side-left', 'side-right'];
const MAX_SECS = 240, IDLE_MS = 30000, BLOCK = 1024;

function run(cmd, args) { return new Promise(res => { let out = '', p; try { p = spawn(cmd, args, { env: { ...process.env, LC_ALL: 'C' } }); } catch (e) { return res(''); } p.stdout.on('data', d => { out += d; }); p.on('error', () => res('')); p.on('close', () => res(out)); }); }

// microfoni collegati alla macchina: solo ingressi veri, non i «monitor» delle uscite
async function mics() {
  const out = await run('pactl', ['list', 'sources']), L = [];
  for (const b of out.split(/^Source #/m).slice(1)) {
    const name = (/^\s*Name:\s*(.+)$/m.exec(b) || [])[1], desc = (/^\s*Description:\s*(.+)$/m.exec(b) || [])[1], spec = /(\d+)ch\s+(\d+)Hz/.exec(b) || [], mon = (/^\s*Monitor of Sink:\s*(.+)$/m.exec(b) || [])[1];
    if (!name || /\.monitor$/.test(name) || (mon && mon.trim() !== 'n/a')) continue;
    L.push({ name: name.trim(), label: (desc || name).trim(), ch: Math.max(1, Math.min(8, +spec[1] || 1)), rate: +spec[2] || 0 });
  }
  return L;
}
async function sinkCh(name) { const l = (await run('pactl', ['list', 'short', 'sinks'])).split('\n').map(x => x.split('\t')).find(c => c[1] === name), m = l && /(\d+)ch/.exec(l[3] || ''); return m ? +m[1] : 0; }

function create(log, opts) {
  const sinkName = (opts && opts.sink) || 'roomcurve'; let S = null, idle = null;
  const alive = () => { clearTimeout(idle); idle = setTimeout(() => close('fermo'), IDLE_MS); if (idle.unref) idle.unref(); };
  function close(why) { clearTimeout(idle); const s = S; S = null; if (!s) return true; s.dead = true; for (const p of [s.out, s.inp]) { try { p.kill('SIGKILL'); } catch (e) {} } for (const j of s.jobs) j.fail(new Error('misura interrotta')); if (why) log('[misura] microfono della macchina chiuso (' + why + ')'); return true; }

  // un blocco da suonare: silenzio, rumore dei livelli e pezzi in programma
  function block(s) {
    const n = s.outCh, y = new Float32Array(BLOCK * n), t0 = s.play;
    if (s.loop) { const { d, ch } = s.loop; for (let i = 0; i < BLOCK; i++) { s.loopG += (s.loopTo - s.loopG) * 0.002; y[i * n + ch] += d[s.loopAt] * s.loopG; s.loopAt = (s.loopAt + 1) % d.length; } if (s.loopTo === 0 && s.loopG < 1e-5) s.loop = null; }
    for (const j of s.jobs) for (const x of j.items) { const a = x.at - t0; if (a >= BLOCK || a + x.d.length <= 0 || j.cancel) continue; for (let i = Math.max(0, a); i < BLOCK && i - a < x.d.length; i++) y[i * n + x.ch] += x.d[i - a] * x.g; }
    for (let i = 0; i < y.length; i++) if (y[i] > 1) y[i] = 1; else if (y[i] < -1) y[i] = -1;
    s.play += BLOCK; return Buffer.from(y.buffer);
  }
  function feed(s) { if (s.dead) return; let k = 0; while (s.out.stdin.write(block(s))) if (++k > 8) { setImmediate(() => feed(s)); return; } s.out.stdin.once('drain', () => feed(s)); }
  function heard(s, buf) {
    if (s.rest.length) buf = Buffer.concat([s.rest, buf]); const n = s.inCh, fr = Math.floor(buf.length / 4 / n), used = fr * 4 * n; s.rest = Buffer.from(buf.subarray(used)); if (!fr) return;
    const f = new Float32Array(new Uint8Array(buf.subarray(0, used)).buffer);
    for (const j of s.jobs) if (s.rec + fr > j.r0) j.parts.push(f), j.got += fr;
    s.rec += fr; s.last.push(f); s.lastN += fr; while (s.last.length > 1 && s.lastN - s.last[0].length / n >= 8192) s.lastN -= s.last.shift().length / n;
    for (const j of [...s.jobs]) if (j.got >= j.need) { s.jobs.delete(j); j.done(); }
  }
  async function open(name) {
    const list = await mics(), m = list.find(x => x.name === name); if (!m) throw new Error('microfono non trovato sulla macchina');
    alive(); if (S && S.name === name && !S.dead) return info(S); close();
    const nOut = await sinkCh(sinkName); if (!nOut) throw new Error('la scheda virtuale RoomCurve non c\'è: avvia l\'audio');
    const s = { name, inCh: m.ch, outCh: Math.min(8, nOut), play: 0, rec: 0, rest: Buffer.alloc(0), last: [], lastN: 0, jobs: new Set(), loop: null, loopG: 0, loopTo: 0, loopAt: 0, dead: false, id: Date.now().toString(36) };
    s.inp = spawn('parec', ['--device=' + name, '--raw', '--format=float32le', '--rate=' + FS, '--channels=' + s.inCh, '--latency-msec=40', '--client-name=RoomCurve misura']);
    s.out = spawn('pacat', ['--playback', '--device=' + sinkName, '--raw', '--format=float32le', '--rate=' + FS, '--channels=' + s.outCh, '--channel-map=' + MAP.slice(0, s.outCh).join(','), '--latency-msec=200', '--client-name=RoomCurve misura']);
    for (const [k, p] of [['microfono', s.inp], ['uscita', s.out]]) { let err = ''; p.stderr.on('data', d => { err = (err + d).slice(-300); }); p.on('error', e => { if (S === s) { log('[misura] ' + k + ': ' + e.message); close(); } }); p.on('close', c => { if (S === s) { log('[misura] ' + k + ' chiuso: ' + (err.trim() || c)); close(); } }); }
    s.out.stdin.on('error', () => {}); s.inp.stdout.on('data', d => heard(s, d)); S = s; feed(s);
    for (let i = 0; i < 60 && S === s && s.rec < 4800; i++) await new Promise(r => setTimeout(r, 50));
    if (S !== s || s.rec < 4800) { close(); throw new Error('il microfono della macchina non manda suono'); }
    log('[misura] microfono della macchina: ' + m.label + ', ' + s.inCh + ' canali; uscita a ' + s.outCh + ' canali'); return info(s);
  }
  const info = s => ({ id: s.id, rate: FS, inCh: s.inCh, outCh: s.outCh });
  function level() {
    if (!S) return null; alive(); const n = S.inCh, e = new Float64Array(n), p = new Float64Array(n); let c = 0;
    for (const f of S.last) for (let i = 0; i < f.length; i += n) { c++; for (let k = 0; k < n; k++) { const v = f[i + k]; e[k] += v * v; if (Math.abs(v) > p[k]) p[k] = Math.abs(v); } }
    return Array.from(e, (v, k) => ({ rms: 10 * Math.log10(v / Math.max(1, c) + 1e-20), peak: 20 * Math.log10(p[k] + 1e-10) }));
  }
  const f32 = b64 => { const b = Buffer.from(String(b64 || ''), 'base64'); return new Float32Array(new Uint8Array(b.subarray(0, b.length & ~3)).buffer); }, gain = g => Math.max(0, Math.min(1, +g || 0));
  function noise(b64, ch, g) { if (!S) return false; alive(); if (!(ch >= 0 && ch < S.outCh)) return false; const d = f32(b64); if (!d.length || d.length > FS * 20) return false; S.loop = { d, ch: ch | 0 }; S.loopAt = 0; S.loopG = 0; S.loopTo = gain(g); return true; }
  function noiseGain(g) { if (S && S.loop) S.loopTo = gain(g); return !!S; }
  // prova a tempo: items [{b: indice in bufs, ch, g, t: secondi}]. Finisce quando ha registrato tutto; i campioni si prendono con take(id)
  function job(o) {
    if (!S) throw new Error('il microfono della macchina è chiuso'); alive(); const s = S, secs = Math.min(MAX_SECS, Math.max(0.2, +o.secs || 0)), bufs = (o.bufs || []).map(f32);
    const base = s.play + Math.round(0.25 * FS), items = (o.items || []).slice(0, 400).map(x => ({ d: bufs[x.b | 0], ch: x.ch | 0, g: gain(x.g), at: base + Math.round(Math.max(0, +x.t || 0) * FS) })).filter(x => x.d && x.ch >= 0 && x.ch < s.outCh);
    if (!items.length) throw new Error('niente da suonare');
    return new Promise((res, rej) => { const j = { items, r0: s.rec, got: 0, need: Math.round((secs + 1.6) * FS), parts: [], fail: rej }; const hold = setInterval(alive, 5000);
      const end = f => v => { clearInterval(hold); f(v); }; j.fail = end(rej);
      j.done = end(() => { const all = new Float32Array(j.got * s.inCh); let q = 0; for (const f of j.parts) { all.set(f, q); q += f.length; } s.taken = { id: s.id + '-' + base, buf: Buffer.from(all.buffer) }; res({ id: s.taken.id, base, r0: j.r0, n: j.got, ch: s.inCh, ses: s.id }); });
      s.jobs.add(j); s.job = j; });
  }
  function cancel() { if (S && S.job && S.jobs.has(S.job)) { const j = S.job; j.cancel = true; S.jobs.delete(j); j.fail(new Error('annullata')); } if (S) S.loopTo = 0; return true; }
  const take = id => { const t = S && S.taken; if (!t || t.id !== id) return null; S.taken = null; return t.buf; };
  return { mics, open, close, level, noise, noiseGain, job, cancel, take, busy: () => !!S };
}
module.exports = { create, FS };
