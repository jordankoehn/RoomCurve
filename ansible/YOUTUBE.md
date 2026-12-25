# YouTube / YouTube Music casting receiver

This page explains how the optional headless YouTube / YouTube Music receiver
is built and how its pieces fit together. It is installed by
`ansible/receivers.yml --tags youtube` (role
[`roomcurve_youtube`](roles/roomcurve_youtube/tasks/main.yml)) and is only
shown in the web UI on RoomCurve OS (`ROOMCURVE_OS=1`); a normal RoomCurve
server, the desktop app and Docker do not include it.

For the install/run instructions see
[`README.md`](README.md#optional-bluetooth-airplay-2-spotify-connect-and-youtube-music-receivers).

## The big picture

```
 phone (YouTube / YouTube Music app)
        │  Cast / "Watch on TV" (Lounge API over HTTPS)
        ▼
 yt-cast-receiver  ──SSDP / DIAL :8099──▶  "Living Room" appears in the Cast list
        │
        │  Player interface (play, pause, stop, seek, volume, next, previous)
        ▼
 MPVPlayer  (server/youtube-receiver.js)
        │  resolve stream URL: volumio-yt-support (Innertube) → yt-dlp worker
        ▼
 mpv  --audio-device=pulse/roomcurve --input-ipc-server=…   (persistent process, JSON IPC)
        │
        ▼
 PipeWire/Pulse "roomcurve" sink  →  CamillaDSP  →  output
```

Everything below runs as the `roomcurve` systemd **user** service
[`roomcurve-youtube.service`](roles/roomcurve_youtube/templates/roomcurve-youtube.service.j2),
next to (not inside) the RoomCurve server. It does not touch CamillaDSP or the
RoomCurve UI: like the other receivers it only publishes audio into the
`roomcurve` sink, and RoomCurve's running correction does the rest.

## Components

| Piece | Where | Role |
|---|---|---|
| Ansible role | [`ansible/roles/roomcurve_youtube/`](roles/roomcurve_youtube/) | Installs packages, `yt-cast-receiver`, `volumio-yt-support`, the yt-dlp worker, the systemd unit and copies the receiver into `/opt/roomcurve-youtube` and the dependency tree into the server directory. |
| Receiver service | [`server/youtube-receiver.js`](../server/youtube-receiver.js) | Node process: DIAL server + sender session (via `yt-cast-receiver`), `MPVPlayer`, stream resolver, pairing code, writes `/var/lib/roomcurve/youtube/state.json`. |
| Pairing helper (server side) | [`server/youtube-pairing.js`](../server/youtube-pairing.js) | Fallback pairing-code session inside the RoomCurve server, used by `/api/youtube-pairing`. |
| Server API | [`server/headless.js`](../server/headless.js) | `youtube-pairing` / `youtube-pairing-refresh` Browser API calls, `state.json` watcher, SSE `youtube` channel; gated by `isRoomcurveOs()` exactly like Bluetooth. |
| Web UI | [`app/youtubeui.js`](../app/youtubeui.js) + `#ytPanel` in [`app/index.html`](../app/index.html) | Shows the TV pairing code and receiver state; wired through `window.cabina` (`youtubePairing`, `youtubePairingRefresh`). |
| Persistent yt-dlp worker | [`roles/roomcurve_youtube/files/ytdlp-worker.py`](roles/roomcurve_youtube/files/ytdlp-worker.py) | Imports `yt_dlp` once and answers `{"id": …}` JSON lines on stdin/stdout. |
| Service unit | [`roles/roomcurve_youtube/templates/roomcurve-youtube.service.j2`](roles/roomcurve_youtube/templates/roomcurve-youtube.service.j2) | User service: waits for the `roomcurve` sink, then `node /opt/roomcurve/server/youtube-receiver.js`. |
| Tests | [`test/youtube.js`](../test/youtube.js), [`test/youtube-receiver.js`](../test/youtube-receiver.js) | Pairing API gating and the `MPVPlayer` state machine (real receiver code, stub `yt-cast-receiver`, fake mpv over a temp JSON IPC socket). |

## Libraries

- **[yt-cast-receiver](https://github.com/patrickkfkan/yt-cast-receiver)**
  (pinned fork `kennycoder/yt-cast-receiver`, branch
  `fix/support-for-screenIdSecret`, commit `83c94c8`) — the cast protocol side:
  SSDP/DIAL advertisement (`@patrickkfkan/peer-dial`, Express on
  `roomcurve_youtube_dial_port`, default 8099), the Lounge session to
  YouTube, sender messages (`play`, `pause`, `stop`, `setPlaylist`, …), the
  pairing-code service (`getPairingCodeRequestService()`), and the abstract
  `Player` class RoomCurve implements. Upstream `yt-cast-receiver` 2.1.1
  does not send the `screenIdSecret` field YouTube now requires to establish
  a session; the fork adds it (see `roomcurve_youtube_ytcr_repo` /
  `roomcurve_youtube_ytcr_commit` in
  [`defaults/main.yml`](roles/roomcurve_youtube/defaults/main.yml)).
  **Switch back to upstream once
  [patrickkfkan/yt-cast-receiver PR #13](https://github.com/patrickkfkan/yt-cast-receiver/pull/13)
  is merged**: set `roomcurve_youtube_ytcr_repo` to
  `https://github.com/patrickkfkan/yt-cast-receiver.git` and
  `roomcurve_youtube_ytcr_version` / `roomcurve_youtube_ytcr_commit` to the
  merged commit or release tag, then rerun
  `ansible-playbook -i ansible/inventory/hosts.ini ansible/receivers.yml --tags youtube`.
- **[volumio-yt-support](https://github.com/patrickkfkan/volumio-ytcr)**
  (the `dep/volumio-yt-support-2.1.1.tgz` tarball pinned in the role) — its
  `InnertubeFactory` / `YT.VideoInfo` resolve a watch URL to a direct audio
  stream URL. Used first in `makeLoader().innertubeUrl()` in
  `server/youtube-receiver.js`; it also generates the PoToken
  (`generatePoToken`) and can forward the phone's `ctt` credential-transfer
  token for age-restricted tracks.
- **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** (pinned static binary in
  `/opt/roomcurve-youtube/bin/yt-dlp` plus the Python package in
  `/opt/roomcurve-youtube/py`) — fallback when Innertube fails, run through
  the persistent `ytdlp-worker.py` (an import of `yt_dlp` takes ~4–5 s on an
  Orange Pi Zero 2W; the worker pays that once at start-up).
- **mpv** with `--no-video --idle=yes --audio-device=pulse/roomcurve
  --input-ipc-server=…` — the actual audio decoder/output. One long-lived
  process; the receiver talks to it with JSON commands over a Unix socket
  (`Mpv` class in `server/youtube-receiver.js`).
- Plain Node.js `http`/`net`/`child_process` for the rest; no Electron and no
  browser is involved in the receiver.

## How it relates to volumio-ytcr

[volumio-ytcr](https://github.com/patrickkfkan/volumio-ytcr) is the Volumio
plugin by Patrick Kan that does the same job for Volumio: a
`yt-cast-receiver`-based YouTube / YouTube Music receiver. RoomCurve's
receiver follows that design, but is a standalone Node service rather than a
Volumio plugin, and it is independent of Volumio:

- **Same building blocks.** `yt-cast-receiver` for the cast protocol, a
  `Player` implementation that shells out to a local audio player, and
  [volumio-yt-support](https://github.com/patrickkfkan/volumio-yt-support) (fetched from the volumio-ytcr repository) for
  Innertube stream resolution and PoToken/`ctt` handling. RoomCurve also
  keeps a persistent `yt-dlp` worker as a fallback stream resolver.
- **Different player backend.** volumio-ytcr plugs a `Player` into Volumio's
  playback engine and MPD/volumio state. RoomCurve's `MPVPlayer`
  (`server/youtube-receiver.js`) controls its own persistent `mpv` process
  over JSON IPC and sends audio to the PipeWire/Pulse sink `roomcurve`, so
  RoomCurve's room correction applies.
- **Same origin, separate code.** No volumio-ytcr source code is embedded;
  only its `volumio-yt-support` dependency tarball is fetched (pinned in
  `roles/roomcurve_youtube/defaults/main.yml`). `yt-cast-receiver` itself is
  the same library volumio-ytcr uses.

## Request flow

### Pairing

1. `roomcurve-youtube.service` starts, creates a `YouTubeCastReceiver` with
   `dial: { port: 8099 }`, `device: { name, screenName }` from
   `RC_YT_NAME` (defaults to `roomcurve_receiver_name`), a
   `FileDataStore` in `dataDir/youtube/datastore.json` (so the session /
   screen identity survives restarts),
   `resetPlayerOnDisconnectPolicy: ALL_EXPLICITLY_DISCONNECTED` and
   `enableAutoplayOnConnect: true`, and starts
   `receiver.getPairingCodeRequestService()`.
2. The code arrives on the service's `response` event, is formatted as
   `123 456 789 012` and written to `state.json` together with
   `status`, `senders`, `track`, `pos`, `dur`, `error`, `name`.
3. The RoomCurve server watches `state.json` (`fs.watchFile`,
   `server/headless.js`) and pushes `youtube` events over SSE;
   `app/youtubeui.js` shows the code. If `state.json` has no code yet, the
   server's own `youtube-pairing.js` session (`NoopPlayer`, DIAL disabled so
   it does not appear as a second receiver) requests one until the receiver
   provides it.
4. On the phone: YouTube / YouTube Music → Watch on TV → Enter TV code.

### Casting a track

1. The phone discovers the DIAL device and opens a Lounge session; the
   sender's `play` / `setPlaylist` messages are handled by `yt-cast-receiver`
   (`YouTubeApp`), which calls the `Player` methods.
2. `MPVPlayer.doPlay(video, position)` calls `resolveStream(video)`:
   Innertube through `volumio-yt-support` first, then the yt-dlp worker, then
   the `yt-dlp` binary as a last resort. The result is cached per video id
   (4 min) and in-flight requests are shared.
3. `loadUrl()` runs `mpv loadfile … replace` over JSON IPC, waits for the
   `file-loaded` event (or an error, up to 8 s), reads `duration`, seeks if
   needed and unpauses. A failed load is retried once after re-resolving the
   track with a fresh URL.
4. While a track plays, `prefetchNext()` resolves the next video in the queue
   (`queue.getState().next` / `autoplay`) and `preloadTrack()` appends its
   URL to mpv's playlist, so the next track is already downloaded when this
   one ends (see [Preloading the next track](#preloading-the-next-track)).
5. The phone's progress bar is fed by the `state` events `yt-cast-receiver`
   emits plus a 5 s `notifyExternalStateChange()` tick with the real position
   from mpv.

### Volume

The volume bar in the YouTube Music app is the receiver volume
(`MPVPlayer.doGetVolume()` / `doSetVolume()`, sent as `OnVolumeChanged` and in
the player state).

- `roomcurve_youtube_volume` (role default `100`, percent 0–100; unit
  variable `RC_YT_VOLUME`) is the starting volume. It is clamped, set on
  mpv's `volume` property and reported to the phone when a cast starts.
- A change from the phone (`setVolume`) is applied to mpv. With
  `roomcurve_youtube_volume_persist: true` (role default; unit variable
  `RC_YT_VOLUME_PERSIST`) it is saved atomically in
  `/var/lib/roomcurve/youtube/volume.json` as `{ level, muted, default }` and
  restored on the next session or start if `default` matches
  `RC_YT_VOLUME`; if the Ansible default was changed, the new default is used
  instead (the next phone change records the new `default`).
- With `roomcurve_youtube_volume_persist: false`, the volume is not
  remembered: `volume.json` is ignored/removed, not written, and when the
  last sender disconnects (or the receiver restarts) the volume returns to
  `roomcurve_youtube_volume` (unmuted) for the next connection.
- `roomcurve_youtube_volume_control: false` (`RC_YT_VOLUME_CONTROL=0`)
  disables the phone's volume bar: `setVolume` is ignored, mpv stays at 100%
  unmuted, the receiver reports `{ level: 100, muted: false }` and echoes
  `OnVolumeChanged(100)` so the app's bar stays at max. `volume.json` is not
  read or written in this mode.

### End of track

At mpv `end-file` (`eof`) with a next track, `MPVPlayer` does **not** send
`PAUSED` (the phone would show "paused") or `STOPPED`:

1. `notifyExternalStateChange(LOADING)` — the Lounge wire state 3
   (buffering) at the real end position (`lastPos = duration`), which stops
   the phone's timeline at the end instead of letting it run past it.
2. `this.next()` → `Player.next()` → `Queue.next()`, which moves to the next
   video and then asks the playlist request handler for its previous/next
   videos. That is a network request to YouTube's `/next` (~1.6 s), which
   used to be the buffering gap between tracks.
3. `CachedPlaylistRequestHandler` (installed as
   `app.playlistRequestHandler`) serves that lookup from a cache warmed by
   `prefetchNext()` when the previous track started: the request is instant.
   Cache key is video id, client, playlist id, index, params and `ctt`;
   entries are consumed once and expire after 10 minutes; `reset()` clears
   the map. It wraps `DefaultPlaylistRequestHandler` (YouTube.js `/next`
   lookup).
4. The next track's URL was already appended to mpv's playlist
   (`preloadTrack()` → `loadfile <url> append`, see below), so mpv has it
   downloaded and buffered. At `eof` mpv moves to the appended entry by
   itself (`start-file` → `file-loaded`); `loadUrl()` sees the playlist's
   current entry is the preloaded one (`già passata a …`) and does not send
   another `loadfile`: the whole end-of-track switch is ~40–60 ms.
5. `play(nextVideo)` sends `LOADING` for the new track at position 0 and then
   `PLAYING` when mpv reports `file-loaded`.

A user pause still sends `PAUSED`; a user stop or the end of the queue (no
next and autoplay off) still sends `STOPPED`. `switching` guards the gap so a
new `play` arriving during the transition cancels the pending `next()`.

### Manual Next / Previous

For the phone's Next/Previous button (or picking a track), yt-cast-receiver's
`setPlaylist` calls `Player.stop()` and then `Player.play(newVideo)`. A normal
`stop()` would send `STOPPED` and stop mpv before the new file loads: the
`STOPPED` → `LOADING` flash plus mpv opening the stream (~0.3 s) is the
buffering gap on manual skips. `MPVPlayer.stop()` instead does a **soft
stop**: while a track is playing it waits `SOFT_STOP_MS` (150 ms) before
stopping mpv and sending `STOPPED`. If the `play()` for the new track arrives
within that window (it does, a few ms later), the pending stop is cancelled:
no `STOPPED` reaches the phone and mpv is not stopped. A real stop (nothing
follows) sends `STOPPED` and stops mpv after the same 150 ms.

What happens on the cancelled `play()` depends on the track (see
[Preloading the next track](#preloading-the-next-track)):

- **Next** — the next track was preloaded, so `loadUrl()` sends
  `playlist-next weak`: `stop()` to `PLAYING` is ~70–120 ms (`stop morbido` →
  `riproduco` 49–90 ms).
- **Previous**, or a track picked elsewhere in the queue — it was not
  preloaded, so `loadUrl()` falls back to `loadfile … replace`
  (~0.25–0.3 s), still without `STOPPED` and without silence.

### Preloading the next track

While a track plays, `prefetchNext()` resolves the next track's stream URL
(Innertube, or the yt-dlp worker) and `preloadTrack()` appends it to mpv's
playlist with `loadfile <url> append`. mpv's `--prefetch-playlist` (on by
default) opens that stream in the background, so switching to it later is
nearly instantaneous:

- **Manual Next** (`playlist-next weak`): mpv was still on the old entry
  (the soft stop left it playing), so `loadUrl()` checks the playlist's
  current entry and sends `playlist-next weak`; the old entry is removed with
  `playlist-remove 0`. mpv reports `file-loaded` ~10–15 ms later.
- **Natural end of track**: mpv auto-advances from the ended entry to the
  appended next entry by itself (`end-file eof` → `start-file` →
  `file-loaded`, ~10 ms later). `loadUrl()` asks mpv for `playlist` and sees
  the preloaded entry is already current (`già passata a …`); no command is
  sent and the waiting `file-loaded` is the one mpv just emitted. Measured
  43 ms `eof` → `PLAYING`.
- **Something else** (user picks a track, queue changes): `loadUrl()` uses
  `loadfile … replace` (which empties mpv's playlist). Queue events
  (`playlistUpdated`, `playlistSet`, `videoSelected`, `videoRemoved`,
  `autoplayModeChange`, …) call `refreshPreload()`, which keeps the preloaded
  entry when it is the track now current (the phone picked it), otherwise
  removes it with `playlist-remove <index>` (mpv wants an index, not an entry
  id) and preloads the right next track. Only position 0 can use the
  preloaded entry; resuming mid-track uses `loadfile replace`.

Failure handling: if `loadfile … replace` or `playlist-next` fails (e.g. the
preloaded entry vanished), `loadUrl()` falls back to `loadfile replace` with
the same URL. `preloadTrack()` skips appending while another track is loading
(`loadUrl()` calls `prefetchNext()` again when done) and removes the entry it
just appended if the queue changed meanwhile.

## Files and paths on the target

| Path | Content |
|---|---|
| `/opt/roomcurve-youtube/yt-cast-receiver` | Pinned `yt-cast-receiver` checkout (built with `tsc`) |
| `/opt/roomcurve-youtube/volumio-yt-support` | Unpacked `volumio-yt-support` package |
| `/opt/roomcurve-youtube/bin/yt-dlp` | Static yt-dlp binary (arch map in `roles/roomcurve_youtube/tasks/main.yml`) |
| `/opt/roomcurve-youtube/py` | `yt-dlp` Python package for the worker (`PYTHONPATH`) |
| `/opt/roomcurve-youtube/ytdlp-worker.py` | Persistent worker |
| `/opt/roomcurve-youtube/node_modules` | Shared dependency tree (copied to `/opt/roomcurve/server/node_modules` so the server's `youtube-pairing.js` can `require('yt-cast-receiver')`) |
| `/opt/roomcurve/server/youtube-receiver.js` | Receiver script (installed by `roomcurve_server`, run by the unit) |
| `/opt/roomcurve/server/youtube-pairing.js` | Server pairing helper |
| `/var/lib/roomcurve/youtube/` | `state.json` (published state for the UI), `datastore.json` (session identity), `volume.json` (remembered cast volume when persistence is on) |
| `/var/lib/roomcurve/youtube-pairing/` | Fallback session datastore in the server |
| `/tmp/roomcurve-youtube-mpv.sock` (`RC_YT_MPV_SOCK` in the unit; the unit has `PrivateTmp=yes`) | mpv JSON IPC socket |

The unit sets `RC_YT_NAME`, `RC_YT_DATA`, `RC_YT_AUDIO_DEVICE`
(`pulse/{{ roomcurve_youtube_sink }}`), `RC_YT_DIAL_PORT`, `RC_YT_MPV_SOCK`
and `NODE_PATH`; `ExecStartPre=/usr/local/bin/roomcurve-wait-sink` blocks
until the `roomcurve` sink exists (it is created when correction is started
in RoomCurve). Without the sink the service retries every 5 s
(`Restart=always`).

## Configuration

Role defaults in
[`ansible/roles/roomcurve_youtube/defaults/main.yml`](roles/roomcurve_youtube/defaults/main.yml):

```yaml
roomcurve_youtube_name: "{{ roomcurve_receiver_name }}"   # or roomcurve_youtube_name in group_vars
roomcurve_youtube_sink: roomcurve
roomcurve_youtube_volume: 100
roomcurve_youtube_volume_persist: true
roomcurve_youtube_volume_control: true
roomcurve_youtube_audio_device: "pulse/{{ roomcurve_youtube_sink }}"
roomcurve_youtube_install_dir: /opt/roomcurve-youtube
roomcurve_youtube_data_dir: /var/lib/roomcurve/youtube
roomcurve_youtube_dial_port: 8099
roomcurve_youtube_ytcr_commit: 83c94c86f937185cb2fe5a1e8f2b654c39bf633e
roomcurve_youtube_yt_support_url: https://raw.githubusercontent.com/patrickkfkan/volumio-ytcr/7a315b3/dep/volumio-yt-support-2.1.1.tgz
roomcurve_youtube_ytdlp_version: "2026.12.12"
```

The receiver also reads `RC_YT_VOLUME`, `RC_YT_VOLUME_PERSIST`,
`RC_YT_VOLUME_CONTROL`, `RC_YT_YTDLP`, `RC_YT_YTDLP_WORKER`,
`RC_YT_YTDLP_PY` and `RC_YT_LOG_LEVEL` from the environment (useful when
running `node server/youtube-receiver.js` by hand).

## Tests

`node test/youtube.js` (also run in CI) checks the pairing-code format, the
`receiverInstalled()` detection, the `/api/youtube-pairing` gating without
the role installed, and that the Electron preload does not expose the
feature. `node test/youtube-receiver.js` loads the real `MPVPlayer` with a
stub `yt-cast-receiver` (mirroring the real `Player`/`Playlist` state
machine and request-handler call) and a fake mpv speaking JSON IPC: it
asserts the end-of-track sequence (`LOADING` at `pos == dur`, no
`PAUSED`/`STOPPED`, next track at 0), user pause/stop and end-of-queue
behaviour, and that the queue lookup is served from the cache.
`node test/roomcurve-os.js` checks the role, the `--tags youtube` wiring and
the unit template.

## Caveats

- **Session identity**: the Lounge session uses `screenIdSecret`; the pinned
  fork is needed until upstream `yt-cast-receiver` includes it. When
  [PR #13](https://github.com/patrickkfkan/yt-cast-receiver/pull/13) is merged,
  change the pin to
  `https://github.com/patrickkfkan/yt-cast-receiver.git` (see the comment in
  `defaults/main.yml`). Re-running the role updates the checkout only if
  `roomcurve_youtube_ytcr_commit` changes (`force: true` resets to the pinned
  commit).
- **yt-dlp** must be the recent static binary: Debian 13's `yt-dlp` (2025.04)
  is refused by YouTube, which is why the role installs the pinned release.
- **Network**: the receiver needs HTTPS access to YouTube (Lounge, Innertube,
  googlevideo CDNs). DIAL/SSDP and port 8099 are exposed on the LAN, like
  the other receivers; keep the appliance off the public internet.
- **One cast at a time**: DIAL advertises a single device name; the fallback
  pairing session disables DIAL (`dial: { enabled: false }`) so it never
  appears as a second receiver on port 8099.
- **RoomCurve OS only in the UI**: outside `ROOMCURVE_OS=1` the server
  answers `/api/youtube-pairing` as unavailable and `#ytPanel` stays hidden,
  matching the Bluetooth pairing panel.
