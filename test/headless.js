'use strict';
// node test/headless.js — statici, API, configurazione.
// static files, API, configuration.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startHeadless, camMessageOk, wsFilter } = require('../server/headless.js');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roomcurve-headless-'));
  const srv = await startHeadless({ userDir: dir, port: 0, key: 'segreto-test' });
  const base = 'http://127.0.0.1:' + srv.port;
  try {
    let r = await fetch(base + '/');
    assert.equal(r.status, 403, 'senza codice nessuna risposta');

    r = await fetch(base + '/?k=segreto-test');
    assert.equal(r.status, 200);
    const cookie = r.headers.get('set-cookie').split(';')[0];
    assert.match(cookie, /roomcurve-browser=segreto-test/);
    const html = await r.text();
    assert.match(html, /__RC_BOOT/);
    assert.match(html, /cabina\.js/);
    assert.match(html, /app\.js/);

    r = await fetch(base + '/app.js', { headers: { cookie } });
    assert.equal(r.status, 200, 'l\'interfaccia completa è servita al browser');
    r = await fetch(base + '/../main.js?k=segreto-test');
    assert.equal(r.status, 404, 'niente file fuori dalla cartella app');

    const api = async (name, ...args) => {
      const res = await fetch(base + '/api/' + name + '?k=segreto-test', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args })
      });
      assert.equal(res.status, 200);
      return res.json();
    };
    let j = await api('app-info');
    assert.equal(j.ok, true);
    assert.equal(j.value.headless, true);
    assert.equal(j.value.server, null, 'nessuno specchio remoto in modalità headless');
    assert.equal(j.value.platform, process.platform);

    j = await api('cfg-save', '{"v":1}');
    assert.equal(j.value, true);
    j = await api('cfg-load');
    assert.equal(j.value, '{"v":1}');
    j = await api('blob-save', 'misure.json', '{"punti":3}');
    assert.equal(j.value, true);
    j = await api('blob-load', 'misure.json');
    assert.equal(j.value, '{"punti":3}');
    j = await api('logs-read', 2);
    assert.equal(j.ok, true);
    assert.ok(Array.isArray(j.value) && j.value.length >= 1);

    // sicurezza: dal browser si avvia solo CamillaDSP, si scrivono solo filtri, il codice non finisce nel registro
    const evil = path.join(dir, 'camilladsp', 'camilladsp'); fs.mkdirSync(path.dirname(evil), { recursive: true }); fs.writeFileSync(evil, 'vero', { mode: 0o755 });
    j = await api('cam-files', [{ name: 'camilladsp', b64: Buffer.from('finto').toString('base64') }]);
    assert.equal(j.ok, false, 'niente programmi scritti dal browser'); assert.equal(fs.readFileSync(evil, 'utf8'), 'vero');
    j = await api('cam-files', [{ name: '../../rc_0.wav', b64: 'AAAA' }]);
    assert.equal(j.value[0], path.join(dir, 'camilladsp', 'rc_0.wav'), 'i filtri vanno solo nella loro cartella');
    const mark = path.join(dir, 'lanciato'), sh = path.join(dir, 'prova.sh'); fs.writeFileSync(sh, '#!/bin/sh\ntouch ' + mark + '\n', { mode: 0o755 });
    j = await api('cam-start', sh, 1234); await new Promise(r2 => setTimeout(r2, 300));
    assert.equal(j.value, false, 'altri programmi non partono'); assert.equal(fs.existsSync(mark), false);
    assert.ok(!JSON.stringify((await api('logs-read', 5)).value).includes('segreto-test'), 'il codice segreto non è nel registro');
    // il ponte verso CamillaDSP arriva solo alla sua porta
    const net = require('node:net'); let hit = 0; const other = net.createServer(s => { hit++; s.destroy(); }); await new Promise(r2 => other.listen(0, '127.0.0.1', r2));
    await new Promise(r2 => { const s = net.connect(srv.port, '127.0.0.1', () => s.write('GET /api/camilla?k=segreto-test&port=' + other.address().port + ' HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: a\r\nSec-WebSocket-Version: 13\r\n\r\n')); s.on('close', r2); s.on('error', () => {}); setTimeout(() => s.destroy(), 1500); });
    assert.equal(hit, 0, 'il ponte non raggiunge altri servizi'); other.close();

    // CamillaDSP: solo comandi di RoomCurve, solo schede audio, solo filtri della sua cartella
    const conf = (cap, play, file) => JSON.stringify({ SetConfigJson: JSON.stringify({ devices: { capture: { type: cap }, playback: { type: play } }, filters: file ? { a: { type: 'Conv', parameters: { type: 'Wav', filename: file } } } : {}, pipeline: [] }) });
    assert.ok(camMessageOk('"GetVersion"') && camMessageOk('{"SetVolume":-10}') && camMessageOk(conf('Alsa', 'Alsa', path.join(dir, 'camilladsp', 'fir.wav'))));
    assert.ok(![conf('Alsa', 'File'), conf('RawFile', 'Alsa'), conf('Alsa', 'Alsa', '/etc/passwd'), '{"SetConfigFilePath":"/tmp/x"}', '"Exit"', '{"SetVolume":0,"Exit":1}', 'x'].some(camMessageOk), 'niente file e niente altri comandi');
    { const ok = []; let no = 0; const f = wsFilter(b => ok.push(b), () => { no++; }), fr = (t, fin = true, op = 1) => { const d = Buffer.from(t), m = Buffer.from([1, 2, 3, 4]), h = d.length < 126 ? Buffer.from([(fin ? 128 : 0) | op, 128 | d.length]) : Buffer.concat([Buffer.from([(fin ? 128 : 0) | op, 254]), Buffer.from([d.length >> 8, d.length & 255])]); return Buffer.concat([h, m, Buffer.from(d.map((x, i) => x ^ m[i & 3]))]); };
      const big = fr(conf('Pulse', 'Pulse').padEnd(300, ' ')); f(big.subarray(0, 5)); f(big.subarray(5)); f(Buffer.concat([fr('"GetV', false), fr('ersion"', true, 0)])); assert.equal(ok.length, 2, 'messaggi spezzati ricomposti'); assert.equal(no, 0); f(fr('"Exit"')); assert.equal(no, 1); assert.equal(ok.length, 2); }

    // una pagina alla volta: la seconda prende il comando, la prima non può più scrivere
    const as = async (page, name, ...args) => (await fetch(base + '/api/' + name + '?k=segreto-test', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-roomcurve-page': page }, body: JSON.stringify({ args }) })).json();
    await as('pagA', 'session-claim', 'pagA'); assert.equal((await as('pagA', 'cfg-save', '{"v":2}')).value, true);
    await as('pagB', 'session-claim', 'pagB'); assert.equal((await as('pagB', 'cfg-save', '{"v":3}')).value, true);
    j = await as('pagA', 'cfg-save', '{"v":2}'); assert.equal(j.inactive, true); assert.equal((await as('pagA', 'cfg-load')).value, '{"v":3}', 'la prima pagina non cancella le modifiche della seconda');
    // ultima correzione: si salva solo se è valida, e «stop» la spegne
    assert.equal((await as('pagB', 'cam-remember', { on: true, config: JSON.parse(JSON.parse(conf('Alsa', 'File')).SetConfigJson), vol: -10 })).value, false);
    // Optical output settings round-trip with the remembered correction and are cleared for plain PCM.
    assert.equal((await as('pagB', 'cam-remember', { on: true, config: JSON.parse(JSON.parse(conf('Alsa', 'Alsa')).SetConfigJson), vol: -10, bitstream: { bitstream: 'pcm', auto: true, backend: 'Pulse', target: 'alsa_output.test', a52: { bitrate: 448 } } })).value, true);
    { const m = JSON.parse(fs.readFileSync(path.join(dir, 'camilladsp', 'ultima.json'), 'utf8')); assert.equal(m.vol, -10); assert.deepEqual(m.bitstream, { bitstream: 'pcm', auto: true, backend: 'Pulse', target: 'alsa_output.test', a52: { bitrate: 448 } }); }
    assert.equal((await as('pagB', 'cam-remember', { on: true, config: JSON.parse(JSON.parse(conf('Alsa', 'Alsa')).SetConfigJson), vol: -10 })).value, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'camilladsp', 'ultima.json'), 'utf8')).bitstream, undefined, 'PCM memory does not keep an old AC3 bitstream');
    await as('pagB', 'cam-remember', { on: false }); assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'camilladsp', 'ultima.json'), 'utf8')).on, false);

    const bad = await fetch(base + '/api/app-info', { method: 'POST', body: '{}' });
    assert.equal(bad.status, 403, 'API protetta dal codice');
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('headless: PASS');
})().catch(err => { console.error(err); process.exitCode = 1; });
