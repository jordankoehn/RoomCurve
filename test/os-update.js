'use strict';
// RoomCurve OS updater tests: signed manifest, 30-minute idle gate, atomic release switch,
// rollback and recovery after power loss. No root, network or systemd is required.
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), net = require('net'), crypto = require('crypto');
const assert = require('assert/strict');
const { execFileSync } = require('child_process');
const U = require('../updater/roomcurve-updater.js');
const { activePlayback, parseRoomcurveSinks } = require('../server/os-update.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms, label) {
  const until = Date.now() + (ms || 15000);
  while (Date.now() < until) { try { const v = await fn(); if (v) return v; } catch (e) {} await sleep(60); }
  throw new Error('timeout: ' + (label || 'condition'));
}
function canonical(v) { return U.canonical(v); }
function makeKey() { const k = crypto.generateKeyPairSync('ed25519'); return { priv: k.privateKey, pub: k.publicKey.export({ type: 'spki', format: 'pem' }) }; }

function makeArchive(version) {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-rel-'));
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')); pkg.version = version;
    fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(pkg));
    fs.writeFileSync(path.join(stage, 'LICENSE.txt'), 'license ' + version + '\n');
    fs.writeFileSync(path.join(stage, 'THIRD-PARTY.txt'), 'third party\n');
    fs.mkdirSync(path.join(stage, 'app'), { recursive: true }); fs.mkdirSync(path.join(stage, 'server'), { recursive: true });
    fs.writeFileSync(path.join(stage, 'app', 'index.html'), '<!doctype html><title>' + version + '</title>\n');
    for (const f of ['headless.js', 'machine-audio.js', 'os-update.js']) fs.writeFileSync(path.join(stage, 'server', f), '// ' + f + ' ' + version + '\n');
    const files = ['package.json', 'LICENSE.txt', 'THIRD-PARTY.txt', 'app/index.html', 'server/headless.js', 'server/machine-audio.js', 'server/os-update.js'].sort();
    const hashes = {}; for (const f of files) hashes[f] = crypto.createHash('sha256').update(fs.readFileSync(path.join(stage, ...f.split('/')))).digest('hex');
    const tar = execFileSync('tar', ['--sort=name', '--mtime=UTC 2020-01-01', '--owner=0', '--group=0', '--numeric-owner', '-cf', '-', ...files], { cwd: stage, maxBuffer: 20 * 1024 * 1024 });
    const archive = require('zlib').gzipSync(tar);
    return { archive, files: hashes };
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

class FakeServer {
  constructor(socket, version, stateDir) {
    this.socket = socket; this.stateDir = stateDir; this.version = version; this.runningVersion = version;
    this.busy = false; this.idleSince = Date.now() - 31 * 60 * 1000; this.held = false; this.trial = false; this.broken = new Set(); this.parks = 0;
  }
  async listen() {
    try { fs.unlinkSync(this.socket); } catch (e) {}
    fs.mkdirSync(path.dirname(this.socket), { recursive: true });
    this.srv = net.createServer(s => {
      let b = ''; s.on('error', () => {});
      s.on('data', d => {
        b += d; if (!b.includes('\n')) return;
        let q; try { q = JSON.parse(b.slice(0, b.indexOf('\n'))); } catch (e) { s.end('{"ok":false}\n'); return; }
        let r = { ok: true };
        if (q.cmd === 'hello') r = this.runningVersion && this.runningVersion !== 'crashed' ? { ok: true, version: this.runningVersion, trial: this.trial, maintenance: this.held } : { ok: false, error: 'not running' };
        else if (q.cmd === 'audio') r = { ok: true, busy: this.busy, idleSince: this.idleSince, trial: this.trial, maintenance: this.held, version: this.runningVersion };
        else if (q.cmd === 'park') { this.parks++; if (this.busy) r = { ok: false, leftBusy: true }; else { this.held = true; this.trial = true; r = { ok: true }; } }
        else if (q.cmd === 'resume') { this.held = false; this.trial = false; this.idleSince = Date.now(); r = { ok: true }; }
        s.end(JSON.stringify(r) + '\n');
      });
    });
    await new Promise(r => this.srv.listen(this.socket, r));
  }
  async restart() {
    let id = ''; try { id = path.basename(fs.readlinkSync(path.join(this.installDir, 'current'))); } catch (e) {}
    let v = '0.0.0'; try { v = JSON.parse(fs.readFileSync(path.join(this.installDir, 'releases', id, 'package.json'), 'utf8')).version; } catch (e) {}
    this.runningVersion = this.broken.has(v) ? 'crashed' : v;
    this.currentId = id; this.version = v;
  }
}

async function setup(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-upd-'));
  const install = path.join(dir, 'opt'), state = path.join(dir, 'state'), pubFile = path.join(dir, 'public.pem'), policy = path.join(dir, 'policy.json');
  fs.mkdirSync(path.join(install, 'releases', 'initial'), { recursive: true }); fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(install, 'releases', 'initial', 'package.json'), JSON.stringify({ version: '1.0.0' }));
  fs.symlinkSync(path.join('releases', 'initial'), path.join(install, 'current'));
  const key = makeKey(); fs.writeFileSync(pubFile, key.pub);
  fs.writeFileSync(policy, JSON.stringify({ source: 'release', autoUpdate: true }));
  const serverSocket = path.join(dir, 'server.sock'), updaterSocket = path.join(dir, 'updater.sock');
  const fake = new FakeServer(serverSocket, '1.0.0', state); fake.installDir = install; await fake.listen();
  let manifest, released;
  const httpSrv = http.createServer((req, res) => {
    if (req.url === '/manifest.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(manifest)); }
    else if (req.url === '/runtime.tar.gz') { res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': released.archive.length }); res.end(released.archive); }
    else { res.writeHead(404); res.end(); }
  });
  await new Promise(r => httpSrv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + httpSrv.address().port;
  function publish(version) {
    released = makeArchive(version);
    const unsigned = { schema: 1, minUpdater: 1, version, tag: 'v' + version, releaseUrl: 'https://example.invalid/release', publishedAt: new Date().toISOString(), asset: { name: 'RoomCurve-OS-runtime.tar.gz', url: base + '/runtime.tar.gz', sha256: crypto.createHash('sha256').update(released.archive).digest('hex'), size: released.archive.length }, files: released.files };
    manifest = { ...unsigned, signature: crypto.sign(null, Buffer.from(canonical(unsigned)), key.priv).toString('base64') };
    return manifest;
  }
  publish(version);
  const daemon = new U.UpdateDaemon({
    cfg: { stateDir: state, installDir: install, socketPath: updaterSocket, publicKeyPath: pubFile, manifestUrl: base + '/manifest.json', serverSocket, policyFile: policy, allowHttp: true, initialDelayMs: 0, checkMs: 60 * 60 * 1000, tickMs: 50, healthTimeoutMs: 500, trialStableMs: 100, autoIdleMs: 30 * 60 * 1000, manualIdleMs: 100, log: line => { if (process.env.DEBUG_UPDATE) console.error(line); } },
    restartServer: () => fake.restart(),
    bootId: 'boot-1'
  });
  return { dir, install, state, pubFile, policy, fake, daemon, httpSrv, updaterSocket, publish, key };
}
async function cleanup(env) { try { await env.daemon.stop(); } catch (e) {} try { await new Promise(r => env.fake.srv.close(r)); } catch (e) {} try { await new Promise(r => env.httpSrv.close(r)); } catch (e) {} fs.rmSync(env.dir, { recursive: true, force: true }); }

(async () => {
  // Audio parser: only uncorked streams into the RoomCurve sink count.
  assert.deepEqual(parseRoomcurveSinks('0\troomcurve\tPipeWire\tfloat32le 6ch\n1\talsa_output.x\tPipeWire\n'), ['0']);
  assert.equal(activePlayback('Sink Input #4\nSink: 0\nCorked: no\n', ['0']), true);
  assert.equal(activePlayback('Sink Input #4\nSink: 0\nCorked: yes\n', ['0']), false);
  assert.equal(activePlayback('Sink Input #4\nSink: 1\nCorked: no\n', ['0']), false);

  // Auto update waits for 30 minutes without playback, prepares without touching the running release, then switches.
  {
    const e = await setup('2.0.0');
    try {
      e.fake.idleSince = Date.now() - 10 * 60 * 1000;
      await e.daemon.start();
      await waitFor(() => e.daemon.publicStatus().job.state === 'waiting-audio', 12000, 'waiting for idle');
      assert.equal(e.daemon.currentRel(), 'initial', 'must not activate before 30 idle minutes');
      assert.equal(e.fake.parks, 0);
      assert.match(e.daemon.publicStatus().job.error, /^$/);
      assert.equal(e.daemon.publicStatus().update.version, '2.0.0');
      // The complete release is already prepared off to the side.
      assert.ok(fs.readdirSync(path.join(e.install, 'releases')).some(n => n.startsWith('2.0.0-')));
      // Make it 31 minutes idle; next tick may activate.
      e.fake.idleSince = Date.now() - 31 * 60 * 1000;
      await waitFor(() => e.daemon.publicStatus().job.state === 'idle' && e.daemon.currentVersion() === '2.0.0', 12000, 'activate after idle');
      assert.equal(e.daemon.publicStatus().update, null);
      assert.equal(e.daemon.publicStatus().lastResult.ok, true);
      assert.equal(e.fake.parks, 1);
      assert.equal(e.fake.held, false);
      assert.ok(fs.existsSync(path.join(e.install, 'releases', 'initial')), 'previous release is kept frozen');
      assert.equal(e.daemon.readTxn(), null);
    } finally { await cleanup(e); }
  }

  // A new release that does not start is rolled back and remembered. It is not retried by
  // checks, timer ticks, toggling automatic updates or a daemon restart. "Update now" retries it.
  {
    const e = await setup('2.0.0'); e.fake.broken.add('2.0.0');
    try {
      await e.daemon.start();
      await waitFor(() => e.daemon.publicStatus().job.state === 'failed' && e.daemon.publicStatus().lastResult, 12000, 'rollback');
      assert.equal(e.daemon.currentVersion(), '1.0.0');
      assert.equal(e.fake.runningVersion, '1.0.0');
      assert.equal(e.daemon.publicStatus().lastResult.ok, false);
      assert.ok(e.daemon.publicStatus().update && e.daemon.publicStatus().update.version === '2.0.0', 'offer remains after rollback');
      assert.equal(e.daemon.readTxn(), null);
      assert.equal(e.daemon.manualRequested, false, 'a failed automatic install does not leave a manual request');
      assert.equal(e.daemon.publicStatus().job.manual, false);
      assert.equal(e.daemon.publicStatus().job.autoSkipped, true);
      let parks = e.fake.parks;
      await e.daemon.tick(); await sleep(150);
      assert.equal(e.fake.parks, parks, 'a failed release is not retried on every timer tick');

      await e.daemon.checkNow(); await e.daemon.tick();
      assert.equal(e.fake.parks, parks, 'the next scheduled check does not retry the failed version');
      assert.equal(e.daemon.publicStatus().job.state, 'failed');
      assert.equal(e.daemon.publicStatus().job.autoSkipped, true);

      e.daemon.setAuto(false); e.daemon.setAuto(true);
      await e.daemon.tick();
      assert.equal(e.fake.parks, parks, 'toggling automatic updates does not retry the failed version');

      await e.daemon.stop();
      const d2 = new U.UpdateDaemon({
        cfg: { ...e.daemon.cfg }, restartServer: () => e.fake.restart(), bootId: 'boot-restart'
      });
      assert.equal(d2.publicStatus().job.state, 'failed', 'the skipped failure survives a restart');
      assert.equal(d2.publicStatus().job.autoSkipped, true);
      await d2.tick();
      assert.equal(e.fake.parks, parks, 'a restarted daemon does not retry the failed version');

      // "Update now" retries with the short manual idle gate, but a failed manual attempt
      // must clear the manual request again and stay skipped for automatic updates.
      e.fake.idleSince = Date.now() - 1000; // enough for manual (100 ms), far below automatic (30 min)
      assert.equal(d2.requestInstall().ok, true);
      assert.equal(d2.publicStatus().job.manual, true);
      await d2.tick();
      assert.equal(e.fake.parks, parks + 1, 'explicit Update now retries the failed version');
      assert.equal(d2.publicStatus().job.state, 'failed');
      assert.equal(d2.manualRequested, false, 'failed manual attempt clears manualRequested');
      assert.equal(d2.publicStatus().job.manual, false);
      assert.equal(d2.publicStatus().job.autoSkipped, true);

      e.fake.broken.delete('2.0.0');
      e.fake.idleSince = Date.now() - 1000;
      parks = e.fake.parks;
      assert.equal(d2.requestInstall().ok, true);
      await d2.tick();
      assert.equal(d2.currentVersion(), '2.0.0', 'explicit Update now installs a working version');
      assert.equal(d2.failedUpdate, null);
      assert.equal(d2.manualRequested, false);
      assert.equal(e.fake.parks, parks + 1);
      assert.equal(d2.publicStatus().job.autoSkipped, false);
    } finally { await cleanup(e); }
  }

  // A newer release is automatically eligible after an older one failed.
  {
    const e = await setup('2.0.0'); e.fake.broken.add('2.0.0');
    try {
      await e.daemon.start();
      await waitFor(() => e.daemon.publicStatus().job.state === 'failed' && e.daemon.publicStatus().lastResult, 12000, 'first rollback');
      assert.equal(e.daemon.publicStatus().job.autoSkipped, true);
      e.publish('2.1.0');
      e.fake.idleSince = Date.now() - 31 * 60 * 1000;
      await e.daemon.checkNow();
      assert.equal(e.daemon.failedUpdate, null, 'a newer version clears the failed-version record');
      await e.daemon.tick();
      await waitFor(() => e.daemon.currentVersion() === '2.1.0', 12000, 'newer version installs');
      assert.equal(e.daemon.publicStatus().update, null);
      assert.equal(e.daemon.publicStatus().job.autoSkipped, false);
    } finally { await cleanup(e); }
  }

  // Turning automatic updates off stops scheduled checks and automatic installation, but a manual install works.
  {
    const e = await setup('2.0.0');
    try {
      e.fake.idleSince = Date.now() - 31 * 60 * 1000;
      e.daemon.setAuto(false);
      await e.daemon.start();
      await sleep(300);
      assert.equal(e.fake.parks, 0);
      assert.equal(e.daemon.currentVersion(), '1.0.0');
      // The real control socket command must work with automatic updates off.
      assert.equal((await U.rpc(e.updaterSocket, { cmd: 'check' })).ok, true);
      await waitFor(() => e.daemon.publicStatus().update && e.daemon.publicStatus().update.version === '2.0.0', 8000, 'manual check while automatic is off');
      e.daemon.requestInstall(); await e.daemon.tick();
      await waitFor(() => e.daemon.currentVersion() === '2.0.0' && !e.daemon.publicStatus().job.manual, 12000, 'manual install');
      assert.equal(e.fake.parks, 1);
    } finally { await cleanup(e); }
  }

  // A power cut during a trial boot increments the attempt count and confirms when the new server is healthy.
  {
    const e = await setup('2.0.0');
    try {
      // Prepare the target release, then simulate a switch plus reboot before confirmation.
      const t = await e.daemon.checkNow();
      const id = await e.daemon.prepareRelease(e.daemon.available);
      e.daemon.switchCurrent(id);
      e.fake.runningVersion = '2.0.0'; e.fake.trial = true; e.fake.held = true;
      e.daemon.writeTxn({ schema: 1, phase: 'trial', token: 'x', targetVersion: '2.0.0', targetRelease: id, trialRelease: id, previousRelease: 'initial', previousVersion: '1.0.0', attempts: 1, lastBootId: 'boot-old', createdAt: Date.now() - 1000 });
      const d2 = new U.UpdateDaemon({
        cfg: { ...e.daemon.cfg }, restartServer: () => e.fake.restart(), bootId: 'boot-2'
      });
      await d2.tick();
      assert.equal(d2.currentVersion(), '2.0.0');
      assert.equal(d2.readTxn(), null);
      assert.equal(e.fake.held, false);
    } finally { await cleanup(e); }
  }

  // Repeated power cuts during a trial boot exhaust the attempt budget and restore the previous release.
  {
    const e = await setup('2.0.0');
    try {
      await e.daemon.checkNow();
      const id = await e.daemon.prepareRelease(e.daemon.available);
      e.daemon.switchCurrent(id);
      e.fake.runningVersion = 'crashed'; e.fake.trial = true; e.fake.held = true;
      e.daemon.writeTxn({ schema: 1, phase: 'trial', token: 'x', targetVersion: '2.0.0', targetRelease: id, trialRelease: id, previousRelease: 'initial', previousVersion: '1.0.0', attempts: 3, lastBootId: 'boot-old', createdAt: Date.now() - 1000 });
      const d2 = new U.UpdateDaemon({ cfg: { ...e.daemon.cfg, trialStableMs: 20, healthTimeoutMs: 100 }, restartServer: () => e.fake.restart(), bootId: 'boot-4' });
      await d2.tick();
      assert.equal(d2.currentVersion(), '1.0.0');
      assert.equal(d2.publicStatus().lastResult.ok, false);
      assert.match(d2.publicStatus().job.error, /3 avvii/);
      assert.equal(d2.readTxn(), null);
    } finally { await cleanup(e); }
  }

  // Signature check rejects a modified manifest, and archive names reject traversal.
  {
    const k = makeKey();
    const m = { schema: 1, minUpdater: 1, version: '2.0.0', asset: { url: 'https://example.invalid/x', sha256: 'a'.repeat(64), size: 1 }, files: {} };
    m.signature = crypto.sign(null, Buffer.from(canonical(m)), k.priv).toString('base64');
    assert.doesNotThrow(() => U.verifySignedManifest(m, k.pub));
    assert.throws(() => U.verifySignedManifest({ ...m, version: '2.1.0' }, k.pub), /firma/);
    assert.throws(() => U.checkArchiveNames(['../etc/passwd']), /non ammesso/);
    assert.throws(() => U.checkArchiveNames(['server/other.js']), /non ammesso/);
    assert.doesNotThrow(() => U.checkArchiveNames(['package.json', 'app/index.html', 'server/headless.js']));
  }
  console.log('os-update: PASS');
})().catch(e => { console.error(e); process.exit(1); });
