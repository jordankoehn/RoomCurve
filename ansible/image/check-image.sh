#!/bin/bash
# Verify a finished RoomCurve OS image before publishing/flashing.
# Usage: sudo bash ansible/image/check-image.sh IMAGE [KIND]
set -euo pipefail
IMG=$(realpath "${1:?usage: check-image.sh IMAGE [KIND]}")
KIND=${2:-}
ROOT_MNT=
SETUP_MNT=
LOOP=
fail() {
  echo "check-image: FAIL: $*" >&2
  exit 1
}
cleanup() {
  [ -n "$ROOT_MNT" ] && mountpoint -q "$ROOT_MNT" && umount "$ROOT_MNT" || true
  [ -n "$SETUP_MNT" ] && mountpoint -q "$SETUP_MNT" && umount "$SETUP_MNT" || true
  [ -n "$ROOT_MNT" ] && rmdir "$ROOT_MNT" 2>/dev/null || true
  [ -n "$SETUP_MNT" ] && rmdir "$SETUP_MNT" 2>/dev/null || true
  [ -n "$LOOP" ] && losetup -d "$LOOP" 2>/dev/null || true
}
trap cleanup EXIT

LOOP=$(losetup -fP --show "$IMG")
udevadm settle --timeout=5 || true

ROOT_DEV=
SETUP_DEV=
for p in "$LOOP"p*; do
  [ -b "$p" ] || continue
  fstype=$(blkid -s TYPE -o value "$p" 2>/dev/null || true)
  label=$(blkid -s LABEL -o value "$p" 2>/dev/null || true)
  if [ "$fstype" = ext4 ] && [ -z "$ROOT_DEV" ]; then ROOT_DEV=$p; fi
  if [ "$label" = ROOMCURVE ]; then SETUP_DEV=$p; fi
done
[ -n "$ROOT_DEV" ] || fail "ext4 root partition not found"
[ -n "$SETUP_DEV" ] || fail "FAT ROOMCURVE setup partition not found"

ROOT_MNT=$(mktemp -d)
SETUP_MNT=$(mktemp -d)
mount -o ro "$ROOT_DEV" "$ROOT_MNT"
mount -o ro "$SETUP_DEV" "$SETUP_MNT"

for f in roomcurve.txt roomcurve-wifi.txt all.yml all.yml.example README.txt; do
  [ -s "$SETUP_MNT/$f" ] || fail "setup partition is missing $f"
done

for f in \
  usr/local/bin/roomcurve-firstboot \
  usr/local/bin/roomcurve-grow \
  etc/systemd/system/roomcurve-firstboot.service \
  etc/systemd/system/roomcurve-grow.service \
  etc/systemd/system/multi-user.target.wants/roomcurve-firstboot.service \
  etc/systemd/system/multi-user.target.wants/roomcurve-grow.service \
  etc/roomcurve/image-base.txt \
  etc/roomcurve/update-policy.json \
  etc/roomcurve-update/public.pem \
  usr/local/lib/roomcurve-updater/roomcurve-updater.js \
  usr/local/lib/roomcurve-updater/lib-core.js \
  etc/systemd/system/roomcurve-updater.service \
  etc/systemd/system/multi-user.target.wants/roomcurve-updater.service \
  opt/roomcurve/current \
  etc/systemd/user/roomcurve-server.service.d/20-welcome.conf; do
  # Enabled units are absolute symlinks that point inside the image, not the
  # host, so test for the link itself rather than following it.
  [ -e "$ROOT_MNT/$f" ] || [ -L "$ROOT_MNT/$f" ] || fail "rootfs is missing $f"
done
[ -x "$ROOT_MNT/usr/local/bin/roomcurve-firstboot" ] || fail "roomcurve-firstboot is not executable"
[ -x "$ROOT_MNT/usr/local/bin/roomcurve-grow" ] || fail "roomcurve-grow is not executable"
grep -q '^base_source=' "$ROOT_MNT/etc/roomcurve/image-base.txt" || fail "image-base.txt has no base source"
grep -q '^base_sha256=' "$ROOT_MNT/etc/roomcurve/image-base.txt" || fail "image-base.txt has no checksum"
grep -Eq '^\{"source":"image","autoUpdate":true\}$' "$ROOT_MNT/etc/roomcurve/update-policy.json" ||
  fail "update-policy.json is not the official-image policy"
if [ -e "$ROOT_MNT/etc/roomcurve/server.env" ] && grep -q '^ROOMCURVE_SERVER_KEY=' "$ROOT_MNT/etc/roomcurve/server.env"; then
  fail "server.env has a baked web token instead of an empty default"
fi
grep -Eq '^roomcurve_server_key:[[:space:]]*""[[:space:]]*$' "$SETUP_MNT/all.yml" ||
  fail "setup partition all.yml does not leave roomcurve_server_key empty"

for f in root/src root/v etc/ld.so.preload usr/lib/roomcurve-crossexec.so \
  etc/roomcurve/image-setup.done var/lib/roomcurve/server.json \
  var/lib/roomcurve-update/state.json var/lib/roomcurve-update/prefs.json \
  var/lib/roomcurve-update/txn.json var/lib/roomcurve-update/available.json; do
  [ ! -e "$ROOT_MNT/$f" ] || fail "build/first-boot residue found: $f"
done

passwords=$(awk -F: '$2 ~ /^\$/ {print $1}' "$ROOT_MNT/etc/shadow")
[ -z "$passwords" ] || fail "password hashes remain for: $passwords"

if [ "$KIND" = armbian ]; then
  for unit in armbian-firstrun.service armbian-resize-filesystem.service; do
    [ "$(readlink "$ROOT_MNT/etc/systemd/system/$unit" 2>/dev/null || true)" = /dev/null ] ||
      fail "$unit is not masked"
  done
  [ -f "$ROOT_MNT/etc/armbian-release" ] || fail "Armbian release file is missing"
fi

echo "check-image: PASS ($ROOT_DEV root, $SETUP_DEV setup)"
