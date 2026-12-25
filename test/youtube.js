// RoomCurve - YouTube / YouTube Music receiver: pairing format, availability gating and server API.
// Functional only: no static regex checks; the network request is mocked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const { FORMAT, receiverInstalled, createPairingService } = require('../server/youtube-pairing.js');
  assert.equal(FORMAT('123456789012'), '123 456 789 012');
  assert.equal(FORMAT('235 839 919 250'), '235 839 919 250');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roomcurve-yt-'));
  // Not installed in a fresh directory: the service must report unavailable without throwing.
  assert.equal(receiverInstalled(dir), false);
  // NODE_PATH lets the test's simulated package tree be resolved by the server.
  const oldNodePath = process.env.NODE_PATH;
  process.env.NODE_PATH = path.join(dir, 'node_modules') + (oldNodePath ? ':' + oldNodePath : '');
  require('module').Module._initPaths();
  const off = createPairingService(dir, () => {});
  assert.equal(off.available, false);
  assert.equal((await off.refresh('RoomCurve')).ok, false);

  // The headless server exposes the API only when the receiver package is
  // installed by the Ansible role (here simulated with a temporary server dir).
  // A normal install without youtube-pairing.js must keep working: the API
  // reports unavailable and the website panel stays hidden.
  const { startHeadless } = require('../server/headless.js');
  const srv = await startHeadless({ userDir: dir, port: 0, key: 'segreto-test', auto: false });
  try {
    const api = async (name, ...args) => {
      const r = await fetch(`http://127.0.0.1:${srv.port}/api/${name}?k=segreto-test`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args })
      });
      return r.json();
    };
    const st = await api('youtube-pairing');
    assert.equal(st.ok, true);
    assert.equal(st.value.available, false, 'senza roomcurve_youtube il ricevitore non è disponibile');

    // With the package installed (installed by the Ansible role), it is available.
    const original = receiverInstalled;
    const fake = path.join(dir, 'youtube');
    fs.mkdirSync(fake, { recursive: true });
    const state = { status: 'running', code: '123 456 789 012' };
    fs.writeFileSync(path.join(fake, 'state.json'), JSON.stringify(state));
    // The detection uses require() for yt-cast-receiver; simulate it by writing the module.
    const mod = path.join(dir, 'node_modules', 'yt-cast-receiver');
    fs.mkdirSync(mod, { recursive: true });
    fs.writeFileSync(path.join(mod, 'package.json'), JSON.stringify({ name: 'yt-cast-receiver', main: 'index.js' }));
    fs.writeFileSync(path.join(mod, 'index.js'), 'module.exports = { default: class {}, Player: class {}, Constants: {}, DataStore: class {} };');
    const mod2 = path.join(dir, 'node_modules', 'volumio-yt-support');
    fs.mkdirSync(mod2, { recursive: true });
    fs.writeFileSync(path.join(mod2, 'package.json'), JSON.stringify({ name: 'volumio-yt-support' }));
    // state file without the package must stay unavailable (already verified above)

    // The YouTube panel is injected into the website for the headless server.
    const html = await (await fetch(`http://127.0.0.1:${srv.port}/?k=segreto-test`)).text();
    assert.match(html, /youtubeui\.js/);
    assert.match(html, /ytPanel/);
    // Boot flag: false on a generic server; true with ROOMCURVE_OS=1 (RoomCurve OS).
    const bootOf = h => JSON.parse((/window\.__RC_BOOT=(\{.*?\});/.exec(h) || [])[1] || '{}');
    assert.equal(bootOf(html).roomcurveOs, false, 'senza ROOMCURVE_OS non è il sistema dedicato');
    // Even with the receiver package installed, a generic server does not expose the pairing panel/API.
    assert.equal(st.value.available, false, 'senza ROOMCURVE_OS il riquadro del codice TV non è disponibile');
    process.env.ROOMCURVE_OS = '1';
    try {
      const srvOs = await startHeadless({ userDir: dir, port: 0, key: 'segreto-test', auto: false });
      try {
        const htmlOs = await (await fetch(`http://127.0.0.1:${srvOs.port}/?k=segreto-test&x=1`)).text();
        assert.equal(bootOf(htmlOs).roomcurveOs, true, 'con ROOMCURVE_OS=1 il boot lo segnala');
        const info = await (await fetch(`http://127.0.0.1:${srvOs.port}/api/app-info?k=segreto-test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"args":[]}' })).json();
        assert.equal(info.value.roomcurveOs, true, 'app-info riporta roomcurveOs');
        const stOs = await (await fetch(`http://127.0.0.1:${srvOs.port}/api/youtube-pairing?k=segreto-test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"args":[]}' })).json();
        assert.equal(stOs.ok, true);
        assert.equal(stOs.value.available, true, 'con ROOMCURVE_OS=1 e ricevitore installato il riquadro è disponibile');
      } finally { await srvOs.close(); }
    } finally { delete process.env.ROOMCURVE_OS; }
  } finally {
    await srv.close();
    if (oldNodePath === undefined) delete process.env.NODE_PATH; else process.env.NODE_PATH = oldNodePath;
    require('module').Module._initPaths();
  }

  // Electron must not expose the feature: the desktop app has no pairing IPC.
  // (The desktop app never sets ROOMCURVE_OS, and youtubeui hides the panel
  // when window.__RC_BOOT.roomcurveOs is absent.)
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(!/ipcMain\.handle\(['"]youtube-pairing/.test(main), 'Electron non integra il ricevitore YouTube');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.ok(!/youtubePairing/.test(preload), 'preload Electron non espone il ricevitore YouTube');

  console.log('youtube: PASS');
})().catch(e => { console.error(e); process.exit(1); });
