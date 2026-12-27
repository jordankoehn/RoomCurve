# RoomCurve

**Free, open-source room correction for home theaters, hi-fi and recording studios (2.0 / 2.1 / 5.1 / 7.1): Windows, Linux and macOS.**
Created by Alessandro Orlandini, Mauro Ottonello and Stefano Barucchi, with contributions from cheekit56.
Every app on the PC (VLC, YouTube, games) plays through RoomCurve and is corrected in real time.

<p align="center"><img src="docs/img/en-risultato.jpg" width="49%" alt="Listen step: room score before and after, with buttons to hear the difference before saving"> <img src="docs/img/en-misura.jpg" width="49%" alt="Measure step: drawing of the seat with the measurement points"></p>
<p align="center"><img src="docs/img/en-posizione.jpg" width="49%" alt="Measure step: where you sit"> <img src="docs/img/en-ascolto.jpg" width="49%" alt="Volume page: volume, profiles and levels"></p>
<p align="center"><sub>Version 3.23.1. Top: correction type, listen before and after, then save; measuring point by point (lit = now, coloured = done). Bottom: choice of the seat; everyday page with volume and profiles.</sub></p>

⭐ **If RoomCurve is useful to you, a star on GitHub (top right) helps other people find it.** / *Se ti è utile, una stella su GitHub (in alto a destra) aiuta altri a trovarlo.*

🌐 **Website / Sito: https://orlandinialle12.github.io/RoomCurve/**  
🎬 **Video (19 s): https://youtu.be/c5oOWHk_avM**  
💬 **Discord: [https://discord.gg/nB8nzaXsCv](https://discord.gg/nB8nzaXsCv)**: chat, setup help, graphs / aiuto, grafici, novità  
💬 **Questions and ideas / Domande e idee: [GitHub Discussions](../../discussions)**  
👥 **Facebook group / Gruppo Facebook: [RoomCurve - Free Room Correction](https://www.facebook.com/groups/1474232074906003)**: questions, measurements, news / domande, misure, novità
☕ **Support / Sostieni: [ko-fi.com/roomcurve](https://ko-fi.com/roomcurve)**: RoomCurve is free; donations are voluntary / RoomCurve è gratis; le donazioni sono facoltative

> 🆕 **Stable version 3.26.0, for everyone.** RoomCurve updates itself; calibrations and data stay, and saved calibrations sound the same.
> - 3.26.0: coordinated bass redone and judged on how speakers and subwoofer really add up (reported by cheekit56), with a fix for flipped speakers (measurements already made: “Recalculate the bass”); more precise pink noise with a subwoofer; calmer level meters; single speaker correction on RoomCurve OS stops at once (Jordan Koehn)
> - 3.25.0: optional crossover comparison between speakers and subwoofer (cheekit56); iPod output on RoomCurve OS installs from scratch (Jordan Koehn)
> - 3.24.1: a loud subwoofer is no longer reported as weak (Stefano Barucchi); a speaker wired the wrong way round is reported only when it is clear; coordinated bass compared with and without; more complete report; browser control from iPad and phone much faster
> - 3.24.0: test impulses always the same distance apart (reported by Mauro Ottonello); two or more subwoofers really work together (measurements already made: “Recalculate the bass” in Save); single speaker correction much clearer; speakers compared two by two, before and after, up to 7.1 with 6 subs; a speaker wired the wrong way round can be flipped
> - 3.23.2: measuring is sturdier on Windows with exclusive WASAPI or ASIO, and good points are no longer thrown away; if a point is not saved, RoomCurve says why; bass dynamics, width and voice clarity can now really be heard (all reported by Mauro Ottonello)
> - 3.23.2: Toslink input on RoomCurve OS, optional and experimental (Jordan Koehn)
> - 3.23.1: the correction type (Equaliser, minimum-phase or mixed-phase FIR) is always in view in the Listen step; calibrating again, the measurement noise plays at the right volume (both reported by Mauro Ottonello)
> - 3.23.1: importing a .txt filter file no longer freezes the program (Stefano Barucchi); English and German complete
> - A point with lost samples is no longer saved: RoomCurve asks you to repeat only that point (Stefano Barucchi)
> - Background noise checked band by band at the end of “Set the volume”: advice only (Stefano Barucchi)
> - New look, like a professional instrument, with an always visible band; a broken file no longer freezes the program
> - Scenes, audio delay for lip sync, speaker test with a voice, verification after the calibration, full copy in one file, PDF report, event log, lock with a PIN, plan of the room
> - RoomCurve OS: optional optical Toslink input, **experimental** (Jordan Koehn)
> - No need to measure again. Tested on the computer; real listening on more systems still to be collected: tell us how it goes
> - Since 3.22.2, with 9 or 12 dB start at low volume; if you hear distortion or knocks, go back to 6
> - 3.22.2 fixes: a speaker that is off is recognised and never corrected, bass corrected by default even with a room dip at 50–80 Hz, 6/9/12 dB buttons with the rule that stops them, minimum phase recommended
> - 3.22.1 fixes: banks matched at every volume, “9 dB” really unlocked in 3.21.0 banks (Stefano Barucchi), on-screen volume in Windows (cheekit56)
> - The correction raises more where something is really missing: a boom no longer hides the dip next to it (reported by Mauro Ottonello, fixed by Stefano Barucchi)
> - Maximum boost of 6, 9 or 12 dB in the Listen step, with a warning above 6 dB and the protections always on
> - Banks matched at full volume too; a colour for each topic, a clearer path and no duplicate functions
> - **If you measured with 3.21.0 using pink noise and a card at 96 or 192 kHz, measure again**
>
> **Since 3.21.0**
> - Dashboard (idea by Mauro Ottonello): memory banks, volume and a large graph with input, output and what the correction does, all on the Volume page. One mode only: no more Simple and Expert. Classic menus at the top: File, Set up, Tools, Info
> - Measuring: fast interleaved pink noise (method by Mauro Ottonello, from StanzaEQ), all speakers at once, about 8 seconds per point in stereo, or sweep with the timing taken in the same way. Tested in simulation, to be confirmed on real systems
> - New calibrations: up to 6 dB of boost by default (it was 2) with the protections always on, and no more volume drop when you listen below the maximum
> - Sound settings from StanzaEQ, by Mauro Ottonello: bass dynamics, width, voice, centring, phase, timing (off by default)
> - New calibrations: deep bass is never cut. Below the corrected range everything passes, with every filter type
> - Signal flow, measurement quality and speaker EQ by hand, by cheekit56
> - Optional tools by cheekit56: sub workbench, one crossover for all, support matrix, volume matching of two banks, listening scenes, compressor trial
> - Help on every screen: ask in your own words and it looks up the manual of the same version, without the internet and without AI
> - No answer in the manual? “Write the problem” prepares a ticket with version, system, screen and question, ready to paste on GitHub, with an optional voice message that stays on your computer. Idea by Stefano Barucchi
> - A level for each extra subwoofer, by cheekit56 (Windows; to be confirmed on real systems)
> - Volume key step, F1/F2 keys, start muted and volume ceilings, by cheekit56 (off by default)
> - Gain and digital peak in the level test, by cheekit56
> - Direct ASIO without a Windows output, by cheekit56: **experimental**, off by default, not yet tested on real cards
> - RoomCurve OS: status and pairing box for receivers installed separately, by Jordan Koehn: **experimental**, hidden when there are none
>
> **Mac: macOS 13 or later. With macOS 11 or 12 stay on [3.16.21](../../releases/tag/v3.16.21).**
> **If you calibrated with WASAPI exclusive or ASIO before 3.16.21, measure the points again:** left/right delays could be wrong (found thanks to Mauro Ottonello's measurements).
>
> Manual: [English](docs/RoomCurve%20Manual.pdf) · [Italiano](docs/Manuale%20RoomCurve.pdf) · [Changelog](CHANGELOG.md)
>
> *Versione stabile 3.26.0 per tutti, si aggiorna da sola e tiene calibrazioni e dati: quelle salvate suonano uguali. Mac: serve macOS 13; con macOS 11 o 12 resta sulla 3.16.21. Chi ha calibrato in WASAPI esclusivo o ASIO prima della 3.16.21 deve rimisurare i punti. Le novità in italiano sono [più sotto](#italiano).*

> 🛠️ **In development.** Feedback, measurements and bug reports are very welcome: open an
> [issue](../../issues/new/choose) for bugs, or a [discussion](../../discussions) for questions and ideas.

## Download

| | |
|---|---|
| **Windows 10/11** | [RoomCurve-Windows.exe](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Windows.exe) |
| **Linux** | [AppImage](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Linux.AppImage) · [.deb](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Linux.deb) · [Fedora .rpm](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Linux.rpm) |
| **macOS** | [Apple Silicon (M1–M4)](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Mac-AppleSilicon.dmg) · [Intel](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-Mac-Intel.dmg) |
| **RoomCurve OS** (experimental / sperimentale) | [PC 64-bit](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-PC.img.xz) · [Raspberry Pi 64-bit](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-RaspberryPi.img.xz) · [how to / come si usa](ansible/README.md#ready-to-flash-image) |
| **Manual / Manuale** | [English](docs/RoomCurve%20Manual.pdf) · [Italiano](docs/Manuale%20RoomCurve.pdf) |

The links always download the latest version. / I link scaricano sempre l'ultima versione.

On Fedora, install the RPM with `sudo dnf install ./RoomCurve-Linux.rpm`. It does not
require the FUSE 2 compatibility library needed by the AppImage.

*Italiano più sotto.*

## Features
- Step-by-step guide from the sound card to the result, with every setting one click away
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
- Four guided steps: Connect, Measure, Listen, Save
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
- Pink noise calibration (like cinema calibration tools): 1/3-octave average over several mic positions, EQ towards the target curve on top of the room correction, check and refine
- Rotatable 3D view of the measurement points
- 4 renamable banks with instant ⇄ comparison, limiter, night mode, fuller sound at low volume, All Channels (stereo on every speaker at the same level)
- Built-in Help that searches the manual offline, and prepares a GitHub ticket when the answer is not there
- Full browser control over Wi-Fi with QR code, maximum volume limit, keyboard shortcuts, clip lights
- Native low-latency audio engine on Windows (C#): output in WASAPI exclusive mode (default, bypasses the Windows mixer), ASIO, or WASAPI shared; on Linux and macOS the sound runs through [CamillaDSP](https://github.com/HEnquist/camilladsp), driven by RoomCurve
- Interface in English, Italian and German; checks GitHub for new versions at startup
- **Experimental:** correction of a single speaker from a close measurement (separate FIR filter, off by default); encoded 5.1 output for receivers without multichannel PCM — AC3 / E-AC-3 on Windows, AC3 over optical S/PDIF (Toslink) on Linux with CamillaDSP, including an automatic stereo PCM / 5.1 AC3 mode ([technical notes](TOSLINK-INPUT-OUTPUT.md))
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
On Linux and macOS put the `camilladsp` program in your home folder or in the PATH (or choose it in the *Connect* step),
pick the real sound card as output (in the *Connect* step) and press *Start the audio*.
The Mac build has no paid Apple signature, so macOS says it "can't verify" RoomCurve. The first time: click *Done*, then System Settings > Privacy & Security > *Open Anyway*; or run once in Terminal: `sudo xattr -cr /Applications/RoomCurve.app` (do the same for the `camilladsp` file if macOS blocks it).
Manual: [English](docs/RoomCurve%20Manual.pdf) · [Italiano](docs/Manuale%20RoomCurve.pdf). The program is in English, Italian and German; the installer in English and Italian.

## Headless server (Linux / Raspberry Pi / Docker)
RoomCurve Server runs without a monitor, Electron or Xvfb as a plain Node process:
```bash
npm install                 # once
npm run server              # or: node server/headless.js
```
Requirements: Node 20+, PulseAudio/PipeWire (`pactl`) and CamillaDSP 4. Stable port and secret code are saved in `~/.config/RoomCurve/server.json`; open `http://MINI-PC-ADDRESS:8780/?k=CODE` from a phone or another PC on the home network. Home network only; do not open router ports. Docker: `docker compose -f server/docker-compose.yml up --build`. systemd unit: `server/roomcurve-server.service`. To provision a dedicated Debian 13 mini PC, Raspberry Pi or Orange Pi with Ansible (including optional Bluetooth, AirPlay 2, Spotify Connect and USB Toslink DAC input bridges (CM6206/CM106-class)), see [`ansible/README.md`](ansible/README.md). Details: [`server/README-EN.md`](server/README-EN.md).

## How it is built
| Part | What it does | Runs on the audio in real time? |
|---|---|---|
| `main.js`, `preload.js` | Electron window, tray, files, starts the audio engine | no |
| `app/dsp.js` | **the only place** where filter coefficients, crossovers and mix matrices are calculated | no |
| `app/calmath.js`, `app/calui.js`, `app/rta.js` | measuring signals, impulse responses, FFT, filter design, graphs (calibration maths) | no |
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

**Novità della 3.26.0**

- Bassi coordinati rifatti: RoomCurve sceglie in base a come si sommano davvero casse e subwoofer (segnalazione di cheekit56). Per le misure già fatte premi «Ricalcola i bassi»
- Corretto l'aiuto ai bassi delle casse girate, che lavorava al contrario
- Rumore rosa più preciso con il subwoofer; livelli in alto più calmi
- RoomCurve OS: «Annulla» ferma subito la correzione della singola cassa (Jordan Koehn)
- Calibrazioni salvate identiche

**Novità della 3.25.0**

- Confronto facoltativo degli incroci tra casse e subwoofer (cheekit56): non cambia niente finché non premi Applica
- RoomCurve OS: l'uscita iPod si installa anche da zero (Jordan Koehn)
- Calibrazioni salvate identiche

**Novità della 3.24.1**

- Un subwoofer forte non risulta più debole per sbaglio (Stefano Barucchi)
- Cassa collegata al contrario: l'avviso compare solo quando è chiaro
- Bassi coordinati a confronto, con e senza; rapporto più completo; voto calcolato e verificato spiegati
- Controllo da browser molto più veloce su iPad, telefono e altri computer
- Calibrazioni salvate identiche

**Novità della 3.24.0**

- Impulsi di prova sempre alla stessa distanza: il motore non si riassesta più tra uno e l'altro (segnalato da Mauro Ottonello)
- Due o più subwoofer lavorano davvero insieme, senza perdere bassi profondi; per le misure già fatte premi «Ricalcola i bassi» in Salva
- Correzione cassa singola più chiara: dice sempre se è in corso, finita, applicata o no, con prima e dopo
- Le casse a due a due, prima e dopo, dal 2.0 al 7.1 con fino a 6 sub; una cassa collegata al contrario si può girare con un pulsante
- Calibrazioni salvate identiche

**Novità della 3.23.2**

- Misura più robusta su Windows con WASAPI esclusivo o ASIO: il motore tiene più riserva di audio e i punti buoni non si buttano più (segnalato da Mauro Ottonello)
- Se un punto non si salva, RoomCurve dice perché, e i numeri di ogni misura finiscono nel pacchetto debug
- Dinamica dei bassi, spazialità e intelligibilità della voce si sentono davvero, anche con la correzione spenta (segnalato da Mauro Ottonello)
- Ingresso ottico Toslink su RoomCurve OS, facoltativo e sperimentale (Jordan Koehn): la prova di 30 minuti con una scheda vera è ancora da fare
- Calibrazioni salvate identiche

**Novità della 3.23.1**

- Il tipo di correzione (Equalizzatore, FIR fase minima o FIR fase mista) è sempre in vista al passo Ascolta, con curva, aumento massimo, bassi e profilo (segnalato da Mauro Ottonello)
- Rifacendo una calibrazione il rumore di misura esce al volume giusto: non resta più il volume massimo di quella di prima (segnalato da Mauro Ottonello)
- Importare un file .txt di filtri non blocca più il programma (Stefano Barucchi)
- Inglese e tedesco completi
- Calibrazioni salvate identiche. Provata al computer: con casse e microfoni veri è ancora da provare, dicci come va

**Novità della 3.23.0**
- Un punto con campioni persi durante la misura non si salva più: si rifà solo quel punto (Stefano Barucchi)
- Rumore di fondo controllato fascia per fascia alla fine di «Regola il volume»: è solo un consiglio (Stefano Barucchi)
- Aspetto nuovo, da strumento professionale, con la fascia in alto sempre visibile; un file rovinato non blocca più il programma
- Scene, ritardo audio per le labbra, prova delle casse con la voce, verifica dopo la calibrazione, copia completa in un file, rapporto PDF, registro eventi, blocco con PIN, pianta della stanza
- RoomCurve OS: ingresso ottico Toslink facoltativo, sperimentale (Jordan Koehn)
- Non serve rifare la misura. Provata al computer: l'ascolto vero su più impianti è ancora da raccogliere, dicci come va

**Novità della 3.22.2**
- Una cassa spenta si riconosce: il punto non si salva, una scritta rossa dice quale canale controllare e non si corregge più
- Bassi corretti già di serie, anche con un vuoto della stanza tra 50 e 80 Hz (serve una misura nuova)
- Le riflessioni forti (tavolo, parete vicina) non creano più picchi falsi nella correzione e non spostano il pareggio tra sinistra e destra (Stefano Barucchi)
- Pulsanti 6, 9 e 12 dB che agiscono subito, con scritta sotto la protezione che li ferma. Con 9 o 12 parti a volume basso; se senti distorsione o colpi secchi torna a 6
- Fase minima consigliata; la fase mista corregge la fase solo se aiuta
- Provata al computer: l'ascolto vero su più impianti è ancora da raccogliere, dicci come va

**Novità della 3.22.1**
- Banchi pareggiati a ogni volume e «9 dB» sbloccato davvero anche nei banchi della 3.21.0 (Stefano Barucchi)
- Volume sullo schermo in Windows: il riquadro ricompare sempre (cheekit56), da confermare su PC veri

**Novità della 3.22.0**
- La correzione alza di più dove manca davvero: un rimbombo non nasconde più il calo accanto (segnalato da Mauro Ottonello, correzione di Stefano Barucchi)
- Aumento massimo di 6, 9 o 12 dB al passo Ascolta, con un avviso sopra i 6 dB e le protezioni sempre attive
- Banchi pareggiati anche a volume pieno; un colore per ogni argomento, una strada più chiara e niente funzioni doppie
- **Se hai misurato con la 3.21.0 con il rumore rosa e la scheda a 96 o 192 kHz, rifai la misura**

**Novità della 3.21.0**
- Cruscotto (idea di Mauro Ottonello): banchi di memoria, volume e un grafico grande con ingresso, uscita e quanto fa la correzione, tutto nella pagina Volume. Una modalità sola: niente più Semplice ed Esperto. Menu in alto come nei programmi di sempre: File, Configura, Strumenti, Info
- Misura: rumore rosa veloce a righe alterne (metodo di Mauro Ottonello, da StanzaEQ), tutte le casse insieme, circa 8 secondi a punto in stereo, oppure sweep con i tempi presi allo stesso modo. Provato in simulazione, da confermare su impianti veri
- Calibrazioni nuove: aumento fino a 6 dB di base (prima 2) con le protezioni sempre attive, e il volume non scende più se ascolti sotto il massimo
- Bassi profondi mai tagliati, nelle calibrazioni nuove: sotto la zona corretta passa tutto, con ogni tipo di filtro
- Strumenti facoltativi di cheekit56: prova dei sub, un incrocio uguale per tutti, «Chi aiuta chi», pareggio di due banchi, scene di ascolto, prova di un compressore
- Regolazioni del suono da StanzaEQ, di Mauro Ottonello: dinamica dei bassi, spazialità, voce, centratura, fase, tempi (spente di base)
- Flusso del segnale, qualità della misura ed EQ della cassa a mano, di cheekit56
- Aiuto in ogni schermata: scrivi la domanda con parole tue e la cerca nel manuale della stessa versione, senza internet e senza IA
- La risposta non c'è? «Scrivi il problema» prepara un ticket con versione, sistema, schermata e domanda, pronto da incollare su GitHub, con un messaggio vocale facoltativo che resta sul tuo computer. Idea di Stefano Barucchi
- Un livello per ogni subwoofer in più, di cheekit56 (Windows; da confermare su impianti veri)
- Passo dei tasti volume, tasti F1/F2, avvio in muto e limiti di volume, di cheekit56 (spenti di base)
- Guadagno e picco digitale nella prova dei livelli, di cheekit56
- ASIO diretto senza uscita di Windows, di cheekit56: **sperimentale**, spento di base, non ancora provato su schede vere
- RoomCurve OS: riquadro di stato e abbinamento per i ricevitori installati a parte, di Jordan Koehn: **sperimentale**, nascosto se non ce ne sono

Correzione acustica gratuita per tutto l'audio del PC (2.0 / 2.1 / 5.1 / 7.1), su Windows, Linux e macOS, con misure
guidate in più punti (o, senza microfono, dalla pianta della stanza). **In fase di sviluppo:** pareri,
misure e segnalazioni di errori sono benvenuti nella sezione [Issues](../../issues).

- Guida passo passo dalla scheda audio al risultato, con tutte le regolazioni a portata di clic
- Controllo automatico di cavi e fase durante le prime due misure: casse che non suonano, volumi molto diversi, centrale/sub o sinistra/destra scambiati, fase invertita
- Modalità senza microfono: disegni la stanza, trascini casse e posto, ottieni ritardi, livelli stimati, controllo degli angoli ITU/Dolby, risonanze e incroci per tipo di cassa
- Voto della stanza da 0 a 100 prima e dopo, con il risultato spiegato in parole semplici
- Prima/Dopo allo stesso volume e profili Film / Musica / Notte (anche dall'icona vicino all'orologio)
- Errori spiegati con il pulsante per risolverli; ASIO scelto da solo se la scheda ha il suo driver
- Bassi, alti e dialoghi per profilo, profilo automatico Film/Musica, sincronia per VLC da copiare, test delle vibrazioni
- Voto misurato dopo il salvataggio, storico dei voti, versioni precedenti, curve salvate, consigli per la stanza e posizione delle casse
- Calibrazione guidata, fino a 17 punti di misura, uno o più microfoni con file di calibrazione
- Curve obiettivo trascinabili, correzione con EQ, FIR a fase minima, mista o lineare
- Quattro passi guidati: Collega, Misura, Ascolta, Salva
- Export FIR WAV a più frequenze (44.1–192 kHz), Equalizer APO, CamillaDSP, REW PEQ, miniDSP, SigmaStudio; import PEQ .txt e misure .mdat di REW
- Export della curva target in file Audyssey .ady per Denon/Marantz **in prova**: scrive solo la curva in una copia del file (livelli, distanze e filtri Audyssey invariati; tieni una copia di sicurezza)
- Livelli e ritardi automatici, incrocio per ogni cassa, allineamento del subwoofer su tutti i punti
- Analizzatore RTA a 1/3 d'ottava, vista 3D dei punti, 4 banchi rinominabili con confronto ⇄ immediato
- Curve Musica (predefinita), Da ascolto in casa, Automatica, piatta, curva X o la tua; decadimento dei bassi e ritocco del sub all'incrocio
- Controllo completo da browser con codice QR, volume massimo, tasti rapidi, spie di saturazione, volume basso più pieno
- Fino a 6 subwoofer su uscite separate, misurati uno alla volta e ottimizzati insieme (livello, ritardo, polarità)
- Bassi coordinati: il segnale del sub esce anche da altre casse con livello, ritardo e polarità calcolati su tutti i punti, per bassi uguali tra i posti e un rimbombo più corto
- Grafico dei bassi in tutti i punti misurati, prima e dopo
- Verifica dei bassi attraverso la correzione in ogni punto; sub in più e bassi coordinati modificabili nella pagina DSP
- Aggiornamenti automatici: avviso, download in sottofondo, installazione subito o al prossimo avvio
- Disposizioni: poltrona, divano, letto matrimoniale, letto singolo, scrivania/studio, sala a più file; da 2.0 a 7.1
- Calibrazione con rumore rosa come nei cinema: media in terzi d'ottava in più posizioni, EQ verso la curva sopra la correzione della stanza, controllo e ritocco
- Curva per ogni cassa, grafico con tutte le casse, incroci consigliati, misura di verifica attraverso la correzione
- Curva modificabile nell'RTA, controllo di VB-CABLE mancante o guasto (codice 10)
- **Sperimentali:** correzione di una singola cassa da una misura da vicino (filtro FIR a parte, spento di serie); uscita 5.1 codificata per amplificatori senza PCM multicanale: AC3 / E-AC-3 su Windows, AC3 su uscita ottica S/PDIF (Toslink) su Linux con CamillaDSP, con modalità automatica stereo PCM / 5.1 AC3 ([note tecniche](TOSLINK-INPUT-OUTPUT.md))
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
Servono Node 20+, PulseAudio/PipeWire (`pactl`) e CamillaDSP 4. Porta e codice stabili sono salvati in `~/.config/RoomCurve/server.json`; apri `http://INDIRIZZO-DEL-MINI-PC:8780/?k=CODICE` dal telefono o da un altro PC sulla rete di casa. Solo rete di casa: non aprire porte sul router. Docker: `docker compose -f server/docker-compose.yml up --build`. Servizio systemd: `server/roomcurve-server.service`. Per preparare con Ansible un mini PC, Raspberry Pi o Orange Pi dedicato con Debian 13 (con gli opzionali ricevitori Bluetooth, AirPlay 2, Spotify Connect e ponte d'ingresso USB Toslink DAC (classe CM6206/CM106)), vedi [`ansible/README.md`](ansible/README.md). Dettagli: [`server/README-IT.md`](server/README-IT.md).

## License / Licenza
GPL-3.0-or-later (from version 3.6.2; earlier versions were MIT), see `LICENSE.txt`. Copyright (C) 2026 orlandinialle12 and RoomCurve contributors. You can use, change and share RoomCurve; anyone who distributes a modified version must publish its source code under the same licence. / Puoi usare, modificare e condividere RoomCurve; chi distribuisce una versione modificata deve pubblicarne il codice con la stessa licenza. Third-party components in `THIRD-PARTY.txt`.
VB-CABLE is not included: it is a product of VB-Audio Software.
RoomCurve is an independent project, not affiliated with any audio company.

## Code signing

Windows releases are currently unsigned. RoomCurve applied to the SignPath Foundation open-source program; the application was turned down in December 2026 because the project is not well known enough yet (not for quality reasons); the project will reapply once it is better known. Until then Windows may show a security warning on first install. See the [code signing policy](CODE_SIGNING_POLICY.md).
