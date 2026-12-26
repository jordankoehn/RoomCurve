# RoomCurve OS provisioning (Ansible)

Ansible playbooks that turn an existing 64-bit Debian 13 machine into a
headless RoomCurve Server appliance. RoomCurve OS is separate and optional:
the desktop program and the normal server do not change if you do not use it.
They work on Debian 13, Raspberry Pi OS
64-bit and other Debian 13 derivatives on a Raspberry Pi, Orange Pi/Armbian
board or mini PC.

The playbooks configure the machine; they do not build or flash an OS image.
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
checks the provisioning files.
`ansible-lint ansible/site.yml ansible/receivers.yml` and
`--syntax-check` are also useful before opening a change. With `uvx`:

```bash
uvx --from ansible-lint ansible-lint ansible/site.yml ansible/receivers.yml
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
- power: a car head unit normally powers the Pi through USB0 directly; if
  using a low-power host such as a phone or TV box, use a USB-C power/data
  splitter on USB0 to power the Pi separately (do not power the Pi through
  USB1 while USB0 is the gadget port);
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

The iPod output uses the board's single USB device controller (USB0 on an
Orange Pi Zero 2W), so it cannot run at the same time as the USB audio input
below. Running `ipod.yml` stops and disables the USB input if it is installed.

## Optional: USB audio input (USB DAC on USB0)

`ansible/usb-input.yml` turns the USB OTG port into a **USB audio input**:
the Pi presents itself to a phone or computer as a 48 kHz, 16-bit stereo USB
Audio Class 1 DAC. Audio the host plays goes into the gadget's capture source,
is forwarded to RoomCurve's virtual `roomcurve` sink, corrected by CamillaDSP,
and leaves through the normal RoomCurve output device on another port (for
example the USB DAC on USB1). It is a *receiver*, not an iPod output: the car
still appears as a normal audio output device, not as an iPod.

```bash
ansible-playbook -i ansible/inventory/hosts.ini ansible/usb-input.yml
```

Requirements:

- a USB OTG/peripheral port (a USB device controller in `/sys/class/udc`), on
  an Orange Pi Zero 2W USB0, the USB-C connector next to the antenna;
- the configfs gadget stack and UAC1 function (`libcomposite`, `usb_f_uac1`).

On an Orange Pi Zero 2W, the host normally powers the Pi through USB0. A car
head unit usually supplies enough power, so connecting USB0 directly to the
car is fine. When connecting USB0 to a low-power host such as a phone or a TV
box, **use a USB-C power/data splitter on USB0** to power the Pi separately
from the host: the splitter injects 5V into USB0 while passing the USB data
lines to the host, avoiding draining the host or browning out the Pi. Do not
power the Pi through USB1 while a host is connected to USB0; that prevented
the USB0 gadget from enumerating in testing.

On the phone, set **USB Preferences → USB controlled by → Connected device**
(this is Android's host mode; the option "This device" is device mode and
will not enumerate the Pi as a USB DAC). The Pi appears as a USB audio output
named **RoomCurve USB Input**.

The iPod output and the USB audio input share the same single USB device
controller and are mutually exclusive. `usb-input.yml` stops and disables
`roomcurve-ipod.service` and unloads the `g_ipod` modules; `ipod.yml` stops and
disables `roomcurve-usb-input.service`. If both roles are installed, switch
modes on the target without rerunning Ansible:

```bash
sudo roomcurve-usb-mode input   # USB0 = USB audio input (USB DAC)
sudo roomcurve-usb-mode ipod    # USB0 = iPod output
sudo roomcurve-usb-mode status
```

Useful checks on the target:

```bash
sudo systemctl status roomcurve-usb-input
sudo journalctl -u roomcurve-usb-input -f
sudo cat /var/log/roomcurve-usb-input.log
cat /sys/class/udc/*/state     # "configured" once the phone/computer is attached
arecord -l                     # capture device UAC1Gadget
sudo -u roomcurve env XDG_RUNTIME_DIR=/run/user/$(id -u roomcurve) pactl list short sources
```

## Known limits and troubleshooting

- **Browser measurements still use the browser's audio devices.** On a LAN,
  microphone access usually requires HTTPS or localhost. RoomCurve Server's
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
- **No sink when a receiver starts:** the sink is created when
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
- **USB audio input problems:** verify the port is USB0, the phone is in
  host mode (`USB controlled by: Connected device`), and the Pi has enough
  power — use a USB-C power/data splitter on USB0 for a phone or TV box, and
  do not power the Pi through USB1 while USB0 is connected to a host (see the
  note above), then check
  `cat /sys/class/udc/*/state` is `configured` and
  `cat /sys/class/udc/*/function` is `roomcurve_usb`. If the UDC is busy or
  the gadget is not bound, another gadget (usually the iPod output) may still
  own USB0: run `sudo roomcurve-usb-mode status`, stop the conflicting service,
  and unload `g_ipod_gadget g_ipod_audio g_ipod_hid`. The audio route to
  RoomCurve needs the `roomcurve` sink, so start correction in the web UI; the
  input daemon waits for the sink and connects when it appears. Check
  `/var/log/roomcurve-usb-input.log` for `capture pipeline started`.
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
