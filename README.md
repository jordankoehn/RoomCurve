# RoomCurve

**Free, open-source room correction for home theaters, hi-fi and recording studios (2.0 / 2.1 / 5.1 / 7.1): Windows, Linux and macOS.**
Created by Alessandro Orlandini, Mauro Ottonello and Stefano Barucchi, with contributions from cheekit56.
Every app on the PC (VLC, YouTube, games) plays through RoomCurve and is corrected in real time.

<p align="center"><img src="docs/img/en-risultato.jpg" width="49%" alt="Listen step: room score before and after, with buttons to hear the difference before saving"> <img src="docs/img/en-misura.jpg" width="49%" alt="Measure step: drawing of the seat with the measurement points"></p>
<p align="center"><img src="docs/img/en-posizione.jpg" width="49%" alt="Measure step: where you sit"> <img src="docs/img/en-ascolto.jpg" width="49%" alt="Volume page: volume, profiles and levels"></p>
<p align="center"><sub>Version 3.19.0. Top: listen before and after, then save; measuring point by point (yellow = to do, green = done). Bottom: choice of the seat; everyday page with volume and profiles.</sub></p>

⭐ **If RoomCurve is useful to you, a star on GitHub (top right) helps other people find it.** / *Se ti è utile, una stella su GitHub (in alto a destra) aiuta altri a trovarlo.*

🌐 **Website / Sito: https://orlandinialle12.github.io/RoomCurve/**  
🎬 **Video (19 s): https://youtu.be/c5oOWHk_avM**  
💬 **Discord: [https://discord.gg/nB8nzaXsCv](https://discord.gg/nB8nzaXsCv)**: chat, setup help, graphs / aiuto, grafici, novità  
💬 **Questions and ideas / Domande e idee: [GitHub Discussions](../../discussions)**  
👥 **Facebook group / Gruppo Facebook: [RoomCurve - Free Room Correction](https://www.facebook.com/groups/1474232074906003)**: questions, measurements, news / domande, misure, novità
☕ **Support / Sostieni: [ko-fi.com/roomcurve](https://ko-fi.com/roomcurve)**: RoomCurve is free; donations are voluntary / RoomCurve è gratis; le donazioni sono facoltative

> 🆕 **Stable version 3.19.0, for everyone.** RoomCurve updates itself; calibrations and data stay.
> - Four steps always at the top (Connect, Measure, Listen, Save) and a single big button to go on; in Simple, one question at a time
> - Everything once: pages on the left, audio on/off in one place, bass/treble/dialogue under “Adjustments” on the Volume page
> - Listen before and after with your own music before saving
> - The program always says what it is doing, what it has done and what is missing; REW measurements are easier to load
> - Test and measurement now read the same microphone channel: interfaces with two inputs work on either one (tested in simulation, still to be confirmed on Mauro Ottonello's Scarlett)
> - The audio starts by itself when you open RoomCurve, if cards and channels are in order
> - A listening curve for every saved calibration (Saved, Flat, Music, Warm, Cinema) without measuring again, by cheekit56
> - [RoomCurve OS](ansible/README.md), by Jordan Koehn: optional and **experimental**, turns a Debian 13 mini PC into a dedicated corrector; its Bluetooth receiver is experimental too and USB adapters are not tested
>
> **Mac: macOS 13 or later. With macOS 11 or 12 stay on [3.16.21](../../releases/tag/v3.16.21).**
> **If you calibrated with WASAPI exclusive or ASIO before 3.16.21, measure the points again:** left/right delays could be wrong (found thanks to Mauro Ottonello's measurements).
>
> Manual: [English](docs/RoomCurve%20Manual.pdf) · [Italiano](docs/Manuale%20RoomCurve.pdf) · [Changelog](CHANGELOG.md)
>
> *Versione stabile 3.19.0 per tutti, si aggiorna da sola e tiene calibrazioni e dati. Mac: serve macOS 13; con macOS 11 o 12 resta sulla 3.16.21. Chi ha calibrato in WASAPI esclusivo o ASIO prima della 3.16.21 deve rimisurare i punti. Le novità in italiano sono [più sotto](#italiano).*

> 🛠️ **In development.** Feedback, measurements and bug reports are very welcome: open an
> [issue](../../issues/new/choose) for bugs, or a [discussion](../../discussions) for questions and ideas.

## Download

| | |
|---|---|
| **Windows 10/11** | [RoomCurve-Windows.exe](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Windows.exe) |
| **Linux** | [AppImage](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Linux.AppImage) · [.deb](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Linux.deb) · [Fedora .rpm](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Linux.rpm) |
| **macOS** | [Apple Silicon (M1–M4)](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Mac-AppleSilicon.dmg) · [Intel](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Mac-Intel.dmg) |
| **Manual / Manuale** | [English](docs/RoomCurve%20Manual.pdf) · [Italiano](docs/Manuale%20RoomCurve.pdf) |

The links always download the latest version. / I link scaricano sempre l'ultima versione.

On Fedora, install the RPM with `sudo dnf install ./RoomCurve-Linux.rpm`. It does not
require the FUSE 2 compatibility library needed by the AppImage.

*Italiano più sotto.*

## Features
- Step-by-step guide from the sound card to the result, with a Simple and an Expert mode
- Automatic cable and polarity check during the first two measurements: speakers that do not play, very different levels, centre/sub or left/right swapped, inverted polarity
- No-microphone mode: draw the room, drag speakers and seat, get delays, estimated levels, ITU/Dolby angle check, room modes and crossovers by speaker type
- Room score from 0 to 100 before and after, with the result in plain words
- Before/After at the same loudness and Movies / Music / Night listening profiles (also from the tray icon)
- Errors explained in plain words, with a button for the fix; ASIO chosen automatically when the card has its own driver
- Bass, treble and dialogue per profile, automatic Movies/Music profile, VLC sync value to copy, rattle test
- Measured score after saving, score history, previous versions, saved target curves, room advice and speaker positions
- Guided calibration with measurements at up to 17 listening positions
  (one or more mics, e.g. UMIK-1 with its calibration file)
- Draggable target curves: Music (default), In-home listening, Automatic (follows your speakers' treble), flat, cinema X-curve or your own; quick bass boost / treble tilt and correction range (bass only or full range)
- Bass decay (waterfall) view, sub delay/polarity fine-tuning at the crossover, re-measure a single speaker
- Correction with parametric EQ, minimum-phase, mixed-phase (also fixes bass timing) or linear-phase FIR
- Seven guided steps: System, Microphone, Levels, Position, Measure, Curve, Save and activate
- Automatic levels and delays for each speaker
- Bass management with a crossover for each speaker, plus subwoofer delay and polarity
  optimised over all measured seats
- 1/3-octave real-time analyzer (RTA) with pink noise per channel, like on cinema processors
- Up to 6 subwoofers on separate outputs, measured one by one and optimised together (level, delay, polarity)
- Coordinated bass: the subwoofer signal also plays from other speakers with level, delay and polarity optimised over all measured seats, for even bass between seats and a shorter boom (decay time)
- Graph of the bass at every measured point, before and after
- Bass check through the correction at every point; extra subs and coordinated bass editable on the DSP page
- Automatic updates: notification, background download, install now or at the next start
- Seating layouts: armchair, sofa, double bed, single bed, desk/studio (near field), multi-row room; 2.0 to 7.1
- Pink noise calibration (like cinema calibration tools): 1/3-octave average over several mic positions, EQ towards the target curve on top of the sweep correction, check and refine
- Rotatable 3D view of the measurement points
- 4 renamable slots with instant ⇄ comparison, limiter, night mode, fuller sound at low volume, All Channels (stereo on every speaker at the same level)
- Full browser control over Wi-Fi with QR code, maximum volume limit, keyboard shortcuts, clip lights
- Native low-latency audio engine on Windows (C#): output in WASAPI exclusive mode (default, bypasses the Windows mixer), ASIO, or WASAPI shared; on Linux and macOS the sound runs through [CamillaDSP](https://github.com/HEnquist/camilladsp), driven by RoomCurve
- Interface in English, Italian and German; checks GitHub for new versions at startup
- **Experimental:** correction of a single speaker from a close measurement (separate FIR filter, off by default); AC3 / E-AC-3 5.1 output on Windows for receivers without multichannel PCM
- REW link: send measurements to REW, import measurements from REW (open REW or WAV files)
- Export filters for other programs: multi-rate FIR WAV 44.1–192 kHz (JRiver, Roon, HQPlayer), Equalizer APO, CamillaDSP, REW PEQ, miniDSP biquads, SigmaStudio (ADAU); import PEQ .txt (REW/Topping/AutoEq) and REW .mdat measurements
- Audyssey .ady target-curve export for Denon/Marantz **in testing**: writes only the target curve into a copy of the MultEQ file (levels, distances and Audyssey filters unchanged; keep a backup)
- If VB-CABLE is missing, the installer can download it from the official VB-Audio site
- Target curve for each speaker, one graph with all speakers (before / after), recommended crossovers from your measurements
- Verification measurement through the correction, to compare the real result with the calculated one
- Editable target curve in the RTA (drag the points)
- Detects a missing or broken VB-CABLE (code 10) and offers to reinstall it

**Not supported:** Dolby Atmos / height channels (max 7.1 + 6 subwoofers). Atmos leaves the PC as a bitstream and is decoded by the AVR,
and Windows virtual cables carry at most 8 channels.

## Requirements
A multichannel sound card connected to your amp or processor and a USB measurement microphone (e.g. UMIK-1), plus:
- **Windows 10/11 64-bit:** [VB-CABLE](https://vb-audio.com/Cable/) (free). Optional: CamillaDSP instead of the built-in engine.
- **Linux:** PulseAudio or PipeWire (`pactl`) and [CamillaDSP 4](https://github.com/HEnquist/camilladsp/releases/tag/v4.1.3)
  — versions 4.0–4.1.x work, **4.1.3 is tested and recommended**; 5.x (beta) is not supported yet. Download
  `camilladsp-linux-pulseaudio-amd64` (or `-aarch64`): the plain `camilladsp-linux-amd64` has ALSA only. RoomCurve creates the virtual device "RoomCurve" by itself. Also install `libasound2-plugins` (Debian, Ubuntu, Raspberry Pi OS) or `alsa-plugins-pulseaudio` (Fedora), so that every channel goes to its own speaker.
- **macOS:** macOS 13 or later from version 3.17 (macOS 11 and 12: use 3.16.21). [BlackHole 16ch](https://existential.audio/blackhole/) (free) and CamillaDSP 4 (4.1.3 recommended, `camilladsp-macos-…`).

## Install
From [Releases](../../releases): `RoomCurve-Windows.exe` (Windows), `RoomCurve-Linux.AppImage`, `RoomCurve-Linux.deb`, or `RoomCurve-Linux.rpm` (Linux; Fedora users can use the RPM to avoid the AppImage FUSE 2 dependency),
`RoomCurve-Mac-AppleSilicon.dmg` / `RoomCurve-Mac-Intel.dmg` (macOS).
On Linux and macOS put the `camilladsp` program in your home folder or in the PATH (or choose it in the *Connect* step, Expert),
pick the real sound card as output (in the *Connect* step) and press *Start the audio*.
The Mac build has no paid Apple signature, so macOS says it "can't verify" RoomCurve. The first time: click *Done*, then System Settings > Privacy & Security > *Open Anyway*; or run once in Terminal: `sudo xattr -cr /Applications/RoomCurve.app` (do the same for the `camilladsp` file if macOS blocks it).
Manual: [English](docs/RoomCurve%20Manual.pdf) · [Italiano](docs/Manuale%20RoomCurve.pdf). The program is in English, Italian and German; the installer in English and Italian.

## Headless server (Linux / Raspberry Pi / Docker)
RoomCurve Server runs without a monitor, Electron or Xvfb as a plain Node process:
```bash
npm install                 # once
npm run server              # or: node server/headless.js
```
Requirements: Node 20+, PulseAudio/PipeWire (`pactl`) and CamillaDSP 4. Stable port and secret code are saved in `~/.config/RoomCurve/server.json`; open `http://MINI-PC-ADDRESS:8780/?k=CODE` from a phone or another PC on the home network. Home network only; do not open router ports. Docker: `docker compose -f server/docker-compose.yml up --build`. systemd unit: `server/roomcurve-server.service`. To provision a dedicated Debian 13 mini PC, Raspberry Pi or Orange Pi with Ansible (including optional Bluetooth, AirPlay 2, Spotify Connect and YouTube Music receivers), see [`ansible/README.md`](ansible/README.md). Details: [`server/README-EN.md`](server/README-EN.md).

## How it is built
| Part | What it does | Runs on the audio in real time? |
|---|---|---|
| `main.js`, `preload.js` | Electron window, tray, files, starts the audio engine | no |
| `app/dsp.js` | **the only place** where filter coefficients, crossovers and mix matrices are calculated | no |
| `app/calmath.js`, `app/calui.js`, `app/rta.js` | sweeps, impulse responses, FFT, filter design, graphs (calibration maths) | no |
| `engine/*.cs` | Windows audio engine (NAudio WASAPI): runs the biquads/FIR it receives from `dsp.js` | **yes** |
| `app/camilla.js`, `app/camengine.js` | translate the same configuration for CamillaDSP and drive it over its websocket | no (CamillaDSP does) |

The JavaScript only does maths for calibration and graphs: the audio itself never runs through JS.
Both engines receive the same coefficients, so the graphs show exactly what you hear.
`npm test` checks the filter formulas and the CamillaDSP translation; on GitHub the CamillaDSP
configurations are also validated with the real `camilladsp --check` at every change.

## Build
Windows: double-click `CREA-INSTALLER.bat` (installs Node.js LTS and the .NET 8 SDK if missing).
Linux: `npm install && npm run build:linux` · macOS: `npm install && npm run build:mac`.
The Linux and macOS packages are also built automatically by GitHub Actions for every release.

---

## Italiano

**Novità della 3.19.0**
- Quattro passi sempre in alto (Collega, Misura, Ascolta, Salva) e un solo pulsante grande per andare avanti; in Semplice una domanda alla volta
- Ogni cosa una volta sola: a sinistra le pagine, l'audio si ferma e parte in un posto solo, bassi/alti/dialoghi sotto «Regolazioni» nella pagina Volume
- Ascolti prima e dopo con la tua musica, prima di salvare
- Il programma dice sempre cosa sta facendo, cosa ha fatto e cosa manca; misure di REW più facili da caricare
- Test e misura leggono lo stesso canale del microfono: le schede con due ingressi funzionano su tutti e due (provato in simulazione, da confermare sulla Scarlett di Mauro Ottonello)
- L'audio parte da solo quando apri RoomCurve, se schede e canali sono a posto
- Una curva di ascolto per ogni calibrazione salvata (Salvata, Piatta, Musica, Calda, Cinema) senza rimisurare, di cheekit56
- [RoomCurve OS](ansible/README.md), di Jordan Koehn: facoltativo e **sperimentale**, trasforma un mini PC con Debian 13 in un correttore dedicato; anche il ricevitore Bluetooth è sperimentale e gli adattatori USB non sono provati

Correzione acustica gratuita per tutto l'audio del PC (2.0 / 2.1 / 5.1 / 7.1), su Windows, Linux e macOS, con misure
guidate in più punti (o, senza microfono, dalla pianta della stanza). **In fase di sviluppo:** pareri,
misure e segnalazioni di errori sono benvenuti nella sezione [Issues](../../issues).

- Guida passo passo dalla scheda audio al risultato, con modalità Semplice ed Esperto
- Controllo automatico di cavi e fase durante le prime due misure: casse che non suonano, volumi molto diversi, centrale/sub o sinistra/destra scambiati, fase invertita
- Modalità senza microfono: disegni la stanza, trascini casse e posto, ottieni ritardi, livelli stimati, controllo degli angoli ITU/Dolby, risonanze e incroci per tipo di cassa
- Voto della stanza da 0 a 100 prima e dopo, con il risultato spiegato in parole semplici
- Prima/Dopo allo stesso volume e profili Film / Musica / Notte (anche dall'icona vicino all'orologio)
- Errori spiegati con il pulsante per risolverli; ASIO scelto da solo se la scheda ha il suo driver
- Bassi, alti e dialoghi per profilo, profilo automatico Film/Musica, sincronia per VLC da copiare, test delle vibrazioni
- Voto misurato dopo il salvataggio, storico dei voti, versioni precedenti, curve salvate, consigli per la stanza e posizione delle casse
- Calibrazione guidata, fino a 17 punti di misura, uno o più microfoni con file di calibrazione
- Curve obiettivo trascinabili, correzione con EQ, FIR a fase minima, mista o lineare
- Sette passi guidati: Impianto, Microfono, Livelli, Posizione, Misura, Curva, Salva e attiva
- Export FIR WAV a più frequenze (44.1–192 kHz), Equalizer APO, CamillaDSP, REW PEQ, miniDSP, SigmaStudio; import PEQ .txt e misure .mdat di REW
- Export della curva target in file Audyssey .ady per Denon/Marantz **in prova**: scrive solo la curva in una copia del file (livelli, distanze e filtri Audyssey invariati; tieni una copia di sicurezza)
- Livelli e ritardi automatici, incrocio per ogni cassa, allineamento del subwoofer su tutti i punti
- Analizzatore RTA a 1/3 d'ottava, vista 3D dei punti, 4 slot rinominabili con confronto ⇄ immediato
- Curve Musica (predefinita), Da ascolto in casa, Automatica, piatta, curva X o la tua; decadimento dei bassi e ritocco del sub all'incrocio
- Controllo completo da browser con codice QR, volume massimo, tasti rapidi, spie di saturazione, volume basso più pieno
- Fino a 6 subwoofer su uscite separate, misurati uno alla volta e ottimizzati insieme (livello, ritardo, polarità)
- Bassi coordinati: il segnale del sub esce anche da altre casse con livello, ritardo e polarità calcolati su tutti i punti, per bassi uguali tra i posti e un rimbombo più corto
- Grafico dei bassi in tutti i punti misurati, prima e dopo
- Verifica dei bassi attraverso la correzione in ogni punto; sub in più e bassi coordinati modificabili nella pagina DSP
- Aggiornamenti automatici: avviso, download in sottofondo, installazione subito o al prossimo avvio
- Disposizioni: poltrona, divano, letto matrimoniale, letto singolo, scrivania/studio, sala a più file; da 2.0 a 7.1
- Calibrazione con rumore rosa come nei cinema: media in terzi d'ottava in più posizioni, EQ verso la curva sopra la correzione dello sweep, controllo e ritocco
- Curva per ogni cassa, grafico con tutte le casse, incroci consigliati, misura di verifica attraverso la correzione
- Curva modificabile nell'RTA, controllo di VB-CABLE mancante o guasto (codice 10)
- **Sperimentali:** correzione di una singola cassa da una misura da vicino (filtro FIR a parte, spento di serie); uscita AC3 / E-AC-3 5.1 su Windows per amplificatori senza PCM multicanale
- Su Windows usa il suo motore audio (C#), con uscita WASAPI esclusiva (predefinita, salta il mixer di Windows), ASIO o condivisa; su Linux e macOS il suono passa da [CamillaDSP](https://github.com/HEnquist/camilladsp), comandato da RoomCurve con gli stessi filtri
- Il JavaScript fa solo i calcoli della calibrazione e i grafici: l'audio non passa mai dal JS
- Il Dolby Atmos non è supportato (viene decodificato dall'amplificatore, non dal PC)

Installazione: scarica da [Releases](../../releases) il setup per Windows (poi leggi `LEGGIMI.txt`),
l'AppImage, il .deb o il .rpm per Linux (su Fedora puoi usare il pacchetto RPM per evitare la dipendenza FUSE 2 dell'AppImage),
il .dmg per Mac. Su Linux e Mac serve anche il programma `camilladsp` versione 4 (dalla 4.0 alla 4.1.x, consigliata la 4.1.3; la 5 beta non è ancora supportata; su Linux il file `camilladsp-linux-pulseaudio-amd64`, più il pacchetto `libasound2-plugins` o, su Fedora, `alsa-plugins-pulseaudio`)
nella cartella home o nel PATH; su Mac anche BlackHole 16ch.
Manuale completo: [`docs/Manuale RoomCurve.pdf`](docs/Manuale%20RoomCurve.pdf). Programma in italiano, inglese e tedesco; installazione in italiano e inglese.

## Server headless (Linux / Raspberry Pi / Docker)
RoomCurve Server gira senza monitor, senza Electron e senza Xvfb come normale processo Node:
```bash
npm install                 # una volta sola
npm run server              # oppure: node server/headless.js
```
Servono Node 20+, PulseAudio/PipeWire (`pactl`) e CamillaDSP 4. Porta e codice stabili sono salvati in `~/.config/RoomCurve/server.json`; apri `http://INDIRIZZO-DEL-MINI-PC:8780/?k=CODICE` dal telefono o da un altro PC sulla rete di casa. Solo rete di casa: non aprire porte sul router. Docker: `docker compose -f server/docker-compose.yml up --build`. Servizio systemd: `server/roomcurve-server.service`. Per preparare con Ansible un mini PC, Raspberry Pi o Orange Pi dedicato con Debian 13 (con gli opzionali ricevitori Bluetooth, AirPlay 2, Spotify Connect e YouTube Music), vedi [`ansible/README.md`](ansible/README.md). Dettagli: [`server/README-IT.md`](server/README-IT.md).

## License / Licenza
GPL-3.0-or-later (from version 3.6.2; earlier versions were MIT), see `LICENSE.txt`. Copyright (C) 2026 orlandinialle12 and RoomCurve contributors. You can use, change and share RoomCurve; anyone who distributes a modified version must publish its source code under the same licence. / Puoi usare, modificare e condividere RoomCurve; chi distribuisce una versione modificata deve pubblicarne il codice con la stessa licenza. Third-party components in `THIRD-PARTY.txt`.
VB-CABLE is not included: it is a product of VB-Audio Software.
RoomCurve is an independent project, not affiliated with any audio company.

## Code signing

Windows releases are currently unsigned. RoomCurve applied to the SignPath Foundation open-source program; the application was turned down in December 2026 because the project is not well known enough yet (not for quality reasons); the project will reapply once it is better known. Until then Windows may show a security warning on first install. See the [code signing policy](CODE_SIGNING_POLICY.md).
