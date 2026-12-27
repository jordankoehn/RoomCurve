# Linux Toslink input/output

This note documents the experimental Linux output path for Dolby Digital
(AC-3) and the automatic stereo-PCM / 5.1-AC-3 mode. The user-facing summary is
in the main README.

Throughout this document **USB Toslink DAC** means the low-cost
CM6206/CM106/CM6202-class USB audio adapter (commonly a small blue box with
optical in/out and three analog 3.5 mm/TRS jacks), unless a specific card model
is required for a configuration example or a card quirk.

## Example setups

### TV box with surround re-encoding → HDMI extractor → USB Toslink DAC → RoomCurve

This is the full input + correction + output chain when the TV box can emit
Dolby Digital 5.1 over HDMI:

```text
TV box (AC-3 5.1 over HDMI)
  -> J-Tech HDMI audio extractor (5.1 EDID / pass-through)
  -> Toslink S/PDIF (AC-3 5.1)
  -> USB Toslink DAC optical input ("IEC958 In")
  -> RoomCurve S/PDIF watcher -> virtual sink "roomcurve"
  -> RoomCurve correction (CamillaDSP)
  -> USB Toslink DAC analog 5.1 TRS output, or optical AC-3 output
  -> amplifier / AV receiver
```

The input watcher is the optional `ansible/spdif.yml` add-on. A typical
configuration for a CM6206/CM106-class USB Toslink DAC is:

```yaml
roomcurve_spdif_capture_device: "hw:CARD=ICUSBAUDIO7D,DEV=0"
roomcurve_spdif_source_match: "~alsa_input.*(C-Media|CM6202|CM6206|CM106|USB_Audio_Device|USB_Sound_Device).*"
roomcurve_spdif_sink: roomcurve
```

Useful TV-box configurations:

- **Amazon Fire TV**: prefer a plain **Dolby Digital (AC-3)** output setting
  if the model/OS offers it; avoid PCM. Many Fire TV models only expose
  **Dolby Digital Plus**, **Auto** or an “automatic” variant. That is not
  guaranteed to work through a Toslink extractor: the extractor must transcode
  DD+/E-AC-3 to AC-3 or pass E-AC-3 in a form the USB Toslink DAC and watcher can
  capture. Whether a particular Fire TV + J-Tech combination works must be
  tested with the extractor in 5.1/pass-through mode and checked in the
  watcher log for AC-3 detection.
- **Apple TV**: settings for audio format can be forced to **Dolby Digital
  5.1** (Change Format: On → Dolby Digital 5.1), which makes tvOS re-encode
  surround to AC-3 instead of sending multichannel PCM.
- **NVIDIA Shield TV**: This is probably no longer possible. [This](https://xdaforums.com/t/netflix-amazon-5-1-on-hdmi-arc-optical.3894442/) worked
  years ago but hasn't been updated in forever. Someone could resurrect
  the project.
- **Google TV / Chromecast / onn 4K**: these players can pass through the
  audio stream supplied by the app, but they do **not** reliably re-encode
  Dolby Digital Plus or stereo into AC-3 5.1. Setting the system option to
  Dolby Digital / Automatic is not enough by itself: the app/EDID must
  negotiate 5.1, and the box may still send 2-channel PCM (a Netflix title can
  also be stereo or DD+ only). A J-Tech extractor plus an onn 4K box was used
  during prototyping, but that proves the capture chain, not universal 5.1
  output from every Google TV app. Check the title's 5.1 badge, the extractor
  5.1/EDID switch and the watcher log; if the box emits only DD+ and the
  extractor cannot transcode DD+ to AC-3, this path will not produce AC-3.
- **Roku / Roku TV**: set digital audio output to Dolby Digital (bitstream)
  where available. Many newer Roku models do not transcode Dolby Digital Plus
  (E-AC-3) to AC-3; if the streaming app only offers DD+, the extractor may
  receive multichannel PCM/DD+ instead of AC-3, so check with an AC-3 source
  before relying on it. A **built-in Roku TV** also cannot insert the HDMI
  extractor after its internal apps: it would have to send audio out through
  its own optical/ARC port (and the TCL optical output was blocked by S/SCMS
  in testing). An **external Roku box** connected to the HDMI extractor before
  the TV bypasses the TV's internal audio path and is worth testing, but Roku's
  lack of general DD+→AC-3 transcoding is still the main limitation.
- **Kodi/VLC/HTPC players** can be set to AC-3 passthrough directly and are
  often more predictable than TV-box apps.

The extractor must pass AC-3 5.1 over Toslink, or transcode the TV box's
E-AC-3/DD+ input to AC-3. A box that outputs multichannel PCM over HDMI will
normally come out of the extractor as stereo PCM, not 5.1 AC-3. Stereo PCM
from the TV box still works and can use RoomCurve’s automatic PCM/AC3 output
mode downstream.

On the output side of that same chain:

- **Analog 5.1 TRS**: leave encoded output off (`Off`), select the USB
  Toslink DAC analog output in RoomCurve, set the layout to 5.1 and use its
  three analog stereo/TRS line outputs (front, centre/LFE, rear).
- **Optical AC-3 5.1**: select the USB Toslink DAC output in RoomCurve
  and enable **AC3 5.1** or **Automatic**. With Automatic, 5.1 content is
  encoded to AC-3 after the short detection delay and stereo/PCM content goes
  out as optical PCM.

### Stereo-only TV/streaming box → Toslink → USB Toslink DAC → RoomCurve 2.0

A TV or streaming box does not need to supply surround sound to use this
bridge. Stereo PCM is a valid and much simpler source, useful when the system
is 2.0/2.1 and the goal is just RoomCurve correction:

```text
any TV box / console / TV / HTPC (2-channel PCM over HDMI or Toslink)
  -> J-Tech HDMI extractor (PCM stereo / 2ch EDID) OR direct Toslink
  -> USB Toslink DAC optical input ("IEC958 In")
  -> RoomCurve S/PDIF watcher (PCM path, no AC-3 sync words)
  -> RoomCurve stereo correction
  -> USB Toslink DAC analog stereo/TRS output (normal PCM)
     or optical PCM output with encoded output set to Automatic
```

Stereo PCM output is common to practically every source platform, including
Fire TV, Apple TV, Google TV/Chromecast/onn, Roku boxes, game consoles and
built-in TV apps, so it avoids the platform-specific AC-3 re-encoding problem:

- The source must be set to stereo/PCM (not a multichannel PCM mode that the
  HDMI extractor cannot downmix; many extractors downmix to stereo anyway).
- **Built-in Roku/TCL TV**: its optical output was blocked by the S/PDIF
  SCMS/copyright bit in testing even for stereo PCM, so this built-in path did
  not work. An external Roku connected through the HDMI extractor should avoid
  the TV's internal optical protection.
- **Built-in Android TV**: its optical output has not been tested for the same
  SCMS/capture issue; verify with `arecord`/the watcher before relying on it.
  An external box connected through the HDMI extractor is the safer route.
- Keep the optical extractor in PCM/2-channel or auto mode for stereo sources.
  In RoomCurve use `Off` for analog/TRS output, or `Automatic` to send stereo
  PCM out of the USB Toslink DAC optical port while still allowing AC-3 if a 5.1 source
  is connected later.

Alternative for 2-channel users: a Raspberry Pi/SBC running RoomCurve as a USB
audio gadget (USB Audio Class device, **feature coming soon**) can be plugged
directly into a TV/PC as a USB sound card, avoiding the HDMI extractor and
Toslink bridge entirely.

### Home theater PC → RoomCurve → USB Toslink DAC output only

No HDMI extractor or S/PDIF input watcher is needed when the HTPC itself is
the source:

```text
HTPC apps -> RoomCurve virtual sink -> CamillaDSP correction
  -> USB Toslink DAC optical AC-3 output  OR  analog 5.1 TRS output
```

- **Optical output**: select the USB Toslink DAC output in RoomCurve and enable
  encoded **AC3 5.1** or **Automatic** on Linux. The receiver must decode
  Dolby Digital; this path adds the documented short alternating/encoding
  delay and is not gapless when Automatic switches between PCM and AC-3.
- **Analog TRS output**: leave encoded output **Off**: this is ordinary
  6-channel PCM on the USB Toslink DAC analog line outputs and does not
  require the optical encoder. On Windows the analog multichannel path is handled by the
  standard RoomCurve engine; the optical AC-3 path in this document is the
  Linux/CamillaDSP path.

In both setups, 7.1 is not supported on the optical AC-3 path; use analog
outputs for 7.1. The USB Toslink DAC optical input is for the external S/PDIF
source; do not loop its optical output back into its own input.

## Potential USB Toslink adapters and sources

Prices are illustrative USD ranges for new/used listings; shipping, import tax
and local availability vary. Check the actual USB ID, ALSA capture controls and
optical passthrough before buying. The CM6206/CM106-class blue box is the
reference adapter used for the tests in this document; a special AliExpress
sale was around **$6**, with typical listings around **$10–$20**.

| Option / class | Typical price | Where to find | Notes |
|---|---:|---|---|
| **C-Media CM6206/CM106/CM6202-class USB Toslink DAC** — commonly the small blue box ([example photo](https://i.ebayimg.com/images/g/kZ4AAOSwgP1iwxJf/s-l400.jpg)) | ~$6–$20 new; ~$5–$15 used | AliExpress, eBay, Amazon, Temu, electronics surplus | Best inexpensive all-in-one for this bridge: optical input, optical output and three analog 3.5 mm/TRS 5.1 jacks. Listings are rebranded/cloned and colors vary. Verify USB `0d8c:0102`, `IEC958 In` capture source and `iec958` output. Usually new old stock or used; warranty varies. |
| **TI PCM2704 / Burr-Brown USB DAC with optical or coaxial S/PDIF** | ~$8–$25 new; ~$5–$15 used | AliExpress, eBay, Amazon | Cheap small DAC board/box, often branded “Burr-Brown USB Audio DAC”. Usually stereo PCM only on optical and may not carry AC-3; RoomCurve logs a warning for it. Fine for a stereo-only 2-channel chain if the receiver accepts PCM. |
| **Standard USB DAC/interface with optical S/PDIF output** — Topping, SMSL, Schiit, Creative Sound Blaster X-series, ASUS Xonar U-series, etc. | ~$30–$200+ new; ~$20–$120 used | Manufacturer, Amazon, B&H, eBay, used audio forums | Generic `alsa-iec958` path, no HID needed. Many accept only stereo PCM over Toslink; check the manual for Dolby Digital/AC-3 or IEC 61937 passthrough. Most have no optical input, so they suit the output-only HTPC case. |
| **HDMI audio extractor** — HDMI in/loop-out plus Toslink/coax/analog; J-Tech Digital, Orei, Amazon Basics, generic | ~$15–$45 new; ~$10–$30 used | Amazon, AliExpress, eBay | Front end for TV boxes and sticks. Needs a 5.1/EDID pass-through switch. Many extract AC-3 but do **not** transcode DD+/E-AC-3 to AC-3; check the model. |
| **HDMI ARC/eARC audio extractor** — J-Tech ARC, Feintech, Orei, generic | ~$30–$100 new; ~$25–$70 used | Amazon, AliExpress, eBay | For audio from a TV’s ARC/eARC port. Confirm it supports the needed Dolby Digital/DD+ extraction; external box + ordinary HDMI extractor is often simpler and cheaper. |
| **Other C-Media USB adapters / USB sound cards with optical S/PDIF** — CM108, CM119, CM6533, generic | ~$8–$30 | AliExpress, eBay, Amazon | Some are stereo-only or lack raw IEC 61937 capture. Verify optical input/output and capture behavior; add the USB `vid:pid` to `roomcurve_spdif_extra_usb_ids` or `roomcurve_bitstream_hid_usb_ids` if needed. |

Quick identification on Linux:

```bash
lsusb                              # look for 0d8c:0102 for the CM6206/CM106 class
aplay -l                           # playback and capture cards
aplay -L | grep iec958             # optical PCM output must exist
amixer -c <card-id> scontrols      # look for PCM Capture Source / IEC958 In
```

## Modes

In **Expert → Input / Connect** (`Esperto → Input / Collega`) the encoded-output
selector offers:

- **Off**: normal multichannel PCM through the selected PipeWire/Pulse sink.
- **AC3 5.1**: all output is encoded to AC-3 5.1 over the selected card's
  optical S/PDIF output (up to 5.1; 7.1 is not supported).
- **Automatic**: 2-channel output goes as optical PCM; content with more than
  two active channels goes as AC-3 5.1.
- **E-AC-3**: Windows only; hidden on Linux.

The automatic mode uses the raw capture peaks before DSP upmix/All Channels:
L, R, C, LFE, Ls, Rs, Lr and Rr are inspected. It uses the same stereo /
multichannel detection as downmix normalization: any of C/LFE/Ls/Rs/Lr/Rr above
`1e-4` counts as multichannel, regardless of the configured output channel
count (for example, 6 output channels with stereo playing still uses PCM).
Once multichannel has been detected it stays on AC-3 through silence and
L/R-only passages; it returns to optical PCM only after **2 s** of all-channel
silence followed by a stereo-only signal. Measurements and test signals are
forced to the optical PCM path so a single-channel test is not mistaken for
5.1.

Automatic switching is not gapless: changing output type stops and restarts
CamillaDSP, releases/restores the card and briefly pauses the audio.

AC-3 output always uses at least 2048-frame chunks, even when the low-latency
Toslink bridge chunksize of 1024 is selected: the ALSA `a52` plugin buffers
1536-sample libavcodec frames and 1024-frame writes underrun it (`Broken pipe`).
Stereo optical PCM may still use 1024 when the bridge option is enabled.

## Signal path

Normal PCM mode uses PipeWire/Pulse through `rc_pulse` and the sink selected in
RoomCurve. Encoded and automatic modes write directly to ALSA:

```text
apps -> PipeWire virtual sink "roomcurve" -> CamillaDSP (rc_pulse capture)
     -> rc_optical (iec958:CARD=<card>,DEV=<device>) for stereo PCM
     -> rc_a52    (ALSA a52 -> IEC 61937) for AC-3 5.1
```

RoomCurve generates a private ALSA configuration file for CamillaDSP:

- `pcm.rc_pulse`: PulseAudio/PipeWire plugin with a device argument.
- `pcm.rc_optical`: `iec958:CARD=<alsa-id>,DEV=<alsa-device>` wrapped by `plug`.
- `pcm.rc_a52`: ALSA `a52` plugin (`48000`, 6 channels, default 640 kbps)
  wrapped by `plug`.

Both direct paths force 48 kHz and enable CamillaDSP rate adjustment with the
`AsyncSinc` resampler so the hardware S/PDIF clock drives the capture clock.
The `a52` bitrate can be set in configuration (`cam.ac3.bitrate` or
`cam.a52.bitrate`; allowed values 384, 448, 512, 640).

## Card handling

Card profiles live in `app/spdif-cards.js`:

- `cm6206-hid`: C-Media CM6206/CM106/CM6202-class USB Toslink DAC (USB
  `0d8c:0102` or matching card names). Uses HID register 0 (six-register
  protocol in `app/cm6206.js`):
  - `0x2004`: analog DAC / normal state
  - `0xA004`: S/PDIF master, 48 kHz, PCM (non-audio bit clear)
  - `0xA006`: S/PDIF master, 48 kHz, AC-3 (non-audio bit set)
- `alsa-iec958`: generic ALSA card exposing an `iec958:CARD=...` PCM. The
  `a52` plugin supplies IEC 61937 and AES channel-status bits. Cards without an
  IEC958 output are rejected with a clear error.
- The TI PCM2704 (`08bb:2704`) is treated as generic IEC958 with a logged
  warning because many PCM2704 adapters only pass stereo PCM over optical.

PipeWire keeps a card PCM open even while idle, so RoomCurve briefly switches
the PipeWire card profile to `off` while an optical output owns the card, then
restores the saved profile. The previous profile is stored in
`~/.config/RoomCurve/bitstream-card.json` so a crash restart can recover it;
CM6206-class USB Toslink DACs have a fallback recovery by USB/card name.

## ansible / capture bridge

- `roomcurve_base` installs hidraw permissions for `0d8c:0102` and any
  `roomcurve_bitstream_hid_usb_ids` entries.
- `roomcurve_spdif` installs the optional S/PDIF/Toslink input watcher; its
  udev rule includes the default CM6206/CM106 ID plus any
  `roomcurve_spdif_extra_usb_ids`.
- `roomcurve_spdif_capture_controls` overrides the `amixer` controls tried before
  recording (`name=value;name=value`). The default covers CM6206/CM106
  `IEC958 In` and common IEC958 capture switches for the blue-box class.
- `libasound2-plugins` is installed by `roomcurve_audio` and supplies both the
  PulseAudio and `a52` ALSA plugins.

## Known limits

- AC-3 here is stereo-carried IEC 61937 over S/PDIF: 5.1 maximum, 48 kHz.
- 7.1 layouts do not use AC-3/automatic optical output.
- Receiver optical input must accept Dolby Digital on the selected port; some
  USB DACs with Toslink output (notably PCM2704-based adapters) only transmit
  stereo PCM.
- Switching PCM/AC-3 is intentionally slow to avoid flapping; there is a short
  audible gap during a mode change.
