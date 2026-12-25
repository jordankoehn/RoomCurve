# RoomCurve Server (headless)

Separate package for an always-on Linux mini PC or Raspberry Pi.
The normal RoomCurve desktop app for Windows, Mac and Linux is unchanged.

RoomCurve runs on the mini PC with no monitor. From a phone or another PC
on the same home network, open the browser and control all of RoomCurve.
The measurement microphone stays connected to the mini PC.

## Requirements
- `libasound2-plugins` (Debian, Ubuntu, Raspberry Pi) or `alsa-plugins-pulseaudio` (Fedora): sends every channel to its own speaker.
- Updated Linux, home network, USB audio device.
- RoomCurve for Linux and CamillaDSP 4 installed.
- True 6 output channels for 5.1, true 8 for 7.1.
- First test at low volume.

## systemd (recommended first test)
```bash
mkdir -p ~/.config/systemd/user
cp roomcurve-server.service ~/.config/systemd/user/
# edit ExecStart if RoomCurve is not at /usr/bin/roomcurve
systemctl --user daemon-reload
systemctl --user enable --now roomcurve-server.service
loginctl enable-linger "$USER"
journalctl --user -u roomcurve-server.service -f
```
No monitor is needed, not even the first time: `ROOMCURVE_SERVER=1` turns
browser control on automatically. Stable port and secret code are saved in
`~/.config/RoomCurve/server.json`; open
`http://MINI-PC-ADDRESS:8780/?k=CODE` from your phone. Home network only;
do not forward router ports.

## Docker Compose
`docker-compose.yml` plus `Dockerfile` (CamillaDSP 4 included) are an
expert starting point with host networking and `/dev/snd` access:
`docker compose -f server/docker-compose.yml up --build`. Multichannel USB audio in Docker must be field-tested;
systemd is recommended for the first trial.
Log: `docker logs roomcurve-server`. To use the PC's PulseAudio or PipeWire outputs, uncomment the two
“pulseaudio” lines in `docker-compose.yml`. Docker fixes by Jordan Koehn (jordankoehn): thank you!

## Light mode (plain Node, experimental)
By Jordan Koehn (jordankoehn). No Electron and no virtual display: less memory, quicker start. The full interface runs
in your browser and the server drives CamillaDSP.
```bash
npm run server              # or: node server/headless.js   (Node 20+, pactl, CamillaDSP 4)
docker compose -f server/docker-compose.light.yml up --build
```
systemd unit: `roomcurve-server-light.service`. Same port, code and data as the normal server: run one or the other, not both.
Differences from the normal server:
- one page at a time is in control: if you open RoomCurve on another device, the first page shows “Use it here”, so settings never overwrite each other;
- after a reboot, a CamillaDSP crash or an unplugged device the server restarts the last correction by itself, with no page open. Automatic All Channels detection needs an open page;
- tests and measurements use the audio devices of the browser's device, not the microphone connected to the mini PC
  (for the microphone the browser usually asks for HTTPS or localhost).

If you need the microphone connected to the mini PC, use the normal server above.

## PulseAudio and stereo music
The old PulseAudio (not PipeWire) spreads stereo music to all speakers by itself. To keep it in front add `remixing-use-all-sink-channels = no` to `~/.config/pulse/daemon.conf` and restart.

## RoomCurve OS (optional)
For a dedicated Debian 13 Raspberry Pi, Orange Pi or mini PC there are Ansible
playbooks in [`../ansible/README.md`](../ansible/README.md). They install the
same Node headless server as a systemd user service with PipeWire, plus optional
Bluetooth (experimental, USB adapters not tested), AirPlay 2, Spotify Connect
and YouTube / YouTube Music receivers. The Bluetooth and YouTube pairing panels
only appear on RoomCurve OS (`ROOMCURVE_OS=1`, set by its server service); the
desktop program and a plain server do not change.

## Honest limits
- USB 5.1/7.1 devices must be verified on the real model: channel count,
  order and sample rate differ.
- Measurement microphone stays on the server.
- Unplug/reconnect recovery from 3.16.7/3.16.8 must be verified on the server.
