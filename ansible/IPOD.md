# iPod car audio output (iAP)

`ansible/ipod.yml` and the `roomcurve_ipod` role turn a RoomCurve OS device
into an iPod for stereos and car head units that accept Apple devices on
their USB port (ex. 2008-2013 Infiniti G37). The Pi emulates the iPod over its USB
OTG port: the car sees an iPod USB interface (UAC1 audio + HID) and a
virtual library, while an input such as a phone paired over Bluetooth is the real audio
source. The head unit's controls drive the phone, and its now-playing display
shows the phone's track (on supported inputs, bluetooth).

This file describes how it works and the head-unit quirks that shaped it.
Installation instructions are in [README.md](README.md).

## Hardware and software layout

- **USB OTG port (UDC)**. On an Orange Pi Zero 2W the gadget port is USB0,
  the USB-C connector next to the antenna (USB1 and the expansion-board USB-A
  ports are host-only). The role checks for a USB device controller
  (`/sys/class/udc`), the configfs gadget stack (`libcomposite`), a UDC that
  supports high speed, and that `g_ipod` ends up bound to the UDC (the port is
  in device/gadget mode). It fails the playbook otherwise.
  USB0 is a single device controller: it can present either the iPod gadget or
  the USB audio input gadget (`ansible/usb-input.yml`), not both at once.
  Running `ipod.yml` stops and disables `roomcurve-usb-input.service`; after
  both are installed, `sudo roomcurve-usb-mode ipod|input|status` switches the
  port without rerunning Ansible. In gadget mode the host powers the Orange
  Pi Zero 2W through USB0. A car head unit normally supplies enough power, so
  connecting USB0 directly to the car is fine. For a low-power host such as a
  phone or TV box, use a **USB-C power/data splitter on USB0** to power the Pi
  separately and avoid draining or browning out the host. Powering the Pi
  through USB1 while a host is connected to USB0 prevented USB0 enumeration
  in testing.
- **Kernel modules** (`g_ipod_hid`, `g_ipod_audio`, `g_ipod_gadget`). They
  come from the [ipod-gadget](https://github.com/oandrew/ipod-gadget)
  project. The role clones `roomcurve_ipod_gadget_repo` at `roomcurve_ipod_gadget_version`
  (default: the roomcurve fork (until fixes and improvements merged upstream), builds them against
  the running kernel and installs them in `/lib/modules/<kernel>/extra` (and
  `/usr/local/lib/roomcurve-ipod` for the daemon's insmod fallback).
  When the pinned commit changes the role unloads the three modules and
  restarts the service so the new `.ko` files are used (restarting the daemon
  alone does not unload kernel modules).
- **`roomcurve-ipod` daemon** (`/usr/local/bin/roomcurve-ipod`, systemd unit
  `roomcurve-ipod.service`, enabled in `sysinit.target`, logging to
  `/var/log/roomcurve-ipod.log`). It is the iAP device side and the phone
  bridge (see below). It opens `/dev/iap0`, which activates the gadget; the
  gadget is deregistered when the device is closed.
- **ALSA card `iPodUSB`** created by the kernel module; PipeWire exposes it as
  the sink `alsa_output.platform-snd_usb_ipod.stereo-fallback`.
- **CamillaDSP routing**. While the car is active the daemon moves
  CamillaDSP's playback stream to the iPodUSB sink and keeps it at 100%
  volume.

## iAP conversation

The gadget advertises Apple VID `0x05ac`, PID `0x1297` and two interfaces:
UAC1 isochronous audio IN (192-byte full-speed endpoint) and a HID interface
carrying iAP packets. iAP rides the HID reports: host→device via `SET_REPORT`
(report IDs 5–9) and device→host via interrupt IN reports (IDs 1–4); each
report holds `[link_control][payload]`; packets start with `0x55`, followed by
`[lingo][cmd][payload][checksum]` (`checksum` excludes the `0x55`; lingo
`0x04` commands are 2 bytes, others 1). The G37 never enables transactions
(`StartIDPS`), so packets have no transaction id.

The car runs the conversation on connect and the daemon answers:

- **General (0x00)**: `IdentifyDeviceLingoes`, `RequestAuthenticationInfo`
  and the certificate/signature exchange (`0x14`–`0x19`), `RequestLingoProtocolVersion`,
  `SetEventNotification`, `GetSupportedEventNotification`, `GetAccessoryInfo`.
- **Extended Interface (0x04)**: `RequestIPodName`, database queries
  (`GetNumberCategorizedDBRecords`, `RetrieveCategorizedDatabaseRecords`,
  playlists/artists/albums), `GetPlayStatus`, `GetCurrentPlayingTrackIndex`,
  `GetIndexedPlayingTrackTitle/Artist/Album`, `GetIndexedPlayingTrackInfo`
  (TrackCapsInfo), `GetNumPlayingTracks` (a large virtual playlist),
  `SetDisplayImage` (the car sends 7 cover images), display image limits,
  shuffle/repeat, `SetPlayStatusChangeNotification`, `PlayCurrentSelection`
  and `PlayControl`.
- **Digital Audio (0x0A)**: `RetAccSampleRateCaps` (48000; the car
  advertises 32000/44100/48000, the daemon picks 48000) and
  `TrackNewAudioAttributes`.

Notifications to the car (`PlayStatusChangeNotification`, 0x04 0x27):

- **Global (play) state**: `PlaybackStatusExtended` event `0x06`, state
  `0x0A` playing / `0x0B` paused / `0x02` stopped. The `0x00` event is
  `PlaybackStopped` in the spec; sending the non-standard `0x00` + state form
  made the G37 drop its now-playing screen when pausing on the phone instead
  of showing paused.
- **Track changes**: `TrackIndex` event `0x01` with an **incrementing** index
  (testing on G37 ignored repeated index `0`). The car then re-queries the title,
  artist and album for that index, which the daemon answers with the current
  track for any index (the virtual library has a single "track").
- **Phone connect/disconnect**: a phone (re)connecting or disconnecting is
  treated like a track change — the metadata is reset, and a fresh
  `TrackIndex` is sent so the car re-queries: the placeholder ("RoomCurve")
  when the phone goes away, the new phone's track when it appears (even if
  it is playing the same title as the previous phone).
- **Position**: event `0x04` + u32 milliseconds every 500 ms while playing,
  which drives the on-screen playback timer.
- **Next/Previous**: after a PlayControl next/prev (or a phone-side track
  change) the car re-queries the track title/artist/album immediately,
  before the phone (AVRCP) has reported the new track. Those replies (title,
  artist, album, TrackCapsInfo) are deferred for up to 2.5 s until the phone
  reports the new track, then flushed, so the display refreshes with fresh
  metadata.
- **Playback start**: on `PlayCurrentSelection` / `PlayControl` play the
  daemon sends `TrackNewAudioAttributes` (48000) to (re)open the car's USB
  audio stream. The car opens its audio interface during enumeration but
  only pulls isochronous audio once the stream format is announced.
- **Auto-start**: if the phone is already playing when the gadget comes up
  (car started while music was playing), the daemon adopts the phone's state
  on its first poll and sends `TrackNewAudioAttributes` on the first
  play-status / notification-subscription queries, so the car starts the
  USB audio stream on its own without a play/pause press. If the phone is
  paused at start, the car shows paused with the current track.

## Phone bridge (AVRCP via BlueZ)

The phone (paired over Bluetooth through the Bluetooth receiver role,
`receivers.yml --tags bluetooth`) is the real source of audio and metadata.
The daemon's `Phone` helper talks to BlueZ's `org.bluez.MediaPlayer1` over
D-Bus using `busctl` (no extra Python D-Bus dependency):

- it polls `Status`, `Position` and `Track` (title, artist, album, duration)
  about twice a second and mirrors external changes (phone paused/resumed,
  track changed) to the car with the notifications above;
- the car's `PlayControl` drives the phone: toggle → pause/play, play, pause,
  stop, next/previous, fast-forward/rewind; `PlayCurrentSelection` → Play;
- track position is dead-reckoned between BlueZ samples while playing.

The phone's state at first poll sets the initial emulated state, so a phone
that is already playing when the car connects starts playback automatically.
Without a phone (Bluetooth role not installed or no device connected) the
daemon still emulates the iPod and plays RoomCurve's audio using a placeholder
track ("RoomCurve"), and head-unit transport controls do nothing.

## Troubleshooting

- **Car sees the iPod but no audio plays:** the head unit only pulls the USB
  audio stream after the daemon sends `TrackNewAudioAttributes` on playback
  start (`PlayCurrentSelection`/`PlayControl`) or when the phone is already
  playing at connect. Check `/var/log/roomcurve-ipod.log` for `<< 04,0028`
  (PlayCurrentSelection) followed by `>> 0a,04 ... 0000ac44`
  (TrackNewAudioAttributes 48000) and for the audio route line
  `playing: moving CamillaDSP stream ... to iPod sink`. Check `dmesg` for
  `ipod_audio_set_alt(1,1)` / `audio start` and that the `iPodUSB` card is in
  `pactl list short sinks` as `alsa_output.platform-snd_usb_ipod.stereo-fallback`.
  If the kernel module build failed, install the headers matching the running
  kernel and rerun `ansible/ipod.yml`. On an Orange Pi Zero 2W the module
  needs `max_speed = USB_SPEED_HIGH` (the MUSB UDC refuses a FULL-speed gadget
  driver with `failed to start g_ipod: -22`); that fix and the audio
  stability fixes are in the roomcurve fork pinned by
  `roomcurve_ipod_gadget_repo` / `roomcurve_ipod_gadget_version`.
- **Gadget does not bind / no `/dev/iap0`:** the module could not be loaded
  or the UDC is busy (another USB gadget is using the port).
  `systemctl status roomcurve-ipod`, `dmesg` for `g_ipod`, `lsmod | grep
  ipod`, `ls /sys/class/udc`.
- **No track metadata / phone controls do nothing:** the Bluetooth receiver
  role (`receivers.yml --tags bluetooth`) must be installed and the phone
  paired and playing media. Check `busctl --system tree org.bluez | grep
  player` for a `MediaPlayer1` object and `org.bluez.MediaPlayer1` properties
  (`Status`, `Track`); without it the daemon falls back to the placeholder
  "RoomCurve" track.
- **Now-playing screen greyed out or missing after a phone-initiated pause:**
  phone-initiated play/pause must be sent as `PlaybackStatusExtended` (0x06),
  not `0x00` (PlaybackStopped) - see the notifications section above.
- **Track display goes blank after the first song change:** the announced
  TrackIndex must increment and the title/artist/album queries for that index
  must be answered with the current track - see the notifications section.
