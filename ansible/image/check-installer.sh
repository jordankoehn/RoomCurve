#!/bin/bash
# Verify a finished RoomCurve OS installer image.
# Usage: sudo bash ansible/image/check-installer.sh IMAGE
set -euo pipefail
IMG=$(realpath "${1:?usage: check-installer.sh IMAGE}")
ROOT_MNT=
SETUP_MNT=
PAYLOAD_MNT=
ESP_MNT=
LOOP=
fail() { echo "check-installer: FAIL: $*" >&2; exit 1; }
cleanup() {
  for d in "$ROOT_MNT" "$SETUP_MNT" "$PAYLOAD_MNT" "$ESP_MNT"; do
    [ -n "$d" ] && mountpoint -q "$d" && umount "$d" || true
  done
  for d in "$ROOT_MNT" "$SETUP_MNT" "$PAYLOAD_MNT" "$ESP_MNT"; do
    [ -n "$d" ] && rmdir "$d" 2>/dev/null || true
  done
  [ -n "$LOOP" ] && losetup -d "$LOOP" 2>/dev/null || true
}
trap cleanup EXIT

LOOP=$(losetup -fP --show "$IMG")
udevadm settle --timeout=5 || true
ROOT_DEV=
SETUP_DEV=
PAYLOAD_DEV=
ESP_DEV=
for p in "$LOOP"p*; do
  [ -b "$p" ] || continue
  fstype=$(blkid -s TYPE -o value "$p" 2>/dev/null || true)
  label=$(blkid -s LABEL -o value "$p" 2>/dev/null || true)
  if [ "$fstype" = ext4 ] && [ "$label" = RC-PAYLOAD ]; then PAYLOAD_DEV=$p; fi
  if [ "$label" = ROOMCURVE ]; then SETUP_DEV=$p; fi
  if [ "$fstype" = vfat ] && [ "$label" != ROOMCURVE ]; then ESP_DEV=$p; fi
  if [ "$fstype" = ext4 ] && [ -z "$ROOT_DEV" ]; then ROOT_DEV=$p; fi
done
[ -n "$ROOT_DEV" ] || fail "ext4 root partition not found"
[ -n "$SETUP_DEV" ] || fail "FAT ROOMCURVE setup partition not found"
[ -n "$PAYLOAD_DEV" ] || fail "ext4 RC-PAYLOAD payload partition not found"
[ -n "$ESP_DEV" ] || fail "FAT EFI System Partition not found"
# Mount all four partitions read-only for the structural checks.
ROOT_MNT=$(mktemp -d)
SETUP_MNT=$(mktemp -d)
PAYLOAD_MNT=$(mktemp -d)
ESP_MNT=$(mktemp -d)
mount -o ro "$ROOT_DEV" "$ROOT_MNT"
mount -o ro "$SETUP_DEV" "$SETUP_MNT"
mount -o ro "$PAYLOAD_DEV" "$PAYLOAD_MNT"
mount -o ro "$ESP_DEV" "$ESP_MNT"

[ -x "$ROOT_MNT/usr/local/bin/roomcurve-installer" ] || fail "installer launcher is not executable"
[ -f "$ROOT_MNT/usr/lib/roomcurve-installer/roomcurve_installer/__init__.py" ] || fail "installer package is missing"
for f in config.py disks.py engine.py system.py ui.py; do
  [ -s "$ROOT_MNT/usr/lib/roomcurve-installer/roomcurve_installer/$f" ] || fail "installer module $f is missing"
done
[ -f "$ROOT_MNT/etc/systemd/system/roomcurve-installer.service" ] || fail "installer service is missing"
[ "$(readlink "$ROOT_MNT/etc/systemd/system/multi-user.target.wants/roomcurve-installer.service" 2>/dev/null || true)" = \
  /etc/systemd/system/roomcurve-installer.service ] || fail "installer service is not enabled"
for unit in roomcurve-firstboot.service roomcurve-grow.service user@.service \
  roomcurve-bluetooth-pairing.service autovt@.service getty-static.service \
  console-getty.service getty@tty1.service getty@tty6.service \
  serial-getty@ttyS0.service; do
  [ "$(readlink "$ROOT_MNT/etc/systemd/system/$unit" 2>/dev/null || true)" = /dev/null ] ||
    fail "$unit is not masked in the live installer image"
done
grep -qx 'NAutoVTs=0' \
  "$ROOT_MNT/etc/systemd/logind.conf.d/10-roomcurve-installer.conf" ||
  fail "installer logind drop-in does not disable auto-VTs"
grep -qx 'ReserveVT=0' \
  "$ROOT_MNT/etc/systemd/logind.conf.d/10-roomcurve-installer.conf" ||
  fail "installer logind drop-in does not disable the reserved VT"
grep -Eq '^GRUB_CMDLINE_LINUX=".*console=tty0"$' "$ROOT_MNT/etc/default/grub" ||
  fail "VGA console is not the primary kernel console"
# Boot configuration must reference the live image's own fresh UUIDs.
root_uuid=$(blkid -c /dev/null -s UUID -o value "$ROOT_DEV")
root_partuuid=$(blkid -c /dev/null -s PARTUUID -o value "$ROOT_DEV")
esp_partuuid=$(blkid -c /dev/null -s PARTUUID -o value "$ESP_DEV")
grep -q -- "--fs-uuid.*$root_uuid" "$ROOT_MNT/boot/grub/grub.cfg" ||
  fail "GRUB root filesystem UUID does not match the live image"
grep -q "root=PARTUUID=$root_partuuid" "$ROOT_MNT/boot/grub/grub.cfg" ||
  fail "GRUB root PARTUUID does not match the live image"
grep -q "search.fs_uuid $root_uuid " "$ESP_MNT/EFI/debian/grub.cfg" ||
  fail "EFI GRUB root filesystem UUID does not match the live image"
grep -q "PARTUUID=$root_partuuid " "$ROOT_MNT/etc/fstab" ||
  fail "fstab root PARTUUID does not match the live image"
grep -q "PARTUUID=$esp_partuuid " "$ROOT_MNT/etc/fstab" ||
  fail "fstab ESP PARTUUID does not match the live image"
[ -f "$ROOT_MNT/etc/roomcurve/installer-live" ] || fail "installer-live marker is missing"
for f in etc/roomcurve/image-setup.done var/lib/roomcurve/server.json; do
  [ ! -e "$ROOT_MNT/$f" ] || fail "first-boot residue found in installer image: $f"
done

for f in roomcurve.txt roomcurve-wifi.txt all.yml all.yml.example roomcurve-installer.txt README.txt; do
  [ -s "$SETUP_MNT/$f" ] || fail "installer setup partition is missing $f"
done
grep -q '^ROOMCURVE_INSTALL_DISK=' "$SETUP_MNT/roomcurve-installer.txt" || fail "installer settings template lacks disk option"
grep -q '^ROOMCURVE_INSTALL_DISK_SIZE=' "$SETUP_MNT/roomcurve-installer.txt" || fail "installer settings template lacks size option"
[ ! -e "$SETUP_MNT/.roomcurve-installer-done" ] || fail "fresh installer image is already marked installed"

# The embedded payload must match the hash recorded in its manifest.
for f in manifest.txt roomcurve-os.img.xz; do
  [ -s "$PAYLOAD_MNT/$f" ] || fail "payload partition is missing $f"
done
grep -q '^payload_file=roomcurve-os.img.xz$' "$PAYLOAD_MNT/manifest.txt" || fail "payload manifest has wrong file"
grep -q '^payload_raw_sha256=[0-9a-f]\{64\}$' "$PAYLOAD_MNT/manifest.txt" || fail "payload manifest has no raw SHA-256"
grep -q '^payload_raw_size=[0-9]\+$' "$PAYLOAD_MNT/manifest.txt" || fail "payload manifest has no raw size"
actual=$(sha256sum "$PAYLOAD_MNT/roomcurve-os.img.xz" | cut -d' ' -f1)
expected=$(sed -n 's/^payload_sha256=//p' "$PAYLOAD_MNT/manifest.txt")
[ "$actual" = "$expected" ] || fail "payload compressed SHA-256 does not match manifest"

echo "check-installer: PASS ($ROOT_DEV live root, $SETUP_DEV setup, $PAYLOAD_DEV payload)"
