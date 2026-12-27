#!/bin/bash
# Starts the finished Raspberry Pi image without a Raspberry: the image's own system and first start (its initramfs and command line), on an emulated
# ARM machine with Cortex-A53 cores, 512 MB, a fake USB sound card and wired network. The kernel is a generic one: the Raspberry's own kernel, firmware and Wi-Fi are NOT tested here.
set -uo pipefail; IMG=$(realpath "$1"); HOW=virt; O=$(dirname "$IMG"); W=$(mktemp -d); LOG=$O/avvio-$HOW.log; bad=0
S=$(sfdisk -J "$IMG" | python3 -c 'import json,sys;print(json.load(sys.stdin)["partitiontable"]["partitions"][0]["start"]*512)'); B="$IMG@@$S"
mdir -b -i "$B" :: | tr '\n' ' '; echo; mcopy -i "$B" ::cmdline.txt ::config.txt "$W/"
if [ -n "${INITRAMFS:-}" ]; then cp "$INITRAMFS" "$W/initramfs8"; else mcopy -i "$B" ::initramfs8 "$W/"; fi
cat "$W/cmdline.txt"; grep -v '^#\|^$' "$W/config.txt"
qemu-img create -q -f qcow2 -F raw -b "$IMG" "$W/sd.qcow2" 16G; T0=$(date +%s)
# Generic arm64 kernel: the emulated board is not a Raspberry; its modules go in the temporary copy only.
# On non-arm hosts, pass KERNEL=/path/to/vmlinuz and MODULES_DIR=/path/to/modules/<version>.
K=${KERNEL:-}
if [ -z "$K" ]; then
  K=$(ls /boot/vmlinuz-*-generic 2>/dev/null | sort -V | tail -1 || true)
fi
if [ -z "$K" ]; then
  echo "test-boot-rpi: set KERNEL=/path/to/arm64/vmlinuz and MODULES_DIR=/path/to/modules/<version>" >&2
  exit 2
fi
if [ -z "${MODULES_DIR:-}" ]; then
  V=${K##*vmlinuz-}
  MODULES_DIR="/lib/modules/$V"
fi
[ -d "$MODULES_DIR" ] || { echo "test-boot-rpi: modules directory not found: $MODULES_DIR" >&2; exit 2; }
zcat "$K" > "$W/k" 2>/dev/null || cp "$K" "$W/k"
modprobe nbd max_part=8; qemu-nbd -c /dev/nbd0 "$W/sd.qcow2"; sleep 3; mkdir "$W/m"; mount /dev/nbd0p2 "$W/m"; cp -a "$MODULES_DIR" "$W/m/usr/lib/modules/"; umount "$W/m"; qemu-nbd -d /dev/nbd0; sleep 1
qemu-system-aarch64 -M virt -cpu cortex-a53 -m "${RAM:-512}" -smp 4 -kernel "$W/k" -initrd "$W/initramfs8" -drive "if=none,id=d,file=$W/sd.qcow2,format=qcow2" -device virtio-blk-pci,drive=d -display none -monitor none -serial "file:$LOG" -device qemu-xhci -audiodev none,id=a -device usb-audio,audiodev=a \
  -netdev user,id=n,hostfwd=tcp::9080-:80,hostfwd=tcp::9780-:80 -device virtio-net-pci,netdev=n -append "$(sed "s/console=[^ ]*//g; s/quiet//; s/init=[^ ]*//" "$W/cmdline.txt") console=ttyAMA0 loglevel=4 systemd.show_status=1" & P=$!
L=; for i in $(seq 200); do L=$(curl -s -m 5 -o /dev/null -w '%{redirect_url}' http://127.0.0.1:9080/ || true); [ -n "$L" ] && break; kill -0 $P 2>/dev/null || break; sleep 5; done
echo "virt: page after $(( $(date +%s) - T0 )) s"; k=${L##*k=}; [ -n "$k" ] || { echo "NO PAGE"; bad=1; }
[ -n "$k" ] && { C=$(curl -s -m 60 -o "$W/p.html" -w '%{http_code}' "http://127.0.0.1:9780/?k=$k"); N=$(curl -s -m 60 -o /dev/null -w '%{http_code}' "http://127.0.0.1:9780/"); echo "virt: with code $C, without $N, $(wc -c < "$W/p.html") bytes"; [ "$C" = 200 ] && { [ "$N" = 302 ] || [ "$N" = 403 ]; } || bad=1; grep -o '__RC_BOOT *= *{.\{0,500\}' "$W/p.html" | sed "s/$k/***/g" | head -2; }
grep -a -i "resiz\|grow\|roomcurve\|failed" "$LOG" | cut -c1-160 | head -30; [ $bad = 1 ] && { echo "--- end of the log"; tail -c 9000 "$LOG"; }; kill $P; wait $P 2>/dev/null; rm -rf "$W"; exit $bad
