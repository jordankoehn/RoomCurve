/* RoomCurve - frontend del ricevitore YouTube / YouTube Music (codice di abbinamento).
   Caricato sia dal sito (modalità server) sia dal programma Electron: i metodi
   passano da window.cabina (youtubePairing / youtubePairingRefresh). Visibile
   solo su RoomCurve OS (window.__RC_BOOT.roomcurveOs).
   RoomCurve - YouTube / YouTube Music receiver frontend (pairing code).
   Loaded both by the website (server mode) and the Electron app: calls go
   through window.cabina (youtubePairing / youtubePairingRefresh). */
(function () {
  'use strict';
  const X = window.cabina;
  if (!X) return;
  const $ = s => document.querySelector(s);
  let pollT = null, asking = false;
  const L = () => window.RC_LANG || 'it';
  const tx = (it, en, de) => L() === 'en' ? en : L() === 'de' ? (de || en) : it;

  function statusText(r) {
    if (r && r.receiver && r.receiver.status === 'playing') return tx('In riproduzione', 'Playing', 'Spielt');
    if (r && r.receiver && r.receiver.status === 'paused') return tx('In pausa', 'Paused', 'Pausiert');
    if (r && r.receiver && r.receiver.status === 'loading') return tx('Carico…', 'Loading…', 'Lädt…');
    if (r && r.receiver && r.receiver.status === 'running') return tx('Pronto: scegli «Watch on TV» nel telefono', 'Ready: choose “Watch on TV” on your phone', 'Bereit: „Watch on TV“ am Handy wählen');
    if (r && r.receiver && r.receiver.status === 'error') return tx('Ricevitore non attivo: controlla il registro', 'Receiver not running: check the log', 'Empfänger läuft nicht: Protokoll prüfen');
    return tx('Ricevitore YouTube non installato (roomcurve_youtube)', 'YouTube receiver not installed (roomcurve_youtube)', 'YouTube-Empfänger nicht installiert (roomcurve_youtube)');
  }

  function paint(r) {
    const b = $('#ytBox');
    if (!b) return;
    if (!r) { b.innerHTML = '<p class="note">' + tx('Apro il ricevitore…', 'Starting receiver…', 'Empfänger startet…') + '</p>'; return; }
    if (!r.available) {
      b.innerHTML = '<p class="note">' + tx('Il pacchetto del ricevitore YouTube non è installato su questo server: esegui <code>ansible/receivers.yml --tags youtube</code> oppure <code>npm install</code> in <code>server/</code>.',
        'The YouTube receiver package is not installed on this server: run <code>ansible/receivers.yml --tags youtube</code> or <code>npm install</code> in <code>server/</code>.',
        'Das YouTube-Empfängerpaket ist auf diesem Server nicht installiert: <code>ansible/receivers.yml --tags youtube</code> ausführen oder <code>npm install</code> in <code>server/</code>.') + '</p>' +
        '<div class="row"><button data-yt="refresh">' + tx('Riprova', 'Retry', 'Erneut versuchen') + '</button></div>';
      return;
    }
    // Il codice vero è quello del servizio roomcurve-youtube (quello a cui si
    // abbina il telefono); la sessione del server è solo un ripiego.
    // Prefer the code from the roomcurve-youtube service (the one the phone
    // pairs to); the in-server session is only a fallback.
    const codeRaw = (r.receiver && r.receiver.code) || r.code;
    if (codeRaw) {
      const code = String(codeRaw).replace(/\s+/g, ' ').trim();
      b.innerHTML = '<div class="ytcode" aria-live="poly"><span>' + tx('Codice TV', 'TV code', 'TV-Code') + '</span><b>' + code.replace(/ /g, '&nbsp;&nbsp;') + '</b></div>' +
        '<p class="note">' + tx('Nel telefono: YouTube / YouTube Music › profilo › Impostazioni › Watch on TV › Inserisci codice TV. Il codice vale qualche minuto: se scade, premi «Nuovo codice».',
          'On your phone: YouTube / YouTube Music › profile › Settings › Watch on TV › Enter TV code. The code lasts a few minutes: press “New code” if it expires.',
          'Am Handy: YouTube / YouTube Music › Profil › Einstellungen › Watch on TV › TV-Code eingeben. Der Code gilt einige Minuten: bei Ablauf „Neuer Code“ drücken.') + '</p>' +
        '<div class="row"><button data-yt="refresh">' + tx('Nuovo codice', 'New code', 'Neuer Code') + '</button></div>' +
        '<p class="note">' + statusText(r) + '</p>';
    } else if (r.error) {
      b.innerHTML = '<p class="note bad">' + tx('Codice non disponibile: ', 'Code not available: ', 'Code nicht verfügbar: ') + String(r.error).replace(/[<>&]/g, '') + '</p>' +
        '<div class="row"><button data-yt="refresh">' + tx('Riprova', 'Retry', 'Erneut versuchen') + '</button></div>';
    } else if (r.busyOther) {
      b.innerHTML = '<p class="note">' + tx('RoomCurve è in uso su un altro dispositivo: premi «Usa qui» in alto per chiedere il codice qui.',
        'RoomCurve is in use on another device: press “Use it here” at the top to request the code here.',
        'RoomCurve wird auf einem anderen Gerät benutzt: oben „Hier benutzen“ drücken, um den Code hier anzufordern.') + '</p>';
    } else {
      b.innerHTML = '<p class="note">' + tx('Chiedo il codice di abbinamento a YouTube…', 'Requesting the pairing code from YouTube…', 'Fordere den Kopplungscode bei YouTube an…') + '</p>';
    }
    if (r.receiver && r.receiver.senders && r.receiver.senders.length) {
      const senders = r.receiver.senders.join(', ');
      b.insertAdjacentHTML('beforeend', '<p class="note">' + tx('Telefono collegato: ', 'Connected phone: ', 'Verbundenes Handy: ') + senders + (r.receiver.track && r.receiver.track.title ? ' · ' + r.receiver.track.title : '') + '</p>');
    }
  }

  async function load() {
    if (!X.youtubePairing) return;
    let r;
    try { r = await X.youtubePairing(); } catch (e) { paint({ available: true, code: null, error: e.message }); return; }
    // Se il ricevitore non ha ancora un codice, chiedilo alla sessione del
    // server (ripiego). Se il servizio roomcurve-youtube è attivo, il suo
    // codice arriva da receiver e non serve una seconda sessione.
    // If the receiver has no code yet, ask the in-server session for one
    // (fallback). When roomcurve-youtube is active its code comes from the
    // receiver and no second session is needed.
    const haveCode = !!(r && ((r.receiver && r.receiver.code) || r.code));
    if (r && r.available && !haveCode && !r.error) {
      try { r = await X.youtubePairingRefresh(); } catch (e) {
        // Il server rifiuta le scritture se un'altra pagina comanda: in quel caso
        // non restare su «Chiedo…», mostra lo stato del ricevitore.
        // The server rejects writes if another page is in control: in that case
        // do not stay on "Requesting...", show the receiver status.
        if (/in uso su un altro|in use on another|anderem Gerät/i.test(String(e.message || ''))) {
          paint({ available: true, code: null, error: null, busyOther: true });
          return;
        }
        r = { available: true, code: null, error: e.message };
      }
    }
    paint(r);
  }
  async function ask() {
    if (asking || !X.youtubePairingRefresh) return;
    asking = true;
    const b = $('#ytBox'); if (b) b.innerHTML = '<p class="note">' + tx('Chiedo il codice di abbinamento a YouTube…', 'Requesting the pairing code from YouTube…', 'Fordere den Kopplungscode bei YouTube an…') + '</p>';
    try { paint(await X.youtubePairingRefresh()); } catch (e) { paint({ available: true, code: null, error: e.message }); }
    asking = false;
  }

  // Il riquadro del codice TV è una funzione di RoomCurve OS (ROOMCURVE_OS=1,
  // window.__RC_BOOT.roomcurveOs): sul server generico resta nascosto.
  // The TV code box is a RoomCurve OS feature (ROOMCURVE_OS=1,
  // window.__RC_BOOT.roomcurveOs): it stays hidden on a generic server.
  const isRoomcurveOs = () => !!(window.__RC_BOOT && window.__RC_BOOT.roomcurveOs);
  window.__youtubePanel = function () {
    const p = $('#ytPanel');
    if (!p) return;
    if (!isRoomcurveOs() || !X.youtubePairing) { p.hidden = true; return; }
    p.hidden = false;
    if (!p.__init) { p.__init = true; load(); }
    if (!pollT) pollT = setInterval(() => { if (!document.hidden) load(); }, 15000);
  };
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-yt]');
    if (!b) return;
    if (b.dataset.yt === 'refresh') await ask();
  });
  // Il server headless annuncia i cambi del codice via SSE (canale 'youtube').
  // The headless server announces code changes over SSE ('youtube' channel).
  if (X.on) {
    X.on('youtube', m => {
      if (!m) return;
      if (m.type === 'pairing') { asking = false; paint(m); }
      else if (m.type === 'state') load();
    });
  }
  // L'interfaccia viene creata dopo il caricamento: si aggancia a route().
  // The interface is created after load: hook into route().
  const prev = window.__routed;
  window.__routed = v => { window.__youtubePanel(); prev && prev(v); };
})();
