'use strict';
/* RoomCurve OS updater core: signed manifests, durable writes, resumable downloads,
   safe archive operations and verification. Kept separate from the daemon state machine so
   these security-sensitive helpers can be tested and read on their own. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const net = require('net');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);

const SCHEMA = 1;
const UPDATER_PROTOCOL = 1;
const AUTO_IDLE_MS = 30 * 60 * 1000;          // automatic updates wait for 30 continuous idle minutes
const MANUAL_IDLE_MS = 3000;                  // explicit install waits only for playback to stop
const CHECK_MS = 12 * 60 * 60 * 1000;
const FAIL_DELAYS = [15 * 60 * 1000, 60 * 60 * 1000, 3 * 60 * 60 * 1000, 6 * 60 * 60 * 1000];
const MAX_TRIAL_BOOTS = 3;
const ALLOWED_TOP = new Set(['package.json', 'LICENSE.txt', 'THIRD-PARTY.txt']);

function vnum(v) { return String(v || '').replace(/^v/, '').split('-')[0].split('.').map(x => parseInt(x, 10) || 0); }
function newer(a, b) {
  const x = vnum(a), y = vnum(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return !/-/.test(String(a || '')) && /-/.test(String(b || ''));
}
function safeVersion(v) { return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(v || '')); }
function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}
function verifySignedManifest(m, publicKey, allowHttp) {
  if (!m || m.schema !== SCHEMA || !safeVersion(m.version) || !m.asset || !m.files || typeof m.files !== 'object') throw new Error('manifest non valido');
  if (!publicKey) throw new Error('chiave pubblica degli aggiornamenti non configurata');
  const sig = Buffer.from(String(m.signature || ''), 'base64');
  const copy = { ...m }; delete copy.signature;
  const pub = crypto.createPublicKey(publicKey);
  if (!crypto.verify(null, Buffer.from(canonical(copy)), pub, sig)) throw new Error('firma dell\'aggiornamento non valida');
  const a = m.asset;
  if (!/^[a-f0-9]{64}$/.test(String(a.sha256 || '')) || !(Number.isSafeInteger(a.size) && a.size > 0) || typeof a.url !== 'string' || !(allowHttp ? /^https?:\/\// : /^https:\/\//).test(a.url)) throw new Error('file dell\'aggiornamento non valido');
  if (!(Number.isSafeInteger(m.minUpdater) && m.minUpdater >= 1)) throw new Error('versione minima dell\'updater non valida');
  return m;
}

function durableWrite(file, data, mode) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  const fd = fs.openSync(tmp, 'w', mode || 0o644);
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
  try { const d = fs.openSync(dir, 'r'); try { fs.fsyncSync(d); } finally { fs.closeSync(d); } } catch (e) {}
}
function writeJson(file, o) { durableWrite(file, JSON.stringify(o, null, 2) + '\n'); }
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } }
function removeDurable(file) { try { fs.unlinkSync(file); const d = fs.openSync(path.dirname(file), 'r'); try { fs.fsyncSync(d); } finally { fs.closeSync(d); } } catch (e) {} }
function fsyncDir(dir) { try { const d = fs.openSync(dir, 'r'); try { fs.fsyncSync(d); } finally { fs.closeSync(d); } } catch (e) {} }
function fsyncTree(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) fsyncTree(p);
    else if (e.isFile()) { const fd = fs.openSync(p, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
  }
  fsyncDir(dir);
}
function walkFiles(dir, base) {
  base = base || dir; const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p, base));
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'));
    else throw new Error('file non ammesso nel pacchetto: ' + path.relative(base, p));
  }
  return out;
}

function rpc(socketPath, req, timeoutMs) {
  return new Promise(resolve => {
    let done = false, buf = '';
    const finish = v => { if (done) return; done = true; try { s.destroy(); } catch (e) {} resolve(v); };
    const s = net.connect(socketPath);
    s.setTimeout(timeoutMs || 4000, () => finish({ ok: false, error: 'timeout' }));
    s.on('error', e => finish({ ok: false, error: e.code || e.message }));
    s.on('connect', () => { try { s.write(JSON.stringify(req) + '\n'); } catch (e) { finish({ ok: false, error: e.message }); } });
    s.on('data', d => { buf += d; if (buf.includes('\n')) { try { finish(JSON.parse(buf.slice(0, buf.indexOf('\n')))); } catch (e) { finish({ ok: false, error: 'risposta non valida' }); } } });
    s.on('close', () => finish({ ok: false, error: 'connessione chiusa' }));
  });
}

function httpError(code) { return new Error('HTTP ' + code); }
function requestStream(url, headers, allowHttp, redirects) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('indirizzo non valido')); }
    if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) return reject(new Error('servizio aggiornamenti non sicuro'));
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { headers: { 'User-Agent': 'RoomCurve-OS-Updater/1', ...headers } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && (redirects || 0) < 6) {
        res.resume();
        const next = new URL(res.headers.location, u).toString();
        return resolve(requestStream(next, headers, allowHttp, (redirects || 0) + 1));
      }
      resolve({ req, res });
    });
    req.setTimeout(30000, () => req.destroy(new Error('rete non disponibile')));
    req.on('error', reject);
  });
}
async function fetchJson(url, allowHttp) {
  const { res } = await requestStream(url, { Accept: 'application/json' }, allowHttp);
  if (res.statusCode !== 200) { res.resume(); throw httpError(res.statusCode); }
  let s = ''; for await (const c of res) { s += c; if (s.length > 1024 * 1024) throw new Error('manifest troppo grande'); }
  try { return JSON.parse(s); } catch (e) { throw new Error('manifest non leggibile'); }
}

// Download resumable. The partial file is never used by activation.
async function downloadArchive(url, dest, expected, allowHttp, onProgress, resume) {
  if (fs.existsSync(dest) && fs.statSync(dest).size === expected.size) {
    if (sha256File(dest) === expected.sha256) return dest;
    try { fs.unlinkSync(dest); } catch (e) {}
  }
  const part = dest + '.part', metaFile = part + '.json', meta = readJson(metaFile, {});
  let have = 0; try { have = fs.statSync(part).size; } catch (e) {}
  if (!resume || have > expected.size || (meta.url && meta.url !== url)) { try { fs.unlinkSync(part); } catch (e) {} have = 0; }
  if (have === expected.size && have > 0) {
    if (sha256File(part) === expected.sha256) { fs.renameSync(part, dest); try { fs.unlinkSync(metaFile); } catch (e) {} fsyncDir(path.dirname(dest)); return dest; }
    try { fs.unlinkSync(part); } catch (e) {} have = 0;
  }
  const headers = { Accept: 'application/octet-stream' };
  if (have > 0) { headers.Range = 'bytes=' + have + '-'; if (meta.etag) headers['If-Range'] = meta.etag; }
  let { req, res } = await requestStream(url, headers, allowHttp);
  if (res.statusCode === 416 && have > 0) {
    res.resume(); try { fs.unlinkSync(part); } catch (e) {} have = 0; delete headers.Range; delete headers['If-Range'];
    ({ req, res } = await requestStream(url, headers, allowHttp));
  }
  if (![200, 206].includes(res.statusCode)) { res.resume(); throw httpError(res.statusCode); }
  if (res.statusCode === 200) have = 0;
  if (res.headers.etag) writeJson(metaFile, { url, etag: res.headers.etag });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const ws = fs.createWriteStream(part, { flags: have > 0 ? 'a' : 'w' });
  let got = have, last = Date.now();
  res.on('data', c => { got += c.length; if (Date.now() - last > 250) { last = Date.now(); onProgress && onProgress(Math.min(1, got / expected.size)); } });
  await new Promise((resolve, reject) => {
    res.on('error', reject); ws.on('error', reject);
    ws.on('finish', resolve);
    res.pipe(ws);
  });
  if (got !== expected.size) throw new Error('download incompleto');
  if (sha256File(part) !== expected.sha256) { try { fs.unlinkSync(part); } catch (e) {} try { fs.unlinkSync(metaFile); } catch (e) {} throw new Error('checksum del download non corrispondente'); }
  { const fd = fs.openSync(part, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
  fs.renameSync(part, dest);
  try { fs.unlinkSync(metaFile); } catch (e) {}
  fsyncDir(path.dirname(dest));
  onProgress && onProgress(1);
  return dest;
}

function checkArchiveNames(names) {
  for (const raw of names) {
    const n = String(raw).replace(/^\.\//, '');
    if (!n || n === '.' || n.startsWith('/') || n.includes('\\')) throw new Error('percorso non ammesso nel pacchetto');
    const parts = n.split('/').filter(Boolean);
    if (parts.some(p => p === '..' || p === '.')) throw new Error('percorso non ammesso nel pacchetto');
    if (parts.length === 1) {
      if (!ALLOWED_TOP.has(parts[0]) && !/^app$|^server$/.test(parts[0])) throw new Error('file non ammesso nel pacchetto: ' + n);
    } else if (!(parts[0] === 'app' || (parts[0] === 'server' && (parts[1] === 'headless.js' || parts[1] === 'machine-audio.js' || parts[1] === 'os-update.js')))) {
      throw new Error('file non ammesso nel pacchetto: ' + n);
    }
  }
}

async function extractArchive(archive, staging, manifest) {
  const { stdout: list } = await execFileP('tar', ['-tzf', archive], { maxBuffer: 16 * 1024 * 1024 });
  const names = list.split(/\r?\n/).filter(Boolean);
  checkArchiveNames(names);
  const { stdout: verbose } = await execFileP('tar', ['-tvzf', archive], { maxBuffer: 16 * 1024 * 1024 });
  for (const line of verbose.split(/\r?\n/).filter(Boolean)) if (!/^[-d]/.test(line)) throw new Error('collegamenti non ammessi nel pacchetto');
  fs.mkdirSync(staging, { recursive: true });
  await execFileP('tar', ['-xzf', archive, '-C', staging, '--no-same-owner', '--no-same-permissions'], { maxBuffer: 16 * 1024 * 1024 });
  const files = walkFiles(staging).sort();
  const want = Object.keys(manifest.files).sort();
  if (JSON.stringify(files) !== JSON.stringify(want)) throw new Error('contenuto del pacchetto diverso dal manifest');
}

function verifyExtracted(dir, manifest) {
  const files = walkFiles(dir).sort();
  const want = Object.keys(manifest.files).sort();
  if (JSON.stringify(files) !== JSON.stringify(want)) throw new Error('contenuto del pacchetto diverso dal manifest');
  for (const f of files) {
    const h = sha256File(path.join(dir, ...f.split('/')));
    if (h !== manifest.files[f]) throw new Error('file rovinato nel pacchetto: ' + f);
  }
  let pkg; try { pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch (e) { throw new Error('package.json non valido'); }
  if (pkg.version !== manifest.version) throw new Error('versione del pacchetto diversa dal manifest');
}

module.exports = {
  SCHEMA, UPDATER_PROTOCOL, vnum, newer, safeVersion, sha256File, canonical, verifySignedManifest,
  durableWrite, writeJson, readJson, removeDurable, fsyncDir, fsyncTree, walkFiles, rpc, fetchJson,
  downloadArchive, checkArchiveNames, extractArchive, verifyExtracted
};
