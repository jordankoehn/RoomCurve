'use strict';
// Static checks for the RoomCurve OS Ansible provisioning files.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

// Functional checks for the optional USB Toslink DAC input bridge watcher.
const spdifWatcher = path.join(root, 'ansible/roles/roomcurve_spdif/files/spdif_watcher.py');
const spdifPy = spawnSync('python3', ['-c', `
import importlib.util
import os
import tempfile
spec = importlib.util.spec_from_file_location('w', ${JSON.stringify(spdifWatcher)})
w = importlib.util.module_from_spec(spec)
spec.loader.exec_module(w)

# AC-3 IEC 61937 sync word is detected; ordinary 16-bit stereo PCM is not.
assert w.detect_mode(b'\\x72\\xf8\\x1f\\x4e' + b'\\0' * 60) == 'ac3'
assert w.detect_mode(b'\\0' * 64) == 'pcm'

# On the wire an AC-3 burst comes every 1536 frames, longer than one 1024-frame chunk: some chunks have no sync word.
burst = w.IEC61937_SYNC_LE + b'\\x01' * (1536 * 4 - 4)
pcm_chunk = b'\\x10\\x00\\x20\\x00' * w.CHUNK_FRAMES
def run(det, data):
    size = w.CHUNK_BYTES
    return [det.feed(data[i:i + size]) for i in range(0, len(data) - size + 1, size)]
for offset in range(0, 4096, 97):
    det = w.ModeDetector()
    # silence only right after the start, then music passes
    held = [r[1] for r in run(det, pcm_chunk * 20)]
    held_chunks = w.SYNC_GAP_BYTES // w.CHUNK_BYTES
    assert held == [True] * held_chunks + [False] * (20 - held_chunks), held
    out = run(det, b'\\0' * (offset * 4) + burst * 60)
    first = next(i for i, r in enumerate(out) if r[0] == 'ac3')
    assert first <= offset // w.CHUNK_FRAMES + 3, (offset, first)
    assert all(r[0] == 'ac3' for r in out[first:]), offset
    # from the first sync word on, coded data is never played as if it were music
    start = offset // w.CHUNK_FRAMES + (1 if offset % w.CHUNK_FRAMES > w.CHUNK_FRAMES - 1 else 0)
    assert all(r[0] == 'ac3' or r[1] for r in out[start:]), offset
    back = run(det, pcm_chunk * 40)
    assert back[-1] == ('pcm', False) and [r[0] for r in back].index('pcm') <= w.DEBOUNCE_CHUNKS + 1
# The service can start in the middle of a burst: the data before the first sync word must not be played as music.
# 1536 frames between bursts for AC-3, 6144 for E-AC-3.
for period in (1536, 6144):
    long_burst = w.IEC61937_SYNC_LE + b'\\x01' * (period * 4 - 4)
    for cut in range(1, period, 61):
        out = run(w.ModeDetector(), long_burst[cut * 4:] + long_burst * (60 * 1536 // period))
        assert all(r[0] == 'ac3' or r[1] for r in out), (period, cut)
        assert out[-1] == ('ac3', False), (period, cut)
# one stray sync word inside music does not switch the decoder
det = w.ModeDetector()
out = run(det, pcm_chunk * 3 + w.IEC61937_SYNC_LE + pcm_chunk * 40)
assert all(r[0] == 'pcm' for r in out) and out[-1] == ('pcm', False)

ac3 = w.decoder_command('ac3')
pcm = w.decoder_command('pcm')
ac3_s = ' '.join(ac3)
pcm_s = ' '.join(pcm)

# Both paths must decode/map to 8-channel 48 kHz float PCM on the RoomCurve Pulse sink.
assert '-f spdif' in ac3_s
assert '-probesize 32' in ac3_s
assert '-fflags nobuffer' in ac3_s
assert '-flags low_delay' in ac3_s
assert '-analyzeduration 0' in ac3_s
assert '-buffer_duration ' + str(w.PULSE_BUFFER_MS) in ac3_s
assert w.CHUNK_FRAMES <= 512
assert w.PULSE_BUFFER_MS <= 50
assert 'pan=7.1' in ac3_s
assert '-ar 48000' in ac3_s
assert '-ac 8' in ac3_s
assert '-c:a pcm_f32le' in ac3_s
assert '-f pulse' in ac3_s
assert '-device roomcurve' in ac3_s
assert '-f s16le' in pcm_s
assert '-ac 2' in pcm_s
assert 'pan=7.1' in pcm_s
assert '-ar 48000' in pcm_s
assert '-ac 8' in pcm_s
assert '-c:a pcm_f32le' in pcm_s
assert '-f pulse' in pcm_s
assert '-device roomcurve' in pcm_s

# The watcher only publishes PCM; it never controls CamillaDSP.
assert not hasattr(w, 'switch_camilladsp_config')
assert w.parse_capture_controls('A=B; C = D ; bad') == [('A', 'B'), ('C', 'D')]
assert any('IEC958' in k or 'IEC958' in v for k, v in w.DEFAULT_CAPTURE_CONTROLS)

# Auto-detection finds the capture card by USB vid:pid and keeps explicit overrides.
with tempfile.TemporaryDirectory() as td:
    sound = os.path.join(td, 'sound')
    usb_dev = os.path.join(td, 'devices', 'usb1', '1-1.2')
    usb_if = os.path.join(usb_dev, '1-1.2:1.0')
    os.makedirs(sound)
    os.makedirs(usb_if)
    os.makedirs(os.path.join(sound, 'card0'))
    open(os.path.join(sound, 'card0', 'id'), 'w').write('Codec')
    open(os.path.join(sound, 'card0', 'device'), 'w').close()
    open(os.path.join(sound, 'pcmC0D0c'), 'w').close()
    os.makedirs(os.path.join(sound, 'card1'))
    open(os.path.join(sound, 'card1', 'id'), 'w').write('ICUSBAUDIO7D')
    os.symlink(usb_if, os.path.join(sound, 'card1', 'device'))
    open(os.path.join(sound, 'pcmC1D0c'), 'w').close()
    open(os.path.join(usb_dev, 'idVendor'), 'w').write('0d8c\\n')
    open(os.path.join(usb_dev, 'idProduct'), 'w').write('0102\\n')
    assert w.detect_capture_device(['0d8c:0102'], sound) == 'hw:CARD=ICUSBAUDIO7D,DEV=0'
    assert w.detect_capture_device(['ffff:ffff'], sound) is None
    assert w.resolve_capture_device('hw:CARD=Custom,DEV=0', ['0d8c:0102'], sound) == 'hw:CARD=Custom,DEV=0'
    assert w.resolve_capture_device('auto', ['0d8c:0102'], sound) == 'hw:CARD=ICUSBAUDIO7D,DEV=0'
    assert w.resolve_capture_device('', ['0d8c:0102'], sound) == 'hw:CARD=ICUSBAUDIO7D,DEV=0'

# When S/PDIF stops producing audio, the watcher retries in-process instead of exiting into a systemd restart loop.
import subprocess, sys, time
with tempfile.TemporaryDirectory() as td:
    bindir = os.path.join(td, 'bin')
    os.makedirs(bindir)
    def script(name, body):
        p = os.path.join(bindir, name)
        open(p, 'w').write(body)
        os.chmod(p, 0o755)
        return p
    script('amixer', '#!/bin/sh\\nexit 0\\n')
    attempts = os.path.join(td, 'attempts')
    script('arecord', '#!/bin/sh\\necho attempt >> "$CAPTURE_LOG"\\nexit 1\\n')
    env = dict(os.environ)
    env['PATH'] = bindir + os.pathsep + env.get('PATH', '')
    env['CAPTURE_DEV'] = 'hw:CARD=Test,DEV=0'
    env['CAPTURE_LOG'] = attempts
    watchers = subprocess.Popen([sys.executable, ${JSON.stringify(spdifWatcher)}], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    for _ in range(100):  # ripete ogni secondo; su un computer lento Python parte tardi
        time.sleep(0.1)
        if os.path.exists(attempts) and len(open(attempts).read().splitlines()) >= 2:
            break
    assert watchers.poll() is None, 'watcher exited on capture loss instead of retrying'
    assert len(open(attempts).read().splitlines()) >= 2, 'watcher did not retry capture'
    watchers.terminate()
    out, _ = watchers.communicate(timeout=5)
    assert watchers.returncode == 0, (watchers.returncode, out)
    assert 'waiting for signal' in out and 'exiting for systemd restart' not in out, out
print('ok')
`], { encoding: 'utf8' });
if (spdifPy.error && spdifPy.error.code === 'ENOENT') {
  console.log('roomcurve-os: python3 not found, skipped S/PDIF watcher checks');
} else {
  assert.equal(spdifPy.status, 0, spdifPy.stderr || spdifPy.stdout);
  assert.match(spdifPy.stdout, /ok/);
}
const spdifPlay = read('ansible', 'spdif.yml');
const spdifTasks = read('ansible', 'roles', 'roomcurve_spdif', 'tasks', 'main.yml');
assert.match(spdifPlay, /hosts: roomcurve_os/);
assert.match(spdifPlay, /- roomcurve_spdif/);
assert.match(spdifTasks, /spdif_watcher\.py/);
assert.doesNotMatch(spdifTasks, /CamillaDSP|SetConfigFilePath/, 'S/PDIF bridge does not drive CamillaDSP directly');
assert.match(read('ansible', 'roles', 'roomcurve_spdif', 'defaults', 'main.yml'), /roomcurve_spdif_extra_usb_ids/);
assert.match(read('ansible', 'roles', 'roomcurve_spdif', 'defaults', 'main.yml'), /roomcurve_spdif_capture_controls/);
assert.match(read('ansible', 'roles', 'roomcurve_spdif', 'defaults', 'main.yml'), /roomcurve_spdif_capture_device:\s*"?auto"?/);
assert.match(read('ansible', 'group_vars', 'all.yml.example'), /roomcurve_spdif_capture_device:\s*"?auto"?/);
const spdifUnit = read('ansible', 'roles', 'roomcurve_spdif', 'templates', 'roomcurve-spdif-watcher.service.j2');
assert.match(spdifUnit, /SPDIF_CAPTURE_CONTROLS/);
assert.match(spdifUnit, /SPDIF_USB_IDS/);

const site = read('ansible', 'site.yml');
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

assert.match(site, /hosts: roomcurve_os/);
for (const role of ['roomcurve_base', 'roomcurve_audio', 'roomcurve_camilladsp', 'roomcurve_server']) {
  assert.match(site, new RegExp(`- ${role}`), `site.yml includes ${role}`);
}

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
assert.doesNotMatch(bluetoothPrepare, /discoverable on|pairable on|piscan/, 'preparing the adapter never opens pairing');
const bluetoothPairing = read('ansible', 'roles', 'roomcurve_bluetooth', 'files', 'roomcurve-bluetooth-pairing');
const bluetoothOffTimer = read('ansible', 'roles', 'roomcurve_bluetooth', 'templates', 'roomcurve-bluetooth-pairing-off.timer.j2');
const bluetoothTrust = read('ansible', 'roles', 'roomcurve_bluetooth', 'files', 'roomcurve-bluetooth-trust.py');
assert.match(bluetoothTasks, /name: "bt-agent@\{\{ roomcurve_bluetooth_adapter \}\}\.service"[\s\S]{0,80}enabled: false[\s\S]{0,40}state: stopped/, 'bluetooth pairing agent is disabled and stopped by default');
assert.doesNotMatch(read('ansible', 'roles', 'roomcurve_bluetooth', 'templates', 'bt-agent@.service.j2'), /\[Install\]/, 'pairing agent unit does not start at boot');
assert.match(bluetoothTasks, /roomcurve-bluetooth-pairing\.service/);
assert.match(bluetoothOffTimer, /OnActiveSec=\{\{ roomcurve_bluetooth_pairing_timeout \| int \}\}/);
assert.match(bluetoothPairing, /TIMED_SECONDS = 120/);
for (const f of [bluetoothPairing, read('app', 'bluetoothui.js')]) assert.doesNotMatch(f, /always_on|pairing-always|data-bt="always"|'always'/, 'pairing can never be left always on');
assert.match(read('ansible', 'README.md'), /USB Bluetooth adapters have not been tested yet/);
assert.match(read('app', 'bluetoothui.js'), /adattatori Bluetooth USB non sono ancora provati/);
assert.match(read('ansible', 'roles', 'roomcurve_bluetooth', 'templates', 'main.conf.j2'), /^DiscoverableTimeout = 120\nPairableTimeout = 120$/m);
assert.match(bluetoothPairing, /system-alias/, 'configured Bluetooth name is applied to the adapter alias');
assert.match(bluetoothPairing, /hciconfig.*class|_apply_class/, 'adapter advertises Audio/Video class so Android shows an audio icon');
assert.match(bluetoothTasks, /bluetoothctl system-alias/, 'Ansible applies the advertised name to the adapter');
assert.match(bluetoothTrust, /pairing_on\(\)/, 'trust daemon only trusts while pairing mode is on');
assert.match(read('ansible', 'roles', 'roomcurve_bluetooth', 'templates', 'main.conf.j2'), /JustWorksRepairing = always/, 're-pairing an already bonded phone works during pairing mode');
assert.match(serverUnit, /Environment=ROOMCURVE_OS=1/);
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
assert.match(serverUnit, /ExecStart=\{\{ roomcurve_node_bin \}\} \{\{ roomcurve_install_dir \}\}\/current\/server\/headless\.js/);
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

// chi non usa RoomCurve OS non deve avere niente di diverso: scheda virtuale all'avvio e controllo dell'uscita solo con ROOMCURVE_OS=1
const headless = read('server', 'headless.js');
assert.match(serverUnit, /^Environment=ROOMCURVE_OS=1$/m);
assert.match(headless, /const isRoomcurveOs = \(\) => process\.env\.ROOMCURVE_OS === '1';/);
assert.match(headless, /startHeadless\(\{ ensureSink: isRoomcurveOs\(\) \}\)/);
assert.match(headless, /'pulse-route': \(target, fix\) => isRoomcurveOs\(\) \? Pulse\.route/);
for (const f of ['main.js', 'preload.js']) assert.doesNotMatch(read(f), /pulse-route|pulseRoute/, `${f}: the desktop program keeps its behaviour`);
// L'ingresso Toslink opzionale vive nel suo playbook, non in site.yml o receivers.yml.
for (const f of [['ansible', 'site.yml'], ['ansible', 'receivers.yml']]) assert.doesNotMatch(read(...f), /toslink|cm620\d/i, f.join('/') + ': Toslink stays out of the default playbooks');

// Apply the setup files in a temporary root: hostname, Wi-Fi, static IP, SSH key and all.yml.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-firstboot-root-'));
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-firstboot-cfg-'));
  const runFirstboot = (setup, extraEnv = {}) => {
    fs.writeFileSync(path.join(cfg, 'roomcurve.txt'), setup.txt || '');
    fs.writeFileSync(path.join(cfg, 'roomcurve-wifi.txt'), setup.wifi || '');
    if (setup.yml != null) fs.writeFileSync(path.join(cfg, 'all.yml'), setup.yml);
    else fs.rmSync(path.join(cfg, 'all.yml'), { force: true });
    const r = spawnSync('python3', [path.join(root, 'ansible', 'image', 'roomcurve-firstboot')], {
      env: { ...process.env, ROOMCURVE_FIRSTBOOT_ROOT: tmp, ROOMCURVE_FIRSTBOOT_NO_SYSTEM: '1',
        ROOMCURVE_FIRSTBOOT_CONFIG_DIR: cfg, ...extraEnv }, encoding: 'utf8'
    });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    return r;
  };
  const cleanRoot = () => {
    for (const name of fs.readdirSync(tmp)) fs.rmSync(path.join(tmp, name), { recursive: true, force: true });
  };
  const t = (...p) => fs.readFileSync(path.join(tmp, ...p), 'utf8');
  try {
    fs.mkdirSync(path.join(tmp, 'etc', 'roomcurve'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'etc', 'roomcurve', 'airplay.conf'),
      'general = {\n  name = "RoomCurve";\n  output_backend = "pa";\n};\n');
    fs.writeFileSync(path.join(tmp, 'etc', 'roomcurve', 'spotify.env'),
      '# Managed by Ansible.\nLIBRESPOT_NAME="RoomCurve"\nLIBRESPOT_BACKEND=pulseaudio\n');
    fs.writeFileSync(path.join(tmp, 'etc', 'machine-info'), 'CHASSIS=vm\nPRETTY_HOSTNAME="RoomCurve"\n');
    runFirstboot({
      txt: 'ROOMCURVE_HOSTNAME=salotto\nROOMCURVE_NET_USESTATIC=1\nROOMCURVE_NET_STATIC_IP=10.0.0.50/24\n' +
        'ROOMCURVE_NET_STATIC_GATEWAY=10.0.0.1\nROOMCURVE_NET_STATIC_DNS=9.9.9.9 1.1.1.1\n' +
        'ROOMCURVE_SSH_PUBKEY=ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey user@example\n',
      wifi: 'ROOMCURVE_WIFI_SSID=MyNet\nROOMCURVE_WIFI_KEY=secretpass\n',
      yml: 'roomcurve_server_port: 8080\nroomcurve_server_key: "custom-token-123"\n' +
        'roomcurve_receiver_name: "Living Room"\nroomcurve_spotify_name: "Spotify Room"\n'
    });
    assert.equal(t('etc', 'hostname').trim(), 'salotto');
    assert.match(t('etc', 'hosts'), /127\.0\.1\.1 salotto/);
    const wifi = t('etc', 'NetworkManager', 'system-connections', 'roomcurve-wifi.nmconnection');
    assert.match(wifi, /^ssid=MyNet$/m);
    assert.match(wifi, /^psk=secretpass$/m);
    assert.match(wifi, /^address1=10\.0\.0\.50\/24,10\.0\.0\.1$/m);
    const eth = t('etc', 'NetworkManager', 'system-connections', 'roomcurve-ethernet.nmconnection');
    assert.match(eth, /^method=manual$/m);
    assert.match(eth, /^dns=9\.9\.9\.9;1\.1\.1\.1;$/m);
    assert.match(t('root', '.ssh', 'authorized_keys'), /ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey/);
    assert.match(t('etc', 'ssh', 'sshd_config.d', '00-roomcurve.conf'), /PermitRootLogin prohibit-password/);
    assert.match(t('etc', 'roomcurve', 'server.env'), /ROOMCURVE_SERVER_KEY=custom-token-123/);
    assert.match(t('etc', 'roomcurve', 'airplay.conf'), /^  name = "Living Room";$/m);
    assert.match(t('etc', 'roomcurve', 'spotify.env'), /^LIBRESPOT_NAME="Spotify Room"$/m);
    assert.match(t('etc', 'machine-info'), /^CHASSIS=vm$/m);
    assert.match(t('etc', 'machine-info'), /^PRETTY_HOSTNAME="Living Room"$/m);
    assert.equal(t('etc', 'roomcurve-bluetooth.name').trim(), 'Living Room');
    assert.match(t('etc', 'systemd', 'user', 'roomcurve-server.service.d', '10-image-config.conf'), /ROOMCURVE_SERVER_PORT=8080/);
    assert.ok(!fs.existsSync(path.join(tmp, 'etc', 'systemd', 'user', 'roomcurve-server.service.d', '10-bind-port.conf')));
    assert.ok(fs.existsSync(path.join(tmp, 'etc', 'roomcurve', 'image-setup.done')));
    assert.ok(fs.existsSync(path.join(tmp, 'etc', 'roomcurve', 'image-setup', 'roomcurve.txt')));

    // An empty (or omitted) key lets RoomCurve generate a random code on first
    // boot, and first boot must leave the automatic-update policy/state alone.
    cleanRoot();
    fs.mkdirSync(path.join(tmp, 'var', 'lib', 'roomcurve'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'var', 'lib', 'roomcurve', 'server.json'), '{"key":"stale"}\n');
    fs.mkdirSync(path.join(tmp, 'etc', 'roomcurve'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'etc', 'roomcurve', 'update-policy.json'),
      '{"source":"image","autoUpdate":true}\n');
    fs.mkdirSync(path.join(tmp, 'var', 'lib', 'roomcurve-update'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'var', 'lib', 'roomcurve-update', 'prefs.json'),
      '{"autoUpdate":true}\n');
    runFirstboot({ yml: 'roomcurve_server_port: 8080\n' });
    assert.match(t('etc', 'roomcurve', 'server.env'), /Managed by roomcurve-firstboot/);
    assert.doesNotMatch(t('etc', 'roomcurve', 'server.env'), /ROOMCURVE_SERVER_KEY=/);
    assert.ok(!fs.existsSync(path.join(tmp, 'var', 'lib', 'roomcurve', 'server.json')),
      'empty key clears server.json so a random key is generated on first boot');
    assert.equal(t('etc', 'roomcurve', 'update-policy.json'), '{"source":"image","autoUpdate":true}\n');
    assert.equal(t('var', 'lib', 'roomcurve-update', 'prefs.json'), '{"autoUpdate":true}\n');

    cleanRoot();
    fs.mkdirSync(path.join(tmp, 'var', 'lib', 'roomcurve'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'var', 'lib', 'roomcurve', 'server.json'), '{"key":"stale"}\n');
    runFirstboot({ yml: 'roomcurve_server_port: 8080\nroomcurve_server_key: ""\n' });
    assert.doesNotMatch(t('etc', 'roomcurve', 'server.env'), /ROOMCURVE_SERVER_KEY=/);
    assert.ok(!fs.existsSync(path.join(tmp, 'var', 'lib', 'roomcurve', 'server.json')));

    cleanRoot();
    runFirstboot({});
    assert.match(t('etc', 'NetworkManager', 'system-connections', 'roomcurve-ethernet.nmconnection'), /^method=auto$/m);
    assert.ok(!fs.existsSync(path.join(tmp, 'etc', 'NetworkManager', 'system-connections', 'roomcurve-wifi.nmconnection')));
    assert.ok(!fs.existsSync(path.join(tmp, 'root', '.ssh', 'authorized_keys')));
    assert.ok(!fs.existsSync(path.join(tmp, 'etc', 'roomcurve', 'server.env')), 'missing all.yml keeps baked server defaults');
    assert.ok(!fs.existsSync(path.join(tmp, 'etc', 'systemd', 'user', 'roomcurve-server.service.d', '10-image-config.conf')));
    assert.ok(!fs.existsSync(path.join(tmp, 'etc', 'systemd', 'user', 'roomcurve-server.service.d', '10-bind-port.conf')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(cfg, { recursive: true, force: true });
  }
}

// Bluetooth pairing mode is opt-in and toggled from the RoomCurve web UI only on
// RoomCurve OS (ROOMCURVE_OS=1), for 120 s; it can never be left always on.
(async () => {
  const os = require('node:os');
  const net = require('node:net');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roomcurve-bt-'));
  const sockPath = path.join(dir, 'control.sock');
  const stateFile = path.join(dir, 'pairing.json');
  const calls = [];
  let current = { on: false, mode: 'off', deadline: 0, updated: 0, name: 'RoomCurve', adapter: 'hci0', adapterPresent: true };
  const writeState = () => fs.writeFileSync(stateFile, JSON.stringify(current));
  writeState();
  const fake = net.createServer(sock => {
    let buf = '';
    sock.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const req = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        calls.push(req);
        if (req.cmd === 'enable') {
          current = { ...current, on: true, mode: 'timed',
            deadline: Math.floor(Date.now() / 1000) + 120, updated: Math.floor(Date.now() / 1000) };
          if (req.name) current.name = req.name;
        } else if (req.cmd === 'disable') {
          current = { ...current, on: false, mode: 'off', deadline: 0 };
        }
        writeState();
        sock.write(JSON.stringify(current) + '\n');
      }
    });
  });
  await new Promise(r => fake.listen(sockPath, r));
  process.env.ROOMCURVE_BLUETOOTH_SOCKET = sockPath;
  process.env.ROOMCURVE_BLUETOOTH_STATE = stateFile;
  const { startHeadless } = require('../server/headless.js');
  const s = await startHeadless({ userDir: dir, port: 0, key: 'segreto-test', auto: false });
  const base = 'http://127.0.0.1:' + s.port;
  const api = async (name, ...args) => (await fetch(base + '/api/' + name + '?k=segreto-test', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args })
  })).json();
  const boot = html => JSON.parse((/window\.__RC_BOOT=(\{.*?\});/.exec(html) || [])[1] || '{}');
  try {
    // Generic server (no ROOMCURVE_OS): panel hidden and API reports unavailable.
    const html = await (await fetch(base + '/?k=segreto-test')).text();
    assert.match(html, /bluetoothui\.js/);
    assert.match(html, /btPanel/);
    assert.equal(boot(html).roomcurveOs, false, 'without ROOMCURVE_OS it is not RoomCurve OS');
    let j = await api('bluetooth-status');
    assert.equal(j.ok, true);
    assert.equal(j.value.available, false, 'Bluetooth pairing box is unavailable without ROOMCURVE_OS');
    j = await api('bluetooth-pairing', 'timed');
    assert.match(String(j.value.error || j.value), /RoomCurve OS/);
    assert.equal(calls.length, 0, 'without ROOMCURVE_OS the server does not command the daemon');

    process.env.ROOMCURVE_OS = '1';
    // RoomCurve OS without the Bluetooth receiver: no daemon socket, no state file ->
    // a friendly "not installed" status instead of a raw ENOENT.
    delete process.env.ROOMCURVE_BLUETOOTH_SOCKET;
    delete process.env.ROOMCURVE_BLUETOOTH_STATE;
    const jMissing = await api('bluetooth-status');
    assert.equal(jMissing.value.available, false, 'Bluetooth receiver not installed is reported as unavailable');
    assert.equal(jMissing.value.installed, false);
    assert.match(String(jMissing.value.error || ''), /non installato/);
    process.env.ROOMCURVE_BLUETOOTH_SOCKET = sockPath;
    process.env.ROOMCURVE_BLUETOOTH_STATE = stateFile;
    const sOs = await startHeadless({ userDir: dir, port: 0, key: 'segreto-test', auto: false });
    const baseOs = 'http://127.0.0.1:' + sOs.port;
    const apiOs = async (name, ...args) => (await fetch(baseOs + '/api/' + name + '?k=segreto-test', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args })
    })).json();
    try {
      const htmlOs = await (await fetch(baseOs + '/?k=segreto-test&x=1')).text();
      assert.equal(boot(htmlOs).roomcurveOs, true, 'with ROOMCURVE_OS=1 the boot flag is set');
      const info = await apiOs('app-info');
      assert.equal(info.value.roomcurveOs, true, 'app-info reports roomcurveOs');

      j = await apiOs('bluetooth-status');
      assert.equal(j.value.available, true);
      assert.equal(j.value.on, false, 'pairing is off at the start');
      assert.equal(j.value.timeout, 120);

      j = await apiOs('bluetooth-pairing', 'timed');
      assert.equal(j.value.on, true, 'timed pairing turned on');
      assert.equal(j.value.mode, 'timed');
      assert.ok(j.value.remaining >= 115 && j.value.remaining <= 120, 'turns off after 120 s');
      assert.equal(j.value.name, 'RoomCurve', 'name comes from the daemon config, not the request');
      assert.deepEqual(calls.filter(c => c.cmd === 'enable').pop(), { cmd: 'enable' });
      j = await apiOs('bluetooth-pairing', 'timed', 'Salotto');
      assert.equal(calls.filter(c => c.cmd === 'enable').pop().name, undefined, 'name cannot be set from the API');

      const prima = calls.length;
      for (const m of ['always', 'on', true]) {
        j = await apiOs('bluetooth-pairing', m);
        assert.match(String(j.value.error || ''), /modalità non valida/, 'only the 120 s pairing exists');
      }
      assert.ok(!calls.slice(prima).some(c => c.cmd === 'enable'), 'an always-on request never reaches the daemon');

      j = await apiOs('bluetooth-pairing', 'off');
      assert.equal(j.value.on, false);
      assert.ok(calls.some(c => c.cmd === 'disable'));

      j = await apiOs('bluetooth-pairing', 'bogus');
      assert.match(String(j.value.error || ''), /invalid mode|modalità non valida/);
    } finally { await sOs.close(); delete process.env.ROOMCURVE_OS; }
  } finally {
    await s.close();
    fake.close();
    delete process.env.ROOMCURVE_BLUETOOTH_SOCKET;
    delete process.env.ROOMCURVE_BLUETOOTH_STATE;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('roomcurve-os: PASS');
})().catch(err => { console.error(err); process.exitCode = 1; });
