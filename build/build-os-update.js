#!/usr/bin/env node
'use strict';
/* Builds the RoomCurve OS runtime update: a small immutable archive plus a signed manifest.
   Usage: ROOMCURVE_UPDATE_PRIVATE_KEY="$(cat private.pem)" node build/build-os-update.js
   Output: OUT/RoomCurve-OS-runtime.tar.gz and OUT/roomcurve-os-update.json. Upload the archive first,
   then the manifest (both have fixed names; the app fetches .../releases/latest/download/roomcurve-os-update.json). */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { canonical } = require('../updater/lib-core.js');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = process.env.ROOMCURVE_UPDATE_VERSION || pkg.version;
const tag = process.env.ROOMCURVE_UPDATE_TAG || ('v' + version);
const out = path.resolve(process.env.ROOMCURVE_UPDATE_OUT || path.join(root, 'dist-os-update'));
const base = (process.env.ROOMCURVE_UPDATE_BASE_URL || ('https://github.com/orlandinialle12/RoomCurve/releases/download/' + tag)).replace(/\/$/, '');
const assetName = 'RoomCurve-OS-runtime.tar.gz';
const minUpdater = +(process.env.ROOMCURVE_UPDATE_MIN_UPDATER || 1);
let privateKey = process.env.ROOMCURVE_UPDATE_PRIVATE_KEY || '';
if (!privateKey && process.env.ROOMCURVE_UPDATE_PRIVATE_KEY_FILE) privateKey = fs.readFileSync(process.env.ROOMCURVE_UPDATE_PRIVATE_KEY_FILE, 'utf8');
if (!privateKey) { console.error('ROOMCURVE_UPDATE_PRIVATE_KEY (or _FILE) is required'); process.exit(2); }
const pubFile = process.env.ROOMCURVE_UPDATE_PUBLIC_KEY_FILE || path.join(root, 'build', 'os-update-public.pem');
try {
  const derived = crypto.createPublicKey(crypto.createPrivateKey(privateKey)).export({ type: 'spki', format: 'pem' });
  if (fs.existsSync(pubFile) && derived.trim() !== fs.readFileSync(pubFile, 'utf8').trim()) {
    console.error('The signing key does not match ' + pubFile + '. Replace the public key in the image/provisioning too.');
    process.exit(2);
  }
} catch (e) { console.error('Invalid private key: ' + e.message); process.exit(2); }

function copy(from, to) { fs.cpSync(path.join(root, from), path.join(stage, to), { recursive: true, dereference: false, filter: s => !/\.(map|log)$/.test(s) }); }
function walk(dir, baseDir, list) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, baseDir, list);
    else if (e.isFile()) list.push(path.relative(baseDir, p).split(path.sep).join('/'));
    else throw new Error('unexpected non-regular file: ' + p);
  }
  return list;
}
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'roomcurve-os-update-'));
try {
  copy('package.json', 'package.json'); copy('LICENSE.txt', 'LICENSE.txt'); copy('THIRD-PARTY.txt', 'THIRD-PARTY.txt');
  if (version !== pkg.version) {
    const staged = JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8'));
    staged.version = version; fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(staged, null, 2) + '\n');
  }
  copy('app', 'app');
  fs.mkdirSync(path.join(stage, 'server'), { recursive: true });
  for (const f of ['headless.js', 'machine-audio.js', 'os-update.js']) copy('server/' + f, 'server/' + f);
  const files = walk(stage, stage, []).sort();
  const hashes = {}; for (const f of files) hashes[f] = crypto.createHash('sha256').update(fs.readFileSync(path.join(stage, ...f.split('/')))).digest('hex');
  fs.mkdirSync(out, { recursive: true });
  const archive = path.join(out, assetName), tmp = path.join(out, assetName + '.tmp');
  const tarArgs = ['--sort=name', '--mtime=UTC 2020-01-01', '--owner=0', '--group=0', '--numeric-owner', '-cf', '-', ...files];
  const tar = execFileSync('tar', tarArgs, { cwd: stage, maxBuffer: 1024 * 1024 * 1024 });
  const gz = require('zlib').gzipSync(tar, { level: 9 });
  fs.writeFileSync(tmp, gz); fs.renameSync(tmp, archive);
  const sha256 = crypto.createHash('sha256').update(gz).digest('hex'), size = gz.length;
  const manifest = {
    schema: 1, minUpdater, version, tag, releaseUrl: 'https://github.com/orlandinialle12/RoomCurve/releases/tag/' + encodeURIComponent(tag), publishedAt: new Date().toISOString(),
    asset: { name: assetName, url: base + '/' + assetName, sha256, size }, files: hashes
  };
  const sig = crypto.sign(null, Buffer.from(canonical(manifest)), crypto.createPrivateKey(privateKey)).toString('base64');
  manifest.signature = sig;
  fs.writeFileSync(path.join(out, 'roomcurve-os-update.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log('built ' + archive + ' (' + size + ' bytes, sha256 ' + sha256 + ')');
  console.log('built ' + path.join(out, 'roomcurve-os-update.json'));
} finally { fs.rmSync(stage, { recursive: true, force: true }); }
