# Building and testing RoomCurve OS images locally

These scripts build the ready-to-flash images and test them in virtual
machines:

- `ansible/image/build.sh amd64|rpi|armbian OUT_DIR` builds an image and
  writes `RoomCurve-OS-<name>.img`, `.img.xz` and `.img.xz.sha256` to
  `OUT_DIR`.
  - `amd64`: Debian 13 generic cloud image, for PCs.
  - `rpi`: Raspberry Pi OS Lite arm64.
  - `armbian`: Armbian community arm64 SBC images, selected with
    `ROOMCURVE_BOARD` (for example `Orangepizero2w`, `Rock-4se`,
    `Odroidn2l`, `Bananapim2pro`). This target is for local hardware testing;
    GitHub Actions still publishes only `amd64` and `rpi`.
- `ansible/image/test-boot.sh IMAGE` boots the amd64 image in UEFI and BIOS
  mode in QEMU and checks the first-boot web page.
- `ansible/image/test-boot-armbian.sh IMAGE` boots an arm64 SBC image on an
  emulated ARM machine (`virt`, Cortex-A53, 512 MB) with a fake USB sound card
  and wired network and checks the first-boot web page. It defaults to the
  Armbian layout (root partition 1, no boot partition).
- `ansible/image/test-boot-rpi.sh IMAGE` is the Raspberry Pi wrapper around
  `test-boot-armbian.sh`, passing the FAT boot partition (`p1`) and ext4 root
  partition (`p2`) layout.
- `ansible/image/build-installer.sh amd64 PAYLOAD.img.xz OUT_DIR` wraps an
  already-built amd64 image as a bootable PC installer and writes
  `out/RoomCurve-OS-PC-Installer.img`, `.img.xz` and `.img.xz.sha256`.
- `ansible/image/test-installer.py INSTALLER.img` boots the installer in QEMU
  with installer, target and decoy disks, checks manual and automatic installs,
  boots the installed target, and verifies first-boot customization.

The build and boot tests need root privileges (loop devices, mounts,
`systemd-nspawn`, `qemu-nbd`, and `/dev/kvm` for the x86 test). Run them with
`sudo` from the repository root.

## PC installer image

The installer is built from the normal amd64 image. That image is used as the
live installer environment (with RoomCurve's first-boot, grow, server login,
receiver and getty services disabled), and the same image compressed as
`.img.xz` is embedded in a read-only `RC-PAYLOAD` partition. The trailing FAT
`ROOMCURVE` partition holds the usual setup files and `roomcurve-installer.txt`.
The installer app lives in `ansible/image/installer/` and only uses Python's
standard library.

```bash
sudo bash ansible/image/build.sh amd64 "$PWD/out"
sudo bash ansible/image/build-installer.sh amd64 "$PWD/out/RoomCurve-OS-amd64.img.xz" "$PWD/out"
sudo python3 ansible/image/test-installer.py "$PWD/out/RoomCurve-OS-PC-Installer.img"
python3 ansible/image/installer/test-installer-unit
```

The unit tests are fast and need no root. They cover config parsing, the
decimal size rules (±2 GB at 8 GB or less, ±4 GB above 8 GB and below 128 GB,
±16 GB at 128 GB and above), closest-match selection, ties, and exclusion of
the installer disk and in-use disks. `test-installer.py` defaults to all end-to-end scenarios and
accepts a subset after the image path: `uefi-boot`, `bios-boot`, `manual`,
`size`, `disk`, `tie`, `marker`. It uses sparse target images under
`/var/tmp`; set `ROOMCURVE_TEST_KEEP=1` to keep the QEMU logs and images after
a run.

`build-installer.sh` currently accepts only `amd64`; it needs the normal raw
image plus compressed payload space (about 9 GB transiently) and the QEMU
packages listed below for the tests. `test-installer.py` uses OVMF for UEFI,
the default QEMU BIOS for legacy boot, virtio-blk for target disks, and
USB storage for the installer drive. In GitHub Actions the amd64 installer is
built from the same payload as the direct PC image, tested, and only then
uploaded to the release as `RoomCurve-OS-PC-Installer.img.xz`.

## Approximate times

Times vary with download speed, CPU and SSD speed. In testing:

| Operation | Approximate time |
|---|---|
| `amd64` build, native x86_64 | ~5–10 minutes |
| arm64 (`rpi` / `armbian`) build, native arm64 | typically similar to `amd64`, depending on board CPU |
| arm64 (`rpi` / `armbian`) build, native slow SBC (Orange Pi Zero 2W, 4 cores, 1 GB RAM) | ~83 minutes in testing (about 30 minutes provisioning + 53 minutes `xz` compression) |
| arm64 (`rpi` / `armbian`) build, x86_64 via qemu-user | ~50–60 minutes |
| `test-boot.sh` (UEFI + BIOS) | ~1 minute |
| `test-boot-rpi.sh` under emulation | ~3–4 minutes to the first page (about 200 s in testing) |

On a slow SBC the final `xz -6` compression can take longer than the
provisioning itself; the slow Orange Pi Zero 2W run took 83 minutes total
(about 30 minutes provisioning plus 53 minutes compression). For local builds
that only need the raw `.img` file, skip compression with
`ROOMCURVE_SKIP_COMPRESS=1`; `check-image.sh` still runs, but the `.img.xz` and
its `.sha256` are not created:

```bash
sudo env ROOMCURVE_SKIP_COMPRESS=1 bash ansible/image/build.sh amd64 "$PWD/out"
sudo env ROOMCURVE_BOARD=Orangepizero2w ROOMCURVE_SKIP_COMPRESS=1 \
  bash ansible/image/build.sh armbian "$PWD/out"
```

## 1. Build and test the amd64 image

This is the quickest path and works on x86_64 hosts:

```bash
mkdir -p out
sudo bash ansible/image/build.sh amd64 "$PWD/out"
sudo bash ansible/image/test-boot.sh "$PWD/out/RoomCurve-OS-amd64.img"

# Optional low-memory check (Pi Zero 2 W / Pi 3 A+ class):
sudo env RAM=512 bash ansible/image/test-boot.sh "$PWD/out/RoomCurve-OS-amd64.img"
```

Logs are written to `out/`: `boot-amd64.log`, `avvio-uefi.log`,
`avvio-bios.log` and the test output.

## 2. Build and test the Raspberry Pi image

The Raspberry Pi image is built in an arm64 container. Building it on an
arm64 host is the fastest and best-tested path:

```bash
sudo bash ansible/image/build.sh rpi "$PWD/out"
sudo bash ansible/image/test-boot-rpi.sh "$PWD/out/RoomCurve-OS-rpi.img"
```

The boot test needs an arm64 kernel and matching modules. On an arm64
Debian/Ubuntu host with `linux-image-generic` installed, the script finds
`/boot/vmlinuz-*-generic` and `/lib/modules/<version>` automatically. On other
hosts or kernels, pass them explicitly:

```bash
sudo env \
  KERNEL=/path/to/arm64/vmlinuz \
  MODULES_DIR=/path/to/arm64/modules/<version> \
  bash ansible/image/test-boot-rpi.sh "$PWD/out/RoomCurve-OS-rpi.img"
```

The script uses the image's own `initramfs8` by default. If that initramfs
does not contain the storage modules for your test kernel (it boots to an
`initramfs` prompt saying `PARTUUID=... does not exist`), pass an initramfs
that has them, for example the host's initramfs for that kernel or one with
the matching modules added:

```bash
sudo env \
  KERNEL=/path/to/arm64/vmlinuz \
  MODULES_DIR=/path/to/arm64/modules/<version> \
  INITRAMFS=/path/to/arm64/initramfs \
  bash ansible/image/test-boot-rpi.sh "$PWD/out/RoomCurve-OS-rpi.img"
```

## Armbian SBC images (Orange Pi, Radxa, ODROID, Banana Pi, ...)

The `armbian` target resolves the pinned Armbian community Trixie minimal
image for the board named by `ROOMCURVE_BOARD`. Board matching is
case-insensitive and ignores hyphens/underscores, so `Orangepizero2w` and
`orangepi-zero2w` select the same image. Any board with an Armbian Trixie
minimal image in the pinned release `26.11.0-trunk.181` is supported,
including Orange Pi, Radxa/Rockchip, ODROID and Banana Pi boards. Only
64-bit arm64 boards are accepted; 32-bit armhf and RISC-V boards in the
release (for example `Orangepizero`, `Odroidu3`, `Bananapim2zero`) are
rejected with a clear error, as are boards without a Trixie minimal image
(for example `Orangepi4pro`).

List the supported arm64 boards in the pinned release:

```bash
python3 ansible/image/armbian-board.py --list
python3 ansible/image/armbian-board.py --release
```

Examples:

```bash
sudo env ROOMCURVE_BOARD=Orangepizero2w bash ansible/image/build.sh armbian "$PWD/out"
sudo env ROOMCURVE_BOARD=Rock-4se      bash ansible/image/build.sh armbian "$PWD/out"
sudo env ROOMCURVE_BOARD=Odroidn2l     bash ansible/image/build.sh armbian "$PWD/out"
sudo env ROOMCURVE_BOARD=Bananapim2pro bash ansible/image/build.sh armbian "$PWD/out"
```

The output is `RoomCurve-OS-<board>.img` / `.img.xz`, for example
`RoomCurve-OS-orangepizero2w.img`. The build resolves the asset URL and
SHA-256 digest from the Armbian release metadata and verifies the download.

Use a local base image (`.img` or `.img.xz`) instead of downloading from
GitHub:

```bash
sudo env \
  ROOMCURVE_BOARD=Orangepizero2w \
  ROOMCURVE_BASE_IMAGE=/path/to/Armbian_..._Orangepizero2w_..._minimal.img.xz \
  bash ansible/image/build.sh armbian "$PWD/out"
```

Armbian images keep their board Wi-Fi/Bluetooth services (for example
`aw859a-wifi` / `aw859a-bluetooth` on Orange Pi Zero 2W), disable Armbian's
own first-run/resize helpers, lay down RoomCurve provisioning, and append the
same `ROOMCURVE` setup partition. The images have no separate boot partition;
boot files stay in `/boot` on the ext4 root partition, as on Armbian. Flash
the resulting image with `dd` or balenaEtcher and test on the real board. The
QEMU `test-boot-rpi.sh` script targets the Raspberry Pi partition layout and
is not used for this target.

Armbian is GPL-2.0 licensed. Keep its license/copyright files in the image,
attribute the Armbian base in distribution notes, and do not present the
image as an official Armbian release. Every managed image records its base
file, source URL, SHA-256 and license note in `/etc/roomcurve/image-base.txt`
for reproducibility and source-offer/attribution bookkeeping.

The build workspace is always expanded to 7 GB while provisioning. Before the
setup partition is appended, `build.sh` shrinks the ext4 root filesystem to its
minimum plus 256 MiB of slack (`ROOMCURVE_SHRINK_SLACK_MIB`) and shrinks the
partition and image file accordingly. On first boot `roomcurve-grow` expands
the root filesystem to the whole card or disk. The finished raw image is
typically around 2–4 GB depending on the target (the amd64 image is about
4.0 GB), instead of the 7.5 GB build workspace; compression stays around
500–700 MB.

Before the image is compressed, `ansible/image/check-image.sh` verifies the
finished image (root filesystem, setup partition contents, first-boot units,
no password hashes, Armbian first-run masking, absence of temporary build
files, the official-image update policy with the updater installed, and an
empty default web token in `all.yml` and `server.env`). It can also be run
manually:

```bash
sudo bash ansible/image/check-image.sh out/RoomCurve-OS-orangepizero2w.img armbian
```

### Cross-building arm64 on an x86_64 host

Building `rpi` or `armbian` on x86_64 uses `systemd-nspawn` with
qemu-user binfmt (`qemu-aarch64-static`). `build.sh` automatically compiles
`ansible/image/roomcurve-crossexec.c` with `clang`/`ld.lld` when the host is
not aarch64; the helper works around systemd's `/proc/self/fd` executor and
the qemu-user `SO_PEERGROUPS` bug. Set `ROOMCURVE_CROSS_EXEC_SO` to reuse a
prebuilt helper instead. The helper is copied only into the temporary build
root and removed before the image is finalized.

It is very slow (the full build, including AirPlay and Spotify receivers, took
around 50 minutes in testing) and should be used only when an arm64 host or
runner is not available. Prefer an arm64 machine for real hardware image
testing.

## 3. Testing source changes before committing

By default `build.sh` archives `HEAD` into the build container, so committed
changes are used. To test uncommitted tracked changes, stage any new files
and point the build at a stash commit:

```bash
REV=$(git stash create)
sudo env ROOMCURVE_SOURCE_REV="$REV" bash ansible/image/build.sh amd64 "$PWD/out"
```

`git stash create` creates a commit object from the current working tree
without changing the branch or index. New untracked files must be staged
(`git add`) first.

## 4. Packages needed

### Ubuntu / Debian

Common build tools:

```bash
sudo apt-get update
sudo apt-get install -y \
  systemd-container cloud-guest-utils gdisk dosfstools mtools \
  xz-utils util-linux e2fsprogs python3 git curl qemu-utils zerofree
```

Additional packages for `test-boot.sh` (amd64):

```bash
sudo apt-get install -y qemu-system-x86 ovmf
```

Additional packages for `test-boot-armbian.sh` / `test-boot-rpi.sh` (arm64 host):

```bash
sudo apt-get install -y qemu-system-arm mtools file \
  linux-image-generic \
  "linux-modules-extra-$(apt-cache depends linux-image-generic | grep -o 'linux-image-[0-9.-]*-generic' | sed 's/linux-image-//')"
```

`qemu-system-arm` provides `qemu-system-aarch64` on Debian/Ubuntu.

For optional cross-architecture testing on x86_64:

```bash
sudo apt-get install -y qemu-user-static clang lld
```

Verify binfmt is registered:

```bash
cat /proc/sys/fs/binfmt_misc/qemu-aarch64
```

### Arch Linux

```bash
sudo pacman -S --needed \
  systemd cloud-guest-utils gptfdisk dosfstools mtools \
  xz util-linux e2fsprogs python git curl
```

Additional packages for `test-boot.sh` (amd64):

```bash
sudo pacman -S --needed qemu-img qemu-system-x86 edk2-ovmf
```

Additional packages for `test-boot-armbian.sh` / `test-boot-rpi.sh`:

```bash
sudo pacman -S --needed qemu-system-aarch64 mtools
```

For optional cross-architecture testing on x86_64:

```bash
sudo pacman -S --needed qemu-user-static clang lld
```

Notes:

- `zerofree` is not in the official Arch repositories. It is optional:
  `build.sh` runs it only to zero unused blocks before compression and
  continues if it is missing. Install it from the AUR if you want smaller
  `.img.xz` files.
- Arch's `qemu-img` package provides `qemu-img` and `qemu-nbd`.

### Fedora

```bash
sudo dnf install -y \
  systemd-container cloud-utils-growpart gdisk dosfstools mtools \
  xz util-linux e2fsprogs python3 git curl
```

Additional packages for `test-boot.sh` (amd64):

```bash
sudo dnf install -y qemu-img qemu-system-x86 edk2-ovmf
```

Additional packages for `test-boot-armbian.sh` / `test-boot-rpi.sh`:

```bash
sudo dnf install -y qemu-system-aarch64 mtools zerofree
```

For optional cross-architecture testing on x86_64:

```bash
sudo dnf install -y qemu-user-static clang lld
```

On Fedora arm64 hosts, point `test-boot-armbian.sh` / `test-boot-rpi.sh` at the running kernel/modules
if the generic `/boot/vmlinuz-*-generic` naming is not present:

```bash
sudo env \
  KERNEL=/boot/vmlinuz-$(uname -r) \
  MODULES_DIR=/lib/modules/$(uname -r) \
  bash ansible/image/test-boot-rpi.sh "$PWD/out/RoomCurve-OS-rpi.img"
```

Use `INITRAMFS=/boot/initramfs-$(uname -r).img` too if the image's initramfs
does not include the storage modules for that kernel.

## 5. Cleanup after a failed build

A failed build can leave the `rcos` container, loop devices or a temporary
directory behind. Clean them up with:

```bash
sudo machinectl terminate rcos 2>/dev/null || true
sudo umount -R /var/tmp/rcos.*/root 2>/dev/null || true
sudo losetup -a | grep '/var/tmp/rcos\.' | cut -d: -f1 | \
  xargs -r -n1 sudo losetup -d
sudo rm -rf /var/tmp/rcos.* /run/systemd/nspawn/rcos
```

The build script itself temporarily works around hosts where `/sys` is mounted
read-only inside `systemd-nspawn` (which otherwise makes `systemd-tmpfiles`
fail on `/sys/kernel/debug`) and restores the affected file before the image
is finalized. It also uses `nsenter` after boot instead of `systemctl -M` so it
works on hosts where the machine transport bus is unavailable.

## 6. Real-hardware validation checklist

Use this checklist when testing a new SBC or amd64 image on real hardware.
QEMU cannot test the board bootloader/firmware, Wi-Fi, Bluetooth or USB audio
hardware.

| Check | amd64 mini PC | Orange Pi Zero 2W | Radxa Rock 4SE | ODROID N2L | Banana Pi M2 Pro |
|---|---|---|---|---|---|
| Image build + `check-image.sh` | ✅ | ✅ | layout checked | resolver checked | resolver checked |
| Boot on real hardware | ✅ | ✅ | not yet | not yet | not yet |
| First boot: hostname/root expansion/setup partition removal | ✅ | ✅ | not yet | not yet | not yet |
| Ethernet DHCP and `http://roomcurve.local` | ✅ | ✅ | not yet | not yet | not yet |
| Wi-Fi from `roomcurve-wifi.txt` | ✅ | ✅ | not yet | not yet | not yet |
| SSH key login / disabled SSH without key | ✅ | ✅ | not yet | not yet | not yet |
| Bluetooth / AirPlay / Spotify receivers | ✅ | ✅ | not yet | not yet | not yet |
| Audio output and CamillaDSP correction | ✅ | ✅ | not yet | not yet | not yet |
| Measurement microphone | not yet | not yet | not yet | not yet | not yet |

## 7. What the boot tests verify

- `test-boot.sh`: boots UEFI and BIOS, waits for `http://roomcurve.local`
  (host-forwarded port), checks the automatic code redirect, verifies `200`
  with the code and `302`/`403` without it, and reads the boot log for
  `roomcurve`, resize/grow and failure messages. It also checks that both
  boots expose the RoomCurve OS flag in `window.__RC_BOOT`.
- `test-boot-armbian.sh` / `test-boot-rpi.sh`: boot the final arm64 image on
  an emulated ARM machine, check the same first-boot page and HTTP responses,
  and report the first-boot/grow messages from the serial log. The wrapper
  selects the Raspberry Pi partition layout; the shared script also supports
  the Armbian root-partition layout. It does **not** test board firmware,
  native bootloader/kernel or Wi-Fi; use a real board for those checks.
