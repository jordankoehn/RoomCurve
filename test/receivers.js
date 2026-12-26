'use strict';
// RoomCurve - receiver add-ons API and generic UI wiring (no receiver-specific code).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const { startHeadless } = require('../server/headless.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roomcurve-rx-'));
  const rx = path.join(dir, 'receivers');
  fs.mkdirSync(rx, { recursive: true });
  fs.writeFileSync(path.join(rx, 'z.json'), JSON.stringify({
    id: 'z', order: 20, name: 'Zeta', status: 'playing',
    senders: ['Phone Z'], track: { title: 'Song', artist: 'Artist' },
    pairing: { code: 'ZZZ', label: { en: 'Code' }, hint: 'hint' },
    secret: 'not exposed'
  }));
  fs.writeFileSync(path.join(rx, 'a.json'), JSON.stringify({
    id: 'a', order: 10, name: { it: 'Alfa', en: 'Alpha', de: 'Alfa DE' }, status: 'ready',
    pairing: { code: '123 456 789 012', label: { it: 'Codice', en: 'Code' } }
  }));
  fs.writeFileSync(path.join(rx, 'bad.json'), '{not json');
  fs.writeFileSync(path.join(rx, 'shape.json'), JSON.stringify(['not', 'an', 'object']));
  fs.writeFileSync(path.join(rx, 'ignored.txt'), 'x');
  fs.writeFileSync(path.join(rx, 'huge.json'), '{"id":"huge","name":"' + 'x'.repeat(70 * 1024) + '"}');
  const bigStr = 'y'.repeat(500);

  const api = async (srv, name, ...args) => (await fetch(`http://127.0.0.1:${srv.port}/api/${name}?k=segreto-test`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args })
  })).json();

  // Generic server (no ROOMCURVE_OS): API is empty and the panel script is generic.
  const plain = await startHeadless({ userDir: dir, port: 0, key: 'segreto-test', auto: false });
  try {
    let j = await api(plain, 'receivers-status');
    assert.equal(j.ok, true);
    assert.deepEqual(j.value, [], 'senza ROOMCURVE_OS nessun ricevitore aggiuntivo');
    const html = await (await fetch(`http://127.0.0.1:${plain.port}/?k=segreto-test`)).text();
    assert.match(html, /receiversPanel/);
    assert.match(html, /receiversui\.js/);
  } finally { await plain.close(); }

  process.env.ROOMCURVE_OS = '1';
  const osrv = await startHeadless({ userDir: dir, port: 0, key: 'segreto-test', auto: false });
  try {
    const j = await api(osrv, 'receivers-status');
    assert.equal(j.ok, true);
    assert.equal(j.value.length, 2, 'solo i due file validi: ' + JSON.stringify(j.value.map(x => x.id)));
    assert.deepEqual(j.value.map(x => x.id), ['a', 'z'], 'ordinati per order');
    assert.equal(j.value[0].name.it, 'Alfa');
    assert.equal(j.value[0].status, 'ready');
    assert.equal(j.value[0].pairing.code, '123 456 789 012');
    assert.equal(j.value[0].pairing.label.en, 'Code');
    assert.equal(j.value[1].status, 'playing');
    assert.deepEqual(j.value[1].senders, ['Phone Z']);
    assert.deepEqual(j.value[1].track, { title: 'Song', artist: 'Artist' });
    assert.equal(j.value[1].secret, undefined, 'campi sconosciuti non esposti');

    // Long values are capped and unknown status falls back to idle.
    fs.writeFileSync(path.join(rx, 'long.json'), JSON.stringify({ id: 'long', name: bigStr, status: 'weird', error: bigStr }));
    let list = await api(osrv, 'receivers-status');
    const l = list.value.find(x => x.id === 'long');
    assert.ok(l && l.name.length <= 120, 'nome limitato');
    assert.equal(l.status, 'idle');
    assert.ok(l.error.length <= 300, 'errore limitato');

    // Removing the files hides the list again.
    for (const f of fs.readdirSync(rx)) fs.rmSync(path.join(rx, f));
    list = await api(osrv, 'receivers-status');
    assert.deepEqual(list.value, []);
  } finally { delete process.env.ROOMCURVE_OS; await osrv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  console.log('receivers: PASS');
})().catch(e => { console.error(e); process.exit(1); });
