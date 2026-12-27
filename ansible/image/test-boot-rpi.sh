#!/bin/bash
# Raspberry Pi wrapper around test-boot-armbian.sh: FAT boot partition 1 with
# cmdline.txt/config.txt/initramfs8 and ext4 root partition 2.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
export ROOT_PART=2
export BOOT_PART=1
export LOG_TAG=${LOG_TAG:-virt}
exec bash "$HERE/test-boot-armbian.sh" "$@"
