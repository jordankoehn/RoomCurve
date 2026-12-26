# RoomCurve OS automatic updates

This document is for maintainers and developers. It describes how a release
is published, verified, activated and rolled back. The Ansible README only
covers update controls from a user's point of view.

## Scope

The updater replaces the RoomCurve runtime (the web interface and Node server)
under `/opt/roomcurve`. It does not replace the RoomCurve OS image, kernel,
Node, PipeWire, CamillaDSP, systemd units or Python scripts installed by
Ansible. Those still change through a new image or by rerunning the playbook.

The desktop program's updater in `main.js` is separate and unchanged.

## Architecture

| Piece | Runs as | Purpose |
|---|---|---|
| `updater/roomcurve-updater.js` | root system service `roomcurve-updater` | schedules checks, owns the release state machine, activates atomically, confirms or rolls back |
| `updater/lib-core.js` | loaded by the updater | signed-manifest checks, durable writes, resumable downloads, safe archive extraction and file verification |
| `server/os-update.js` | `roomcurve` user service `roomcurve-server` | measures audio activity, parks and resumes audio, exposes the authenticated web API and live status |
| `app/os-update.js` | browser | Options card and the icon next to the version |

The updater is deliberately separate from the web server: the server is
unprivileged and `/opt/roomcurve` is root-owned. The two talk over two local
Unix sockets:

- `/run/roomcurve-update/control.sock` (root:roomcurve, mode 0660) accepts only
  status, check, set-automatic, install and cancel. The browser cannot pass a
  URL, file name, destination, version or command to the updater.
- `/run/user/<uid>/roomcurve/control.sock` (owned by `roomcurve`, mode 0600)
  lets the root updater ask whether audio is idle, park the audio pipeline
  before activation and resume it after confirmation. It also reports the
  server version and trial state for the health check.

Both sockets are runtime-only. Durable state is in
`/var/lib/roomcurve-update`, root:roomcurve, not writable by the web server.

## Signed release

Each release publishes two fixed-name assets:

- `RoomCurve-OS-runtime.tar.gz` — an immutable archive containing the runtime
  subset: `app/`, `server/headless.js`, `server/machine-audio.js`,
  `server/os-update.js`, `package.json`, `LICENSE.txt` and `THIRD-PARTY.txt`.
- `roomcurve-os-update.json` — the manifest, signed with Ed25519.

The manifest contains:

- schema and minimum updater protocol;
- version, tag, release page and publication time;
- archive URL, byte size and SHA-256;
- the SHA-256 of every runtime file.

The updater fetches only the fixed URL
`https://github.com/orlandinialle12/RoomCurve/releases/latest/download/roomcurve-os-update.json`.
It accepts only HTTPS (HTTP is allowed solely with the test environment
variable `ROOMCURVE_UPDATE_ALLOW_HTTP=1`). The signature is checked with the
public key in `/etc/roomcurve-update/public.pem`, installed from
`build/os-update-public.pem`.

A checksum hosted in the same GitHub release is not a trust anchor: someone
who can replace the release can replace both file and checksum. The signing key
is kept outside the repository and outside the appliance. A compromised GitHub
account can withhold an update, but cannot make RoomCurve OS install code that
was not signed by this key.

The public key is part of the OS installation. Rotating the signing key
requires deploying the new public key through an image or Ansible before
publishing releases signed by it. A manifest whose `minUpdater` is newer than
the installed updater is shown as requiring a newer RoomCurve OS and is not
installed.

## Signing key and GitHub secret

Generate an Ed25519 key on a trusted machine:

```bash
openssl genpkey -algorithm ED25519 -out roomcurve-update-private.pem
openssl pkey -in roomcurve-update-private.pem -pubout -out build/os-update-public.pem
```

Keep `roomcurve-update-private.pem` out of the repository and back it up
securely. Put its full PEM contents in the GitHub Actions secret
`ROOMCURVE_UPDATE_PRIVATE_KEY`. The workflow also accepts the key locally
through `ROOMCURVE_UPDATE_PRIVATE_KEY_FILE`.

Commit only the public key. The build script refuses to sign if the private key
does not match `build/os-update-public.pem`, so a key rotation cannot silently
produce releases that installed appliances will reject.

If the secret is absent, the release workflow logs a warning and skips the
update publication; it does not break the other release jobs.

## Publishing a release

Normal releases are automatic. On a published GitHub release, the
`os-aggiornamento` job in `.github/workflows/build.yml`:

1. checks out the release tag;
2. runs `build/build-os-update.js` with the signing secret and tag;
3. uploads `RoomCurve-OS-runtime.tar.gz` first;
4. uploads `roomcurve-os-update.json` last.

Uploading the manifest last means appliances never see a manifest whose archive
is still missing or being replaced. Both uploads use the same fixed asset names
as the rest of the project's releases. Appliances read `/releases/latest`, so a
draft or prerelease is not offered.

To build the same files manually:

```bash
ROOMCURVE_UPDATE_PRIVATE_KEY_FILE=roomcurve-update-private.pem \
ROOMCURVE_UPDATE_TAG=v3.21.0 \
node build/build-os-update.js

gh release upload v3.21.0 dist-os-update/RoomCurve-OS-runtime.tar.gz --clobber
gh release upload v3.21.0 dist-os-update/roomcurve-os-update.json --clobber
```

Useful environment variables:

- `ROOMCURVE_UPDATE_VERSION`: version written into the staged `package.json`
  and manifest; defaults to the repository `package.json` version;
- `ROOMCURVE_UPDATE_TAG`: release tag used in the default URLs;
- `ROOMCURVE_UPDATE_BASE_URL`: overrides the asset download base URL (the
  manual test feed uses this);
- `ROOMCURVE_UPDATE_MIN_UPDATER`: minimum updater protocol, normally `1`;
- `ROOMCURVE_UPDATE_OUT`: output directory, default `dist-os-update`;
- `ROOMCURVE_UPDATE_PUBLIC_KEY_FILE`: public key checked against the private
  key, default `build/os-update-public.pem`.

The version in the staged package must equal the manifest version. The
updater also checks this again after extraction.

## Download and preparation

Checking, downloading and preparing an update do not touch audio or the
running release:

1. The manifest is downloaded, signature-checked and compared with the running
   `package.json`. The service checks every 12 hours when automatic updates are
   on. Failed checks retry after 15 minutes, 1 hour, 3 hours and 6 hours.
   The schedule is persisted across reboots.
2. The archive is downloaded to
   `/var/lib/roomcurve-update/downloads/runtime-<sha-prefix>.tar.gz.part`.
   Retries use HTTP Range and `If-Range` when possible, so an interrupted
   download in a car or on unstable Wi-Fi can continue later. The partial file
   is never eligible for installation.
3. The size and SHA-256 are checked. A mismatch discards the partial file.
4. The archive is extracted into a hidden staging directory. Path traversal,
   symlinks, hard links, device nodes, unexpected files and files outside the
   runtime subset are rejected. Every extracted file is checked against the
   signed manifest and `package.json` must match the manifest version.
5. Files and directories are flushed, the staging directory is renamed to
   `releases/<version>-<sha-prefix>`, and that directory is flushed again.
   It is now a complete, immutable release. An interrupted extraction only
   leaves a hidden staging directory that is removed and retried.

The archive can be removed after confirmation; partial downloads are retained
for resumption. The updater refuses to prepare when preparation fails; it does
not swap files into the running release directory.

## Audio gate and activation

The web server measures actual signal on the `roomcurve` virtual sink with a
`parec` monitor, not merely open streams. This matters for always-on inputs
(USB, Bluetooth, an uncorked player producing silence): they must not block
updates forever. Audio is considered playing when the monitored signal exceeds
about -60 dBFS; a 3-second hold bridges gaps. If the monitor is not running or
not delivering samples, the server fails safe and reports busy. Measurements,
test tones and speaker tests travel through the same sink and therefore count
as audio.

- Automatic updates require **30 continuous minutes without audio**. Playback
  resets the timer. The timer starts again after a server restart.
- Clicking **Update now** bypasses the 30-minute wait. It activates once
  playback has stopped and a few seconds of quiet have passed.
- Neither path interrupts active playback. If audio is playing, activation
  waits; when automatic updates are on, turning them off cancels the pending
  automatic install.

Activation is short and needs no network:

1. The updater records a transaction in `txn.json`. The server marks the audio
   pipeline as held, makes a fresh signal check, then stops CamillaDSP and any
   machine-audio session. A failed check releases the hold without changing
   anything.
2. The updater records the trial release and attempt count, then atomically
   replaces `/opt/roomcurve/current` with a symlink to the new release.
3. It restarts `roomcurve-server.service` as the `roomcurve` user. A root
   process cannot address that user's systemd directly, so it uses `runuser`
   with the user's `XDG_RUNTIME_DIR` and D-Bus address.
4. The new server starts in **trial mode**. It opens the control socket and web
   server but does not start audio and rejects all configuration writes. The
   updater requires the expected version to answer health checks for the trial
   stability period.
5. On success the updater clears the transaction and releases the server, which
   restores the last saved correction as usual.

The previous release is kept until the new one is confirmed. A failed
preparation or rollback is final until the next scheduled check or an explicit
“Update now”; it is not retried every timer tick.

## Power loss and rollback

The activation write window is only the small atomic symlink replacement,
transaction/state writes and service restart:

- Before the symlink switch, power loss leaves the old release selected.
- A symlink replacement is atomic, so after power loss the selection is either
  the complete old release or the complete, already verified new release.
- State and transaction writes use write-to-temporary, flush, atomic rename and
  directory flush.
- If power is lost during a trial boot, the attempt count is incremented once
  per boot before the health check. After three unconfirmed trial boots the
  updater switches back to the previous release. The count is durable, so
  repeated power cuts cannot reset it.
- Rollback selects the previous release with the same atomic switch. Since
  trial mode forbids configuration writes and migrations, settings and
  measurements are unchanged.
- On daemon or appliance startup, an existing transaction is reconciled:
  healthy target releases are confirmed, failed ones are rolled back, and a
  transaction interrupted before the switch resumes the old release.

At startup the updater snapshots the files of an Ansible-installed initial
release into root-owned state (it has no signed manifest). Both the current and
previous releases are checked against their signed manifest or that baseline
before activation and rollback. This detects a partially corrupted SD card. A
damaged prepared release is discarded and downloaded again.

This protects the logical release layout, but no updater can make an SD card
immune to sudden power loss. The design limits writes, keeps the running
release untouched, avoids migrations in trial mode and always retains a
verified fallback.

## Installation source and defaults

- Official image: automatic updates on.
- Release-mode Ansible installation: automatic updates on.
- Fresh local Ansible installation: automatic updates off.
- Switching an existing installation from release/image to local source: off.
- Re-running Ansible in the same source mode preserves a later choice from the
  UI, so enabling updates is not undone by the next playbook run.

Ansible writes `/etc/roomcurve/update-policy.json` with the source and default. The
image build uses local copying internally, so after provisioning it explicitly
marks the image source as `image` with automatic updates on and clears the
updater state; otherwise every downloaded image would incorrectly default to
off.

`/opt/roomcurve/releases/<id>` directories are never edited in place. Ansible
copies a new release directory and switches `current`; the updater does the
same with verified releases. Ansible stops the updater and refuses to run when
an unconfirmed `txn.json` exists. Data stays in `/var/lib/roomcurve`.

## Testing

From the repository root:

```bash
npm run test:os-update
npm run test:os
npm test
```

`test/os-update.js` runs without root, network or systemd. It covers signature
rejection, archive traversal rejection, the 30-minute automatic idle gate,
manual install when automatic is off, atomic switch, failed-start rollback,
no tick retry after failure, power-loss recovery of a trial boot, attempt
exhaustion and the old release being retained.

For an end-to-end test on a real appliance, deploy a signed higher version to
a temporary local HTTPS/HTTP feed with `ROOMCURVE_UPDATE_ALLOW_HTTP=1` and a
drop-in for `roomcurve-updater.service`, then check:

- with audio playing the updater stays in `waiting-audio` and no process is
  restarted;
- **Update now** waits for silence, parks, switches, starts in trial mode and
  confirms;
- the running version, `/opt/roomcurve/current`, the previous release and the
  absence of `txn.json` are consistent afterwards;
- removing the test drop-in restores the production GitHub manifest URL and
  HTTPS-only checks.

Remove test drop-ins and test state before leaving the appliance in service.
