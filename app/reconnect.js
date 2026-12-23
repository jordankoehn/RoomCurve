/* RoomCurve - ripresa automatica quando la scheda audio viene scollegata e ricollegata.
   Logica pura, provabile senza hardware: riconoscimento della stessa scheda anche se
   Windows le assegna un nuovo ID, e decisione se far ripartire la correzione. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RCReconnect = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  // stessa scheda: prima per ID, altrimenti per nome esatto solo se è unico (mai scegliere a caso)
  function resolveDevice(list, id, name) {
    const devs = Array.isArray(list) ? list : [];
    const byId = devs.find(d => d && d.id && d.id === id);
    if (byId) return byId;
    if (!norm(name)) return null;
    const byName = devs.filter(d => d && norm(d.name) === norm(name));
    return byName.length === 1 ? byName[0] : null;
  }
  // ripartire solo se l'utente voleva la correzione accesa, non sta misurando e
  // sorgente e uscita scelte sono di nuovo presenti (stessa scheda, anche con ID nuovo)
  function plan(o) {
    o = o || {};
    if (!o.want || o.running || o.measuring) return null;
    const input = resolveDevice(o.devices, o.inId, o.inName);
    const output = resolveDevice(o.devices, o.outId, o.outName);
    if (!input || !output || input.id === output.id) return null;
    return { inId: input.id, outId: output.id, inName: input.name, outName: output.name,
      changed: input.id !== o.inId || output.id !== o.outId };
  }
  // CamillaDSP: stati in cui il suono non passa anche se il processo è vivo
  function camillaStuck(state, consecutive) {
    return !!state && !/running/i.test(String(state)) && (consecutive || 0) >= 3;
  }
  // Linux/Pulse: what to do with CamillaDSP's output stream for the selected sink.
  // skip = not applicable, wait = sink or stream not present yet, ok = stream attached,
  // move = CamillaDSP is playing, but PipeWire attached its stream elsewhere.
  function camillaRoute(route) {
    if (!route || route.ok === false || !route.target) return 'skip';
    if (route.present && route.attached) return 'ok';
    return route.present && (route.streams || []).length ? 'move' : 'wait';
  }
  return { resolveDevice, plan, camillaStuck, camillaRoute };
});
