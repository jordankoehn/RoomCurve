'use strict';
/* RoomCurve - CM6206/CM106 USB sound card control for Linux.
   The card exposes its S/PDIF output routing and channel-status flags through
   six HID registers, not through ALSA controls. AC-3 over optical needs the
   DMA master switched to S/PDIF and the IEC 959 non-audio bit set. */
const fs = require('fs');
const path = require('path');

const VID = 0x0d8c, PID = 0x0102;
// Locate the hidraw node belonging to the CM6206/CM106 USB card by USB ID.
function findHidraw() {
  let entries = [];
  try { entries = fs.readdirSync('/sys/class/hidraw'); } catch (e) { return null; }
  for (const ent of entries) {
    if (!/^hidraw\d+$/.test(ent)) continue;
    try {
      const u = fs.readFileSync(path.join('/sys/class/hidraw', ent, 'device', 'uevent'), 'utf8');
      const line = u.split('\n').find(l => l.startsWith('HID_ID='));
      if (!line) continue;
      const parts = line.slice(7).trim().split(':');
      if (parts.length >= 3 && parseInt(parts[1], 16) === VID && parseInt(parts[2], 16) === PID) return '/dev/' + ent;
    } catch (e) {}
  }
  return null;
}
// Read one 16-bit CM6206 control register (request 0x30); the reply may have
// one leading 0x00 byte before the 0x20 response header.
function readReg(fd, reg) {
  const cmd = Buffer.from([0x00, 0x30, 0x00, 0x00, reg & 0xff]);
  fs.writeSync(fd, cmd);
  const buf = Buffer.alloc(64);
  const n = fs.readSync(fd, buf, 0, buf.length, null);
  if (n < 3) return -1;
  let off = 0;
  if (buf[0] === 0x00 && n >= 4 && (buf[1] & 0xe0) === 0x20) off = 1;
  if ((buf[off] & 0xe0) !== 0x20) return -1;
  return ((buf[off + 2] << 8) | buf[off + 1]) & 0xffff;
}
// Write one 16-bit CM6206 control register (request 0x20: low, high, register).
function writeReg(fd, reg, value) {
  const cmd = Buffer.from([0x00, 0x20, value & 0xff, (value >> 8) & 0xff, reg & 0xff]);
  fs.writeSync(fd, cmd);
}
// mode='ac3': DMA master = S/PDIF, 48 kHz, non-audio bit set, copyright not asserted.
// mode='pcm': DMA master = S/PDIF, 48 kHz, non-audio bit clear.
// mode=false: restore the normal analog DAC / PCM S/PDIF output.
function setOptical(mode) {
  if (process.platform !== 'linux') return { ok: true, skipped: true };
  const dev = findHidraw();
  if (!dev) return { ok: true, present: false };
  let fd = null;
  try { fd = fs.openSync(dev, fs.constants.O_RDWR); }
  catch (e) { return { ok: false, present: true, path: dev, error: e.message }; }
  try {
    const cur = readReg(fd, 0);
    if (cur < 0) return { ok: false, present: true, path: dev, error: 'CM6206 register read failed' };
    const val = mode === 'ac3'
      ? ((cur & ~0x700f) | 0x8000 | 0x2000 | 0x0004 | 0x0002)  // SPDIF master + 48k + copyright NA + non-audio + consumer
      : mode === 'pcm'
        ? ((cur & ~0x700f) | 0x8000 | 0x2000 | 0x0004)         // SPDIF master + 48k + copyright NA + PCM + consumer
        : ((cur & ~0xf00f) | 0x2000 | 0x0004);                 // DAC master + 48k + copyright NA + PCM + consumer
    writeReg(fd, 0, val);
    const got = readReg(fd, 0);
    return { ok: got === val, present: true, path: dev, reg0: val, read: got };
  } catch (e) {
    return { ok: false, present: true, path: dev, error: e.message };
  } finally { try { fs.closeSync(fd); } catch (e) {} }
}
// Reset the card's optical routing/non-audio bits when AC-3 output stops.
function setAc3(on) { return setOptical(on ? 'ac3' : false); }
module.exports = { findHidraw, readReg, writeReg, setOptical, setAc3 };
