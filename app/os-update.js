/* RoomCurve OS: aggiornamenti automatici (visibile solo con ROOMCURVE_OS=1).
   Automatic installs wait for 30 minutes without playback; the explicit button only waits for playback to stop. */
(function () {
  'use strict';
  const boot = window.__RC_BOOT;
  if (!boot || !boot.roomcurveOs || !window.cabina) return;
  const X = window.cabina, $ = id => document.getElementById(id);
  const lang = () => (window.RC_LANG || localStorage.getItem('rc-lang') || boot.lang || 'it');
  const T = (it, en, de) => { const l = lang(); return l === 'en' ? en : l === 'de' ? (de || en) : it; };
  let S = null, busy = false, poll = null;
  const panel = () => $('osUpdPanel'), icon = () => $('shUpd'), autoBox = () => $('osUpdAuto');
  function setText(id, text) { const e = $(id); if (e) e.textContent = text; }
  function when(ms) { try { return ms ? new Date(ms).toLocaleString(lang() === 'it' ? 'it-IT' : lang() === 'de' ? 'de-DE' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' }) : ''; } catch (e) { return ''; } }
  function heading(s) { return !s.available ? T('Servizio aggiornamenti non disponibile', 'Update service unavailable', 'Aktualisierungsdienst nicht verfügbar') : s.incompatible ? T('RoomCurve ' + s.incompatible.version + ' richiede un aggiornamento di RoomCurve OS', 'RoomCurve ' + s.incompatible.version + ' requires a newer RoomCurve OS', 'RoomCurve ' + s.incompatible.version + ' benötigt ein neueres RoomCurve OS') : s.update ? T('RoomCurve ' + s.update.version + ' è disponibile', 'RoomCurve ' + s.update.version + ' is available', 'RoomCurve ' + s.update.version + ' ist verfügbar') : T('RoomCurve è aggiornato', 'RoomCurve is up to date', 'RoomCurve ist aktuell'); }
  function failure(s) {
    const e = String(s.lastCheckError || '');
    if (!e) return '';
    if (e === 'updater-too-old') return T('La nuova versione richiede un aggiornamento di RoomCurve OS.', 'The new version requires a newer RoomCurve OS.', 'Die neue Version benötigt ein neueres RoomCurve OS.');
    if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|timeout|rete|socket|ECONN/i.test(e)) return T('Nessuna connessione: riproverò più tardi.', 'No connection: I will try again later.', 'Keine Verbindung: Ich versuche es später erneut.');
    if (/manifest|firma|aggiornamento/i.test(e)) return T('Il file di aggiornamento non è valido.', 'The update file is not valid.', 'Die Aktualisierungsdatei ist ungültig.');
    return e;
  }
  function jobText(s) {
    const j = s.job || {}, v = j.targetVersion || (s.update && s.update.version) || '';
    switch (j.state) {
      case 'checking': return T('Controllo gli aggiornamenti…', 'Checking for updates…', 'Suche nach Aktualisierungen…');
      case 'downloading': return T('Scarico RoomCurve ' + v + '… ' + (j.progress || 0) + '%', 'Downloading RoomCurve ' + v + '… ' + (j.progress || 0) + '%', 'Lade RoomCurve ' + v + ' herunter… ' + (j.progress || 0) + '%');
      case 'preparing': return T('Preparo RoomCurve ' + v + '…', 'Preparing RoomCurve ' + v + '…', 'Bereite RoomCurve ' + v + ' vor…');
      case 'waiting-audio':
        if (j.waitingFor === 'audio') return j.manual
          ? T('RoomCurve ' + v + ' è pronto. Si installa appena l\'audio si ferma.', 'RoomCurve ' + v + ' is ready. It will install as soon as playback stops.', 'RoomCurve ' + v + ' ist bereit. Es wird installiert, sobald die Wiedergabe endet.')
          : T('RoomCurve ' + v + ' è pronto. Si installa dopo ' + s.autoIdleMinutes + ' minuti senza audio.', 'RoomCurve ' + v + ' is ready. It will install after ' + s.autoIdleMinutes + ' minutes without audio.', 'RoomCurve ' + v + ' ist bereit. Es wird nach ' + s.autoIdleMinutes + ' Minuten ohne Audio installiert.');
        if (j.waitingFor === 'idle') return j.manual
          ? T('RoomCurve ' + v + ' è pronto. Attendo qualche secondo di silenzio.', 'RoomCurve ' + v + ' is ready. Waiting a few quiet seconds.', 'RoomCurve ' + v + ' ist bereit. Warte auf ein paar ruhige Sekunden.')
          : T('Nessun audio da ' + (j.idleForMinutes || 0) + ' minuti. Mancano ' + (j.idleRemainingMinutes || 0) + ' minuti.', 'No audio for ' + (j.idleForMinutes || 0) + ' minutes. ' + (j.idleRemainingMinutes || 0) + ' minutes to go.', 'Seit ' + (j.idleForMinutes || 0) + ' Minuten kein Audio. Noch ' + (j.idleRemainingMinutes || 0) + ' Minuten.');
        return T('Attendo che RoomCurve sia pronto…', 'Waiting for RoomCurve to be ready…', 'Warte auf RoomCurve…');
      case 'parking': case 'activating': case 'trial': case 'rolling-back': return T('Aggiornamento in corso. L\'audio riprende tra poco.', 'Updating. Audio will resume shortly.', 'Aktualisierung läuft. Audio wird gleich fortgesetzt.');
      case 'failed': return T('Aggiornamento non riuscito: ' + (j.error || ''), 'Update failed: ' + (j.error || ''), 'Aktualisierung fehlgeschlagen: ' + (j.error || ''));
      default:
        if (s.update || s.incompatible) return '';
        if (s.lastResult && s.lastResult.ok) return T('Aggiornato alla versione ' + s.lastResult.to + '.', 'Updated to version ' + s.lastResult.to + '.', 'Auf Version ' + s.lastResult.to + ' aktualisiert.');
        if (s.lastResult && !s.lastResult.ok) return T('L\'ultimo aggiornamento non è riuscito. RoomCurve continua con la versione precedente.', 'The last update did not succeed. RoomCurve continues on the previous version.', 'Die letzte Aktualisierung ist fehlgeschlagen. RoomCurve läuft weiter mit der vorherigen Version.');
    }
    return '';
  }
  function render(s) {
    if (!s || !boot.roomcurveOs) return;
    S = s;
    if (panel()) panel().hidden = false;
    setText('osUpdTitle', T('Aggiornamenti', 'Updates', 'Aktualisierungen'));
    const held = ['parking', 'activating', 'trial', 'rolling-back'].includes(s.job && s.job.state);
    const hasUpdate = !!(s.update && s.update.version && s.update.version !== s.currentVersion);
    const ic = icon();
    if (ic) {
      ic.hidden = !hasUpdate;
      if (hasUpdate) {
        ic.title = T('Aggiornamento disponibile: RoomCurve ' + s.update.version, 'Update available: RoomCurve ' + s.update.version, 'Aktualisierung verfügbar: RoomCurve ' + s.update.version);
        ic.setAttribute('aria-label', ic.title);
      }
    }
    setText('osUpdSummary', heading(s) + ' · v' + (s.currentVersion || boot.version));
    if (autoBox()) { autoBox().checked = s.autoUpdate !== false; autoBox().disabled = !s.available || held || busy; }
    setText('osUpdAutoLbl', T('Aggiorna RoomCurve OS automaticamente', 'Update RoomCurve OS automatically', 'RoomCurve OS automatisch aktualisieren'));
    setText('osUpdHint', T('Controlla ogni ' + s.checkIntervalHours + ' ore. Installa da solo dopo ' + s.autoIdleMinutes + ' minuti senza audio e non interrompe mai la riproduzione. Aggiorna RoomCurve, non l\'immagine di sistema.', 'Checks every ' + s.checkIntervalHours + ' hours. Installs by itself after ' + s.autoIdleMinutes + ' minutes without audio and never interrupts playback. Updates RoomCurve, not the OS image.', 'Prüft alle ' + s.checkIntervalHours + ' Stunden. Installiert nach ' + s.autoIdleMinutes + ' Minuten ohne Audio und unterbricht nie die Wiedergabe. Aktualisiert RoomCurve, nicht das Systemabbild.'));
    const check = $('osUpdCheck'), inst = $('osUpdInstall'), cancel = $('osUpdCancel'), notes = $('osUpdNotes');
    if (check) { check.textContent = T('Controlla aggiornamenti', 'Check for updates', 'Nach Aktualisierungen suchen'); check.disabled = !s.available || busy || (s.job && s.job.state === 'checking') || held; }
    if (inst) {
      inst.hidden = !hasUpdate; inst.disabled = busy || held || (s.job && ['downloading', 'preparing', 'waiting-audio'].includes(s.job.state) && s.job.manual);
      inst.textContent = T('Aggiorna ora', 'Update now', 'Jetzt aktualisieren');
    }
    if (cancel) cancel.hidden = !(s.job && s.job.manual && ['downloading', 'preparing', 'waiting-audio', 'failed'].includes(s.job.state));
    if (notes) {
      const u = s.update && /^https:\/\//.test(s.update.releaseUrl || '') ? s.update.releaseUrl : '';
      notes.hidden = !u; if (u) notes.href = u;
    }
    const status = !s.available ? T('Non riesco a contattare il servizio di aggiornamento. Riprovo tra poco.', 'Cannot reach the update service. Trying again shortly.', 'Der Aktualisierungsdienst ist nicht erreichbar. Ich versuche es gleich erneut.') : jobText(s);
    setText('osUpdStatus', status);
    if (!s.available) { clearTimeout(render.retry); render.retry = setTimeout(refresh, 2000); }
    let last = '';
    if (s.lastCheckAt) last = T('Ultimo controllo: ', 'Last check: ', 'Letzte Prüfung: ') + when(s.lastCheckAt);
    if (s.available && s.lastCheckOk === false) { const f = failure(s); if (f) last += (last ? ' · ' : '') + f; }
    if (s.available && s.autoUpdate === false) last += (last ? ' · ' : '') + T('Controllo automatico spento.', 'Automatic checks off.', 'Automatische Prüfung aus.');
    setText('osUpdLast', last);
  }
  async function refresh() {
    if (!boot.roomcurveOs || !X.osUpdateStatus) return;
    try { const s = await X.osUpdateStatus(); if (s) render(s); } catch (e) {}
  }
  async function act(fn) {
    if (busy) return; busy = true; if (S) render(S);
    try { await fn(); } catch (e) {}
    busy = false; await refresh();
  }
  function init() {
    if (!boot || !boot.roomcurveOs || !X.osUpdateStatus) return;
    const panelEl = () => $('osUpdPanel');
    if (!panelEl()) return;
    setText('osUpdTitle', T('Aggiornamenti', 'Updates', 'Aktualisierungen'));
    autoBox().addEventListener('change', () => act(() => X.osUpdateSetAuto(autoBox().checked)));
    $('osUpdCheck').addEventListener('click', () => act(() => X.osUpdateCheck()));
    $('osUpdInstall').addEventListener('click', () => act(() => X.osUpdateInstall()));
    $('osUpdCancel').addEventListener('click', () => act(() => X.osUpdateCancel()));
    icon().addEventListener('click', () => {
      if (location.hash !== '#impostazioni') location.hash = '#impostazioni';
      setTimeout(() => { const p = panelEl(); if (p) { p.scrollIntoView({ block: 'center', behavior: 'smooth' }); } }, 80);
    });
    X.on('os-update', s => { if (!busy) render(s); });
    X.on('reconnect', async () => {
      try { const i = await X.appInfo(); if (i && boot.version && i.version !== boot.version) { location.reload(); return; } } catch (e) {}
      refresh();
    });
    refresh();
    poll = setInterval(refresh, 15000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
