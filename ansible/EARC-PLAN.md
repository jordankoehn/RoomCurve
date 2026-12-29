# eARC input plan: VIM3L receiver over a direct Ethernet link

Status: proposal, not implemented. This document describes how a TV's HDMI eARC
audio can become an input to RoomCurve OS, without modifying the TV or an
extractor box and without relying on an out-of-tree eARC driver on the
RoomCurve OS host.

## Goal

Get multichannel TV audio (LPCM, AC-3, E-AC-3/DD+, DTS core) into the existing
RoomCurve OS `roomcurve` PipeWire/Pulse sink, so RoomCurve and CamillaDSP apply
the room correction and send the result to the normal output DAC.

```
TV --HDMI eARC--> Khadas VIM3L --direct Ethernet--> RoomCurve OS PC
                  eARC capture + decode             earc receiver -> roomcurve sink
                  (vim3l-earc)                      -> CamillaDSP -> output
```

The VIM3L stays a dedicated appliance on Khadas' vendor BSP. RoomCurve OS stays
on Debian 13 and never needs the vendor eARC kernel driver.

## Why the VIM3L + direct Ethernet

- The Amlogic S905D3 in the Khadas VIM3L is the only SBC with documented,
  working Linux eARC capture. It needs the Khadas 5.15 BSP kernel/Ubuntu 22.04
  image (vendor `earc.c` driver); mainline Linux does not have an Amlogic eARC
  driver. The public `rafaelmosquim/vim3l-earc` project exposes it as a TCP
  stream of 5.1 s16le 48 kHz PCM.
- The Pi 5 + SiI9437 I2S tap is the other working route, but needs soldering
  inside an extractor and a Pi 5. This plan targets the no-soldering route.
- The existing USB Toslink bridge and a CM6206-style capture card cannot carry
  E-AC-3/DD+: the CM6206 S/PDIF input is limited to 44.1/48 kHz, while E-AC-3
  uses a 192 kHz IEC 61937 carrier. This route is therefore not used for the
  TV input.
- Direct Ethernet avoids a USB audio gadget on the VIM3L and keeps the boxes
  physically simple. A USB UAC2 gadget can be slightly lower latency (the
  VIM3L resamples to the host USB clock with a buffer-fill servo, no network
  jitter buffer), but the published VIM3L code is the TCP one and the gadget
  variant also needs unpublished 8ch LPCM driver patches. Latency on a direct
  link is dominated by the jitter buffer and the ~80 ms compressed-audio
  decode, not by the wire.

## Keep the VIM3L off the LAN

The VIM3L is deliberately an isolated appliance, not a networked computer:

- It runs Khadas' Ubuntu 22.04 with the vendor 5.15 BSP kernel, because that is
  the only kernel with a working eARC driver. There is no mainline eARC support
  and no plan for it, so the board is stuck on an old, vendor-maintained OS
  that will not receive normal distro security updates.
- It runs only the eARC streamer (and optionally the CEC helper). It does not
  need a browser, package manager, SSH from the wider network, internet
  access, or any RoomCurve service.
- Connecting it to the home LAN would expose an outdated, permanently-on
  device to the network for no benefit. It should never be treated as a
  trusted LAN host.

Therefore the only network the VIM3L should see is the link to the RoomCurve
OS PC:

- **Direct Ethernet** (preferred when a NIC or USB Ethernet adapter is
  available): a single cable from the VIM3L to a dedicated port on the
  RoomCurve OS PC, on a private point-to-point subnet with no gateway, no
  DHCP, no DNS and no routing. The PC firewall allows only TCP 4010 on that
  interface.
- **USB gadget** (the alternative when no spare NIC/adapter exists): the VIM3L
  appears as a USB audio device to the RoomCurve OS PC, so it has no network
  stack at all and nothing to expose.

The RoomCurve OS PC remains the only machine on the home LAN: it owns the web
UI, updates, Wi-Fi/Ethernet uplink and any remote access. The VIM3L is just a
cable-attached audio source. If the VIM3L ever needs maintenance, do it from
the RoomCurve OS PC over the direct link or with local console/USB, not by
putting the board back on the LAN.

Disable the VIM3L's Wi-Fi/Bluetooth radios and do not give it a default route;
after the initial install it needs no internet access. Keep a documented
offline/manual update path (SD card or direct link from the PC) for the BSP
image and `vim3l-earc`.

## Network layout

The RoomCurve OS PC may have only one built-in Ethernet port. The eARC link
should be a dedicated point-to-point Ethernet segment with static addresses and
**no default gateway**, so RoomCurve's normal LAN/internet traffic is
unaffected. Two supported layouts:

### A. Use the built-in NIC for eARC

```
VIM3L eth0 -------- RoomCurve OS PC built-in NIC (eth0)   [static 10.10.10.0/24]
                     RoomCurve OS PC Wi-Fi (wlan0) ------- home LAN / RoomCurve UI
```

- The PC's single built-in Ethernet port is dedicated to the VIM3L.
- The RoomCurve web UI and updates use Wi-Fi (onboard or a USB adapter). The
  audio path is wired.
- Suits a RoomCurve OS PC with working Wi-Fi and no spare USB Ethernet
  adapter.

### B. Use a USB Ethernet adapter for eARC

```
VIM3L eth0 -------- USB Ethernet adapter on RoomCurve OS PC   [static 10.10.10.0/24]
                     RoomCurve OS PC built-in NIC (eth0) ----- home LAN / RoomCurve UI
```

- The built-in NIC keeps the normal LAN connection, wired.
- The USB Ethernet adapter is the dedicated eARC link.
- Suits a box where Wi-Fi is weak/unavailable or where the RoomCurve UI must
  stay on wired Ethernet. The adapter must be identified robustly (udev by
  USB vendor/product or MAC) because interface names can change.

### Addressing example (same for both layouts)

| End | Interface | Address | Gateway |
|---|---|---|---|
| VIM3L | eth0 | `10.10.10.1/24` | none |
| RoomCurve OS PC | eARC interface | `10.10.10.2/24` | none |
| TCP stream | VIM3L -> RoomCurve OS PC | `10.10.10.2:4010` | — |

- Plain Cat5e/Cat6 cable, both ends are Gigabit and auto-MDIX. No crossover
  cable.
- Static addresses on both ends; no DHCP server is needed. Do not set a default
  gateway on the eARC interface.
- The receiver binds to `10.10.10.2:4010` (or `0.0.0.0:4010` restricted by
  firewall); the VIM3L streamer is pointed at `10.10.10.2`.
- Firewall rule on the RoomCurve OS PC: allow TCP 4010 **only** on the eARC
  interface and only from `10.10.10.1`.
- Do not connect the VIM3L to the home LAN or give it a route off the
  point-to-point link. It is an untrusted, outdated appliance; only the
  RoomCurve OS PC is a LAN host.
- Bandwidth is trivial: 6ch x 48 kHz x s16le is ~4.6 Mbit/s.

## Planned RoomCurve OS changes

New optional add-on playbook and role, mirroring `spdif.yml` /
`roomcurve_spdif`:

- `ansible/earc.yml` — plays on `roomcurve_os`, applies `roomcurve_earc`.
- `roles/roomcurve_earc/`
  - `defaults/main.yml`:
    - `roomcurve_earc_install_dir: /opt/roomcurve-earc`
    - `roomcurve_earc_sink: roomcurve`
    - `roomcurve_earc_bind_address: 0.0.0.0` (or `10.10.10.2`)
    - `roomcurve_earc_port: 4010`
    - `roomcurve_earc_jitter_ms` (tunable, small on a direct link)
    - `roomcurve_earc_network_mode`: `builtin` | `usb` | `manual`
    - `roomcurve_earc_interface` (explicit interface name, optional)
    - `roomcurve_earc_usb_adapter` (vendor:product or MAC for layout B)
    - `roomcurve_earc_manage_network: false` (opt-in static interface setup;
      images differ between NetworkManager and systemd-networkd)
  - `files/earc_recv.py` — TCP receiver adapted from `vim3l-earc`'s
    `htpc/bin/earc-recv.py` (MIT): jitter buffer, reconnect loop, fixed
    5.1 s16le 48 kHz input, outputs 8-channel (7.1 order) float PCM.
  - `templates/roomcurve-earc-watcher.service.j2` — user service as
    `roomcurve`, waits for the sink, `Restart=always`, reasonable RT/priority
    settings for the receiver.
  - `templates/51-roomcurve-earc.conf.j2` — optional WirePlumber rule if the
    USB adapter's ALSA node is not desired (USB-Ethernet adapters have no ALSA
    node, so this is likely only needed if the layout ever uses a USB sound
    device).
  - Optional state file `<roomcurve_data_dir>/receivers/earc.json` so the
    generic receiver add-ons panel shows link/stream status and codec/rate.
- `group_vars/all.yml.example` and `ansible/README.md` — document variables and
  the optional playbook.
- `ansible/EARC.md` — operator guide (VIM3L BSP image, `vim3l-earc` install
  with `--no-play`, static IP setup, TV "Pass Through" / PCM settings, wiring
  and tests).
- `test/roomcurve-os.js` — assertions for the new role/playbook (and a small
  Python test for the receiver's 5.1->7.1 pan/jitter logic if practical).

The role must not touch CamillaDSP configuration: like the S/PDIF bridge, it
only publishes into the `roomcurve` sink.

### Network interface management

The role can optionally configure the static eARC address, but should default
to documentation-only because RoomCurve OS runs on several Debian 13 images
(Armbian/DietPi, NetworkManager vs systemd-networkd) and because a wrong
interface pick can cut off remote access.

- `roomcurve_earc_manage_network: true` only with an explicit
  `roomcurve_earc_interface` (never guess).
- If `builtin` mode is chosen and the built-in NIC is the only uplink, warn that
  the UI will only be reachable over Wi-Fi.
- If `usb` mode is chosen, resolve the interface by udev/MAC and fail loudly if
  it is missing or ambiguous; never write a default route.
- Keep a documented manual recipe (`nmcli` and systemd-networkd examples) for
  both layouts.

## VIM3L side (manual, outside RoomCurve OS)

Not managed by RoomCurve OS Ansible because it is a Khadas Ubuntu 22.04 BSP
image (kernel 5.15.137), not Debian 13:

1. Flash/install Khadas Ubuntu 22.04 with the 5.15 BSP kernel (the eARC device
   is `hw:CARD=AMLAUGESOUND,5`; Khadas docs say device 6 but on this image it is
   usually 5, device 6 is loopback).
2. Install `rafaelmosquim/vim3l-earc` with `--no-play` so it captures and
   streams over TCP 4010 instead of running CamillaDSP locally.
3. Static IP `10.10.10.1/24` on eth0 with **no gateway, no DNS and no DHCP**;
   point the streamer to `10.10.10.2:4010`. Disable the VIM3L's Wi-Fi and
   Bluetooth radios and never join it to the home LAN. It needs no internet
   access after installation.
4. Power from always-on mains, not the TV's USB port. eARC discovery only runs
   at kernel boot, so a board that cold-boots with the TV can lose the race and
   stay on ARC/legacy. Run headless: a USB keyboard on the VIM3L was reported
   to break the eARC heartbeat.
5. TV settings: enable eARC and set digital audio out to Pass Through / bitstream
   or PCM as appropriate. TV apps often send DD+ (5.1 bed of Atmos); LPCM
   passthrough is available for HDMI sources when the TV is set to Pass
   Through.

## Latency

Latency budget on this path:

- LPCM: capture is near-zero; the TCP direct link + jitter buffer + PipeWire +
  CamillaDSP dominate. Use a small jitter buffer on the direct link and RT
  priority for the receiver. Zetti's measurements on a comparable chain showed
  a near-zero LPCM offset within measurement error.
- Compressed audio (AC-3/E-AC-3/DTS): about 79 ms added before transport
  (32 ms IEC 61937 burst assembly + 32 ms decoder frame + capture period).
  Inherent to decoding compressed formats, independent of TCP vs USB.
- If the measured A/V offset is a fixed error, compensate where the source
  allows it (e.g. Kodi negative audio delay); TV internal apps usually need
  the latency low enough not to need compensation.
- Future alternatives if lower latency or 8ch LPCM is required: USB UAC2 gadget
  (unpublished patches, more CPU/RT tuning) or the Pi 5 + SiI9437 I2S tap
  (current mainline-ish Pi 5 kernel, no second box, but soldering required).
  Both remain outside this initial plan.

## Limits

- VIM3L remains on the Khadas 5.15 BSP; mainline Linux has no Amlogic eARC
  driver and no public port is in progress. Long-term vendor kernel support is
  the main risk.
- Public `vim3l-earc` streams fixed 5.1/48 kHz; 8ch LPCM needs kifeep's
  unpublished driver patches. No TrueHD/DTS-HD/Atmos objects (only DD+ 5.1 bed).
- One TV was tested in the reports (n=1); behaviour can vary by TV.
- A/V sync depends on the TV's eARC latency handling and the TV's own panel
  delay; verify with a filmed sync test after deployment.

## References

- [Dump everything you know about HDMI eARC here](https://www.audiosciencereview.com/forum/index.php?threads/dump-everything-you-know-about-hdmi-earc-here.55559)
  — ASR thread, especially page 5/6: Zetti's VIM3L report and Sofian's Pi 5
  tap.
- [Multichannel DSP for eARC audio](https://www.audiosciencereview.com/forum/index.php?threads/multichannel-dsp-for-earc-audio.74174/)
  — ASR thread on kifeep's VIM3L + Pi 5 project and Zetti's VIM3L setup.
- [rafaelmosquim/vim3l-earc](https://github.com/rafaelmosquim/vim3l-earc) —
  public VIM3L eARC receiver, TCP streamer and receiver.
- [sofianchitac/VibesboxSRC](https://github.com/sofianchitac/VibesboxSRC) —
  Pi 5 + SiI9437 tap reference (future option).
