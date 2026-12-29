#!/usr/bin/env node
'use strict';
/* RoomCurve OS updater daemon: schedule, dependency-free mutable state, atomic activation and rollback.
   This process is deliberately separate from the RoomCurve Server: the server runs as the unprivileged
   roomcurve user, while releases live in root-owned /opt/roomcurve. It downloads and checks a signed
   manifest, prepares a complete immutable release before touching audio, then makes one atomic symlink
   switch. The new server starts in trial mode (no audio, no settings writes); a bad release is rolled
   back from the untouched previous directory. Downloads and preparation survive power loss and resume.
   No network is needed for activation. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);
const {
  UPDATER_PROTOCOL, newer, sha256File, readJson, writeJson, removeDurable, fsyncDir, fsyncTree, walkFiles, rpc,
  fetchJson, verifySignedManifest, downloadArchive, extractArchive, verifyExtracted
} = require('./lib-core.js');

const AUTO_IDLE_MS = 30 * 60 * 1000;          // automatic updates wait for 30 continuous idle minutes
const MANUAL_IDLE_MS = 3000;                  // explicit install waits only for playback to stop
const CHECK_MS = 12 * 60 * 60 * 1000;
const FAIL_DELAYS = [15 * 60 * 1000, 60 * 60 * 1000, 3 * 60 * 60 * 1000, 6 * 60 * 60 * 1000];
const MAX_TRIAL_BOOTS = 3;

class UpdateDaemon {
  constructor(opts) {
    opts = opts || {};
    this.cfg = Object.assign({
      stateDir: process.env.ROOMCURVE_UPDATE_STATE_DIR || '/var/lib/roomcurve-update',
      installDir: process.env.ROOMCURVE_UPDATE_INSTALL_DIR || '/opt/roomcurve',
      socketPath: process.env.ROOMCURVE_UPDATE_SOCKET || '/run/roomcurve-update/control.sock',
      publicKeyPath: process.env.ROOMCURVE_UPDATE_PUBLIC_KEY || '/etc/roomcurve-update/public.pem',
      manifestUrl: process.env.ROOMCURVE_UPDATE_MANIFEST_URL || 'https://github.com/orlandinialle12/RoomCurve/releases/latest/download/roomcurve-os-update.json',
      serverSocket: process.env.ROOMCURVE_UPDATE_SERVER_SOCKET || '/run/roomcurve/control.sock',
      policyFile: process.env.ROOMCURVE_UPDATE_POLICY || '/etc/roomcurve/update-policy.json',
      allowHttp: process.env.ROOMCURVE_UPDATE_ALLOW_HTTP === '1',
      autoIdleMs: +(process.env.ROOMCURVE_UPDATE_IDLE_MS || AUTO_IDLE_MS),
      manualIdleMs: +(process.env.ROOMCURVE_UPDATE_MANUAL_IDLE_MS || MANUAL_IDLE_MS),
      checkMs: +(process.env.ROOMCURVE_UPDATE_CHECK_MS || CHECK_MS),
      tickMs: +(process.env.ROOMCURVE_UPDATE_TICK_MS || 5000),
      initialDelayMs: +(process.env.ROOMCURVE_UPDATE_INITIAL_DELAY_MS || 120000),
      healthTimeoutMs: +(process.env.ROOMCURVE_UPDATE_HEALTH_TIMEOUT_MS || 30000),
      trialStableMs: +(process.env.ROOMCURVE_UPDATE_TRIAL_STABLE_MS || 5000),
      maxTrialBoots: +(process.env.ROOMCURVE_UPDATE_MAX_BOOT_ATTEMPTS || MAX_TRIAL_BOOTS),
      resume: process.env.ROOMCURVE_UPDATE_NO_RESUME !== '1',
      log: line => { try { process.stdout.write(new Date().toISOString() + ' ' + line + '\n'); } catch (e) {} }
    }, opts.cfg || {});
    this.restartServer = opts.restartServer || (async () => { throw new Error('riavvio del server non configurato'); });
    this.serverRpc = opts.serverRpc || ((req, ms) => rpc(this.cfg.serverSocket, req, ms));
    this.bootId = opts.bootId || (() => { try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch (e) { return String(Date.now()) + '-' + process.pid; } })();
    this.now = opts.now || (() => Date.now());
    this.tickBusy = false, this.timer = null, this.sock = null, this.stopped = false;
    this.manualRequested = false;
    this.forceCheck = false;   // "Check for updates" works even when automatic updates are off
    this.job = { state: 'idle', targetVersion: null, manual: false, progress: 0, error: '', since: this.now() };
    this.available = null;
    this.prefs = { autoUpdate: true, lastSource: null };
    this.sched = { lastCheckAt: 0, lastCheckOk: null, lastCheckError: '', failCount: 0, nextCheckAt: 0 };
    this.lastResult = null;
    this.incompatible = null;
    this.failedUpdate = null;   // a version that failed is skipped automatically until a newer one or "Update now"
    this.load();
  }
  /* ---------- persistent state and release inspection ---------- */
  p(n) { return path.join(this.cfg.stateDir, n); }
  log(s) { this.cfg.log('[aggiornamento OS] ' + s); }
  bootIdNow() { return this.bootId; }

  load() {
    fs.mkdirSync(this.cfg.stateDir, { recursive: true });
    fs.mkdirSync(path.join(this.cfg.stateDir, 'downloads'), { recursive: true });
    fs.mkdirSync(path.join(this.cfg.stateDir, 'manifests'), { recursive: true });
    const prefs = readJson(this.p('prefs.json'), null), policy = readJson(this.cfg.policyFile, null) || {};
    const source = typeof policy.source === 'string' ? policy.source : '';
    const defaultAuto = typeof policy.autoUpdate === 'boolean' ? policy.autoUpdate : source !== 'local';
    if (!prefs) this.prefs = { autoUpdate: defaultAuto, lastSource: source || null };
    else {
      this.prefs = { autoUpdate: prefs.autoUpdate !== false, lastSource: prefs.lastSource || null };
      if (source && this.prefs.lastSource && source !== this.prefs.lastSource && source === 'local') this.prefs.autoUpdate = false;
      if (source) this.prefs.lastSource = source;
    }
    this.savePrefs();
    const st = readJson(this.p('state.json'), {});
    if (st.sched) this.sched = Object.assign(this.sched, st.sched);
    if (st.lastResult) this.lastResult = st.lastResult;
    if (st.incompatible) this.incompatible = st.incompatible;
    if (st.failedUpdate && st.failedUpdate.version) this.failedUpdate = st.failedUpdate;
    if (this.failedUpdate && !newer(this.failedUpdate.version, this.currentVersion())) this.failedUpdate = null;
    if (!this.sched.nextCheckAt) this.sched.nextCheckAt = this.now() + this.cfg.initialDelayMs;
    this.ensureBaseline();
    const avail = readJson(this.p('available.json'), null);
    if (avail) {
      try {
        const pub = fs.readFileSync(this.cfg.publicKeyPath, 'utf8');
        verifySignedManifest(avail, pub, this.cfg.allowHttp);
        if (newer(avail.version, this.currentVersion())) this.available = avail;
      } catch (e) { this.log('manifest disponibile ignorato: ' + e.message); }
    }
    if (this.available && this.failedUpdate && newer(this.available.version, this.failedUpdate.version)) this.failedUpdate = null;
    this.syncBlockedFailure();
  }
  savePrefs() { writeJson(this.p('prefs.json'), this.prefs); }
  saveState() {
    writeJson(this.p('state.json'), { sched: this.sched, lastResult: this.lastResult, incompatible: this.incompatible || null, failedUpdate: this.failedUpdate || null });
    if (this.available) writeJson(this.p('available.json'), this.available); else removeDurable(this.p('available.json'));
  }
  currentRel() { try { return path.basename(fs.readlinkSync(path.join(this.cfg.installDir, 'current'))); } catch (e) { return ''; } }
  releaseDir(id) { return path.join(this.cfg.installDir, 'releases', id); }
  currentVersion() {
    try { return JSON.parse(fs.readFileSync(path.join(this.releaseDir(this.currentRel()), 'package.json'), 'utf8')).version || '0.0.0'; } catch (e) { return '0.0.0'; }
  }
  releaseId(m) { return m.version + '-' + m.asset.sha256.slice(0, 12); }
  autoBlocked(m) {
    if (!m || !this.failedUpdate) return false;
    return !newer(m.version, this.failedUpdate.version);
  }
  recordFailure(m, why) {
    const version = (m && m.version) || this.job.targetVersion || (this.available && this.available.version) || '';
    this.failedUpdate = {
      version,
      releaseId: m && m.asset && m.asset.sha256 ? this.releaseId(m) : '',
      error: String(why || ''),
      at: this.now()
    };
    this.manualRequested = false;
    this.job = { state: 'failed', targetVersion: version || null, manual: false, progress: 0, error: String(why || ''), since: this.now() };
  }
  syncBlockedFailure() {
    const m = this.available;
    if (!m || !this.autoBlocked(m) || this.manualRequested) return false;
    if (this.currentRel() === this.releaseId(m) && !newer(m.version, this.currentVersion())) return false;
    this.job = {
      state: 'failed', targetVersion: m.version, manual: false, progress: 0,
      error: (this.failedUpdate && this.failedUpdate.error) || '', since: (this.failedUpdate && this.failedUpdate.at) || this.now()
    };
    return true;
  }
  manifestPath(id) { return this.p('manifests/' + id + '.json'); }
  baselinePath(id) { return this.p('manifests/' + id + '.local.json'); }
  // The release installed by Ansible has no signed update manifest. Snapshot its files once, in
  // root-owned state, so a later rollback can still verify that the previous release is intact.
  ensureBaseline(id) {
    id = id || this.currentRel(); if (!id || !fs.existsSync(this.releaseDir(id)) || fs.existsSync(this.baselinePath(id))) return;
    try {
      const files = {}, dir = this.releaseDir(id);
      for (const f of walkFiles(dir).sort()) files[f] = sha256File(path.join(dir, ...f.split('/')));
      const version = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
      writeJson(this.baselinePath(id), { baseline: true, version, files });
    } catch (e) { this.log('impronta della release installata non salvata: ' + e.message); }
  }
  readTxn() { return readJson(this.p('txn.json'), null); }
  writeTxn(t) { writeJson(this.p('txn.json'), t); }
  clearTxn() { removeDurable(this.p('txn.json')); }

  async verifyRelease(id, m) {
    m = m || readJson(this.manifestPath(id), null);
    try {
      if (m) {
        const pub = fs.readFileSync(this.cfg.publicKeyPath, 'utf8');
        verifySignedManifest(m, pub, this.cfg.allowHttp);
        if (this.releaseId(m) !== id) return false;
      } else {
        m = readJson(this.baselinePath(id), null);
        if (!m || m.baseline !== true) return false;
      }
      verifyExtracted(this.releaseDir(id), m);
      return true;
    } catch (e) { return false; }
  }
  async prepareRelease(m, onProgress) {
    const id = this.releaseId(m), finalDir = this.releaseDir(id);
    if (fs.existsSync(finalDir)) {
      if (await this.verifyRelease(id, m)) { writeJson(this.manifestPath(id), m); return id; }
      const bad = finalDir + '.bad-' + Date.now(); fs.renameSync(finalDir, bad); try { fs.rmSync(bad, { recursive: true, force: true }); } catch (e) {}
    }
    const dlDir = this.p('downloads'), archive = path.join(dlDir, 'runtime-' + m.asset.sha256.slice(0, 16) + '.tar.gz');
    await downloadArchive(m.asset.url, archive, m.asset, this.cfg.allowHttp, p => { this.job.progress = Math.round(p * 100); onProgress && onProgress(p); }, this.cfg.resume);
    const staging = path.join(this.cfg.installDir, 'releases', '.staging-' + id + '-' + process.pid);
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch (e) {}
    try {
      writeJson(this.manifestPath(id), m);
      await extractArchive(archive, staging, m);
      verifyExtracted(staging, m);
      fsyncTree(staging);
      fs.mkdirSync(path.join(this.cfg.installDir, 'releases'), { recursive: true });
      fs.renameSync(staging, finalDir);
      fsyncDir(path.join(this.cfg.installDir, 'releases'));
      this.log('versione ' + m.version + ' pronta in ' + id);
      return id;
    } finally {
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch (e) {}
    }
  }
  switchCurrent(id) {
    if (!fs.existsSync(this.releaseDir(id))) throw new Error('release non trovata: ' + id);
    const link = path.join(this.cfg.installDir, 'current'), tmp = path.join(this.cfg.installDir, '.current-' + process.pid + '-' + Date.now());
    try { fs.unlinkSync(tmp); } catch (e) {}
    fs.symlinkSync(path.join('releases', id), tmp);
    fs.renameSync(tmp, link);
    fsyncDir(this.cfg.installDir);
  }
  async server(req, ms) { return this.serverRpc(req, ms || 4000); }
  async waitHealthy(version) {
    const until = this.now() + this.cfg.healthTimeoutMs;
    let good = 0;
    while (this.now() < until && !this.stopped) {
      const h = await this.server({ cmd: 'hello' }, 2500);
      if (h && h.ok && h.version === version) {
        good++;
        if (good * 1000 >= this.cfg.trialStableMs) return true;
      } else good = 0;
      await new Promise(r => setTimeout(r, Math.max(250, Math.min(1000, this.cfg.trialStableMs))));
    }
    return false;
  }
  async resumeServer() {
    for (let i = 0; i < 5; i++) {
      const r = await this.server({ cmd: 'resume' }, 4000);
      if (r && r.ok) return true;
      await new Promise(x => setTimeout(x, 1000));
    }
    return false;
  }

  /* ---------- checks and scheduling ---------- */
  async fetchUpdate() {
    const pub = fs.readFileSync(this.cfg.publicKeyPath, 'utf8');
    const m = await fetchJson(this.cfg.manifestUrl, this.cfg.allowHttp);
    verifySignedManifest(m, pub, this.cfg.allowHttp);
    if (m.minUpdater > UPDATER_PROTOCOL) return { compatible: false, manifest: m };
    return { compatible: true, manifest: m };
  }
  async checkNow() {
    if (this.job.state === 'checking' || this.job.state === 'activating' || this.job.state === 'trial' || this.job.state === 'rolling-back') return;
    const manual = this.manualRequested;
    this.job = { state: 'checking', targetVersion: null, manual: false, progress: 0, error: '', since: this.now() };
    try {
      const r = await this.fetchUpdate(), m = r.manifest;
      this.sched.lastCheckAt = this.now(); this.sched.lastCheckOk = true; this.sched.lastCheckError = ''; this.sched.failCount = 0;
      if (!r.compatible) {
        this.available = null; this.incompatible = { version: m.version };
        this.manualRequested = false;
        this.job = { state: 'idle', targetVersion: null, manual: false, progress: 0, error: '', since: this.now() };
        this.log('versione ' + m.version + ' richiede un updater più nuovo');
      } else if (newer(m.version, this.currentVersion())) {
        this.incompatible = null;
        if (!this.available || this.available.version !== m.version || this.available.asset.sha256 !== m.asset.sha256) {
          this.available = m;
          this.log('disponibile RoomCurve ' + m.version);
        }
        if (this.failedUpdate && newer(m.version, this.failedUpdate.version)) this.failedUpdate = null;
        this.job = { state: 'idle', targetVersion: m.version, manual, progress: 0, error: '', since: this.now() };
      } else {
        this.available = null; this.incompatible = null;
        if (this.failedUpdate && !newer(this.failedUpdate.version, this.currentVersion())) this.failedUpdate = null;
        this.manualRequested = false;
        this.job = { state: 'idle', targetVersion: null, manual: false, progress: 0, error: '', since: this.now() };
      }
      this.sched.nextCheckAt = this.now() + this.cfg.checkMs;
    } catch (e) {
      this.sched.lastCheckAt = this.now(); this.sched.lastCheckOk = false; this.sched.lastCheckError = e.message; this.sched.failCount++;
      this.sched.nextCheckAt = this.now() + FAIL_DELAYS[Math.min(FAIL_DELAYS.length - 1, this.sched.failCount - 1)];
      this.job = { state: 'idle', targetVersion: this.available ? this.available.version : null, manual: this.manualRequested, progress: 0, error: '', since: this.now() };
      this.log('controllo non riuscito: ' + e.message);
    }
    if (!this.syncBlockedFailure() && this.job.state === 'checking') {
      this.job = { state: 'idle', targetVersion: this.available ? this.available.version : null, manual: this.manualRequested, progress: 0, error: '', since: this.now() };
    }
    this.saveState();
  }

  async tick() {
    if (this.tickBusy || this.stopped) return;
    this.tickBusy = true;
    try {
      if (this.readTxn()) { await this.reconcile(); return; }
      if (this.forceCheck || (this.prefs.autoUpdate && this.now() >= this.sched.nextCheckAt)) {
        this.forceCheck = false;
        await this.checkNow();
      }
      await this.work();
    } catch (e) {
      this.log('errore: ' + (e.stack || e.message));
      if (!['parking', 'activating', 'trial', 'rolling-back'].includes(this.job.state)) {
        if (this.available && (this.job.targetVersion === this.available.version || this.job.state !== 'idle')) this.recordFailure(this.available, e.message);
        else this.job = { ...this.job, state: 'failed', error: e.message };
        this.saveState();
      }
    } finally { this.tickBusy = false; }
  }
  /* ---------- prepare, wait for audio, activate ---------- */
  async work() {
    if (!this.available) {
      if (this.job.state === 'waiting-audio') this.job = { state: 'idle', targetVersion: null, manual: false, progress: 0, error: '', since: this.now() };
      return;
    }
    // A failed release stays skipped automatically until a newer version or an explicit "Update now".
    // Retrying it on every check would repeatedly park audio after a broken release.
    const m = this.available;
    const manual = this.manualRequested;
    if (this.autoBlocked(m) && !manual) {
      this.syncBlockedFailure();
      this.saveState(); return;
    }
    if (this.job.state === 'failed') this.job = { state: 'idle', targetVersion: m.version, manual, progress: 0, error: '', since: this.now() };
    if (!this.prefs.autoUpdate && !manual) {
      this.job = { state: 'idle', targetVersion: m.version, manual: false, progress: 0, error: '', since: this.now() };
      this.saveState(); return;
    }
    if (this.job.targetVersion !== m.version || this.job.manual !== manual) this.job = { state: 'idle', targetVersion: m.version, manual, progress: 0, error: '', since: this.now() };
    if (!['waiting-audio', 'failed'].includes(this.job.state)) {
      this.job.state = 'downloading'; this.job.progress = 0;
      try {
        const id = await this.prepareRelease(m, p => { this.job.state = p >= 1 ? 'preparing' : 'downloading'; });
        this.job.prepared = id;
      } catch (e) {
        this.recordFailure(m, e.message);
        this.log('preparazione non riuscita: ' + e.message);
        if (this.prefs.autoUpdate && !manual) this.sched.nextCheckAt = Math.min(this.sched.nextCheckAt, this.now() + FAIL_DELAYS[1]);
        this.saveState(); return;
      }
    }
    const id = this.releaseId(m);
    if (!(await this.verifyRelease(id, m)) || this.currentRel() === id) {
      if (this.currentRel() === id && !newer(m.version, this.currentVersion())) { this.available = null; this.failedUpdate = null; this.job = { state: 'idle', targetVersion: null, manual: false, progress: 0, error: '', since: this.now() }; this.manualRequested = false; this.saveState(); }
      return;
    }
    // Re-check the preference after a long download: turning automatic updates off cancels an automatic install.
    if (!this.prefs.autoUpdate && !this.manualRequested) { this.job = { state: 'idle', targetVersion: m.version, manual: false, progress: 0, error: '', since: this.now() }; this.saveState(); return; }
    const audio = await this.server({ cmd: 'audio' }, 3000);
    if (!audio || !audio.ok) { this.job.state = 'waiting-audio'; this.job.error = ''; this.job.waitingFor = 'server'; this.saveState(); return; }
    const idleFor = Math.max(0, this.now() - (+audio.idleSince || this.now()));
    const need = this.manualRequested ? this.cfg.manualIdleMs : this.cfg.autoIdleMs;
    if (audio.busy || audio.trial || idleFor < need) {
      this.job.state = 'waiting-audio'; this.job.error = ''; this.job.waitingFor = audio.busy ? 'audio' : 'idle';
      this.job.idleRemainingMs = audio.busy ? need : Math.max(0, need - idleFor);
      this.job.idleForMs = audio.busy ? 0 : idleFor;
      this.saveState(); return;
    }
    // The user may have switched automatic updates off while the audio query was in flight.
    if (!this.prefs.autoUpdate && !this.manualRequested) {
      this.job = { state: 'idle', targetVersion: m.version, manual: false, progress: 0, error: '', since: this.now() };
      this.saveState(); return;
    }
    this.job.state = 'activating'; this.job.waitingFor = '';
    this.saveState();
    await this.activate(m, id);
  }

  async activate(m, id) {
    const prev = this.currentRel(), prevVersion = this.currentVersion();
    if (!prev || prev === id) { this.recordFailure(m, 'release precedente non trovata'); this.saveState(); return; }
    if (!(await this.verifyRelease(prev))) { this.recordFailure(m, 'la release installata non supera la verifica; aggiornamento annullato'); this.saveState(); return; }
    const txn = { schema: 1, token: crypto.randomBytes(12).toString('hex'), phase: 'parking', targetVersion: m.version, targetRelease: id, trialRelease: id, previousRelease: prev, previousVersion: prevVersion, attempts: 0, lastBootId: this.bootIdNow(), createdAt: this.now() };
    this.writeTxn(txn);
    const park = await this.server({ cmd: 'park', token: txn.token }, 8000);
    if (!park || !park.ok) {
      this.clearTxn();
      this.job.state = 'waiting-audio'; this.job.waitingFor = 'audio'; this.job.error = ''; this.saveState();
      if (park && park.leftBusy) await this.server({ cmd: 'resume' }, 3000);
      return;
    }
    txn.phase = 'trial'; txn.attempts = 1; txn.lastBootId = this.bootIdNow(); this.writeTxn(txn);
    try {
      this.switchCurrent(id);
    } catch (e) {
      this.clearTxn();
      await this.resumeServer();
      this.recordFailure(m, 'attivazione non riuscita: ' + e.message);
      this.saveState(); return;
    }
    await this.restartServer().catch(e => this.log('riavvio: ' + e.message));
    const healthy = await this.waitHealthy(m.version);
    if (healthy) await this.confirm(txn, m);
    else await this.rollback(txn, m, 'la nuova versione non si avvia correttamente');
  }

  /* ---------- confirmation, cleanup and rollback ---------- */
  async confirm(txn, m) {
    this.lastResult = { ok: true, from: txn.previousVersion, to: m.version, at: this.now(), error: '' };
    if (this.available && this.available.version === m.version) this.available = null;
    this.failedUpdate = null;
    this.manualRequested = false;
    this.job = { state: 'idle', targetVersion: null, manual: false, progress: 0, error: '', since: this.now() };
    this.sched.nextCheckAt = this.now() + this.cfg.checkMs;
    this.saveState();
    this.clearTxn();
    await this.resumeServer();
    this.log('aggiornato ' + txn.previousVersion + ' -> ' + m.version);
    this.cleanup(txn);
  }
  cleanup(txn) {
    try {
      const keep = new Set([this.currentRel(), txn.previousRelease, txn.trialRelease].filter(Boolean));
      const rel = path.join(this.cfg.installDir, 'releases');
      for (const n of fs.readdirSync(rel)) {
        if (keep.has(n) || n.startsWith('.')) continue;
        if (txn && n === this.releaseId(txn)) continue;
        try { fs.rmSync(path.join(rel, n), { recursive: true, force: true }); } catch (e) {}
      }
      // Completed archives are only needed until the release is prepared and confirmed.
      // Interrupted .part files are kept so the next attempt can resume them.
      const dl = this.p('downloads');
      for (const n of fs.readdirSync(dl)) {
        if (!/^runtime-[a-f0-9]+\.tar\.gz$/.test(n)) continue;
        try { fs.rmSync(path.join(dl, n), { force: true }); } catch (e) {}
      }
    } catch (e) {}
  }
  async rollback(txn, m, why) {
    this.log('rollback: ' + why);
    this.job = { ...this.job, state: 'rolling-back', error: why };
    txn.phase = 'rollback'; txn.trialRelease = null; this.writeTxn(txn);
    try {
      if (txn.previousRelease && fs.existsSync(this.releaseDir(txn.previousRelease))) this.switchCurrent(txn.previousRelease);
      await this.restartServer().catch(e => this.log('riavvio per rollback: ' + e.message));
      const back = await this.waitHealthy(txn.previousVersion);
      this.clearTxn();
      if (back) await this.resumeServer();
      this.lastResult = { ok: false, from: txn.previousVersion, to: m.version, at: this.now(), error: why };
      this.recordFailure(m, why);
      this.sched.nextCheckAt = this.now() + this.cfg.checkMs;
      this.saveState();
    } catch (e) {
      this.log('rollback non riuscito: ' + e.message);
      const error = why + '; rollback: ' + e.message;
      this.lastResult = { ok: false, from: txn.previousVersion, to: m.version, at: this.now(), error };
      this.recordFailure(m, error);
      this.saveState();
    }
  }
  /* ---------- startup reconciliation after a crash or power loss ---------- */
  async reconcile() {
    const txn = this.readTxn(); if (!txn) return;
    const cur = this.currentRel();
    if (txn.phase === 'parking') {
      // Nothing was switched yet. If a switch somehow happened, treat it as a trial.
      if (cur === txn.trialRelease) { txn.phase = 'trial'; this.writeTxn(txn); return this.reconcileTrial(txn); }
      this.clearTxn(); await this.resumeServer(); return;
    }
    if (txn.phase === 'trial' && cur === txn.trialRelease) return this.reconcileTrial(txn);
    if (txn.phase === 'rollback' || (txn.previousRelease && cur === txn.previousRelease)) {
      // Rollback had already selected the old release when power was lost.
      const ok = await this.waitHealthy(txn.previousVersion);
      this.clearTxn();
      if (ok) await this.resumeServer();
      this.lastResult = { ok: false, from: txn.previousVersion, to: txn.targetVersion, at: this.now(), error: 'aggiornamento interrotto; ripristinata la versione precedente' };
      this.recordFailure({ version: txn.targetVersion }, this.lastResult.error);
      this.sched.nextCheckAt = this.now() + this.cfg.checkMs; this.saveState(); return;
    }
    await this.reconcileTrial(txn);
  }
  async reconcileTrial(txn) {
    const m = readJson(this.manifestPath(txn.trialRelease), null);
    if (this.bootIdNow() !== txn.lastBootId) {
      txn.attempts = (+txn.attempts || 0) + 1; txn.lastBootId = this.bootIdNow(); this.writeTxn(txn);
    }
    this.job = { state: 'trial', targetVersion: txn.targetVersion, manual: false, progress: 0, error: '', since: this.now() };
    if (txn.attempts > this.cfg.maxTrialBoots) {
      return this.rollback(txn, m || { version: txn.targetVersion }, 'la nuova versione non è stata confermata dopo ' + this.cfg.maxTrialBoots + ' avvii');
    }
    const valid = m && await this.verifyRelease(txn.trialRelease, m);
    const healthy = valid && await this.waitHealthy(txn.targetVersion);
    if (healthy) await this.confirm(txn, m);
    else await this.rollback(txn, m || { version: txn.targetVersion }, 'la nuova versione non si avvia correttamente');
  }

  setAuto(on) {
    this.prefs.autoUpdate = !!on; this.savePrefs();
    if (on) this.sched.nextCheckAt = this.now();
    else if (!this.manualRequested) this.manualRequested = false;
    this.savePrefs();
  }
  requestInstall() {
    if (!this.available) return { ok: false, error: 'nessun aggiornamento disponibile' };
    if (this.currentRel() === this.releaseId(this.available)) return { ok: false, error: 'aggiornamento già installato' };
    this.manualRequested = true;
    if (this.job.state === 'failed') this.job = { state: 'idle', targetVersion: this.available.version, manual: true, progress: 0, error: '', since: this.now() };
    return { ok: true };
  }
  cancel() {
    if (['parking', 'activating', 'trial', 'rolling-back'].includes(this.job.state)) return { ok: false, error: 'l\'aggiornamento è già in corso' };
    this.manualRequested = false;
    if (!this.syncBlockedFailure() && !this.prefs.autoUpdate) this.job = { state: 'idle', targetVersion: this.available ? this.available.version : null, manual: false, progress: 0, error: '', since: this.now() };
    return { ok: true };
  }
  publicStatus() {
    const cur = this.currentVersion();
    return {
      enabled: true, currentVersion: cur, autoUpdate: this.prefs.autoUpdate !== false,
      checkIntervalHours: Math.round(this.cfg.checkMs / 3600000), autoIdleMinutes: Math.round(this.cfg.autoIdleMs / 60000),
      lastCheckAt: this.sched.lastCheckAt || 0, lastCheckOk: this.sched.lastCheckOk, lastCheckError: this.sched.lastCheckError || '',
      nextCheckAt: this.sched.nextCheckAt || 0,
      update: this.available && newer(this.available.version, cur) ? { version: this.available.version, releaseUrl: this.available.releaseUrl || '', size: this.available.asset.size } : null,
      incompatible: this.incompatible || null,
      job: { state: this.job.state || 'idle', targetVersion: this.job.targetVersion || null, manual: !!this.manualRequested, autoSkipped: !!(this.available && this.autoBlocked(this.available) && !this.manualRequested), progress: this.job.progress || 0, error: this.job.error || '', waitingFor: this.job.waitingFor || '', idleForMinutes: Math.floor((this.job.idleForMs || 0) / 60000), idleRemainingMinutes: Math.ceil((this.job.idleRemainingMs || 0) / 60000), updatedAt: this.job.since || 0 },
      lastResult: this.lastResult
    };
  }

  /* ---------- local control socket ---------- */
  listen() {
    fs.mkdirSync(path.dirname(this.cfg.socketPath), { recursive: true });
    try { fs.unlinkSync(this.cfg.socketPath); } catch (e) {}
    return new Promise((resolve, reject) => {
      const srv = net.createServer(sock => {
        let buf = '';
        sock.on('error', () => {});
        sock.on('data', async d => {
          buf += d; if (buf.length > 16384) { sock.destroy(); return; }
          if (!buf.includes('\n')) return;
          let req; try { req = JSON.parse(buf.slice(0, buf.indexOf('\n'))); } catch (e) { sock.end(JSON.stringify({ ok: false, error: 'richiesta non valida' }) + '\n'); return; }
          const reply = v => { try { sock.end(JSON.stringify(v) + '\n'); } catch (e) {} };
          try {
            if (req.cmd === 'status') reply({ ok: true, value: this.publicStatus() });
            else if (req.cmd === 'check') { this.forceCheck = true; this.sched.nextCheckAt = this.now(); if (!this.tickBusy) this.tick(); reply({ ok: true, value: true }); }
            else if (req.cmd === 'set-auto') { this.setAuto(req.enabled === true); if (!this.tickBusy) this.tick(); reply({ ok: true, value: this.prefs.autoUpdate }); }
            else if (req.cmd === 'install') { const r = this.requestInstall(); if (r.ok && !this.tickBusy) this.tick(); reply(r); }
            else if (req.cmd === 'cancel') { const r = this.cancel(); if (r.ok && !this.tickBusy) this.tick(); reply(r); }
            else reply({ ok: false, error: 'comando sconosciuto' });
          } catch (e) { reply({ ok: false, error: e.message }); }
        });
      });
      srv.on('error', reject);
      srv.listen(this.cfg.socketPath, () => { try { fs.chmodSync(this.cfg.socketPath, 0o660); } catch (e) {} resolve(srv); });
    });
  }
  async start() {
    this.sock = await this.listen();
    this.timer = setInterval(() => { this.tick().catch(e => this.log(e.message)); }, this.cfg.tickMs);
    if (this.timer.unref) this.timer.unref();
    setImmediate(() => this.tick().catch(e => this.log(e.message)));
  }
  async stop() { this.stopped = true; clearInterval(this.timer); if (this.sock) await new Promise(r => this.sock.close(r)); try { fs.unlinkSync(this.cfg.socketPath); } catch (e) {} }
}

function runDaemon() {
  const daemon = new UpdateDaemon({
    restartServer: async () => {
      const user = process.env.ROOMCURVE_UPDATE_USER || 'roomcurve';
      const uid = process.env.ROOMCURVE_UPDATE_UID || '';
      const unit = process.env.ROOMCURVE_UPDATE_SERVER_UNIT || 'roomcurve-server.service';
      // A root system service may not talk to another user's systemd directly ("Operation not permitted").
      // Enter the roomcurve user first, exactly like the Ansible playbook does.
      const home = process.env.ROOMCURVE_UPDATE_HOME || '/home/roomcurve';
      await execFileP('runuser', ['-u', user, '--', 'env', 'HOME=' + home, 'XDG_RUNTIME_DIR=/run/user/' + uid, 'DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/' + uid + '/bus', '/usr/bin/systemctl', '--user', 'restart', unit], { timeout: 30000 });
    }
  });
  const stop = () => daemon.stop().finally(() => process.exit(0));
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  daemon.start().catch(e => { daemon.log('avvio non riuscito: ' + e.message); process.exit(1); });
}

if (require.main === module) runDaemon();
module.exports = { UpdateDaemon, AUTO_IDLE_MS, ...require('./lib-core.js') };
