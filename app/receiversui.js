/* RoomCurve - riquadro generico dei ricevitori aggiuntivi / generic receiver add-ons box.
   Gli add-on scrivono <dati>/receivers/<id>.json (vedi ansible/RECEIVER-ADDONS.md);
   qui non c'è codice specifico per un ricevitore: nome, stato, codice di
   abbinamento, dispositivi e brano arrivano tutti dal file dell'add-on.
   Add-ons write <data>/receivers/<id>.json (see ansible/RECEIVER-ADDONS.md);
   there is no receiver-specific code here: name, status, pairing code,
   connected devices and track all come from the add-on's file. */
(function () {
  'use strict';
  const X = window.cabina;
  if (!X) return;
  const $ = s => document.querySelector(s);
  let pollT = null, last = null;
  const L = () => window.RC_LANG || 'it';
  const tx = (it, en, de) => L() === 'en' ? en : L() === 'de' ? (de || en) : it;
  const isRoomcurveOs = () => !!(window.__RC_BOOT && window.__RC_BOOT.roomcurveOs);

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function loc(v) {
    if (typeof v === 'string') return v;
    if (!v || typeof v !== 'object') return '';
    const l = L();
    return v[l] || v.en || v.it || v.de || '';
  }
  function statusText(r) {
    if (r.statusText) return loc(r.statusText);
    switch (r.status) {
      case 'ready': case 'running': return tx('Pronto', 'Ready', 'Bereit');
      case 'playing': return tx('In riproduzione', 'Playing', 'Spielt');
      case 'paused': return tx('In pausa', 'Paused', 'Pausiert');
      case 'loading': return tx('Carico…', 'Loading…', 'Lädt…');
      case 'error': return tx('Errore', 'Error', 'Fehler');
      case 'stopped': case 'idle': return tx('Fermo', 'Stopped', 'Gestoppt');
      default: return String(r.status || '');
    }
  }
  function paint(list) {
    const p = $('#receiversPanel'), b = $('#receiversBox');
    if (!p || !b) return;
    const h = p.querySelector('h3');
    if (h) h.textContent = tx('Ricevitori aggiuntivi', 'Receiver add-ons', 'Empfänger-Erweiterungen');
    last = Array.isArray(list) ? list : [];
    if (!last.length) { p.hidden = true; b.innerHTML = ''; return; }
    p.hidden = false;
    b.innerHTML = last.map(r => {
      const desc = loc(r.description);
      let html = '<div class="rcv" data-rcv="' + esc(r.id) + '">' +
        '<div class="rcvh"><h4>' + esc(loc(r.name) || r.id) + '</h4>' +
        '<span class="rcvstate' + (r.status === 'error' ? ' bad' : '') + '">' + esc(statusText(r)) + '</span></div>';
      if (desc) html += '<p class="note">' + esc(desc) + '</p>';
      if (r.error) html += '<p class="note bad">' + esc(r.error) + '</p>';
      if (r.pairing && r.pairing.code) {
        const code = String(r.pairing.code).replace(/\s+/g, ' ').trim();
        const label = loc(r.pairing.label) || tx('Codice', 'Code', 'Code');
        html += '<div class="rcvcode" aria-live="polite"><span>' + esc(label) + '</span><b>' + esc(code).replace(/ /g, '&nbsp;&nbsp;') + '</b></div>';
        const hint = loc(r.pairing.hint);
        if (hint) html += '<p class="note">' + esc(hint) + '</p>';
      }
      if (Array.isArray(r.senders) && r.senders.length) {
        html += '<p class="note">' + tx('Dispositivi collegati: ', 'Connected devices: ', 'Verbundene Geräte: ') + esc(r.senders.join(', ')) + '</p>';
      }
      if (r.track && (r.track.title || r.track.artist)) {
        html += '<p class="note">' + esc([r.track.title, r.track.artist].filter(Boolean).join(' · ')) + '</p>';
      }
      return html + '</div>';
    }).join('');
  }
  async function load() {
    if (!X.receiversStatus) return;
    let list = [];
    try { list = await X.receiversStatus(); } catch (e) { list = []; }
    paint(list);
  }
  window.__receiversPanel = function () {
    const p = $('#receiversPanel');
    if (!p) return;
    if (!isRoomcurveOs() || !X.receiversStatus) { p.hidden = true; return; }
    if (!p.__init) { p.__init = true; load(); }
    if (!pollT) pollT = setInterval(() => { if (!document.hidden) load(); }, 15000);
  };
  if (X.on) X.on('receivers', list => paint(list));
  const prev = window.__routed;
  window.__routed = v => { window.__receiversPanel(); prev && prev(v); };
})();
