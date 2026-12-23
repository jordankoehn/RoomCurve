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

# On the wire an AC-3 burst comes every 1536 frames, longer than one 1024-frame chunk: some chunks have no sync word.
burst = w.IEC61937_SYNC_LE + b'\\x01' * (1536 * 4 - 4)
pcm_chunk = b'\\x10\\x00\\x20\\x00' * w.CHUNK_FRAMES
def run(det, data):
    size = w.CHUNK_BYTES
    return [det.feed(data[i:i + size]) for i in range(0, len(data) - size + 1, size)]
for offset in range(0, 4096, 97):
    det = w.ModeDetector()
    assert all(r == ('pcm', False) for r in run(det, pcm_chunk * 20))
    out = run(det, b'\\0' * (offset * 4) + burst * 60)
    first = next(i for i, r in enumerate(out) if r[0] == 'ac3')
    assert first <= offset // w.CHUNK_FRAMES + 3, (offset, first)
    assert all(r[0] == 'ac3' for r in out[first:]), offset
    # from the first sync word on, coded data is never played as if it were music
    start = offset // w.CHUNK_FRAMES + (1 if offset % w.CHUNK_FRAMES > w.CHUNK_FRAMES - 1 else 0)
    assert all(r[0] == 'ac3' or r[1] for r in out[start:]), offset
    back = run(det, pcm_chunk * 40)
    assert back[-1] == ('pcm', False) and [r[0] for r in back].index('pcm') <= w.DEBOUNCE_CHUNKS + 1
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
