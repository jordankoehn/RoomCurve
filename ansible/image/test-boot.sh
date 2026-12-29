#!/bin/bash
# Boots the finished image as a USB stick in a virtual machine, with a fake USB sound card, in UEFI and in BIOS mode; nothing is typed: only the browser address is used.
set -uo pipefail; IMG=$1; O=$(dirname "$IMG"); bad=0
OVMF=${OVMF:-/usr/share/ovmf/OVMF.fd}
[ -f "$OVMF" ] || for f in /usr/share/edk2/x64/OVMF.4m.fd /usr/share/edk2/x64/OVMF_CODE.4m.fd; do [ -f "$f" ] && { OVMF=$f; break; }; done
for M in uefi bios; do
  qemu-img create -q -f qcow2 -F raw -b "$IMG" "$O/t-$M.qcow2" 16G; FW=(); [ $M = uefi ] && FW=(-bios "$OVMF"); K=(); [ -w /dev/kvm ] && K=(-enable-kvm -cpu host)
  qemu-system-x86_64 "${K[@]}" "${FW[@]}" -m ${RAM:-2048} -smp 2 -display none -serial "file:$O/avvio-$M.log" -device qemu-xhci -drive "if=none,id=u,file=$O/t-$M.qcow2,format=qcow2" -device usb-storage,drive=u,bootindex=1 \
    -audiodev none,id=a -device usb-audio,audiodev=a -netdev user,id=n,hostfwd=tcp::9080-:80,hostfwd=tcp::9780-:80 -device e1000,netdev=n & P=$!
  T0=$(date +%s); L=; for i in $(seq 100); do L=$(curl -s -m 4 -o /dev/null -w '%{redirect_url}' http://127.0.0.1:9080/ || true); [ -n "$L" ] && break; sleep 3; done
  echo "$M: page after $(( $(date +%s) - T0 )) s"; k=${L##*k=}; [ -n "$k" ] || { echo "$M: NO PAGE"; bad=1; tail -40 "$O/avvio-$M.log"; }
  C=$(curl -s -m 10 -o /tmp/p.html -w '%{http_code}' "http://127.0.0.1:9780/?k=$k"); N=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:9780/"); echo "$M: with code $C, without code $N, page $(wc -c < /tmp/p.html) bytes, code length ${#k}"
  [ "$C" = 200 ] && { [ "$N" = 302 ] || [ "$N" = 403 ]; } && grep -q RoomCurve /tmp/p.html || bad=1; grep -o '__RC_BOOT *= *{.\{0,400\}' /tmp/p.html | sed "s/$k/***/g" | head -2; echo "$k" > /tmp/k-$M
  kill $P; wait $P 2>/dev/null; rm -f "$O/t-$M.qcow2"; done
# The image ships with no fixed web token: each first boot generates a fresh random code.
if [ -s /tmp/k-uefi ] && [ -s /tmp/k-bios ]; then
  [ "$(cat /tmp/k-uefi)" != "$(cat /tmp/k-bios)" ] || { echo "default web code was reused between boots"; bad=1; }
else
  bad=1
fi
exit $bad
