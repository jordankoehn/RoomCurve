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
const receiversPlay = read('ansible', 'receivers.yml');
const bluetoothTasks = read('ansible', 'roles', 'roomcurve_bluetooth', 'tasks', 'main.yml');
const bluetoothUnit = read('ansible', 'roles', 'roomcurve_bluetooth', 'templates', 'roomcurve-bluetooth.service.j2');
const bluetoothAlsa = read('ansible', 'roles', 'roomcurve_bluetooth', 'templates', 'roomcurve-pulse.conf.j2');
const bluetoothPrepare = read('ansible', 'roles', 'roomcurve_bluetooth', 'files', 'roomcurve-bluetooth-prepare');
const airplayTasks = read('ansible', 'roles', 'roomcurve_airplay', 'tasks', 'main.yml');
const airplayConfig = read('ansible', 'roles', 'roomcurve_airplay', 'templates', 'airplay.conf.j2');
const airplayUnit = read('ansible', 'roles', 'roomcurve_airplay', 'templates', 'roomcurve-airplay.service.j2');
const spotifyTasks = read('ansible', 'roles', 'roomcurve_spotify', 'tasks', 'main.yml');
const spotifyUnit = read('ansible', 'roles', 'roomcurve_spotify', 'templates', 'roomcurve-spotify.service.j2');
const spotifyEnv = read('ansible', 'roles', 'roomcurve_spotify', 'templates', 'spotify.env.j2');
const serverUnit = read('ansible', 'roles', 'roomcurve_server', 'templates', 'roomcurve-server.service.j2');
const envFile = read('ansible', 'roles', 'roomcurve_server', 'templates', 'server.env.j2');
const baseTasks = read('ansible', 'roles', 'roomcurve_base', 'tasks', 'main.yml');
const userManagerUnit = read('ansible', 'roles', 'roomcurve_base', 'templates', 'roomcurve-user-manager.service.j2');
const userManagerDropin = read('ansible', 'roles', 'roomcurve_base', 'templates', 'user@.service.conf.j2');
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

for (const [role, tag] of [['roomcurve_bluetooth', 'bluetooth'], ['roomcurve_airplay', 'airplay'], ['roomcurve_spotify', 'spotify']]) {
  assert.match(receiversPlay, new RegExp(`role: ${role}[\\s\\S]{0,80}tags: \\[${tag}\\]`), `receivers.yml includes ${role} under tag ${tag}`);
}
assert.doesNotMatch(site, /roomcurve_(bluetooth|airplay|spotify)/, 'site.yml does not enable receivers by default');
assert.match(bluetoothTasks, /bluealsa-aplay|roomcurve-bluetooth\.service/);
assert.match(bluetoothUnit, /bluealsa-aplay --pcm=\{\{ roomcurve_bluetooth_alsa_pcm \}\}/);
assert.match(bluetoothUnit, /WantedBy=default\.target/);
assert.match(bluetoothAlsa, /type pulse/);
assert.match(bluetoothAlsa, /device "\{\{ roomcurve_bluetooth_sink \}\}"/);
assert.match(bluetoothTasks, /dietpi-set_hardware bluetooth enable/);
assert.match(bluetoothTasks, /roomcurve_bluetooth_usb_probe/);
assert.match(bluetoothTasks, /roomcurve_bluetooth_prefer_usb/);
assert.match(bluetoothTasks, /sprd-bluetooth\.service/);
assert.match(bluetoothPrepare, /\/sys\/class\/rfkill/);
assert.match(bluetoothPrepare, /bluetoothctl power on/);
assert.match(bluetoothPrepare, /bluetoothctl discoverable on/);
assert.match(airplayTasks, /--with-airplay-2 --with-apple-alac/);
assert.match(airplayTasks, /--with-pa/);
assert.match(airplayTasks, /shairport-sync -V/);
assert.match(airplayConfig, /output_backend = "pa"/);
assert.match(airplayConfig, /sink = \{\{ roomcurve_airplay_sink \| to_json \}\}/);
assert.match(airplayUnit, /shairport-sync -c/);
assert.match(spotifyTasks, /raspotify/);
assert.match(spotifyTasks, /dest: \/etc\/systemd\/system\/raspotify\.service/);
assert.match(spotifyUnit, /ExecStart=\/usr\/bin\/librespot/);
assert.match(spotifyUnit, /EnvironmentFile=/);
assert.match(spotifyEnv, /LIBRESPOT_BACKEND=pulseaudio/);
assert.match(spotifyEnv, /LIBRESPOT_DEVICE=\{\{ roomcurve_spotify_sink \}\}/);
assert.match(spotifyEnv, /PULSE_SINK=\{\{ roomcurve_spotify_sink \}\}/);
for (const [name, txt] of [['bluetooth', bluetoothTasks], ['airplay', airplayTasks], ['spotify', spotifyTasks]]) {
  assert.doesNotMatch(txt, /CamillaDSP|SetConfigFilePath/, `${name} role does not drive CamillaDSP directly`);
}

assert.match(baseTasks, /loginctl enable-linger/);
assert.match(baseTasks, /roomcurve-user-manager\.service/);
assert.match(userManagerUnit, /Requires=user-runtime-dir@\{\{ roomcurve_uid \}\}\.service user@\{\{ roomcurve_uid \}\}\.service/);
assert.match(userManagerDropin, /PAMName=/);
assert.match(userManagerDropin, /XDG_RUNTIME_DIR=\/run\/user\/\{\{ roomcurve_uid \}\}/);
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
