// RoomCurve - prova scollegamento/ricollegamento scheda, senza hardware.
// Uso: node test/reconnect.js
const R = require('../app/reconnect.js');
let fail = 0, n = 0;
const ok = (c, m) => { n++; if (!c) { fail++; console.log('  NO  ' + m); } };
const virt = { id: 'cable-1', name: 'CABLE Input (VB-Audio Virtual Cable)' };
const xmos = { id: 'xmos-old', name: 'Altoparlanti (DIYINHK USB Audio)' };
const xmosNewId = { id: 'xmos-new', name: 'Altoparlanti (DIYINHK USB Audio)' };
const other = { id: 'hdmi', name: 'HDMI (NVIDIA)' };
const base = { want: true, running: false, measuring: false, inId: virt.id, outId: xmos.id, inName: virt.name, outName: xmos.name };

// scheda scollegata: non ripartire, non cambiare uscita da soli
ok(R.plan({ ...base, devices: [virt, other] }) === null, 'scollegata: nessuna ripresa su altra scheda');
// ricollegata con stesso ID
let p = R.plan({ ...base, devices: [virt, xmos, other] });
ok(p && p.outId === 'xmos-old' && !p.changed, 'ricollegata stesso ID: ripresa');
// ricollegata con ID nuovo Windows: riconosciuta dal nome esatto
p = R.plan({ ...base, devices: [virt, xmosNewId, other] });
ok(p && p.outId === 'xmos-new' && p.changed, 'ricollegata ID nuovo: riconosciuta dal nome');
// nome ambiguo (due schede uguali): mai scegliere a caso
ok(R.plan({ ...base, devices: [virt, xmosNewId, { id: 'xmos-2', name: xmos.name }] }) === null, 'nome ambiguo: nessuna scelta a caso');
// utente ha fermato la correzione: niente ripresa
ok(R.plan({ ...base, want: false, devices: [virt, xmos] }) === null, 'fermata a mano: niente ripresa');
// già in funzione o in misura: niente riavvio
ok(R.plan({ ...base, running: true, devices: [virt, xmos] }) === null, 'già attiva: niente riavvio');
ok(R.plan({ ...base, measuring: true, devices: [virt, xmos] }) === null, 'in misura: niente riavvio');
// CamillaDSP fermo ma vivo
ok(!R.camillaStuck('Running', 5) && !R.camillaStuck('Inactive', 2) && R.camillaStuck('Inactive', 3), 'CamillaDSP: ricarica solo dopo 3 controlli fermo');
// uscita Linux/Pulse: aspetta la scheda, verifica il collegamento vero, ricarica se finito altrove
ok(R.camillaRoute({ ok: true, target: 'dac', present: false, attached: false, streams: [] }) === 'wait', 'uscita: scheda non ancora presente, aspetta');
ok(R.camillaRoute({ ok: true, target: 'dac', present: true, attached: false, streams: [{ id: 1, sinkName: 'roomcurve' }] }) === 'move', 'uscita: stream su un\'altra scheda, si sposta');
ok(R.camillaRoute({ ok: true, target: 'dac', present: true, attached: false, streams: [] }) === 'wait', 'uscita: nessun flusso di CamillaDSP ancora, aspetta e non ricarica');
ok(R.camillaRoute({ ok: true, target: 'dac', present: true, attached: true, streams: [{ id: 1, sinkName: 'dac' }] }) === 'ok', 'uscita: stream sulla scheda giusta');
ok(R.camillaRoute({ ok: false }) === 'skip', 'uscita: Pulse non disponibile, nessun intervento');

console.log(fail ? `riconnessione: ${fail}/${n} NO` : `riconnessione: ${n}/${n} ok`);
process.exit(fail ? 1 : 0);
