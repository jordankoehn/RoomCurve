#!/bin/bash
# RoomCurve OS: builds a ready-to-flash image (experimental).
# Usage: sudo ansible/image/build.sh amd64|rpi|armbian OUT_DIR
# For armbian set ROOMCURVE_BOARD to the Armbian board name (for example
# ROOMCURVE_BOARD=Orangepizero2w, Rock-4se or Odroidn2l).
#
# The base system is booted in a container of the same architecture and
# provisioned with the existing playbooks (connection: local), cleaned so no
# account has a password, SSH and machine id are reset, then a trailing FAT
# setup partition with the first-boot configuration files is appended.
set -euxo pipefail

KIND=${1:?usage: build.sh amd64|rpi|armbian OUT_DIR}
OUT=$(realpath "$2")
SRC=$(realpath "$(dirname "$0")/../..")
W=$(mktemp -d /var/tmp/rcos.XXXX)
R=$W/root
IMG=$W/disk.img
L=
INIT_PID=
TARGET_ARCH=
ROOT=
ESP=
BOOT_MOUNT=
IMAGE_NAME=$KIND
BASE_FILE=
BASE_SOURCE=
BASE_SHA256=
mkdir -p "$R" "$OUT"

container_nsenter() {
  nsenter -t "$INIT_PID" -m -p -u -i -- \
    env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
      HOME=/root DEBIAN_FRONTEND=noninteractive TERM=dumb "$@"
}

# Run a command inside the build container as root.
in_() {
  container_nsenter /bin/bash -euxc "cd /root && $1"
}

download_base_image() {
  case $KIND in
    amd64)
      local base=https://cloud.debian.org/images/cloud/trixie/latest
      local file=debian-13-generic-amd64.raw
      curl -fsSL -o "$W/$file" "$base/$file"
      curl -fsSL "$base/SHA512SUMS" | grep " $file\$" | (cd "$W" && sha512sum -c -)
      BASE_FILE=$file
      BASE_SOURCE=$base/$file
      BASE_SHA256=$(sha256sum "$W/$file" | cut -d' ' -f1)
      mv "$W/$file" "$IMG"
      ROOT=1
      ESP=15
      BOOT_MOUNT=/boot/efi
      TARGET_ARCH=x86_64
      IMAGE_NAME=amd64
      ;;
    rpi)
      local url sha
      url=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://downloads.raspberrypi.com/raspios_lite_arm64_latest)
      echo "$url"
      curl -fsSL -o "$W/a.img.xz" "$url"
      sha=$(curl -fsSL "$url.sha256" | cut -d' ' -f1)
      echo "$sha  $W/a.img.xz" | sha256sum -c -
      BASE_FILE=$(basename "$url")
      BASE_SOURCE=$url
      BASE_SHA256=$sha
      xz -dc "$W/a.img.xz" > "$IMG"
      rm "$W/a.img.xz"
      ROOT=2
      ESP=1
      BOOT_MOUNT=/boot/firmware
      TARGET_ARCH=arm64
      IMAGE_NAME=rpi
      ;;
    armbian)
      local board=${ROOMCURVE_BOARD:?set ROOMCURVE_BOARD to an Armbian board name}
      local url sha256 file slug asset_board
      slug=$(python3 -c 'import re,sys; print(re.sub(r"[^a-z0-9]+","-",sys.argv[1].lower()).strip("-"))' "$board")
      IMAGE_NAME=$slug
      if [ -n "${ROOMCURVE_BASE_IMAGE:-}" ]; then
        echo "using ROOMCURVE_BASE_IMAGE=$ROOMCURVE_BASE_IMAGE for $board"
        BASE_FILE=$(basename "$ROOMCURVE_BASE_IMAGE")
        BASE_SOURCE=$ROOMCURVE_BASE_IMAGE
        if [ -f "$ROOMCURVE_BASE_IMAGE" ]; then
          BASE_SHA256=$(sha256sum "$ROOMCURVE_BASE_IMAGE" | cut -d' ' -f1)
          if [ "${ROOMCURVE_BASE_IMAGE%.xz}" != "$ROOMCURVE_BASE_IMAGE" ]; then
            xz -dc "$ROOMCURVE_BASE_IMAGE" > "$IMG"
          else
            cp "$ROOMCURVE_BASE_IMAGE" "$IMG"
          fi
        else
          curl -fsSL -o "$W/armbian.img.xz" "$ROOMCURVE_BASE_IMAGE"
          BASE_SHA256=$(sha256sum "$W/armbian.img.xz" | cut -d' ' -f1)
          xz -dc "$W/armbian.img.xz" > "$IMG"
          rm "$W/armbian.img.xz"
        fi
      else
        IFS=$'\t' read -r url sha256 file slug asset_board <<< "$(
          python3 "$SRC/ansible/image/armbian-board.py" "$board"
        )"
        echo "Armbian board: $asset_board ($file)"
        curl -fsSL -o "$W/$file" "$url"
        echo "$sha256  $W/$file" | sha256sum -c -
        BASE_FILE=$file
        BASE_SOURCE=$url
        BASE_SHA256=$sha256
        xz -dc "$W/$file" > "$IMG"
        rm "$W/$file"
        IMAGE_NAME=$slug
      fi
      ROOT=1
      ESP=
      BOOT_MOUNT=
      TARGET_ARCH=arm64
      ;;
    *)
      echo "unknown image kind: $KIND (expected amd64, rpi or armbian)" >&2
      exit 2
      ;;
  esac
}

validate_base_image() {
  if [ "$KIND" = armbian ]; then
    python3 - "$IMG" <<'PY'
import json, subprocess, sys
img = sys.argv[1]
table = json.loads(subprocess.check_output(['sfdisk', '-J', img]))['partitiontable']
parts = table.get('partitions', [])
if table.get('label') != 'dos' or len(parts) != 1:
    print('Armbian base must have a single MBR partition', file=sys.stderr)
    sys.exit(1)
if str(parts[0].get('type', '')).lower() not in ('83', '0x83'):
    print('Armbian base partition 1 is not Linux ext4', file=sys.stderr)
    sys.exit(1)
PY
  fi
}

verify_rootfs_architecture() {
  local want=$TARGET_ARCH
  [ -n "$want" ] || return 0
  python3 - "$R" "$want" <<'PY'
import os, struct, sys
root, want = sys.argv[1], sys.argv[2]
expected = {'arm64': 183, 'x86_64': 62}[want]
for rel in ('usr/bin/bash', 'bin/bash', 'usr/bin/dash', 'bin/dash', 'usr/bin/busybox', 'bin/busybox'):
    path = os.path.join(root, rel)
    try:
        with open(path, 'rb') as f:
            h = f.read(20)
    except OSError:
        continue
    if h[:4] == b'\x7fELF' and len(h) >= 20:
        machine = struct.unpack('<H', h[18:20])[0]
        if machine != expected:
            print(f'base image architecture mismatch: expected {want}, found ELF machine {machine}', file=sys.stderr)
            sys.exit(1)
        sys.exit(0)
print('could not determine base image architecture', file=sys.stderr)
sys.exit(1)
PY
}

mount_base_rootfs() {
  validate_base_image
  truncate -s 7G "$IMG"
  if [ "$KIND" = amd64 ]; then sgdisk -e "$IMG"; fi
  growpart "$IMG" "$ROOT"
  L=$(losetup -fP --show "$IMG")
  e2fsck -fy "${L}p$ROOT" || true
  resize2fs "${L}p$ROOT"
  mount "${L}p$ROOT" "$R"
  if [ -n "$ESP" ]; then
    mount "${L}p$ESP" "$R$BOOT_MOUNT"
  fi
  verify_rootfs_architecture
  grep PRETTY "$R/etc/os-release"
}

prepare_build_container() {
  # The source of this commit; nothing else from the build machine gets in.
  # ROOMCURVE_SOURCE_REV can point at a commit or stash for local testing.
  mkdir "$R/root/src"
  git -C "$SRC" -c safe.directory='*' archive "${ROOMCURVE_SOURCE_REV:-HEAD}" | tar -x -C "$R/root/src"
  printf '[roomcurve_os]\nlocalhost ansible_connection=local\n' > "$R/root/hosts.ini"
  cp "$SRC/ansible/group_vars/all.yml.roomcurveos.example" "$R/root/src/ansible/group_vars/all.yml"

  touch "$R/etc/cloud/cloud-init.disabled" 2>/dev/null || true
  ln -sf /dev/null "$R/etc/systemd/system/systemd-networkd-wait-online.service"
  # Keep NetworkManager off while the container shares the build host's
  # network; it is enabled again before poweroff.
  ln -sf /dev/null "$R/etc/systemd/system/NetworkManager.service"
  if [ -f /run/systemd/resolve/resolv.conf ]; then
    cp --remove-destination /run/systemd/resolve/resolv.conf "$R/etc/resolv.conf"
  else
    cp --remove-destination /etc/resolv.conf "$R/etc/resolv.conf"
  fi
  ln -sf /dev/null "$R/etc/systemd/system/systemd-resolved.service"

  if [ "$KIND" = armbian ]; then
    # Keep Armbian's board Wi-Fi/Bluetooth services enabled (for example
    # aw859a-wifi/aw859a-bluetooth on Orange Pi Zero 2W); only its first-run
    # and resize helpers must not run alongside ours.
    ln -sf /dev/null "$R/etc/systemd/system/armbian-firstrun.service"
    ln -sf /dev/null "$R/etc/systemd/system/armbian-resize-filesystem.service"
  fi

  # On some hosts /sys is mounted read-only inside systemd-nspawn, which makes
  # systemd-tmpfiles fail on /sys/kernel/debug and cascades into other units.
  # Temporarily hide that tmpfiles entry; it is restored before unmount.
  if [ -f "$R/usr/lib/tmpfiles.d/sys-kernel-debug.conf" ]; then
    mv "$R/usr/lib/tmpfiles.d/sys-kernel-debug.conf" "$W/sys-kernel-debug.conf"
  fi

  # Cross-architecture builds under qemu-user need a small preload helper so
  # systemd's /proc/self/fd executor and SO_PEERGROUPS behave like native.
  if [ -z "${ROOMCURVE_CROSS_EXEC_SO:-}" ] && [ "$TARGET_ARCH" = arm64 ] && [ "$(uname -m)" != aarch64 ]; then
    if ! command -v clang >/dev/null || ! command -v ld.lld >/dev/null; then
      echo "cross-arch arm64 build needs clang and lld (or set ROOMCURVE_CROSS_EXEC_SO)" >&2
      exit 1
    fi
    ROOMCURVE_CROSS_EXEC_SO=$W/roomcurve-crossexec.so
    clang --target=aarch64-linux-gnu -shared -fPIC -nostdlib -fuse-ld=lld \
      -Wl,-soname,roomcurve-crossexec.so -o "$ROOMCURVE_CROSS_EXEC_SO" \
      "$SRC/ansible/image/roomcurve-crossexec.c"
  fi
  if [ -n "${ROOMCURVE_CROSS_EXEC_SO:-}" ]; then
    install -m755 "$ROOMCURVE_CROSS_EXEC_SO" "$R/usr/lib/roomcurve-crossexec.so"
    echo /usr/lib/roomcurve-crossexec.so > "$R/etc/ld.so.preload"
  fi

  systemd-nspawn --quiet --resolv-conf=off -D "$R" --boot --machine=rcos --console=pipe > "$OUT/boot-$IMAGE_NAME.log" 2>&1 &
  wait_for_container
}

wait_for_container() {
  local state
  for _ in $(seq 60); do
    INIT_PID=$(machinectl show rcos --property=Leader --value 2>/dev/null || true)
    if [ -n "$INIT_PID" ]; then
      state=$(timeout 5 nsenter -t "$INIT_PID" -m -p -u -i -- \
        env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root \
        /bin/bash -c 'systemctl is-system-running' 2>/dev/null || true)
      case "$state" in
        running|degraded) return 0 ;;
      esac
    fi
    sleep 2
  done
  echo "container rcos did not finish booting" >&2
  return 1
}

provision_rootfs() {
  in_ 'apt-get update; apt-get install -y python3-venv python3-apt git; python3 -m venv --system-site-packages /root/v; /root/v/bin/pip -q install "ansible-core>=2.19,<2.20"'
  in_ 'cd src; /root/v/bin/ansible-playbook -i /root/hosts.ini ansible/site.yml'
  in_ 'cd src; /root/v/bin/ansible-playbook -i /root/hosts.ini ansible/receivers.yml'

  if [ "$KIND" = amd64 ]; then
    in_ 'sed -i "s/^Components:.*/Components: main contrib non-free-firmware/" /etc/apt/sources.list.d/*.sources 2>/dev/null || true
      apt-get update
      apt-get install -y --no-install-recommends firmware-iwlwifi firmware-realtek firmware-atheros firmware-brcm80211 firmware-mediatek firmware-sof-signed intel-microcode amd64-microcode cloud-guest-utils parted'
  fi

  in_ 'apt-get install -y --no-install-recommends avahi-daemon libnss-mdns curl cloud-guest-utils network-manager wpasupplicant openssh-server iw systemd-resolved'

  echo "== state before cleaning"
  in_ 'id roomcurve
    U=$(id -u roomcurve)
    for s in roomcurve-server roomcurve-airplay roomcurve-spotify roomcurve-bluetooth; do
      echo "$s: $(runuser -u roomcurve -- env XDG_RUNTIME_DIR=/run/user/$U systemctl --user is-enabled $s) $(runuser -u roomcurve -- env XDG_RUNTIME_DIR=/run/user/$U systemctl --user is-active $s || true)"
    done
    systemctl is-enabled roomcurve-bluetooth-pairing "bt-agent@hci0" || true
    cat /run/roomcurve-bluetooth/pairing.json || true
    . /etc/os-release
    echo "$PRETTY_NAME"'
}

install_image_files() {
  install -m755 "$SRC/ansible/image/roomcurve-firstboot" "$R/usr/local/bin/roomcurve-firstboot"
  install -m755 "$SRC/ansible/image/roomcurve-grow" "$R/usr/local/bin/roomcurve-grow"
  install -m644 "$SRC/ansible/image/roomcurve-firstboot.service" \
    "$SRC/ansible/image/roomcurve-grow.service" "$R/etc/systemd/system/"
  install -m644 "$SRC/ansible/group_vars/all.yml.example" "$R/etc/roomcurve/all.yml.example"
  # Only the ready-to-flash image redirects the bare http://roomcurve.local
  # page to the code-filled UI during the first 15 minutes after power-on.
  install -d -m755 "$R/etc/systemd/user/roomcurve-server.service.d"
  printf '[Service]\nEnvironment=ROOMCURVE_WELCOME=1\n' > "$R/etc/systemd/user/roomcurve-server.service.d/20-welcome.conf"
  chmod 644 "$R/etc/systemd/user/roomcurve-server.service.d/20-welcome.conf"
  local base_license
  case $KIND in
    amd64) base_license="Debian GNU/Linux packages; see /usr/share/doc/*/copyright" ;;
    rpi) base_license="Raspberry Pi OS/Debian packages; see /usr/share/doc/*/copyright" ;;
    armbian) base_license="Armbian (GPL-2.0) and Debian packages; see /usr/share/doc/*/copyright and upstream licenses" ;;
  esac
  install -d -m755 "$R/etc/roomcurve"
  cat > "$R/etc/roomcurve/image-base.txt" <<EOF
RoomCurve OS image base
target=$KIND
board=${ROOMCURVE_BOARD:-}
base_file=$BASE_FILE
base_source=$BASE_SOURCE
base_sha256=$BASE_SHA256
license=$base_license
built_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)
EOF
  chmod 644 "$R/etc/roomcurve/image-base.txt"
  in_ 'systemctl enable roomcurve-firstboot roomcurve-grow avahi-daemon'
}

configure_boot_console() {
  # The cloud base image lists console=ttyS0 last, so /dev/console (where the
  # installer runs) points at the serial port instead of the VGA console.
  [ "$KIND" = amd64 ] || return 0
  [ -f "$R/etc/default/grub" ] || return 0
  python3 - "$R" <<'PY'
import os, re, sys

root = sys.argv[1]
# Update /etc/default/grub so future update-grub runs keep the order.
default = os.path.join(root, 'etc/default/grub')
with open(default, encoding='utf-8') as f:
    text = f.read()

def fix_default(match):
    key, value = match.group(1), match.group(2).split()
    value = [arg for arg in value if arg != 'console=tty0'] + ['console=tty0']
    return f'{key}="{" ".join(value)}"'

text, count = re.subn(r'^(GRUB_CMDLINE_LINUX)="([^"]*)"', fix_default,
                      text, count=1, flags=re.M)
if not count:
    raise SystemExit('GRUB_CMDLINE_LINUX not found in /etc/default/grub')
with open(default, 'w', encoding='utf-8') as f:
    f.write(text)

# Also patch the generated grub.cfg directly; update-grub cannot probe the
# root device reliably inside the build container.
grub_cfg = os.path.join(root, 'boot/grub/grub.cfg')
if os.path.exists(grub_cfg):
    with open(grub_cfg, encoding='utf-8') as f:
        lines = f.readlines()
    fixed = []
    for line in lines:
        if re.match(r'^\s*linux\s', line) and 'console=tty0' in line:
            newline = '\n' if line.endswith('\n') else ''
            body = line[:-1] if newline else line
            body = re.sub(r'\s*\bconsole=tty0\b', '', body)
            line = body + ' console=tty0' + newline
        fixed.append(line)
    with open(grub_cfg, 'w', encoding='utf-8') as f:
        f.writelines(fixed)
PY
}

configure_network_services() {
  # NetworkManager manages Ethernet and Wi-Fi on both images; systemd-resolved does DNS.
  rm -f "$R/etc/systemd/system/systemd-resolved.service" \
    "$R/etc/systemd/system/NetworkManager.service"
  in_ 'systemctl daemon-reload
    systemctl disable userconfig.service cloud-init cloud-init-local cloud-config cloud-final armbian-firstrun.service armbian-resize-filesystem.service 2>/dev/null || true
    systemctl disable --now systemd-networkd NetworkManager 2>/dev/null || true
    rm -f /etc/systemd/network/*.network /etc/netplan/*.yaml
    mkdir -p /etc/NetworkManager/system-connections /etc/NetworkManager/conf.d /etc/ssh/sshd_config.d
    rm -f /etc/NetworkManager/system-connections/*
    printf "[main]\ndns=systemd-resolved\nplugins=keyfile\n" > /etc/NetworkManager/conf.d/roomcurve.conf
    systemctl enable NetworkManager systemd-resolved
    systemctl enable wpa_supplicant 2>/dev/null || true'
}

clean_rootfs() {
  in_ 'systemctl mask ssh.service ssh.socket sshd.service sshswitch.service 2>/dev/null || true
    passwd -l root || true
    apt-get purge -y cloud-init 2>/dev/null || true

    U=$(id -u roomcurve)
    systemctl stop user@$U
    systemctl stop roomcurve-updater || true
    # Official images update themselves by default; "local" is only the way this image was built.
    printf "{\"source\":\"image\",\"autoUpdate\":true}\n" > /etc/roomcurve/update-policy.json
    rm -rf /var/lib/roomcurve/* /var/lib/roomcurve-bluetooth/* \
      /var/lib/roomcurve-update/* /run/roomcurve-update \
      /root/v /root/src /root/hosts.ini /root/.ansible /root/.cache /var/cache/roomcurve

    apt-mark auto autoconf automake build-essential libasound2-dev libavahi-client-dev \
      libavahi-common-dev libavcodec-dev libavformat-dev libavutil-dev libconfig-dev \
      libgcrypt20-dev libplist-dev libpopt-dev libpulse-dev libsodium-dev libsoxr-dev \
      libssl-dev libswresample-dev libtool pkg-config uuid-dev xxd python3-venv git >/dev/null || true
    apt-mark manual $(for b in /usr/local/bin/shairport-sync /usr/local/bin/nqptp /usr/local/bin/camilladsp; do
      ldd $b | sed -n "s/.*=> \(\/[^ ]*\).*/\1/p"
    done | sort -u | while read -r f; do
      dpkg -S "$(realpath $f)" 2>/dev/null | cut -d: -f1
    done | sort -u) >/dev/null
    apt-get autoremove -y --purge

    for b in shairport-sync nqptp camilladsp; do
      ldd /usr/local/bin/$b | grep "not found" && exit 1
    done
    /usr/local/bin/shairport-sync -V
    camilladsp --version
    node --version
    librespot --version || true

    apt-get clean
    rm -rf /var/lib/apt/lists/* /var/log/journal/* /tmp/* /etc/ssh/ssh_host_*
    # Ansible apt tasks use cache_valid_time and check /var/lib/apt/lists mtime
    # (or update-success-stamp) before deciding to run apt-get update. Mark the
    # cleaned, empty cache as very old so the first playbook run refreshes it.
    rm -f /var/lib/apt/periodic/update-success-stamp
    touch -d @0 /var/lib/apt/lists
    if [ -f /etc/armbian-release ]; then
      rm -f /root/.not_logged_in_yet
      systemctl mask armbian-firstrun.service armbian-resize-filesystem.service 2>/dev/null || true
    fi
    journalctl --rotate --vacuum-time=1s || true
    echo roomcurve > /etc/hostname
    sed -i "s/^127.0.1.1.*/127.0.1.1 roomcurve/" /etc/hosts
    grep -q roomcurve /etc/hosts || echo "127.0.1.1 roomcurve" >> /etc/hosts'
}

finalize_rootfs() {
  local old_fs_uuid= old_root_partuuid= old_esp_partuuid=
  local new_fs_uuid= new_root_partuuid= new_esp_partuuid= new_disk_guid=
  container_nsenter /bin/bash -c 'systemctl poweroff' || true
  for _ in $(seq 40); do
    machinectl show rcos >/dev/null 2>&1 || break
    sleep 1
  done
  sleep 2
  if [ -f "$W/sys-kernel-debug.conf" ]; then
    mv "$W/sys-kernel-debug.conf" "$R/usr/lib/tmpfiles.d/sys-kernel-debug.conf"
  fi
  rm -f "$R/etc/ld.so.preload" "$R/usr/lib/roomcurve-crossexec.so"

  # NetworkManager owns networking; keep networkd-wait-online masked so it does
  # not start and time out on boot.
  ln -sf /dev/null "$R/etc/systemd/system/systemd-networkd-wait-online.service"
  rm -f "$R/etc/systemd/system/network-online.target.wants/systemd-networkd-wait-online.service"
  : > "$R/etc/machine-id"
  rm -f "$R/var/lib/dbus/machine-id" "$R/var/lib/systemd/random-seed"
  rm -f "$R/etc/resolv.conf"
  ln -s /run/systemd/resolve/stub-resolv.conf "$R/etc/resolv.conf"

  echo "== accounts with a password:"
  awk -F: '$2 ~ /^\$/ {print $1}' "$R/etc/shadow"
  ls -la "$R/var/lib/roomcurve"
  df -h "$R" | tail -1

  # Give every built image a unique root filesystem/partition identity so
  # GRUB and the kernel cannot select another RoomCurve disk's root when an
  # installer USB and an installed target are attached together.
  if [ "$KIND" = amd64 ]; then
    old_fs_uuid=$(blkid -c /dev/null -s UUID -o value "${L}p$ROOT")
    old_root_partuuid=$(blkid -c /dev/null -s PARTUUID -o value "${L}p$ROOT")
    old_esp_partuuid=$(blkid -c /dev/null -s PARTUUID -o value "${L}p$ESP")
    new_fs_uuid=$(cat /proc/sys/kernel/random/uuid)
    new_root_partuuid=$(cat /proc/sys/kernel/random/uuid)
    new_esp_partuuid=$(cat /proc/sys/kernel/random/uuid)
    new_disk_guid=$(cat /proc/sys/kernel/random/uuid)
    python3 "$SRC/ansible/image/rewrite-image-ids" "$R" \
      --old-fs-uuid "$old_fs_uuid" --new-fs-uuid "$new_fs_uuid" \
      --old-root-partuuid "$old_root_partuuid" --new-root-partuuid "$new_root_partuuid" \
      --old-esp-partuuid "$old_esp_partuuid" --new-esp-partuuid "$new_esp_partuuid"
  fi

  fstrim -v "$R" || true
  umount -R "$R"
  if [ "$KIND" = amd64 ]; then
    tune2fs -U "$new_fs_uuid" "${L}p$ROOT" >/dev/null
  fi
  e2fsck -fy "${L}p$ROOT" || true
  zerofree "${L}p$ROOT" || true
  losetup -d "$L"
  L=
  if [ "$KIND" = amd64 ]; then
    # Update the GPT entries only after detaching the loop device.
    sfdisk --part-uuid "$IMG" "$ROOT" "$new_root_partuuid" >/dev/null
    sfdisk --part-uuid "$IMG" "$ESP" "$new_esp_partuuid" >/dev/null
    sgdisk -U "$new_disk_guid" "$IMG" >/dev/null
  fi
}

shrink_rootfs() {
  # Minimize the raw image. The first boot grows the root filesystem back to
  # the whole card or disk through roomcurve-grow.
  local slack_mib=${ROOMCURVE_SHRINK_SLACK_MIB:-256}
  local loop part_start old_part_size table_label geom
  local block_size fs_blocks slack_blocks new_blocks part_bytes new_part_size
  local root_end img_sectors

  case $slack_mib in
    ''|*[!0-9]*)
      echo "ROOMCURVE_SHRINK_SLACK_MIB must be a non-negative integer" >&2
      exit 2
      ;;
  esac

  loop=$(losetup -fP --show "$IMG")
  udevadm settle --timeout=5 || true
  e2fsck -fy "${loop}p$ROOT" || true
  resize2fs -M "${loop}p$ROOT"

  block_size=$(dumpe2fs -h "${loop}p$ROOT" 2>/dev/null |
    awk -F: '/^Block size:/ {gsub(/[ \t]/, "", $2); print $2}')
  fs_blocks=$(dumpe2fs -h "${loop}p$ROOT" 2>/dev/null |
    awk -F: '/^Block count:/ {gsub(/[ \t]/, "", $2); print $2}')
  if [ -z "$block_size" ] || [ -z "$fs_blocks" ]; then
    echo "could not read root filesystem size after shrink" >&2
    exit 1
  fi
  slack_blocks=$(( slack_mib * 1024 * 1024 / block_size ))
  new_blocks=$(( fs_blocks + slack_blocks ))
  if [ "$new_blocks" -gt "$fs_blocks" ]; then
    resize2fs "${loop}p$ROOT" "$new_blocks"
  fi
  e2fsck -fy "${loop}p$ROOT" || true
  losetup -d "$loop"

  geom=$(python3 - "$IMG" "$ROOT" <<'PY'
import json, subprocess, sys
img, root = sys.argv[1], int(sys.argv[2])
table = json.loads(subprocess.check_output(['sfdisk', '-J', img]))['partitiontable']
parts = table.get('partitions', [])
rootpart = next((p for p in parts if p.get('node') == f'{img}{root}'), None)
if rootpart is None:
    rootpart = next((p for p in parts if str(p.get('node', '')).endswith(str(root))), None)
if rootpart is None:
    sys.exit(f'root partition {root} not found')
root_end = int(rootpart['start']) + int(rootpart['size'])
for p in parts:
    if p is rootpart:
        continue
    if int(p['start']) + int(p['size']) > root_end:
        sys.exit('root partition is not the last partition; cannot shrink image')
print(table.get('label', ''), int(rootpart['start']), int(rootpart['size']))
PY
  ) || exit 1
  read -r table_label part_start old_part_size <<< "$geom"

  part_bytes=$(( new_blocks * block_size ))
  new_part_size=$(( (part_bytes + 511) / 512 ))
  new_part_size=$(( (new_part_size + 2047) / 2048 * 2048 ))
  if [ "$new_part_size" -ge "$old_part_size" ]; then
    echo "refusing to shrink root partition: new size $new_part_size >= current $old_part_size" >&2
    exit 1
  fi

  printf 'size=%s\n' "$new_part_size" |
    sfdisk --force --no-reread --no-tell-kernel -N "$ROOT" "$IMG"
  root_end=$(( part_start + new_part_size ))
  if [ "$table_label" = gpt ]; then
    # Leave room for the backup GPT header, then move it to the new end.
    img_sectors=$(( root_end + 2048 ))
    truncate -s $(( img_sectors * 512 )) "$IMG"
    sgdisk -e "$IMG" >/dev/null
  else
    truncate -s $(( root_end * 512 )) "$IMG"
  fi
}

find_loop_partition() {
  local loop=$1 start=$2 p
  for p in "$loop"p*; do
    [ -b "$p" ] || continue
    if [ "$(cat "/sys/class/block/$(basename "$p")/start" 2>/dev/null)" = "$start" ]; then
      printf '%s\n' "$p"
      return 0
    fi
  done
  return 1
}

add_setup_partition() {
  # Add the trailing FAT setup partition with the editable txt files and all.yml.example.
  local setup_type start setup_loop setup_dev mount_dir

  truncate -s +$((4*1024*1024)) "$IMG"
  if [ "$KIND" = amd64 ]; then
    sgdisk -e "$IMG" >/dev/null
    setup_type=EBD0A0A2-B9E5-4433-87C0-68B6B72699C7
  else
    setup_type=c
  fi

  # Start after the last existing partition, aligned to 1 MiB.
  start=$(sfdisk -J "$IMG" | python3 -c 'import json,sys; ps=json.load(sys.stdin)["partitiontable"]["partitions"]; end=max(p["start"]+p["size"] for p in ps); print(((end+2047)//2048)*2048)')
  printf 'start=%s,size=2048,type=%s\n' "$start" "$setup_type" | sfdisk -a "$IMG"

  setup_loop=$(losetup -fP --show "$IMG")
  udevadm settle --timeout=5 || true
  setup_dev=$(find_loop_partition "$setup_loop" "$start")
  [ -n "$setup_dev" ]

  mkfs.fat -n ROOMCURVE "$setup_dev" >/dev/null
  mount_dir=$(mktemp -d)
  mount "$setup_dev" "$mount_dir"
  install -m644 "$SRC/ansible/image/roomcurve.txt" "$mount_dir/roomcurve.txt"
  install -m644 "$SRC/ansible/image/roomcurve-wifi.txt" "$mount_dir/roomcurve-wifi.txt"
  install -m644 "$SRC/ansible/image/README.txt" "$mount_dir/README.txt"
  install -m644 "$SRC/ansible/group_vars/all.yml.roomcurveos.example" "$mount_dir/all.yml"
  install -m644 "$SRC/ansible/group_vars/all.yml.example" "$mount_dir/all.yml.example"
  sync
  umount "$mount_dir"
  rmdir "$mount_dir"
  losetup -d "$setup_loop"
}

publish_image() {
  local image=$OUT/RoomCurve-OS-$IMAGE_NAME.img
  bash "$SRC/ansible/image/check-image.sh" "$IMG" "$KIND"
  mv "$IMG" "$image"
  rm -f "$image.xz" "$image.xz.sha256"
  if [ "${ROOMCURVE_SKIP_COMPRESS:-0}" = 1 ]; then
    echo "skipping xz compression (ROOMCURVE_SKIP_COMPRESS=1)"
    ls -l "$OUT"
    return
  fi
  xz -T0 -6 -k "$image"
  ls -l "$OUT"
  sha256sum "$image.xz" | sed "s#$OUT/##" > "$image.xz.sha256"
}

main() {
  download_base_image
  mount_base_rootfs
  prepare_build_container
  provision_rootfs
  install_image_files
  configure_boot_console
  configure_network_services
  clean_rootfs
  finalize_rootfs
  shrink_rootfs
  add_setup_partition
  publish_image
}

main
