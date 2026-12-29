# RoomCurve OS provisioning (Ansible)

Ansible playbooks that turn an existing 64-bit Debian 13 machine into a
headless RoomCurve Server appliance. RoomCurve OS is separate and optional:
the desktop program and the normal server do not change if you do not use it.
They work on Debian 13, Raspberry Pi OS
64-bit and other Debian 13 derivatives on a Raspberry Pi, Orange Pi/Armbian
board or mini PC.

## Ready-to-flash image

**Experimental.** Every release has three images,
free to download without an account.

- **PC, 64-bit**: [RoomCurve-OS-PC.img.xz](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-PC.img.xz) ([checksum](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-PC.img.xz.sha256))
- **PC installer image**: [RoomCurve-OS-PC-Installer.img.xz](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-PC-Installer.img.xz) ([checksum](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-PC-Installer.img.xz.sha256))
- **Raspberry Pi, 64-bit**: [RoomCurve-OS-RaspberryPi.img.xz](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-RaspberryPi.img.xz) ([checksum](https://github.com/orlandinialle12/RoomCurve/releases/latest/download/RoomCurve-OS-RaspberryPi.img.xz.sha256))

The PC direct image is written to the disk that will run RoomCurve. The PC
installer image is written to a USB drive instead: it boots on the PC, lets
you choose the target disk, and installs RoomCurve OS there. The installer
partition can be customized before boot just like the direct image, and adds
`roomcurve-installer.txt` for unattended target selection. See
[PC installer image](#pc-installer-image) below.

Other SBCs supported by Armbian (Orange Pi, Radxa/Rockchip, ODROID, Banana Pi)
can be built locally with the `armbian` image target; they are not published
as release images yet. See [image/DEVELOPERS.md](image/DEVELOPERS.md).

### PC installer image

**Experimental.** The installer is currently published for amd64 PCs only. It
can be booted in UEFI or legacy BIOS mode. Its installer application is not
x86-specific, but arm64 PC images are not built or tested yet.

1. Write `RoomCurve-OS-PC-Installer.img.xz` to a USB drive with Raspberry Pi
   Imager (*Use custom*), balenaEtcher, or `dd`, exactly as for the direct
   image below. **Everything on the USB drive is erased.**
2. Before booting it, open the FAT partition labeled **ROOMCURVE** on the USB
   drive. Edit the same files as for a direct image (`roomcurve.txt`,
   `roomcurve-wifi.txt`, `all.yml`, `all.yml.example`) plus
   `roomcurve-installer.txt`. These settings are copied to the target during
   installation. The installer's `README.txt` explains the options.
3. Boot the PC from the USB drive. The installer shows the available whole
   disks, their capacities, models, stable identifiers, and why unavailable
   disks (including the installer USB) cannot be selected. Choose a disk and
   type `ERASE` to confirm. The installer writes the embedded RoomCurve OS
   image, verifies it by reading it back, copies the settings to the target's
   own `ROOMCURVE` setup partition, and powers off. Remove the USB drive and
   boot the target.
4. The target still has a setup partition after installation, so it can be
   customized before its first boot in the usual way. On first boot the
   settings are applied, the setup partition is removed, and the root
   filesystem expands to use the whole target disk. The installer's
   `roomcurve-installer.txt` and completion marker are not copied to the
   target.

To install without choosing on screen, set **one** option in
`roomcurve-installer.txt` (leave the other empty):

- `ROOMCURVE_INSTALL_DISK=/dev/disk/by-id/...`: the stable identifier of the
  target shown by the installer (a path under `/dev/disk/by-id/` or
  `/dev/disk/by-path/`). Plain kernel names such as `/dev/sda` are refused
  because they can change when other disks are attached.
- `ROOMCURVE_INSTALL_DISK_SIZE=128gb` (**RISKY**): choose the closest eligible
  disk by capacity. Capacities are decimal GB/TB, as on drive labels. The
  tolerance is ±2 GB for requested sizes of 8 GB or less, ±4 GB above 8 GB and
  below 128 GB, and ±16 GB from 128 GB upward. The closest match within the tolerance wins; no
  match, or two equally close disks, stops without writing anything. Another
  disk of a similar size can be erased, so prefer the stable identifier when
  possible.

Automatic installation shows the selected disk and waits through a 10-second
cancellable countdown before erasing it. A valid, verified installation writes
`.roomcurve-installer-done` on the installer USB and powers off; automatic
installation will not run again with that USB until the file is deleted.
Failed or ambiguous automatic installations do not write the marker and never
retry automatically. Disks that are mounted or used by swap, LVM, RAID, or
device-mapper are never selected.

The installer embeds a complete copy of the normal RoomCurve OS image from the
same release; it does not need network access during installation. For the
direct-image steps, boot tests, and development commands, continue below.

### Direct-flash images

1. Write the image to an 8 GB or larger USB stick (PC) or SD card (Raspberry Pi) with Raspberry Pi Imager
   (*Use custom*), balenaEtcher, or `dd`. **Everything on that stick or card is erased.**

   For `dd` on Linux, verify the downloaded checksum, identify the whole-card/whole-stick device (not a partition
   such as `/dev/sdb1` or `/dev/mmcblk0p1`), unmount its partitions, and write the compressed image directly:

   ```bash
   sha256sum -c RoomCurve-OS-RaspberryPi.img.xz.sha256
   lsblk -o NAME,SIZE,MODEL,TRAN
   sudo umount /dev/sdX?* 2>/dev/null || true
   xzcat RoomCurve-OS-RaspberryPi.img.xz | sudo dd of=/dev/sdX bs=4M iflag=fullblock oflag=direct status=progress conv=fsync
   sync
   ```

   Replace `/dev/sdX` with the actual whole device (for example `/dev/sdb` for a USB stick or `/dev/mmcblk0` for an
   SD card) and `RoomCurve-OS-RaspberryPi.img.xz` with the downloaded image filename. With a raw `.img` file, use
   `sudo dd if=RoomCurve-OS-RaspberryPi.img of=/dev/sdX bs=4M status=progress conv=fsync` instead.
2. Before the first boot, open the small FAT partition labelled **ROOMCURVE** (the setup partition) and edit the text
   files there:
   - `roomcurve.txt`: hostname, Ethernet/Wi-Fi, DHCP/static IP and an optional root SSH public key.
   - `roomcurve-wifi.txt`: Wi-Fi SSID and password. Leave it empty to use wired Ethernet (the default).
   - `all.yml`: RoomCurve image settings. The web port is `80`, the web token is empty (a random code is generated
     on first boot) and the advertised receiver name is `RoomCurve`; edit this file to override them (including
     setting a fixed web token and optional AirPlay, Spotify and Bluetooth names) before first boot.
   - `all.yml.example`: the complete reference of all Ansible variables, including optional add-ons not installed in
     the image (such as the iPod output). Copy any values you need into `all.yml`.
   - `README.txt`: the same summary.
   The defaults are wired Ethernet with DHCP, hostname `roomcurve`, SSH disabled, port `80`, and an empty token so
   RoomCurve generates a random code on first boot.
   Ethernet works with built-in and USB adapters; leaving it enabled as a fallback is recommended when adding Wi-Fi.
   With a static IP on Wi-Fi only, set `ROOMCURVE_NET_ETHERNET_ENABLED=0` so the same IP is not applied to both.
   The configured hostname is advertised on the local network as `<hostname>.local` (default `roomcurve.local`);
   for example, setting `ROOMCURVE_HOSTNAME=roomcurve-livingroom` gives `http://roomcurve-livingroom.local`.
   Adding a public key in `roomcurve.txt` enables SSH login as `root` with that key only; without a key SSH stays
   disabled.
3. Connect the USB sound card, the measurement microphone and the **network cable** (or use the configured Wi-Fi),
   then switch the machine on from that stick or card. The settings are applied once on first boot, the setup files
   are copied to `/etc/roomcurve/image-setup/`, and the setup partition is removed so the root filesystem can use
   the whole stick or card.
4. Open `http://<hostname>.local/` from a phone or tablet on the same network (with the default hostname this is
   `http://roomcurve.local/`). During the first 15 minutes after power-on, the bare address redirects automatically to
   the page with the code filled in, from the home network only. The code is random when `roomcurve_server_key` is
   left empty, or the fixed token you set in `all.yml`. The browser stores a cookie for 30 days, so no reboot is
   needed to open it from a new device.
   - If you miss the 15-minute window, switch the machine off and on and open it within 15 minutes again. With SSH
     access, the generated code is also in `/var/lib/roomcurve/server.json` (or run `roomcurve-url`).
   - Once first boot has removed the setup partition, changing the permanent token requires reflashing with the edited
     `all.yml` (or editing the server configuration over SSH). Set the token in `all.yml` on the setup partition before
     first boot if you want to choose it up front.
5. Choose the microphone of the machine, which is the first in the list, and measure as in the program.

| Board | Image | 5.1 correction |
|---|---|---|
| Raspberry Pi 5, 500, CM5 | yes | expected to be easy |
| Raspberry Pi 4, 400, CM4 | yes | estimate: 4–6% of the processor |
| Raspberry Pi 3, 3 B+, CM3 | yes | should be enough |
| Raspberry Pi 3 A+, Zero 2 W | yes | should be enough; needs a USB network adapter |
| Raspberry Pi 2 **v1.2** | yes | probably; the slowest one |
| Raspberry Pi 1, Zero, Zero W, 2 **v1.1** | **no** | 32-bit: the audio engine needed here is not available |

**What has been tested:** the amd64 image on a real amd64 mini PC and the Orange Pi Zero 2W target on real
hardware: USB boot, first-boot setup (hostname, root expansion, setup-partition removal), Ethernet and Wi-Fi, SSH
disabled without a key, Bluetooth/AirPlay/Spotify receivers, and audio output with CamillaDSP correction all work.
The PC image also starts in a virtual machine (UEFI and BIOS, also with 512 MB of memory), the Raspberry Pi image
reaches first boot on an emulated ARM machine with a generic kernel, and simulated-room measurement works.
The amd64 installer image has been tested in QEMU in UEFI and BIOS mode: manual selection, automatic selection by
stable disk identifier and by size with decoy disks, refusal of equal size matches, completion-marker protection,
and first boot of the installed target; it has not yet been tested on physical PC hardware. **What has
not:** a real measurement microphone, a real Raspberry Pi, listening; 5.1 needs a USB sound card with at least 6
outputs that works without its own driver.

The official image updates the **RoomCurve program** automatically (the OS image, kernel and CamillaDSP are still
replaced by writing a new image and restoring the configuration). Automatic updates wait for 30 minutes without audio
playing, check every 12 hours and never interrupt playback; updates can also be controlled in Options. The image has
no password account and keeps SSH disabled unless a public key is provided on the setup partition. Bluetooth pairing
is off until you ask for it.

*In breve: scrivi l'immagine su una chiavetta (PC) o scheda SD (Raspberry) da almeno 8 GB, che viene cancellata; collega
scheda audio USB, microfono e cavo di rete; accendi ed entro 15 minuti apri `http://<hostname>.local` (predefinito
`roomcurve.local`) dal telefono. Sperimentale: provata su mini PC amd64 e Orange Pi Zero 2W, non ancora su un Raspberry vero; il microfono
di misura reale non è ancora stato provato.*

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

There are two example files:

- `ansible/group_vars/all.yml.example`: complete reference of all settings,
  including optional add-ons such as `ansible/ipod.yml`. Copy it to
  `ansible/group_vars/all.yml` when provisioning directly with Ansible.
- `ansible/group_vars/all.yml.roomcurveos.example`: only the settings baked
  into and shipped with the ready-to-flash RoomCurve OS image. The image build
  provisions with this file and places a copy as `all.yml` on the `ROOMCURVE`
  setup partition for first-boot overrides of the web port/key and receiver
  names. `all.yml.example` is also shipped there as the complete reference.

The main settings live in `ansible/group_vars/all.yml`:

- `roomcurve_source_mode`
  - `local` (default): copy the runtime files from the checkout that contains
    `ansible/`. This is the right choice while testing this branch or a local
    fork.
  - `release`: fetch `roomcurve_version` from `roomcurve_repo` on the target.
    Set `roomcurve_version` to a tag or commit that includes
    `server/headless.js`.
- `roomcurve_server_port`: browser port, default `80` in both example files
  (the role itself also accepts any port from `1` to `65535`). For a port
  below `1024`, the role gives the unprivileged `roomcurve` service
  `CAP_NET_BIND_SERVICE` and disables its `PrivateTmp`/`ProtectSystem`
  sandboxing (which would otherwise strip the capability on systems without
  `systemd-logind`, such as DietPi).
- `roomcurve_server_key`: web token (secret code). Both examples leave it
  empty so RoomCurve generates a random code and saves it in `server.json` on
  first boot. If set, use at least 8 URL-safe characters and keep it in an
  Ansible Vault file when using Ansible directly. On a downloaded image, edit
  `all.yml` on the `ROOMCURVE` setup partition before the first boot to choose
  the code up front.
- `roomcurve_user`, `roomcurve_home`, `roomcurve_install_dir`,
  `roomcurve_data_dir`: identity and paths.

Role defaults also contain the pinned CamillaDSP version and checksums. If you
change `roomcurve_camilladsp_version`, update the checksum map for `amd64` and
`aarch64`.

From the repository root, `npm run test:os` (or `node test/roomcurve-os.js`)
checks the provisioning files, and `npm run test:os-update` checks signed
manifests, the 30-minute idle gate, trial activation, rollback and interrupted
boot recovery.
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

## Updating RoomCurve and its OS

RoomCurve OS has its own update controls in **Options → Updates** (Italian:
**Opzioni → Aggiornamenti**):

- Automatic updates check every 12 hours. When a new version is available, a
  small icon appears next to the version in the left panel. Click it to open
  Options.
- An automatic update installs only after **30 continuous minutes without
  audio playing**. It prepares the new version in the background and never
  interrupts music, films, measurements or test signals.
- **Update now** installs as soon as playback is stopped; it does not wait 30
  minutes. **Check for updates** works even when automatic updates are off.
- Automatic updates are **on** by default on the downloadable image and on
  release installations. A local installation starts with them **off**; turn
  them on in Options if you want that machine to follow remote releases.
  Changing the setting in Options is preserved when Ansible is run again in the
  same mode.
- Settings, measurements and calibrations are kept. The previous version stays
  available automatically if a new version does not start.

These updates replace only the RoomCurve program. The OS image, kernel,
CamillaDSP and other system packages are still updated by writing a new image
or by an administrator rerunning the playbook. In local mode, pull/checkout
the desired RoomCurve commit and rerun `ansible/site.yml`; in release mode,
change `roomcurve_version` and rerun it. `/var/lib/roomcurve` is preserved.

The helper scripts and service configuration are managed by Ansible. Do not
edit `/etc/systemd/user/roomcurve-server.service` or
`/etc/systemd/system/roomcurve-updater.service` by hand; change the templates
and rerun the playbook.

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
per-service overrides). On a downloaded RoomCurve OS image, set the same keys in
`all.yml` on the setup partition before first boot:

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
