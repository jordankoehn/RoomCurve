# RoomCurve

**Free, open-source room correction for home theaters, hi-fi and recording studios (2.0 / 2.1 / 5.1 / 7.1): Windows, Linux and macOS.**
Created by Alessandro Orlandini and Mauro Ottonello.
Every app on the PC (VLC, YouTube, games) plays through RoomCurve and is corrected in real time.

<p align="center"><img src="docs/img/en-nuovo-curva.jpg" width="49%" alt="Measured response of the left and right speakers before and after correction, with the target curve"> <img src="docs/img/en-nuovo-microfono.jpg" width="49%" alt="New guided interface: microphone step"></p>
<p align="center"><sub>Guided interface. Left: curve step, before (thin) and after (thick) against the target, with the room score. Right: microphone step.</sub></p>

⭐ **If RoomCurve is useful to you, a star on GitHub (top right) helps other people find it.** / *Se ti è utile, una stella su GitHub (in alto a destra) aiuta altri a trovarlo.*

🌐 **Website / Sito: https://orlandinialle12.github.io/RoomCurve/**  
🎬 **Video (19 s): https://youtu.be/c5oOWHk_avM**  
💬 **Discord: [https://discord.gg/nB8nzaXsCv](https://discord.gg/nB8nzaXsCv)**: chat, setup help, graphs / aiuto, grafici, novità  
💬 **Questions and ideas / Domande e idee: [GitHub Discussions](../../discussions)**  
👥 **Facebook group / Gruppo Facebook: [RoomCurve - Free Room Correction](https://www.facebook.com/groups/1474232074906003)**: questions, measurements, news / domande, misure, novità
☕ **Support / Sostieni: [ko-fi.com/roomcurve](https://ko-fi.com/roomcurve)**: RoomCurve is free; donations are voluntary / RoomCurve è gratis; le donazioni sono facoltative

> 🆕 **Stable version 3.16.19 — for everyone.** **New in 3.16.19:** Linux with PulseAudio/PipeWire: every channel now goes to its own speaker (needs `libasound2-plugins`), more accurate coordinated bass and real limits, by Stefano Barucchi, safer 85 dB calibration, correct REW import with different sample rates, clearer graphs, optional speaker correction (experimental, off by default), more reliable Docker server and a light mode, thanks to Jordan Koehn; saved calibrations sound as before. **From 3.16.18:** each saved slot says whether coordinated bass is really working (active, LFE only, waiting for 3 measured points), a notice when the bass crossover is off, “Per channel (experimental)” bass redone (shorter calculated boom, right bass level, only the chosen speakers, more protection for the sub), missing English and German translations; everything else sounds as before. **From 3.16.17:** correct levels with close speakers (about 1 m), sub level calculated after the EQ, Synoptic › Channels always shows the real values, more precise verification measurement with measured arrivals and levels, correct sub alignment when importing from REW. **From 3.16.16:** before and after, one speaker at a time, with how much the correction boosts or cuts at each frequency; delays checked with 3 back-to-back measurements at point 1; correct delays even with a USB microphone (e.g. UMIK-1) and an output device with different clocks: a timing reference at the end of each point measures and corrects the slip; zero, microphone centring and null test removed (levels and delays come only from the point measurements; you measure straight away); red handles removed from the graph; measurements already made are kept. **New in 3.16.15:** all measurement exports on the Export page (Expert); “Export for REW (before and after)” now always includes BEFORE and AFTER calculated, plus AFTER measured after the Verification measurement; .wav files visible in an editor too; measurements already made are kept. **New in 3.16.14:** “Export for REW (before and after)” (Expert): a folder for REW with BEFORE and AFTER correction at the same point, from the Verification measurement, plus all the measurements without correction, as .txt and .wav; updated manual. **New in 3.16.13:** experimental encoded digital output on Windows (Expert › Input): the corrected 5.1 sent as AC3 (optical/HDMI) or E-AC-3 (HDMI) for amplifiers that accept only compressed audio; off by default, normal audio path unchanged. **New in 3.16.12:** clear “Audio on with / without correction” status and switch, “Correction not done yet” before calibrating; audio without correction is a flat pass-through; “Start the audio with correction” really plays the correction; the cancel button appears straight away while measuring; save to any slot from Curves and filters; “Level” (0.1 dB steps) only for the corrected audio. **New in 3.16.11:** fixes from Mauro's tests: Synoptic balance now goes the right way, Synoptic Channels level/delay heard live (save or restore), zero/centering/null test only once per calibration, measurement no longer stalls after a point, null test used only when it matches point 1 (steadier centre image), seat drawing enlarges with a double-click, calibration file explained as 90° or 0°. **New in 3.16.10:** coordinated bass name and every profile fully separate (coordinated bass, All Channels, listening, curve, FIR/PEQ, levels/delays). **New in 3.16.9:** independent profiles/slots, everything split per slot (measurements, coordinated bass, curve, All Channels, Film/Music/Night, tones, volume, balance, mute, loudness); calibrate one slot with coordinated bass and another without, no cross-contamination, existing profiles kept. **New in 3.16.8:** RoomCurve Server separate headless package for Linux mini PC/Raspberry Pi (systemd auto-start, full browser control on home network, Docker Compose expert base); normal desktop unchanged without ROOMCURVE_SERVER. **New in 3.16.7:** full browser control from phone or another PC (replaces the Phone remote, off by default, secret-code link, home network only); All Channels improved (fronts/surrounds/rears 0 dB, centre voice +1.5 dB, 5.1 films fill 7.1 rears, Mac/Linux fixed, −2 dB anti-clipping margin); automatic resume when the audio device is reconnected; calibration Levels fixed by cheekit56 (no hidden −15 dB jump). **New in 3.16.6:** All Channels replaces “Upmix to 5.1” — stereo on every speaker at the same level (fronts, surrounds and rears 0 dB, centre voice 0 dB); optional on-screen volume by cheekit56. **New in 3.16.5:** clear menu path 1 · Input → 2 · Calibration → 3 · Synoptic, extra features below; calibration navigation restored (clickable steps, Back/Go in every step); Measure without scrolling in Simple mode, with Zero/centring/null test explained before the points; stereo → 5.1 upmix surrounds fixed (about 3–4 dB below the fronts with real music, not 9); compacted screens, fixed translations, Guide reachable from Options. **Also in 3.16.4:** Synoptic page, Input page, configurable ASIO outputs also in Simple mode, analyser with pink-noise cycle and coherence check, 7-step wizard with mixed-phase FIR by default, safety cap in “Adjust automatically”. Credits: Alessandro Orlandini, Mauro Ottonello and Stefano Barucchi, with cheekit56. **Also included from 3.16.x:** 1–6 subwoofers selectable in the wizard; layered phase for stereo and multichannel up to 7.1 + 6 subs (front L/R null test, centre/surround check, subs in the crossover band; no Atmos/height), new measurement sequence (zero at the grille, microphone centring, 1 kHz L/R null test for the centre focus), Linux/Mac with CamillaDSP: output card choosable in the wizard and Listening page always available; CamillaDSP 4.1.3 recommended (4.x supported), ASIO fix for multichannel cards with a stereo Windows output (all outputs used, output map shown), optional real speaker distances with automatic point weighting when speakers are close (one-off zero at the grille; without it the calibration is the classic one), microphone fix in the Analyzer, Analyzer in Simple mode, coordinated bass made safer, home level logic, compact Advanced pages, all measurements like REW (single, averages, subs), reopen saved calibrations, don't-make-it-worse rule, REW .mdat import, "Do you have a microphone?" choice, limiter off by default, simpler DSP and Save pages, no truncated
> texts, delay and clock drift explained, short FIR export with chosen taps, much faster start. RoomCurve updates itself.
> Manual: [English](docs/RoomCurve%20Manual.pdf) · [Italiano](docs/Manuale%20RoomCurve.pdf) · [Changelog](CHANGELOG.md)
> *Versione stabile 3.16.19 per tutti. Novità 3.16.19: Linux con PulseAudio/PipeWire: ogni canale va alla sua cassa (serve `libasound2-plugins`), bassi coordinati più precisi e limiti veri, di Stefano Barucchi, taratura a 85 dB più sicura, import da REW giusto con frequenze diverse, grafici più chiari, correzione della cassa facoltativa (sperimentale, spenta di serie), server Docker più affidabile e modalità leggera grazie a Jordan Koehn; le calibrazioni salvate suonano come prima. Dalla 3.16.18: ogni slot salvato dice se i bassi coordinati lavorano davvero (attivi, solo LFE, in attesa di 3 punti misurati), avviso con l'incrocio dei bassi spento, bassi «Per canale (sperimentale)» rifatti (rimbombo calcolato più corto, livello dei bassi giusto, solo le casse scelte, più protezione per il sub), traduzioni mancanti in inglese e tedesco; tutto il resto suona come prima. Dalla 3.16.17: livelli giusti con le casse vicine (circa 1 m), livello del sub calcolato dopo l'EQ, Sinottico › Canali mostra sempre i valori veri, Misura di verifica più precisa con arrivi e livelli misurati, sub allineato bene con l'import da REW. Dalla 3.16.16: prima e dopo, una cassa alla volta, con quanto la correzione alza o abbassa a ogni frequenza; ritardi controllati con 3 misure di fila al punto 1; ritardi giusti anche con microfono USB (es. UMIK-1) e scheda con orologi diversi: un riferimento di tempo alla fine di ogni punto misura e corregge lo scivolamento; tolti zero, centratura del microfono e null test (livelli e ritardi solo dalle misure dei punti; si misura subito); tolte le maniglie rosse del grafico; le misure già fatte restano. Novità 3.16.15: tutte le esportazioni delle misure nella pagina Esporta (Esperto); «Esporta per REW (prima e dopo)» ha sempre PRIMA e DOPO calcolato, più il DOPO misurato dopo la Misura di verifica; .wav visibili anche in un editor; le misure già fatte restano. Novità 3.16.14: «Esporta per REW (prima e dopo)» (Esperto): una cartella per REW con PRIMA e DOPO la correzione nello stesso punto, dalla Misura di verifica, più tutte le misure senza correzione, in .txt e .wav; manuale aggiornato. Novità 3.16.13: uscita digitale codificata sperimentale su Windows (Esperto › Input): il 5.1 corretto mandato in AC3 (ottica/HDMI) o E-AC-3 (HDMI) per gli amplificatori che accettano solo audio compresso; spenta di serie, percorso audio normale invariato. Novità 3.16.12: stato chiaro «Audio attivo con / senza correzione» con il tasto per passare dall'uno all'altro, «Correzione non ancora fatta» prima della calibrazione; l'audio senza correzione è un passaggio diretto piatto; «Avvia l'audio con correzione» fa sentire davvero la correzione; durante la misura compare subito «Annulla la misura»; salvataggio in qualsiasi slot da Curve e filtri; «Livello» (passi da 0,1 dB) solo per l'audio con correzione. Novità 3.16.11: correzioni dalle prove di Mauro: bilanciamento del Sinottico dalla parte giusta, Canali del Sinottico (livello/ritardi) ascoltati subito (salva o ripristina), zero/centratura/null test una volta sola per calibrazione, la misura non si blocca più dopo un punto, null test usato solo se coerente con il punto 1 (centro dell'immagine più stabile), disegno della poltrona ingrandibile con doppio clic, file di calibrazione spiegato come 90° o 0°. Novità 3.16.10: nome Bassi coordinati e ogni profilo completamente separato (bassi coordinati, All Channels, ascolto, curva, FIR/PEQ, livelli/ritardi). Novità 3.16.9: profili/slot indipendenti, tutto diviso per slot (misure, bassi coordinati, curva, All Channels, Film/Musica/Notte, toni, volume, bilanciamento, muto, loudness); uno con bassi coordinati e uno senza, nessuna contaminazione, profili vecchi conservati. Novità 3.16.8: RoomCurve Server, pacchetto separato senza schermo per mini PC/Raspberry Pi Linux (avvio automatico systemd, controllo completo da browser sulla rete di casa, Docker Compose per esperti); programma normale intatto senza ROOMCURVE_SERVER. Novità 3.16.7: controllo completo da browser dal telefono o da un altro PC (al posto del Telecomando, spento di serie, link con codice segreto, solo rete di casa); All Channels sistemato meglio (frontali/surround/posteriori 0 dB, voce centrale +1,5 dB, film 5.1 riempie i posteriori 7.1, Mac/Linux sistemato, margine anti-saturazione −2 dB); ripresa automatica quando ricolleghi la scheda audio; livelli calibrazione sistemati da cheekit56 (niente salto nascosto a −15 dB). Novità 3.16.6: All Channels al posto di «Converti in 5.1», stereo su tutte le casse allo stesso livello; volume a schermo opzionale di cheekit56. Novità 3.16.5: percorso chiaro nel menu 1 · Input → 2 · Calibrazione → 3 · Sinottico, funzioni aggiuntive sotto; navigazione calibrazione ripristinata (passi cliccabili, Torna/Vai in ogni passo); Misura senza barra di scorrimento in Semplice, con Zero/centratura/null test spiegati prima dei punti; upmix stereo → 5.1 con surround sistemati (circa 3–4 dB sotto i frontali con la musica vera, non 9); schermate compattate, traduzioni corrette, Guida raggiungibile da Opzioni. Anche dalla 3.16.4: pagina Sinottico, pagina Input, uscite ASIO configurabili anche in Semplice, Analizzatore con ciclo rumore rosa e controllo di coerenza, procedura di 7 passi con FIR a fase mista di serie, protezione in «Regola automaticamente». Crediti: Alessandro Orlandini, Mauro Ottonello e Stefano Barucchi, con cheekit56. Incluso anche dalla 3.16.x: da 1 a 6 subwoofer sceglibili nella procedura; fase a strati per stereo e multicanale fino a 7.1 + 6 sub (null test del fronte L/R, controllo di centrale e surround, sub nella banda di incrocio; niente Atmos/altezza), nuova sequenza di misura (zero alla griglia, centraggio del microfono, null test L/R a 1 kHz per il fuoco centrale), Linux/Mac con CamillaDSP: scheda d'uscita scelta anche nella procedura e pagina Ascolto sempre disponibile; CamillaDSP 4.1.3 consigliata (supportata la 4.x), ASIO sistemato con le schede multicanale e l'uscita di Windows stereo (tutte le uscite usate, mappa delle uscite visibile), distanze reali delle casse facoltative con peso automatico dei punti quando le casse sono vicine (zero alla griglia una volta sola; senza zero la calibrazione è quella classica), microfono dell'Analizzatore sistemato, Analizzatore anche in Semplice, bassi coordinati più sicuri, livelli pensati per la casa, pagine Avanzate compatte, tutte le misure come in REW (singole, medie, sub), riapri le calibrazioni salvate, regola «non peggiorare», import dei file .mdat di REW, scelta «Hai il microfono?», limitatore spento di serie, DSP e Salva più semplici, niente testi tagliati, ritardo e deriva spiegati, export di FIR corti con i taps scelti, avvio molto più veloce. Si aggiorna da sola.*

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
- Guided calibration before measuring: zero at the speaker grille, microphone centring at the seat, 1 kHz L/R null test for the centre focus — every step can be skipped (unusual cards/mics)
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
- English and Italian interface; checks GitHub for new versions at startup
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
- **macOS:** [BlackHole 16ch](https://existential.audio/blackhole/) (free) and CamillaDSP 4 (4.1.3 recommended, `camilladsp-macos-…`).

## Install
From [Releases](../../releases): `RoomCurve-Windows.exe` (Windows), `RoomCurve-Linux.AppImage`, `RoomCurve-Linux.deb`, or `RoomCurve-Linux.rpm` (Linux; Fedora users can use the RPM to avoid the AppImage FUSE 2 dependency),
`RoomCurve-Mac-AppleSilicon.dmg` / `RoomCurve-Mac-Intel.dmg` (macOS).
On Linux and macOS put the `camilladsp` program in your home folder or in the PATH (or choose it in Listening › Correction),
pick the real sound card as output (in the wizard's System step or in Listening › Correction) and press *Start the correction*.
The Mac build has no paid Apple signature, so macOS says it "can't verify" RoomCurve. The first time: click *Done*, then System Settings > Privacy & Security > *Open Anyway*; or run once in Terminal: `sudo xattr -cr /Applications/RoomCurve.app` (do the same for the `camilladsp` file if macOS blocks it).
Manual: [English](docs/RoomCurve%20Manual.pdf) · [Italiano](docs/Manuale%20RoomCurve.pdf). The program and the installer are in English and Italian.

## Headless server (Linux / Raspberry Pi / Docker)
RoomCurve Server runs without a monitor, Electron or Xvfb as a plain Node process:
```bash
npm install                 # once
npm run server              # or: node server/headless.js
```
Requirements: Node 20+, PulseAudio/PipeWire (`pactl`) and CamillaDSP 4. Stable port and secret code are saved in `~/.config/RoomCurve/server.json`; open `http://MINI-PC-ADDRESS:8780/?k=CODE` from a phone or another PC on the home network. Home network only; do not open router ports. Docker: `docker compose -f server/docker-compose.yml up --build`. systemd unit: `server/roomcurve-server.service`. To provision a dedicated Debian 13 mini PC, Raspberry Pi or Orange Pi with Ansible (including optional Bluetooth, AirPlay 2, Spotify Connect and CM6202 Toslink input bridges), see [`ansible/README.md`](ansible/README.md). Details: [`server/README-EN.md`](server/README-EN.md).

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
- Calibrazione guidata prima delle misure: zero alla griglia, centraggio del microfono, null test L/R a 1 kHz (ogni passo saltabile)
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
- Su Windows usa il suo motore audio (C#), con uscita WASAPI esclusiva (predefinita, salta il mixer di Windows), ASIO o condivisa; su Linux e macOS il suono passa da [CamillaDSP](https://github.com/HEnquist/camilladsp), comandato da RoomCurve con gli stessi filtri
- Il JavaScript fa solo i calcoli della calibrazione e i grafici: l'audio non passa mai dal JS
- Il Dolby Atmos non è supportato (viene decodificato dall'amplificatore, non dal PC)

Installazione: scarica da [Releases](../../releases) il setup per Windows (poi leggi `LEGGIMI.txt`),
l'AppImage, il .deb o il .rpm per Linux (su Fedora puoi usare il pacchetto RPM per evitare la dipendenza FUSE 2 dell'AppImage),
il .dmg per Mac. Su Linux e Mac serve anche il programma `camilladsp` versione 4 (dalla 4.0 alla 4.1.x, consigliata la 4.1.3; la 5 beta non è ancora supportata; su Linux il file `camilladsp-linux-pulseaudio-amd64`, più il pacchetto `libasound2-plugins` o, su Fedora, `alsa-plugins-pulseaudio`)
nella cartella home o nel PATH; su Mac anche BlackHole 16ch.
Manuale completo: [`docs/Manuale RoomCurve.pdf`](docs/Manuale%20RoomCurve.pdf). Programma e installazione in italiano e inglese.

## Server headless (Linux / Raspberry Pi / Docker)
RoomCurve Server gira senza monitor, senza Electron e senza Xvfb come normale processo Node:
```bash
npm install                 # una volta sola
npm run server              # oppure: node server/headless.js
```
Servono Node 20+, PulseAudio/PipeWire (`pactl`) e CamillaDSP 4. Porta e codice stabili sono salvati in `~/.config/RoomCurve/server.json`; apri `http://INDIRIZZO-DEL-MINI-PC:8780/?k=CODICE` dal telefono o da un altro PC sulla rete di casa. Solo rete di casa: non aprire porte sul router. Docker: `docker compose -f server/docker-compose.yml up --build`. Servizio systemd: `server/roomcurve-server.service`. Per preparare con Ansible un mini PC, Raspberry Pi o Orange Pi dedicato con Debian 13 (con gli opzionali ricevitori Bluetooth, AirPlay 2, Spotify Connect e ponte d'ingresso Toslink CM6202), vedi [`ansible/README.md`](ansible/README.md). Dettagli: [`server/README-IT.md`](server/README-IT.md).

## License / Licenza
GPL-3.0-or-later (from version 3.6.2; earlier versions were MIT), see `LICENSE.txt`. Copyright (C) 2026 orlandinialle12 and RoomCurve contributors. You can use, change and share RoomCurve; anyone who distributes a modified version must publish its source code under the same licence. / Puoi usare, modificare e condividere RoomCurve; chi distribuisce una versione modificata deve pubblicarne il codice con la stessa licenza. Third-party components in `THIRD-PARTY.txt`.
VB-CABLE is not included: it is a product of VB-Audio Software.
RoomCurve is an independent project, not affiliated with any audio company.

## Code signing

Windows releases are currently unsigned. RoomCurve applied to the SignPath Foundation open-source program; the application was turned down in December 2026 because the project is not well known enough yet (not for quality reasons); the project will reapply once it is better known. Until then Windows may show a security warning on first install. See the [code signing policy](CODE_SIGNING_POLICY.md).
