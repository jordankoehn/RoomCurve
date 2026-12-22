'use strict';
// Static checks for the RoomCurve OS Ansible provisioning files and the S/PDIF watcher.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

const site = read('ansible', 'site.yml');
const spdifPlay = read('ansible', 'spdif.yml');
const serverUnit = read('ansible', 'roles', 'roomcurve_server', 'templates', 'roomcurve-server.service.j2');
const envFile = read('ansible', 'roles', 'roomcurve_server', 'templates', 'server.env.j2');
const audioTasks = read('ansible', 'roles', 'roomcurve_audio', 'tasks', 'main.yml');
const camillaTasks = read('ansible', 'roles', 'roomcurve_camilladsp', 'tasks', 'main.yml');
const spdifUnit = read('ansible', 'roles', 'roomcurve_spdif', 'templates', 'roomcurve-spdif-watcher.service.j2');
const spdifScript = read('ansible', 'roles', 'roomcurve_spdif', 'files', 'spdif_watcher.py');
const wireplumber = read('ansible', 'roles', 'roomcurve_spdif', 'templates', '51-roomcurve-spdif.conf.j2');

assert.match(site, /hosts: roomcurve_os/);
for (const role of ['roomcurve_base', 'roomcurve_audio', 'roomcurve_camilladsp', 'roomcurve_server']) {
  assert.match(site, new RegExp(`- ${role}`), `site.yml includes ${role}`);
}
assert.match(spdifPlay, /- roomcurve_spdif/, 'optional S/PDIF playbook uses the optional role');
assert.doesNotMatch(site, /roomcurve_spdif/, 'site.yml does not enable the CM6202 bridge by default');

assert.match(serverUnit, /ExecStart=\{\{ roomcurve_node_bin \}\} \{\{ roomcurve_install_dir \}\}\/server\/headless\.js/);
assert.match(serverUnit, /Environment=ROOMCURVE_DATA_DIR=\{\{ roomcurve_data_dir \}\}/);
assert.match(serverUnit, /EnvironmentFile=-/);
assert.match(serverUnit, /WantedBy=default\.target/);
assert.doesNotMatch(serverUnit, /electron|xvfb/i);
assert.match(serverUnit, /LimitRTPRIO=95/);
assert.match(envFile, /ROOMCURVE_SERVER_KEY/);
assert.match(audioTasks, /pipewire-pulse\.socket/);
assert.match(audioTasks, /wireplumber\.service/);
assert.match(camillaTasks, /camilladsp-linux-pulseaudio-/);
assert.match(camillaTasks, /checksum: >-\s+sha256:/);

assert.match(spdifUnit, /spdif_watcher\.py/);
assert.match(spdifUnit, /PULSE_SINK=\{\{ roomcurve_spdif_sink \}\}/);
assert.match(spdifUnit, /WantedBy=default\.target/);
assert.match(wireplumber, /node\.disabled = true/);
assert.doesNotMatch(spdifScript, /websocket|SetConfigFilePath|CDSP_WS_URL/, 'watcher never drives CamillaDSP directly');
assert.match(spdifScript, /IEC61937_SYNC_LE/);
assert.match(spdifScript, /-f", "pulse"/);
assert.match(spdifScript, /"-ac", "8"/);
assert.match(spdifScript, /pan=7\.1/);

const py = spawnSync('python3', ['-c', `
import importlib.util
spec = importlib.util.spec_from_file_location('w', ${JSON.stringify(path.join(root, 'ansible/roles/roomcurve_spdif/files/spdif_watcher.py'))})
w = importlib.util.module_from_spec(spec); spec.loader.exec_module(w)
assert w.detect_mode(b'\\x72\\xf8\\x1f\\x4e') == 'ac3'
assert w.detect_mode(b'\\0' * 32) == 'pcm'
ac3 = ' '.join(w.decoder_command('ac3'))
pcm = ' '.join(w.decoder_command('pcm'))
assert '-f spdif' in ac3 and 'pan=7.1' in ac3 and '-f pulse' in ac3 and '-device roomcurve' in ac3
assert '-f s16le' in pcm and '-ac 8' in pcm and '-f pulse' in pcm
print('ok')
`], { encoding: 'utf8' });
if (py.error && py.error.code === 'ENOENT') {
  console.log('roomcurve-os: python3 not found, skipped watcher command checks');
} else {
  assert.equal(py.status, 0, py.stderr || py.stdout);
  assert.match(py.stdout, /ok/);
}
console.log('roomcurve-os: PASS');
