# RoomCurve OS provisioning (Ansible)

Ansible playbooks that turn an existing 64-bit Debian 13 machine into a
headless RoomCurve Server appliance. They work on Debian 13, Raspberry Pi OS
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

Run the playbook from the RoomCurve checkout on the Ansible controller:

```bash
cd RoomCurve
cp ansible/inventory/hosts.ini.example ansible/inventory/hosts.ini
cp ansible/group_vars/all.yml.example ansible/group_vars/all.yml
# edit both files
ansible-playbook -i ansible/inventory/hosts.ini ansible/site.yml --syntax-check
ansible-playbook -i ansible/inventory/hosts.ini ansible/site.yml --check --diff
ansible-playbook -i ansible/inventory/hosts.ini ansible/site.yml
```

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
- `roomcurve_server_port`: browser port, default `8780`.
- `roomcurve_server_key`: optional fixed secret code. Leave empty and
  RoomCurve will generate a stable code in `server.json`. If set, use at least
  8 URL-safe characters and keep it in an Ansible Vault file.
- `roomcurve_user`, `roomcurve_home`, `roomcurve_install_dir`,
  `roomcurve_data_dir`: identity and paths.

Role defaults also contain the pinned CamillaDSP version and checksums. If you
change `roomcurve_camilladsp_version`, update the checksum map for `amd64` and
`aarch64`.

From the repository root, `npm run test:os` (or `node test/roomcurve-os.js`)
checks the provisioning files and the watcher's FFmpeg command construction.
`ansible-lint ansible/site.yml ansible/spdif.yml` and `--syntax-check` are also
useful before opening a change.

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

## Optional: CM6202 S/PDIF/Toslink input bridge

`ansible/spdif.yml` adds the optional watcher that captures Dolby Digital
(AC-3) or stereo PCM from a CM6202 Toslink input, decodes/maps it to 8-channel
48 kHz PCM and publishes it to RoomCurve's `roomcurve` virtual sink. RoomCurve
and its CamillaDSP process then apply room correction and send audio to the
selected output (analog or Toslink). Run `site.yml` first.

This is for a CM6202 that provides both Toslink input and the output device:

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
arecord -l                 # find the CM6202 capture card id
pactl list short sources   # show the PipeWire source name to hide
```

Adjust these variables if needed:

```yaml
roomcurve_spdif_capture_device: "hw:CARD=Device,DEV=0"
roomcurve_spdif_source_match: "~alsa_input.*(C-Media|CM6202|CM6206|CM106|USB_Audio_Device).*"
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

Toslink output carries stereo PCM only. Use the CM6202 analog outputs when
5.1/7.1 room correction is needed; sending encoded surround out of Toslink
would require an AC-3 encoder after RoomCurve and is not part of this bridge.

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
- **CM6202 capture is busy:** the watcher needs the capture node hidden from
  PipeWire. Check `pactl list short sources` and update
  `roomcurve_spdif_source_match`, then rerun `spdif.yml`.
- **No sink when the watcher starts:** the sink is created when correction
  starts in RoomCurve. Start correction; the watcher will connect on its next
  retry.
- **No sound after updating the app:** check `journalctl` for the user unit
  and `/var/lib/roomcurve/registro/`; rerun the playbook to restore managed
  files.
