#!/bin/bash
# Build the RoomCurve OS installer for amd64 PCs from an existing OS image.
# Usage: sudo ansible/image/build-installer.sh amd64 PAYLOAD.img.xz OUT_DIR
#
# The installer is a copy of the normal OS image used as a live environment,
# with RoomCurve's first-boot services disabled. It gains the installer app,
# a read-only payload partition holding the normal OS image and a ROOMCURVE
# setup partition with the usual settings files plus roomcurve-installer.txt.
set -euxo pipefail

KIND=${1:?usage: build-installer.sh amd64 PAYLOAD.img.xz OUT_DIR}
PAYLOAD=${2:?usage: build-installer.sh amd64 PAYLOAD.img.xz OUT_DIR}
OUT=$(realpath "${3:?usage: build-installer.sh amd64 PAYLOAD.img.xz OUT_DIR}")
SRC=$(realpath "$(dirname "$0")/../..")
[ "$KIND" = amd64 ] || { echo "installer build currently supports only amd64" >&2; exit 2; }
[ -f "$PAYLOAD" ] || { echo "payload image not found: $PAYLOAD" >&2; exit 2; }
PAYLOAD=$(realpath "$PAYLOAD")
W=$(mktemp -d /var/tmp/rcos-installer.XXXX)
IMG=$W/roomcurve-installer.img
L=
R=
MOUNTED=
cleanup() {
  [ -n "$R" ] && mountpoint -q "$R" && umount -R "$R" || true
  [ -n "$L" ] && losetup -d "$L" 2>/dev/null || true
  [ -n "$R" ] && rmdir "$R" 2>/dev/null || true
  rm -rf "$W"
}
trap cleanup EXIT
mkdir -p "$OUT" "$W"

[ "$(id -u)" -eq 0 ] || { echo "run build-installer.sh as root (sudo)" >&2; exit 2; }
xz -t "$PAYLOAD"
xz -dc "$PAYLOAD" > "$IMG"
RAW_SIZE=$(stat -c %s "$IMG")
RAW_SHA256=$(sha256sum "$IMG" | cut -d' ' -f1)
PAYLOAD_SHA256=$(sha256sum "$PAYLOAD" | cut -d' ' -f1)

# Refuse to wrap anything that is not a valid normal RoomCurve OS image.
bash "$SRC/ansible/image/check-image.sh" "$IMG" amd64

# --- modify the live root only -------------------------------------------------
R=$(mktemp -d)
L=$(losetup -fP --show "$IMG")
udevadm settle --timeout=5 || true
mount "${L}p1" "$R"
# Mount the ESP so its GRUB config gets the same fresh identity as the root.
install -d -m755 "$R/boot/efi"
mount "${L}p15" "$R/boot/efi"
OLD_FS_UUID=$(blkid -c /dev/null -s UUID -o value "${L}p1")
OLD_ROOT_PARTUUID=$(blkid -c /dev/null -s PARTUUID -o value "${L}p1")
OLD_ESP_PARTUUID=$(blkid -c /dev/null -s PARTUUID -o value "${L}p15")
NEW_FS_UUID=$(cat /proc/sys/kernel/random/uuid)
NEW_ROOT_PARTUUID=$(cat /proc/sys/kernel/random/uuid)
NEW_ESP_PARTUUID=$(cat /proc/sys/kernel/random/uuid)
NEW_DISK_GUID=$(cat /proc/sys/kernel/random/uuid)
install -d -m755 "$R/usr/lib/roomcurve-installer/roomcurve_installer"
install -m644 "$SRC"/ansible/image/installer/roomcurve_installer/*.py \
  "$R/usr/lib/roomcurve-installer/roomcurve_installer/"
find "$R/usr/lib/roomcurve-installer" -name __pycache__ -type d -prune -exec rm -rf {} +
install -m755 "$SRC/ansible/image/installer/roomcurve-installer" "$R/usr/local/bin/roomcurve-installer"
install -m644 "$SRC/ansible/image/installer/roomcurve-installer.service" \
  "$R/etc/systemd/system/roomcurve-installer.service"
install -d -m755 "$R/etc/roomcurve"
touch "$R/etc/roomcurve/installer-live"

# The live environment must never run RoomCurve's first boot, resize itself,
# start the server/receivers, or offer a login getty while installing.
live_disabled_units=(
  roomcurve-firstboot.service roomcurve-grow.service
  roomcurve-bluetooth-pairing.service bt-agent@.service bluetooth.service
  user@.service autovt@.service getty-static.service console-getty.service
  getty@tty1.service getty@tty2.service getty@tty3.service
  getty@tty4.service getty@tty5.service getty@tty6.service
  serial-getty@ttyS0.service
)
# Never offer a login prompt from a dynamically spawned auto-VT (Alt-F6).
install -d -m755 "$R/etc/systemd/logind.conf.d"
cat > "$R/etc/systemd/logind.conf.d/10-roomcurve-installer.conf" <<'EOF'
[Login]
NAutoVTs=0
ReserveVT=0
EOF
chmod 644 "$R/etc/systemd/logind.conf.d/10-roomcurve-installer.conf"
systemctl --root="$R" disable "${live_disabled_units[@]}" 2>/dev/null || true
# Some units are regular files installed by Ansible; mask replaces a unit with
# a /dev/null symlink, so remove the regular copies first.
for unit in "${live_disabled_units[@]}"; do
  rm -f "$R/etc/systemd/system/$unit" \
    "$R/etc/systemd/system/multi-user.target.wants/$unit"
done
systemctl --root="$R" enable roomcurve-installer.service
systemctl --root="$R" mask "${live_disabled_units[@]}"

# The live installer is a copy of the payload image, so give it its own root
# identity. Otherwise GRUB/kernel can boot the installed target's root instead
# of the USB installer when both disks are attached.
python3 "$SRC/ansible/image/rewrite-image-ids" "$R" \
  --old-fs-uuid "$OLD_FS_UUID" --new-fs-uuid "$NEW_FS_UUID" \
  --old-root-partuuid "$OLD_ROOT_PARTUUID" --new-root-partuuid "$NEW_ROOT_PARTUUID" \
  --old-esp-partuuid "$OLD_ESP_PARTUUID" --new-esp-partuuid "$NEW_ESP_PARTUUID"

sync
umount -R "$R"
tune2fs -U "$NEW_FS_UUID" "${L}p1" >/dev/null
losetup -d "$L"
L=
rmdir "$R"
R=
sfdisk --part-uuid "$IMG" 1 "$NEW_ROOT_PARTUUID" >/dev/null
sfdisk --part-uuid "$IMG" 15 "$NEW_ESP_PARTUUID" >/dev/null
sgdisk -U "$NEW_DISK_GUID" "$IMG" >/dev/null

# --- append the payload partition --------------------------------------------
# Work in 512-byte sectors aligned to 1 MiB (2048 sectors), leaving room for
# the GPT backup header at the end of the enlarged image.
read -r PART_START PART_SECTORS NEW_TOTAL < <(python3 - "$IMG" "$PAYLOAD" <<'PY'
import json, math, os, subprocess, sys
img, payload = sys.argv[1], sys.argv[2]
table = json.loads(subprocess.check_output(['sfdisk', '-J', img]))['partitiontable']
parts = table['partitions']
end = max(int(p['start']) + int(p['size']) for p in parts)
start = (end + 2047) // 2048 * 2048
# Room for the ext4 journal, inode tables and other metadata, not just the file.
need = os.path.getsize(payload) + 64 * 1024 * 1024
size = ((need + 511) // 512 + 2047) // 2048 * 2048
new_total = (start + size + 2048) * 512
print(start, size, new_total)
PY
)
truncate -s "$NEW_TOTAL" "$IMG"
sgdisk -e "$IMG" >/dev/null
printf 'start=%s,size=%s,type=0FC63DAF-8483-4772-8E79-3D69D8477DE4,name="RC-PAYLOAD"\n' \
  "$PART_START" "$PART_SECTORS" | sfdisk -a "$IMG"

L=$(losetup -fP --show "$IMG")
udevadm settle --timeout=5 || true

find_partition() {
  local start=$1 p
  for p in "$L"p*; do
    [ -b "$p" ] || continue
    if [ "$(cat "/sys/class/block/$(basename "$p")/start" 2>/dev/null)" = "$start" ]; then
      printf '%s\n' "$p"
      return 0
    fi
  done
  return 1
}

PAYLOAD_DEV=$(find_partition "$PART_START")
[ -n "$PAYLOAD_DEV" ]
mkfs.ext4 -q -F -L RC-PAYLOAD "$PAYLOAD_DEV"
M=$(mktemp -d)
mount "$PAYLOAD_DEV" "$M"
install -m644 "$PAYLOAD" "$M/roomcurve-os.img.xz"
# The manifest records both the compressed file hash (checked before writing)
# and the raw image hash (checked by reading the target back after writing).
{
  echo "payload_file=roomcurve-os.img.xz"
  echo "payload_image=$(basename "$PAYLOAD")"
  echo "payload_sha256=$PAYLOAD_SHA256"
  echo "payload_raw_sha256=$RAW_SHA256"
  echo "payload_raw_size=$RAW_SIZE"
  echo "payload_version=${ROOMCURVE_VERSION:-$(git -C "$SRC" describe --always --dirty 2>/dev/null || echo unknown)}"
  echo "built_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "source_revision=$(git -C "$SRC" rev-parse HEAD 2>/dev/null || echo unknown)"
} > "$M/manifest.txt"
chmod 644 "$M/manifest.txt"
sync
umount "$M"
rmdir "$M"

# --- replace the setup partition with installer settings ---------------------
SETUP_DEV=
for p in "$L"p*; do
  [ -b "$p" ] || continue
  if [ "$(blkid -s LABEL -o value "$p" 2>/dev/null || true)" = ROOMCURVE ]; then
    SETUP_DEV=$p
  fi
done
[ -n "$SETUP_DEV" ]
mkfs.fat -n ROOMCURVE "$SETUP_DEV" >/dev/null
M=$(mktemp -d)
mount "$SETUP_DEV" "$M"
install -m644 "$SRC/ansible/image/roomcurve.txt" "$M/roomcurve.txt"
install -m644 "$SRC/ansible/image/roomcurve-wifi.txt" "$M/roomcurve-wifi.txt"
install -m644 "$SRC/ansible/group_vars/all.yml.roomcurveos.example" "$M/all.yml"
install -m644 "$SRC/ansible/group_vars/all.yml.example" "$M/all.yml.example"
install -m644 "$SRC/ansible/image/installer/roomcurve-installer.txt" "$M/roomcurve-installer.txt"
install -m644 "$SRC/ansible/image/installer/README.txt" "$M/README.txt"
sync
umount "$M"
rmdir "$M"

sync
losetup -d "$L"
L=

bash "$SRC/ansible/image/check-installer.sh" "$IMG"

IMAGE=$OUT/RoomCurve-OS-PC-Installer.img
mv "$IMG" "$IMAGE"
rm -f "$IMAGE.xz" "$IMAGE.xz.sha256"
if [ "${ROOMCURVE_SKIP_COMPRESS:-0}" = 1 ]; then
  echo "skipping xz compression (ROOMCURVE_SKIP_COMPRESS=1)"
else
  xz -T0 -6 -k "$IMAGE"
  sha256sum "$IMAGE.xz" | sed "s#$OUT/##" > "$IMAGE.xz.sha256"
fi
ls -lh "$IMAGE" "$IMAGE.xz" "$IMAGE.xz.sha256" 2>/dev/null || ls -lh "$IMAGE"
