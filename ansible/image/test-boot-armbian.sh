#!/bin/bash
# Boots an arm64 SBC image on an emulated ARM machine with a fake USB sound
# card and wired network, then checks the first-boot web page.
#
# Armbian layout (default): root partition 1, no separate boot partition.
# Raspberry Pi layout: set BOOT_PART=1 ROOT_PART=2 (test-boot-rpi.sh does this).
#
# Overrides:
#   KERNEL=/path/to/arm64/vmlinuz
#   MODULES_DIR=/path/to/modules/<version>
#   INITRAMFS=/path/to/initramfs (required when BOOT_PART is empty)
#   CMDLINE="root=/dev/vda1 rootfstype=ext4 rootwait" (no BOOT_PART)
#   LOG_TAG=virt (log becomes avvio-<tag>.log in the image directory)
set -uo pipefail
IMG=$(realpath "${1:?usage: test-boot-armbian.sh IMAGE}")
O=$(dirname "$IMG")
W=$(mktemp -d)
ROOT_PART=${ROOT_PART:-1}
BOOT_PART=${BOOT_PART:-}
LOG_TAG=${LOG_TAG:-armbian}
LOG=$O/avvio-$LOG_TAG.log
bad=0

part_start() {
  local part=$1
  sfdisk -J "$IMG" | python3 -c '
import json, sys
parts = json.load(sys.stdin)["partitiontable"]["partitions"]
part = sys.argv[1]
match = [p for p in parts if p["node"].endswith(part)]
print(match[0]["start"] * 512)
' "$part"
}

if [ -n "$BOOT_PART" ]; then
  B="$IMG@@$(part_start "$BOOT_PART")"
  mdir -b -i "$B" :: | tr '\n' ' '; echo
  mcopy -i "$B" ::cmdline.txt ::config.txt "$W/"
  if [ -n "${INITRAMFS:-}" ]; then
    cp "$INITRAMFS" "$W/initramfs"
  else
    mcopy -i "$B" ::initramfs8 "$W/initramfs"
  fi
  cat "$W/cmdline.txt"; grep -v '^#\|^$' "$W/config.txt"
  APPEND=$(sed 's/console=[^ ]*//g; s/quiet//; s/init=[^ ]*//' "$W/cmdline.txt")
else
  : "${INITRAMFS:?set INITRAMFS=/path/to/arm64/initramfs for an image without a boot partition}"
  cp "$INITRAMFS" "$W/initramfs"
  APPEND=${CMDLINE:-root=/dev/vda${ROOT_PART} rootfstype=ext4 rootwait}
fi

qemu-img create -q -f qcow2 -F raw -b "$IMG" "$W/sd.qcow2" 16G
T0=$(date +%s)

K=${KERNEL:-}
if [ -z "$K" ]; then
  K=$(ls /boot/vmlinuz-*-generic 2>/dev/null | sort -V | tail -1 || true)
fi
if [ -z "$K" ]; then
  echo "test-boot: set KERNEL=/path/to/arm64/vmlinuz and MODULES_DIR=/path/to/modules/<version>" >&2
  exit 2
fi
if [ -z "${MODULES_DIR:-}" ]; then
  V=${K##*vmlinuz-}
  MODULES_DIR="/lib/modules/$V"
fi
[ -d "$MODULES_DIR" ] || { echo "test-boot: modules directory not found: $MODULES_DIR" >&2; exit 2; }
zcat "$K" > "$W/k" 2>/dev/null || cp "$K" "$W/k"

modprobe nbd max_part=8
qemu-nbd -c /dev/nbd0 "$W/sd.qcow2"
sleep 3
mkdir "$W/m"
mount "/dev/nbd0p$ROOT_PART" "$W/m"
cp -a "$MODULES_DIR" "$W/m/usr/lib/modules/"
umount "$W/m"
qemu-nbd -d /dev/nbd0
sleep 1

qemu-system-aarch64 -M virt -cpu cortex-a53 -m "${RAM:-512}" -smp 4 \
  -kernel "$W/k" -initrd "$W/initramfs" \
  -drive "if=none,id=d,file=$W/sd.qcow2,format=qcow2" \
  -device virtio-blk-pci,drive=d -display none -monitor none \
  -serial "file:$LOG" -device qemu-xhci -audiodev none,id=a -device usb-audio,audiodev=a \
  -netdev user,id=n,hostfwd=tcp::9080-:80,hostfwd=tcp::9780-:80 \
  -device virtio-net-pci,netdev=n \
  -append "$APPEND console=ttyAMA0 loglevel=4 systemd.show_status=1" &
P=$!

L=
for _ in $(seq 200); do
  L=$(curl -s -m 5 -o /dev/null -w '%{redirect_url}' http://127.0.0.1:9080/ || true)
  [ -n "$L" ] && break
  kill -0 $P 2>/dev/null || break
  sleep 5
done
echo "${LOG_TAG}: page after $(( $(date +%s) - T0 )) s"
k=${L##*k=}
[ -n "$k" ] || { echo "NO PAGE"; bad=1; }
if [ -n "$k" ]; then
  C=$(curl -s -m 60 -o "$W/p.html" -w '%{http_code}' "http://127.0.0.1:9780/?k=$k")
  N=$(curl -s -m 60 -o /dev/null -w '%{http_code}' "http://127.0.0.1:9780/")
  echo "${LOG_TAG}: with code $C, without $N, $(wc -c < "$W/p.html") bytes"
  [ "$C" = 200 ] && { [ "$N" = 302 ] || [ "$N" = 403 ]; } || bad=1
  grep -o '__RC_BOOT *= *{.\{0,500\}' "$W/p.html" | sed "s/$k/***/g" | head -2
fi
grep -a -i "resiz\|grow\|roomcurve\|failed" "$LOG" | cut -c1-160 | head -30
if [ "$bad" = 1 ]; then
  echo "--- end of the log"
  tail -c 9000 "$LOG"
fi
kill $P
wait $P 2>/dev/null
rm -rf "$W"
exit "$bad"
