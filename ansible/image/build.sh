#!/bin/bash
# RoomCurve OS: builds a ready-to-flash image (experimental). Usage: sudo ansible/image/build.sh amd64|rpi OUT_DIR
# The base system is booted in a container of the same architecture and provisioned with the existing playbooks (connection: local), then cleaned:
# no accounts with a password, no SSH, no machine id, no secret code. Everything is created again on the first start of each machine.
set -euxo pipefail
KIND=$1; OUT=$(realpath "$2"); SRC=$(realpath "$(dirname "$0")/../.."); W=$(mktemp -d /var/tmp/rcos.XXXX); R=$W/root; IMG=$W/disk.img; mkdir -p "$R" "$OUT"
case $KIND in
  amd64) B=https://cloud.debian.org/images/cloud/trixie/latest; F=debian-13-generic-amd64.raw
    curl -fsSL -o "$W/$F" $B/$F; curl -fsSL $B/SHA512SUMS | grep " $F\$" | (cd "$W" && sha512sum -c -); mv "$W/$F" "$IMG"; ROOT=1; ESP=15 ;;
  rpi) U=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://downloads.raspberrypi.com/raspios_lite_arm64_latest); echo "$U"
    curl -fsSL -o "$W/a.img.xz" "$U"; echo "$(curl -fsSL "$U.sha256" | cut -d' ' -f1)  $W/a.img.xz" | sha256sum -c -; xz -dc "$W/a.img.xz" > "$IMG"; rm "$W/a.img.xz"; ROOT=2; ESP=1 ;;
esac
truncate -s 7G "$IMG"; [ $KIND = amd64 ] && sgdisk -e "$IMG"; growpart "$IMG" $ROOT
L=$(losetup -fP --show "$IMG"); e2fsck -fy "${L}p$ROOT" || true; resize2fs "${L}p$ROOT"; mount "${L}p$ROOT" "$R"
[ $KIND = amd64 ] && mount "${L}p$ESP" "$R/boot/efi" || mount "${L}p$ESP" "$R/boot/firmware"
grep PRETTY "$R/etc/os-release"
# the source of this very commit; nothing else from the build machine gets in
mkdir "$R/root/src"; git -C "$SRC" -c safe.directory='*' archive HEAD | tar -x -C "$R/root/src"
printf '[roomcurve_os]\nlocalhost ansible_connection=local\n' > "$R/root/hosts.ini"
cp "$SRC/ansible/group_vars/all.yml.example" "$R/root/src/ansible/group_vars/all.yml"
touch "$R/etc/cloud/cloud-init.disabled" 2>/dev/null || true
ln -sf /dev/null "$R/etc/systemd/system/systemd-networkd-wait-online.service"
cp --remove-destination /run/systemd/resolve/resolv.conf "$R/etc/resolv.conf"; ln -sf /dev/null "$R/etc/systemd/system/systemd-resolved.service"
systemd-nspawn --quiet --resolv-conf=off -D "$R" --boot --machine=rcos --console=pipe > "$OUT/boot-$KIND.log" 2>&1 & 
for i in $(seq 60); do systemctl -M rcos is-system-running 2>/dev/null | grep -q "running\|degraded" && break; sleep 2; done
in_() { systemd-run -M rcos --pipe --wait --quiet -p Environment=DEBIAN_FRONTEND=noninteractive -p Environment=HOME=/root -p WorkingDirectory=/root /bin/bash -euxc "$1"; }
in_ 'apt-get update; apt-get install -y python3-venv python3-apt git; python3 -m venv --system-site-packages /root/v; /root/v/bin/pip -q install "ansible-core>=2.19,<2.20"'
in_ 'cd src; /root/v/bin/ansible-playbook -i /root/hosts.ini ansible/site.yml'
in_ 'cd src; /root/v/bin/ansible-playbook -i /root/hosts.ini ansible/receivers.yml'
[ $KIND = amd64 ] && in_ 'sed -i "s/^Components:.*/Components: main contrib non-free-firmware/" /etc/apt/sources.list.d/*.sources 2>/dev/null || true; apt-get update; apt-get install -y --no-install-recommends firmware-iwlwifi firmware-realtek firmware-atheros firmware-brcm80211 firmware-mediatek firmware-sof-signed intel-microcode amd64-microcode cloud-guest-utils parted'
in_ 'apt-get install -y --no-install-recommends avahi-daemon libnss-mdns curl cloud-guest-utils'
echo "== state before cleaning"
in_ 'id roomcurve; U=$(id -u roomcurve); for s in roomcurve-server roomcurve-airplay roomcurve-spotify roomcurve-bluetooth; do echo "$s: $(runuser -u roomcurve -- env XDG_RUNTIME_DIR=/run/user/$U systemctl --user is-enabled $s) $(runuser -u roomcurve -- env XDG_RUNTIME_DIR=/run/user/$U systemctl --user is-active $s || true)"; done; systemctl is-enabled roomcurve-bluetooth-pairing "bt-agent@hci0" || true; cat /run/roomcurve-bluetooth/pairing.json || true; . /etc/os-release; echo $PRETTY_NAME'
# image-only pieces: first page without a screen, bigger partition at first start, wired network
install -m755 "$SRC/ansible/image/roomcurve-welcome.js" "$R/usr/local/bin/roomcurve-welcome"
install -m755 "$SRC/ansible/image/roomcurve-grow" "$R/usr/local/bin/roomcurve-grow"
install -m644 "$SRC"/ansible/image/*.service "$R/etc/systemd/system/"
in_ 'systemctl enable roomcurve-welcome roomcurve-grow avahi-daemon'
[ $KIND = amd64 ] && printf '[Match]\nName=en* eth*\n[Network]\nDHCP=yes\n' > "$R/etc/systemd/network/80-roomcurve.network" && rm -f "$R/etc/systemd/system/systemd-resolved.service" && in_ 'apt-get install -y systemd-resolved; systemctl enable systemd-networkd systemd-resolved || true; rm -f /etc/netplan/*.yaml; apt-get purge -y cloud-init || true'
in_ 'systemctl disable userconfig.service 2>/dev/null || true; systemctl mask ssh.service ssh.socket sshswitch.service 2>/dev/null || true; passwd -l root || true
  U=$(id -u roomcurve); systemctl stop user@$U; systemctl stop roomcurve-updater || true
  # Official images update themselves by default; "local" is only the way this image was built.
  printf '{"source":"image","autoUpdate":true}\n' > /etc/roomcurve/update-policy.json
  rm -rf /var/lib/roomcurve/* /var/lib/roomcurve-bluetooth/* /var/lib/roomcurve-update/* /run/roomcurve-update /root/v /root/src /root/hosts.ini /root/.ansible /root/.cache /var/cache/roomcurve
  apt-mark auto autoconf automake build-essential libasound2-dev libavahi-client-dev libavahi-common-dev libavcodec-dev libavformat-dev libavutil-dev libconfig-dev libgcrypt20-dev libplist-dev libpopt-dev libpulse-dev libsodium-dev libsoxr-dev libssl-dev libswresample-dev libtool pkg-config uuid-dev xxd python3-venv git >/dev/null || true
  apt-mark manual $(for b in /usr/local/bin/shairport-sync /usr/local/bin/nqptp /usr/local/bin/camilladsp; do ldd $b | sed -n "s/.*=> \(\/[^ ]*\).*/\1/p"; done | sort -u | while read f; do dpkg -S "$(realpath $f)" 2>/dev/null | cut -d: -f1; done | sort -u) >/dev/null
  apt-get autoremove -y --purge; for b in shairport-sync nqptp camilladsp; do ldd /usr/local/bin/$b | grep "not found" && exit 1; done; /usr/local/bin/shairport-sync -V; camilladsp --version; node --version; librespot --version || true
  apt-get clean; rm -rf /var/lib/apt/lists/* /var/log/journal/* /tmp/* /etc/ssh/ssh_host_*; journalctl --rotate --vacuum-time=1s || true; echo roomcurve > /etc/hostname; sed -i "s/^127.0.1.1.*/127.0.1.1 roomcurve/" /etc/hosts; grep -q roomcurve /etc/hosts || echo "127.0.1.1 roomcurve" >> /etc/hosts'
machinectl poweroff rcos; rm -f "$R/etc/systemd/system/systemd-resolved.service"; for i in $(seq 40); do machinectl show rcos >/dev/null 2>&1 || break; sleep 1; done; sleep 2
rm -f "$R/etc/systemd/system/systemd-networkd-wait-online.service"; : > "$R/etc/machine-id"; rm -f "$R/var/lib/dbus/machine-id" "$R/var/lib/systemd/random-seed"
[ $KIND = amd64 ] && { rm -f "$R/etc/resolv.conf"; ln -s /run/systemd/resolve/stub-resolv.conf "$R/etc/resolv.conf"; } || rm -f "$R/etc/resolv.conf"
echo "== accounts with a password:"; awk -F: '$2 ~ /^\$/ {print $1}' "$R/etc/shadow"; ls -la "$R/var/lib/roomcurve"; df -h "$R" | tail -1
fstrim -v "$R" || true; umount -R "$R"; e2fsck -fy "${L}p$ROOT" || true; zerofree "${L}p$ROOT" || true; losetup -d "$L"
P=$OUT/RoomCurve-OS-$KIND.img; mv "$IMG" "$P"; xz -T0 -6 -k "$P"; ls -l "$OUT"; sha256sum "$P.xz" | sed "s#$OUT/##" > "$P.xz.sha256"
