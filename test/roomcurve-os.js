'use strict';
// Functional checks for RoomCurve OS components that can be exercised without a target host.
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const watcher = path.join(root, 'ansible/roles/roomcurve_spdif/files/spdif_watcher.py');

const py = spawnSync('python3', ['-c', `
import importlib.util
spec = importlib.util.spec_from_file_location('w', ${JSON.stringify(watcher)})
w = importlib.util.module_from_spec(spec)
spec.loader.exec_module(w)

# AC-3 IEC 61937 sync word is detected; ordinary 16-bit stereo PCM is not.
assert w.detect_mode(b'\\x72\\xf8\\x1f\\x4e' + b'\\0' * 60) == 'ac3'
assert w.detect_mode(b'\\0' * 64) == 'pcm'

ac3 = w.decoder_command('ac3')
pcm = w.decoder_command('pcm')
ac3_s = ' '.join(ac3)
pcm_s = ' '.join(pcm)

# Both paths must decode/map to 8-channel 48 kHz float PCM on the RoomCurve Pulse sink.
assert '-f spdif' in ac3_s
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
print('ok')
`], { encoding: 'utf8' });

if (py.error && py.error.code === 'ENOENT') {
  console.log('roomcurve-os: python3 not found, skipped watcher checks');
} else {
  assert.equal(py.status, 0, py.stderr || py.stdout);
  assert.match(py.stdout, /ok/);
}
console.log('roomcurve-os: PASS');
