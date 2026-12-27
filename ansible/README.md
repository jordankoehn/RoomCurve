# RoomCurve OS provisioning (Ansible)

Ansible playbooks that turn an existing 64-bit Debian 13 machine into a
headless RoomCurve Server appliance. RoomCurve OS is separate and optional:
the desktop program and the normal server do not change if you do not use it.
They work on Debian 13, Raspberry Pi OS
64-bit and other Debian 13 derivatives on a Raspberry Pi, Orange Pi/Armbian
board or mini PC.

## Ready-to-flash image

**Experimental.** The shortest way: no Linux, no Ansible. Every release has two images,
free to download without an account.

- **PC, 64-bit**: [RoomCurve-OS-PC.img.xz](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-PC.img.xz) ([checksum](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-PC.img.xz.sha256))
- **Raspberry Pi, 64-bit**: [RoomCurve-OS-RaspberryPi.img.xz](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-RaspberryPi.img.xz) ([checksum](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-RaspberryPi.img.xz.sha256))

1. Write the image to an 8 GB or larger USB stick (PC) or SD card (Raspberry Pi) with Raspberry Pi Imager
   (*Use custom*) or balenaEtcher. **Everything on that stick or card is erased.**
2. Connect the USB sound card, the measurement microphone and the **network cable**, then switch the machine on from
   that stick or card.
3. Within 15 minutes open `http://roomcurve.local` from a phone or tablet on the same network. After that, switch the
   machine off and on to open it from a new device.
4. Choose the microphone of the machine, which is the first in the list, and measure as in the program.

| Board | Image | 5.1 correction |
|---|---|---|
| Raspberry Pi 5, 500, CM5 | yes | expected to be easy |
| Raspberry Pi 4, 400, CM4 | yes | estimate: 4–6% of the processor |
| Raspberry Pi 3, 3 B+, CM3 | yes | should be enough |
| Raspberry Pi 3 A+, Zero 2 W | yes | should be enough; needs a USB network adapter |
| Raspberry Pi 2 **v1.2** | yes | probably; the slowest one |
| Raspberry Pi 1, Zero, Zero W, 2 **v1.1** | **no** | 32-bit: the audio engine needed here is not available |

**What has been tested:** the PC image starts in a virtual machine (UEFI and BIOS, also with 512 MB of memory); the
Raspberry Pi image goes through its first start on an emulated ARM machine with a generic kernel; measuring with the
microphone of the machine works in a simulated room. **What has not:** any real Raspberry Pi, a real sound card, a real
microphone, listening. 5.1 needs a USB sound card with at least 6 outputs that works without its own driver.

There is no automatic update: save the configuration from Options, write the new image and load it again. The image
asks for the secret code, has no password account and no SSH. Bluetooth pairing is off until you ask for it.

*In breve: scrivi l'immagine su una chiavetta (PC) o scheda SD (Raspberry) da almeno 8 GB, che viene cancellata; collega
scheda audio USB, microfono e cavo di rete; accendi ed entro 15 minuti apri `http://roomcurve.local` dal telefono.
Sperimentale: provata solo in macchina virtuale, non ancora su un Raspberry vero.*

## With Ansible

The playbooks configure an existing machine.
RoomCurve runs as a systemd **user** service under a dedicated `roomcurve`
user, with linger enabled so it starts at boot without a login. PipeWire,
WirePlumber and `pipewire-pulse` provide the audio stack, and CamillaDSP is
installed for RoomCurve to start and control from its UI.

## Requirements on the target

- 64-bit Debian 13 (Trixie) or a Debian 13 derivative. 32-bit ARM is not
  supported by the CamillaDSP PulseAudio releases.
- systemd, SSH access and a sudo-capable admin account. The playbook installs
  Node.js 20+ from Debian, so NodeSource is not needed.
- A working home network and, for actual audio, a supported USB audio device.

Run the playbook from the RoomCurve checkout on the Ansible controller. The
controller needs Ansible (`ansible-core`) or [uv](https://docs.astral.sh/uv/),
which can run it without a global install:

```bash
cd RoomCurve
cp ansible/inventory/hosts.ini.example ansible/inventory/hosts.ini
cp ansible/group_vars/all.yml.example ansible/group_vars/all.yml
# edit both files
ansible-playbook -i ansible/inventory/hosts.ini ansible/site.yml --syntax-check
ansible-playbook -i ansible/inventory/hosts.ini ansible/site.yml --check --diff
ansible-playbook -i ansible/inventory/hosts.ini ansible/site.yml
```

Using `uvx` instead of installing Ansible globally (pin ansible-core 2.19 or
newer so `uv` does not select an older release for an older Python):

```bash
uvx --from 'ansible-core>=2.19' ansible-playbook -i ansible/inventory/hosts.ini ansible/site.yml --syntax-check
uvx --from 'ansible-core>=2.19' ansible-playbook -i ansible/inventory/hosts.ini ansible/site.yml --check --diff
uvx --from 'ansible-core>=2.19' ansible-playbook -i ansible/inventory/hosts.ini ansible/site.yml
```

In the other playbook examples below, replace `ansible-playbook` with
`uvx --from 'ansible-core>=2.19' ansible-playbook` when using `uvx`.

`--check` is most useful after a first successful run. On a brand-new target
the check cannot see files or users that the real run would create.

Only the `ansible.builtin` collection is used, so no Galaxy requirements are
needed. Set `ansible_user` in the inventory to your SSH login. The playbook
uses `become: true`; configure sudo or `ansible_become_password` as usual.

## What gets installed

| Role | Result |
|---|---|
| `roomcurve_base` | Debian 13/architecture checks, Node.js, Python, `roomcurve` user, linger, running systemd user manager |
| `roomcurve_audio` | PipeWire, WirePlumber, `pipewire-pulse`, ALSA/Pulse utilities, enabled user units |
| `roomcurve_camilladsp` | Pinned CamillaDSP 4 PulseAudio binary in `/usr/local/bin/camilladsp`, checksum-verified |
| `roomcurve_server` | RoomCurve runtime in `/opt/roomcurve`, data in `/var/lib/roomcurve`, systemd user unit, URL helper |

RoomCurve's data directory (`/var/lib/roomcurve`) contains configuration,
measurements, logs, generated CamillaDSP files and `server.json`. Re-running
the playbook never overwrites this data.

CamillaDSP is deliberately **not** a separate systemd service. RoomCurve starts
it as a child process on loopback and manages its configuration from the web
UI; installing another CamillaDSP service would fight RoomCurve for the audio
device and WebSocket port.

## Configuration

The main settings live in `ansible/group_vars/all.yml`:

- `roomcurve_source_mode`
  - `local` (default): copy the runtime files from the checkout that contains
    `ansible/`. This is the right choice while testing this branch or a local
    fork.
  - `release`: fetch `roomcurve_version` from `roomcurve_repo` on the target.
    Set `roomcurve_version` to a tag or commit that includes
    `server/headless.js`.
- `roomcurve_server_port`: browser port, default `8780`. Any port from `1` to
  `65535` is accepted, including privileged ports such as `80`. For a port
  below `1024`, the role gives the unprivileged `roomcurve` service
  `CAP_NET_BIND_SERVICE` and disables its `PrivateTmp`/`ProtectSystem`
  sandboxing (which would otherwise strip the capability on systems without
  `systemd-logind`, such as DietPi).
- `roomcurve_server_key`: optional fixed secret code. Leave empty and
  RoomCurve will generate a stable code in `server.json`. If set, use at least
  8 URL-safe characters and keep it in an Ansible Vault file.
- `roomcurve_user`, `roomcurve_home`, `roomcurve_install_dir`,
  `roomcurve_data_dir`: identity and paths.

Role defaults also contain the pinned CamillaDSP version and checksums. If you
change `roomcurve_camilladsp_version`, update the checksum map for `amd64` and
`aarch64`.

From the repository root, `npm run test:os` (or `node test/roomcurve-os.js`)
exercises the S/PDIF watcher's mode detection and FFmpeg command construction.
`ansible-lint ansible/site.yml ansible/spdif.yml ansible/receivers.yml` and
`--syntax-check` are also useful before opening a change. With `uvx`:

```bash
uvx --from ansible-lint ansible-lint ansible/site.yml ansible/spdif.yml ansible/receivers.yml
uvx --from 'ansible-core>=2.19' ansible-playbook -i ansible/inventory/hosts.ini ansible/receivers.yml --syntax-check
```

## Getting the browser URL

On the target:

```bash
sudo roomcurve-url
```

The helper reads `/var/lib/roomcurve/server.json` and prints the LAN URLs with
the secret code. Open one from a phone or another home-network computer.

Useful commands on the target:

```bash
# service state and logs
UID_ROOMCURVE="$(id -u roomcurve)"
sudo -u roomcurve env XDG_RUNTIME_DIR="/run/user/$UID_ROOMCURVE" systemctl --user status roomcurve-server
sudo journalctl _SYSTEMD_USER_UNIT=roomcurve-server.service -f

# RoomCurve's own logs
sudo ls -lt /var/lib/roomcurve/registro/
```

## Updating and rollback

- Local mode: pull/checkout the desired RoomCurve commit on the controller and
  rerun `ansible/site.yml`. Runtime files are copied and the service is
  restarted; `/var/lib/roomcurve` is preserved.
- Release mode: change `roomcurve_version`, rerun the playbook. Roll back by
  returning to the previous version and rerunning.

The helper scripts and service configuration are managed by Ansible. Do not
edit `/etc/systemd/user/roomcurve-server.service` by hand; change the template
and rerun the playbook.

To migrate an existing manual RoomCurve Server installation, stop its old
service, copy the contents of its data directory (usually
`~/.config/RoomCurve`) into `/var/lib/roomcurve`, fix ownership to
`roomcurve:roomcurve`, then run `site.yml`.

## Optional: Bluetooth, AirPlay 2 and Spotify Connect receivers

`ansible/receivers.yml` adds network audio receivers that publish into the
RoomCurve PipeWire/Pulse sink. RoomCurve and CamillaDSP then apply room
correction and send audio to the selected output. Run `site.yml` first, and
start the correction in the RoomCurve web UI so the `roomcurve` sink exists.

```bash
# Install all three receivers
ansible-playbook -i ansible/inventory/hosts.ini ansible/receivers.yml

# Or choose one/more with tags
ansible-playbook -i ansible/inventory/hosts.ini ansible/receivers.yml --tags bluetooth
ansible-playbook -i ansible/inventory/hosts.ini ansible/receivers.yml --tags airplay
ansible-playbook -i ansible/inventory/hosts.ini ansible/receivers.yml --tags spotify
```

Set the advertised name in `group_vars/all.yml` (shared default, with optional
per-service overrides):

```yaml
roomcurve_receiver_name: "Living Room"
roomcurve_bluetooth_adapter: "hci0"
# roomcurve_airplay_name: "Living Room"
# roomcurve_spotify_name: "Living Room"
# roomcurve_bluetooth_name: "Living Room"
```

What each role installs:

- **Bluetooth receiver (`--tags bluetooth`, experimental)** — BlueZ, BlueALSA and a
  `roomcurve-bluetooth` systemd user service running `bluealsa-aplay` as an
  A2DP sink. The BlueALSA daemon is configured as an A2DP sink only. Pairing
  is opt-in: by default the adapter is not discoverable or pairable and the
  pairing agent is stopped. The RoomCurve web UI (RoomCurve OS sets
  `ROOMCURVE_OS=1`, exposed as `window.__RC_BOOT.roomcurveOs`) shows a
  **Bluetooth · pairing mode** box where pairing can be turned on for 120
  seconds: it switches off by itself, and it is always off after a restart.
  There is no "always on" setting. While pairing is on, a Just Works pairing
  agent accepts devices;
  discoverability is turned off while a device is connected and back on when
  it disconnects (only while pairing is on). The server talks to a root
  daemon, `roomcurve-bluetooth-pairing.service`, over a local socket. On
  DietPi boards with
  onboard UNISOC/Spreadtrum Bluetooth (Orange Pi Zero 2W, Zero 3 and similar),
  the role runs DietPi's hardware setup to enable Bluetooth, installs
  `sprd-bluetooth`, loads `sprdbt_tty`, and unblocks the HCI rfkill switch. 
  **USB Bluetooth adapters have not been tested yet.** Only the built-in
  Bluetooth of an Orange Pi Zero 2W and of an Intel Celeron mini PC has been
  tried, by its author Jordan Koehn. The code below for USB adapters is there, but do not
  count on it until someone confirms it on real hardware.
  If a USB Bluetooth controller is already attached, the role leaves DietPi's
  onboard controller disabled and uses the USB controller instead. Set
  `roomcurve_bluetooth_prefer_usb: false` to force the onboard controller on
  even when a USB dongle is present. The default adapter is `hci0`; set
  `roomcurve_bluetooth_adapter` if the desired controller enumerates under a
  different name. If no adapter is present yet, provisioning warns and leaves
  the pairing agent enabled but stopped until the next run. The
  `roomcurve-bluetooth-pairing.service` daemon unblocks and powers on the
  adapter at boot without enabling pairing.
- **AirPlay 2 receiver (`--tags airplay`)** — Builds Shairport Sync 4.3.2 with
  AirPlay 2 and PulseAudio support, NQPTP 1.2.4 and the Apple ALAC decoder from
  pinned sources, then runs Shairport Sync as the `roomcurve-airplay` user
  service with output routed to the `roomcurve` sink. NQPTP runs as a system
  service. The Debian `shairport-sync` package is classic AirPlay only, which
  is why this role builds the AirPlay 2 version. Build tools stay installed on
  the target; the first run takes a few minutes on a Raspberry Pi.
- **Spotify Connect receiver (`--tags spotify`)** — Adds the official
  Raspotify apt repository and installs its `raspotify`/librespot package. The
  package's system-wide service is masked, and librespot runs as the
  `roomcurve-spotify` user service with the PulseAudio backend targeting the
  `roomcurve` sink (`LIBRESPOT_DEVICE` and `PULSE_SINK`). Spotify Premium is
  required by librespot. The
  displayed name is `roomcurve_spotify_name` (defaults to
  `roomcurve_receiver_name`). Settings live in `/etc/roomcurve/spotify.env`.
  Some Spotify accounts cannot play through librespot because Spotify refuses
  the legacy audio key; see the troubleshooting entry below and
  [librespot issue #1649](https://github.com/librespot-org/librespot/issues/1649).

All three receivers expose their service on the home network, so keep the
server off the public internet. Bluetooth pairing has no PIN while pairing
mode is on, which is convenient on a trusted home network but not suitable
for shared networks.

Separate receiver add-ons can also be added to RoomCurve OS from their own
repositories: they publish audio into the `roomcurve` sink and write a small
JSON state file under `<roomcurve_data_dir>/receivers/` so RoomCurve shows a
generic **Ricevitori aggiuntivi / Receiver add-ons** box (for example with a TV
pairing code). No add-on specific code is needed in RoomCurve. See
[`RECEIVER-ADDONS.md`](RECEIVER-ADDONS.md).

BlueZ pairing and trust are separate. While pairing mode is on, the Just
Works agent accepts pairing requests and a small
`roomcurve-bluetooth-trust.service` D-Bus client marks newly paired devices
trusted, so phones can reconnect and use their audio profiles without manual
`bluetoothctl trust` or polling. Devices paired that way stay trusted after
pairing mode is turned off; nothing is paired or trusted while pairing mode
is off. Because this trusts anything that pairs during pairing mode, keep the
server on a trusted home network.

Useful checks on the target:

```bash
UID_ROOMCURVE="$(id -u roomcurve)"
for svc in roomcurve-bluetooth roomcurve-airplay roomcurve-spotify; do
  sudo -u roomcurve env XDG_RUNTIME_DIR="/run/user/$UID_ROOMCURVE" \
    systemctl --user status "$svc" --no-pager
done
sudo journalctl _SYSTEMD_USER_UNIT=roomcurve-airplay.service -f
sudo journalctl _SYSTEMD_UNIT=nqptp.service -f
sudo journalctl _SYSTEMD_UNIT=bluealsa.service -f
sudo journalctl _SYSTEMD_UNIT=roomcurve-bluetooth-pairing.service -f
```

If a receiver starts before RoomCurve has created its sink, start correction
in the web UI; the services reconnect or restart automatically.

## Optional: iPod car audio output (iAP)

**Experimental and off by default. Not tried on a real device by the RoomCurve project.** It exists only if you run this playbook yourself.

`ansible/ipod.yml` adds an ipod compatible output for stereos and car head units 
that only accept Apple devices on their USB port (for example a 2008-2013 Infiniti
G37). The Pi emulates an iPod over its USB OTG port and plays RoomCurve's corrected
audio into USB audio input. Typical use case is to be paired the Bluetooth receiver
(apply `receivers.yml --tags bluetooth`), and the stereo's play/pause/next/prev and
now-playing display control that phone.

```bash
ansible-playbook -i ansible/inventory/hosts.ini ansible/ipod.yml
```

Requirements:

- a USB OTG/peripheral port (a USB device controller in `/sys/class/udc`).
  On an Orange Pi Zero 2W that is USB0, the USB-C connector next to the
  antenna (USB1 and the expansion-board USB-A ports are host-only);
- kernel headers for the running kernel (e.g. `linux-headers-current-sunxi64`
  on Armbian/DietPi) so the `ipod-gadget` modules can be built;
- Audio input. Such as a RoomCurve's bluetooth receiver.

`roomcurve_ipod_gadget_high_speed` in `group_vars/all.yml` controls the
`g_ipod_gadget` `high_speed` option: `true` = high speed (`USB_SPEED_HIGH`),
`false` = full speed (`USB_SPEED_FULL`), `null` (default) = auto-detect from
the UDC.

Useful checks on the target:

```bash
sudo systemctl status roomcurve-ipod
sudo journalctl -u roomcurve-ipod -f
cat /sys/class/udc/*/state     # "configured" once the car is attached
aplay -l                       # card iPodUSB
```

See [IPOD.md](IPOD.md) for how it works (iAP conversation, phone control,
audio routing) and the quirks of the car head units it targets.

## Optional: USB Toslink input/output bridge (CM6206/CM106-class)

`ansible/spdif.yml` adds the optional watcher that captures Dolby Digital
(AC-3) or stereo PCM from a USB Toslink DAC (CM6206/CM106-class) Toslink
input, decodes/maps it to 8-channel 48 kHz PCM and publishes it to RoomCurve's
`roomcurve` virtual sink. RoomCurve and its CamillaDSP process then apply room
correction and send audio to the selected output (analog or Toslink).
RoomCurve can also encode 5.1 as AC-3 over the USB Toslink DAC output when the
experimental encoded-output option is enabled on Linux. Run `site.yml` first.

This is for a USB Toslink DAC (such as a CM6206/CM106 blue-box adapter) that provides both Toslink input and the output device:

```text
Toslink input -> ALSA arecord -> watcher/FFmpeg -> PipeWire sink "roomcurve"
    -> CamillaDSP (owned by RoomCurve) -> PipeWire playback -> analog or Toslink output
```

The watcher reads the S/PDIF capture device directly through ALSA so raw
IEC 61937 AC-3 is not altered by PipeWire's graph. PipeWire keeps ownership
of the same card's playback side. `spdif.yml` installs a WirePlumber rule that
hides the card's capture node from PipeWire; disable it with
`roomcurve_spdif_manage_wireplumber: false` if you use a different capture
arrangement.

Before applying it, inspect the devices on the target:

```bash
arecord -l                 # find the USB Toslink DAC capture card id
pactl list short sources   # show the PipeWire source name to hide
```

Adjust these variables if needed:

```yaml
roomcurve_spdif_capture_device: "hw:CARD=Device,DEV=0"
roomcurve_spdif_source_match: "~alsa_input.*(C-Media|CM6202|CM6206|CM106|USB_Audio_Device|USB_Sound_Device).*"
roomcurve_spdif_sink: roomcurve
roomcurve_spdif_manage_udev: true
roomcurve_spdif_usb_vendor_id: "0d8c"
roomcurve_spdif_usb_product_id: "0102"
```

The capture format is fixed to 48 kHz S16_LE stereo, which covers AC-3
(always 48 kHz) and 48 kHz PCM input. Other PCM sample rates are not supported
by this version of the watcher.

Apply and inspect:

```bash
ansible-playbook -i ansible/inventory/hosts.ini ansible/spdif.yml
```

On the target:

```bash
UID_ROOMCURVE="$(id -u roomcurve)"
sudo -u roomcurve env XDG_RUNTIME_DIR="/run/user/$UID_ROOMCURVE" systemctl --user status roomcurve-spdif-watcher
sudo journalctl _SYSTEMD_USER_UNIT=roomcurve-spdif-watcher.service -f
```

Start the correction in the RoomCurve web UI first: it creates the
`roomcurve` sink. The watcher starts at boot and retries FFmpeg until that sink
exists, then detects AC-3 versus PCM and switches automatically without
touching CamillaDSP's configuration. PCM 2.0 is sent to FL/FR only; AC-3 5.1
is decoded to FL/FR/FC/LFE plus the side pair, leaving RoomCurve to apply its
own layout/upmix logic.

On Linux, RoomCurve's experimental encoded-output option can send corrected
5.1 as Dolby Digital (AC-3) over Toslink using ALSA's `a52` plugin (package
`libasound2-plugins`). Standard ALSA IEC958 cards use the generic profile;
C-Media CM6206/CM106-class adapters additionally use the HID controlling S/PDIF routing
and the non-audio flag. The `roomcurve_base` role installs the hidraw permission
for the configured USB IDs (`roomcurve_bitstream_hid_usb_ids`), and RoomCurve
temporarily releases the card from PipeWire while optical PCM or AC-3 output is
active. The experimental option also includes an automatic stereo PCM / 5.1
AC-3 mode; read the card warning for adapters (such as PCM2704) that may only
pass stereo PCM over their optical output. The watcher's udev vendor/product
list and IEC958 capture mixer controls are configurable through
`roomcurve_spdif_extra_usb_ids` and `roomcurve_spdif_capture_controls`.
See [`../TOSLINK-INPUT-OUTPUT.md`](../TOSLINK-INPUT-OUTPUT.md) for the signal
path, card profiles and automatic-mode details.

## Known limits and troubleshooting

- **Measure with the microphone connected to the machine:** it is the first in
  the list, and the test sounds leave from the machine too. The microphone of
  the phone or tablet can still be chosen, but on a LAN the browser usually
  requires HTTPS or localhost for it. RoomCurve Server's
  built-in code and private-network checks protect the UI; do not forward the
  port to the internet.
- **No `pactl` / no audio:** check that the user units are running:
  ```bash
  UID_ROOMCURVE="$(id -u roomcurve)"
  sudo -u roomcurve env XDG_RUNTIME_DIR="/run/user/$UID_ROOMCURVE" systemctl --user status pipewire pipewire-pulse wireplumber
  sudo -u roomcurve env XDG_RUNTIME_DIR="/run/user/$UID_ROOMCURVE" pactl info
  ```
  Confirm the `roomcurve` user is in the `audio` group and that the USB device
  is visible in `aplay -l` / `arecord -l`.
- **OS check fails on a derivative:** only set
  `roomcurve_skip_os_check: true` when the base really is Debian 13.
- **USB Toslink DAC capture is busy:** the watcher needs the capture node hidden from
  PipeWire. Check `pactl list short sources` and update
  `roomcurve_spdif_source_match`, then rerun `spdif.yml`.
- **No sink when the watcher or receiver starts:** the sink is created when
  correction starts in RoomCurve. Start correction; the services will connect
  on the next retry or restart.
- **`loginctl enable-linger` fails on DietPi:** DietPi masks
  `systemd-logind` and does not install `libpam-systemd`. The base role detects
  the failed linger call and falls back to a normal system unit,
  `roomcurve-user-manager.service`, plus a per-UID `user@<uid>.service`
  drop-in that starts the user manager without PAM at boot. Check with
  `systemctl is-active roomcurve-user-manager.service user@<uid>.service`.
- **Warnings about `sftp`/`scp` transfer mechanisms on DietPi or Dropbear:**
  Dropbear is supported by Ansible; the warning means the target has no SFTP
  server or `scp` binary, so Ansible falls back to piping files over SSH.
  Install `openssh-sftp-server` on the target (this does not replace Dropbear),
  or skip the fallback warnings with:
  ```ini
  [roomcurve_os:vars]
  ansible_ssh_transfer_method=piped
  ```
- **Bluetooth receiver is not active:** check that the adapter exists under
  `/sys/class/bluetooth/` (default `hci0`) and that `bluetooth.service` is
  active. On DietPi Orange Pi Zero 2W/Zero 3 boards also check
  `sprd-bluetooth.service`, `/etc/modules-load.d/dietpi-enable_bluetooth.conf`
  and `bluetoothctl show` (the controller should be `Powered: yes` and not
  `off-blocked`). Run `sudo /usr/local/bin/roomcurve-bluetooth-prepare hci0`
  to unblock and power it on. On Raspberry Pi boards the internal Bluetooth
  chipset is often unreliable for audio. USB adapters are untested so far.
- **Bluetooth pairing box is missing in the web UI:** it only appears on
  RoomCurve OS (`ROOMCURVE_OS=1`, set by the RoomCurve Server systemd unit)
  with the Bluetooth receiver role installed. Check the server log with
  `journalctl --user -u roomcurve-server -f` and the pairing daemon with
  `systemctl status roomcurve-bluetooth-pairing.service`; if pairing does not
  turn off after 120 s, check
  `systemctl list-timers roomcurve-bluetooth-pairing-off.timer`. To reset,
  run `systemctl restart roomcurve-bluetooth-pairing.service`.
- **AirPlay build fails:** the target needs network access to GitHub, the
  build packages listed in the role, and enough CPU/RAM. Check the failed
  `Build and install` task output, then rerun `receivers.yml --tags airplay`.
  Verify the result with `/usr/local/bin/shairport-sync -V`; it should include
  `AirPlay2` and `pa`.
- **iPod output problems:** see the troubleshooting section in [IPOD.md](IPOD.md).
- **Spotify receiver is not active:** verify network access to the Raspotify
  apt repository and Spotify, and check
  `journalctl _SYSTEMD_USER_UNIT=roomcurve-spotify.service -f`. The package's
  system service is intentionally masked; only the RoomCurve user service
  should run.
- **Spotify Connect lists RoomCurve but skips every track:** if the log shows
  `librespot_core::audio_key: error audio key 0 1` followed by
  `Unable to load key ... Service unavailable { audio key error }`, Spotify is
  refusing the audio decryption key for that account. This is a Spotify-side
  eSDK/legacy-key restriction, not a RoomCurve, network, or PulseAudio issue;
  librespot authenticates and loads metadata but cannot decrypt or play the
  tracks. There is currently no librespot configuration workaround. Test with
  another Spotify Premium account; affected accounts can use AirPlay
  to send Spotify audio to RoomCurve instead. See
  [librespot issue #1649](https://github.com/librespot-org/librespot/issues/1649).
- **No sound after updating the app:** check `journalctl` for the user unit
  and `/var/lib/roomcurve/registro/`; rerun the playbook to restore managed
  files.
