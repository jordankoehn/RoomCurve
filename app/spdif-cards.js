'use strict';
/* RoomCurve - Linux S/PDIF / Toslink output profiles for encoded AC-3.
   Generic cards use ALSA's iec958 + a52 path and only need PipeWire to release
   the card. C-Media CM6206/CM106 cards additionally need their HID register
   switched to S/PDIF + non-audio. Add new card families here instead of
   branching on a card name in the server or the desktop main process. */
const Cm6206 = require('./cm6206.js');

// Ordered from most specific to generic; the last profile is the fallback.
const PROFILES = [
  {
    id: 'cm6206-hid',
    label: 'C-Media CM6206/CM106 (HID S/PDIF)',
    needsHid: true,
    matches: info => /USB0D8C:0102/i.test(info.components || '') ||
      /ICUSBAUDIO7D|CM6206|CM6202|CM106/i.test(String(info.card || '') + ' ' + String(info.name || '')),
  },
  {
    id: 'alsa-iec958',
    label: 'ALSA IEC958 / S/PDIF',
    needsHid: false,
    matches: () => true,
  },
];

// Cards known to have optical-output limitations worth showing to the user.
const LIMITED = [
  { re: /USB08BB:2704|PCM2704/i, note: 'TI PCM2704: uscita ottica in genere solo PCM stereo; verifica che il ricevitore decodifichi AC3' },
];

// Resolve the card profile and any known warning from detected card metadata.
function profileFor(info) {
  const i = info || {};
  const p = PROFILES.find(x => { try { return x.matches(i); } catch (e) { return false; } }) || PROFILES[PROFILES.length - 1];
  const limited = LIMITED.find(x => x.re.test(String(i.components || '') + ' ' + String(i.card || '') + ' ' + String(i.name || '')));
  return { id: p.id, label: p.label, needsHid: !!p.needsHid, warning: limited ? limited.note : '' };
}

let active = null;
// Activate optical output for the selected card and mode. CM6206 cards need
// the HID register switched; generic cards only need the ALSA route prepared.
function enable(info, mode) {
  const p = profileFor(info);
  const m = mode === 'pcm' ? 'pcm' : 'ac3';
  if (p.needsHid) {
    const r = Cm6206.setOptical(m);
    if (!r.ok || !r.present) {
      return { ok: false, profile: p.id, mode: m, error: r.error || 'controllo HID del CM6206 non trovato' };
    }
    active = { profile: p.id, mode: m, info: info || {} };
    return { ok: true, profile: p.id, mode: m, label: p.label, needsHid: true, hid: r, warning: p.warning };
  }
  active = { profile: p.id, mode: m, info: info || {} };
  return { ok: true, profile: p.id, mode: m, label: p.label, needsHid: false, warning: p.warning };
}

function disable() {
  const prev = active;
  active = null;
  // Also reset a stray CM6206 register left by an earlier crash, unless the
  // current card is a different generic card and there is no CM6206 involved.
  const p = prev ? profileFor(prev.info) : null;
  if (!p || p.needsHid || !prev) {
    const r = Cm6206.setAc3(false);
    return { ok: r.ok !== false, profile: p ? p.id : 'cm6206-hid', mode: prev ? prev.mode : '', hid: r };
  }
  return { ok: true, profile: p.id, mode: prev.mode, needsHid: false };
}

// Forget the active card profile without touching hardware (used by tests).
function reset() { active = null; }

module.exports = { PROFILES, profileFor, enable, disable, reset, LIMITED };
