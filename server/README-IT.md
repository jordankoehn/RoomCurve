# RoomCurve Server (senza schermo)

Pacchetto separato per mini PC o Raspberry Pi Linux sempre acceso.
Il programma normale RoomCurve per Windows, Mac e Linux non cambia.

## Idea semplice
RoomCurve gira sul mini PC senza monitor. Dal telefono o da un altro PC,
sulla stessa rete di casa, apri il browser e comandi tutto RoomCurve.
Il microfono per misurare resta collegato al mini PC.

## Prima di iniziare
- `libasound2-plugins` (Debian, Ubuntu, Raspberry Pi) o `alsa-plugins-pulseaudio` (Fedora): manda ogni canale alla sua cassa.
- Linux aggiornato, rete di casa, scheda audio USB.
- RoomCurve Linux e CamillaDSP 4 installati.
- Per 5.1 servono 6 canali d'uscita veri; per 7.1 ne servono 8.
- Prima prova a volume basso.

## Avvio automatico con systemd
1. Copia `roomcurve-server.service` in `~/.config/systemd/user/`.
2. Controlla il percorso di RoomCurve nel file.
3. Attiva il servizio utente e l'avvio senza login grafico.
4. Nessun monitor serve, nemmeno la prima volta: con `ROOMCURVE_SERVER=1`
   il controllo da browser si accende da solo. Porta e codice stabile sono
   salvati in `~/.config/RoomCurve/server.json`; apri dal telefono
   `http://INDIRIZZO-DEL-MINI-PC:8780/?k=CODICE`.

Comandi esatti nella guida inglese, uguali per tutti.

## Docker Compose
`docker-compose.yml` e `Dockerfile` (CamillaDSP 4 incluso) sono una base
per utenti esperti: rete host e accesso a `/dev/snd`:
`docker compose -f server/docker-compose.yml up --build`. Docker su Raspberry Pi e schede USB multicanale va provato
sul campo; systemd è la strada consigliata per la prima prova.
Registro: `docker logs roomcurve-server`. Per le uscite PulseAudio o PipeWire del PC togli il commento alle due righe
«pulseaudio» in `docker-compose.yml`. Correzioni per Docker di Jordan Koehn (jordankoehn): grazie!

## Modalità leggera (solo Node, sperimentale)
Di Jordan Koehn (jordankoehn). Niente Electron e niente schermo virtuale: meno memoria, avvio più rapido. L'interfaccia
completa gira nel tuo browser e il server comanda CamillaDSP.
```bash
npm run server              # oppure: node server/headless.js   (Node 20+, pactl, CamillaDSP 4)
docker compose -f server/docker-compose.light.yml up --build
```
Servizio systemd: `roomcurve-server-light.service`. Porta, codice e dati sono gli stessi del server normale: usa l'uno o
l'altro, non tutti e due insieme. Differenze dal server normale:
- comanda una pagina alla volta: se apri RoomCurve su un altro dispositivo la prima pagina mostra «Usa qui», così le impostazioni non si cancellano a vicenda;
- dopo un riavvio, un errore di CamillaDSP o una scheda staccata il server fa ripartire da solo l'ultima correzione, senza pagine aperte. Il riconoscimento automatico di All Channels ha bisogno di una pagina aperta;
- prove e misure usano l'audio del dispositivo con il browser, non il microfono collegato al mini PC (per il microfono il
  browser di solito chiede HTTPS o localhost).

Se ti serve il microfono collegato al mini PC, usa il server normale qui sopra.

## PulseAudio e musica stereo
Il vecchio PulseAudio (non PipeWire) manda da solo la musica stereo a tutte le casse. Per tenerla davanti aggiungi `remixing-use-all-sink-channels = no` a `~/.config/pulse/daemon.conf` e riavvia.

## RoomCurve OS (facoltativo)
Per un Raspberry Pi, Orange Pi o mini PC dedicato con Debian 13 ci sono i
playbook Ansible in [`../ansible/README.md`](../ansible/README.md) (in inglese):
installano lo stesso server headless Node come servizio utente systemd con
PipeWire, più i ricevitori facoltativi Bluetooth (sperimentale, adattatori USB non provati),
AirPlay 2, Spotify Connect e YouTube / YouTube Music. I riquadri di abbinamento
Bluetooth e YouTube compaiono solo su RoomCurve OS (`ROOMCURVE_OS=1`, impostato
dal servizio del server); il programma desktop e un server normale non cambiano.

## Limiti onesti
- Schede USB 5.1/7.1: canali, ordine e frequenza vanno verificati sul
  modello vero. Non tutte espongono 6/8 canali su Linux.
- Misura: microfono collegato al server.
- Accesso solo rete di casa, con codice segreto. Non aprire porte sul router.
- Se la scheda sparisce, RoomCurve 3.16.8 prova a riprendersi da solo;
  sul server va verificato staccando e ricollegando la USB.
