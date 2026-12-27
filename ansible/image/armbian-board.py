#!/usr/bin/python3
"""Resolve an SBC board to a pinned Armbian Trixie minimal arm64 image."""
import json
import re
import sys
import urllib.request

ARMBIAN_RELEASE = "26.11.0-trunk.181"

# RoomCurve OS only runs on 64-bit arm64. Armbian's release asset names do not
# include the architecture, so reject the 32-bit armhf and RISC-V boards in the
# pinned release here. Update this set when bumping ARMBIAN_RELEASE.
NON_ARM64_BOARDS = {
    "Aml-s805-mxq", "Anbernic-rg-rotate", "Armsom-forge1", "Bananapim1plus",
    "Bananapim2", "Bananapim2berry", "Bananapim2plus", "Bananapim2ultra",
    "Bananapim2zero", "Bananapim3", "Beelinkx2", "Clearfogbase",
    "Cubieboard", "Cubieboard2", "Cubieboard4", "Cubietruck",
    "Easy-eai-nano", "Ebyte-ecb41-pge", "Forlinx-ok3506-s12", "Lime",
    "Lime-a33", "Lime2", "Luckfox-lyra-plus", "Luckfox-lyra-ultra-w",
    "Luckfox-lyra-zero-w", "Luckfox-pico-max", "Luckfox-pico-mini",
    "Mangopi-mq", "Melea1000", "Mk808c", "Nanopi-r1", "Nanopiair",
    "Nanopiduo", "Nanopiduo2", "Nanopineo", "Odroidu3", "Odroidx2",
    "Olimex-a20-olinuxino-micro", "Olinux-som-a13", "Onecloud",
    "Orangepi-r1", "Orangepi2", "Orangepia31s", "Orangepilite",
    "Orangepipc", "Orangepipcplus", "Orangepiplus", "Orangepiplus2e",
    "Orangepir2s", "Orangepirv2", "Orangepizero", "Orangepizeroplus2-h3",
    "Pcduino3", "Pinecube", "Pocketchip-sd", "Rk322x-box", "Sunvell-r69",
    "Tritium-h3", "Uefi-riscv64", "Visionfive2", "Xt-q8l-v10", "Zeropi",
}


def normalize(value):
    return re.sub(r"[^a-z0-9]", "", value.lower())


BLOCKED = {normalize(name) for name in NON_ARM64_BOARDS}


def load_assets(release):
    url = f"https://api.github.com/repos/armbian/community/releases/tags/{release}"
    req = urllib.request.Request(url, headers={"User-Agent": "RoomCurve-build"})
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)["assets"]


def select_asset(assets, board):
    want = normalize(board)
    if want in BLOCKED:
        return None
    candidates = []
    for asset in assets:
        name = asset.get("name", "")
        match = re.match(
            r"Armbian_community_[^_]+_(.+)_trixie_(current|edge|vendor)_"
            r"[0-9.]+_minimal\.img\.xz$",
            name,
        )
        if not match or normalize(match.group(1)) != want:
            continue
        digest = (asset.get("digest") or "").removeprefix("sha256:")
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            continue
        rank = {"current": 0, "edge": 1, "vendor": 2}[match.group(2)]
        slug = re.sub(r"[^a-z0-9]+", "-", match.group(1).lower()).strip("-")
        candidates.append(
            (rank, match.group(1), name, asset["browser_download_url"], digest, slug)
        )
    candidates.sort()
    return candidates[0] if candidates else None


def list_boards(assets):
    boards = set()
    for asset in assets:
        match = re.match(
            r"Armbian_community_[^_]+_(.+)_trixie_(current|edge|vendor)_"
            r"[0-9.]+_minimal\.img\.xz$",
            asset.get("name", ""),
        )
        if not match:
            continue
        board = match.group(1)
        if normalize(board) not in BLOCKED:
            boards.add(board)
    return sorted(boards)


def main():
    args = sys.argv[1:]
    if not args:
        print("usage: armbian-board.py BOARD [RELEASE] | --list [RELEASE] | --release", file=sys.stderr)
        return 2
    if args[0] == "--release":
        print(ARMBIAN_RELEASE)
        return 0
    if args[0] == "--list":
        release = args[1] if len(args) > 1 else ARMBIAN_RELEASE
        try:
            assets = load_assets(release)
        except Exception as exc:
            print(f"could not read Armbian release {release}: {exc}", file=sys.stderr)
            return 1
        print("\n".join(list_boards(assets)))
        return 0
    board = args[0]
    release = args[1] if len(args) > 1 else ARMBIAN_RELEASE
    try:
        assets = load_assets(release)
    except Exception as exc:
        print(f"could not read Armbian release {release}: {exc}", file=sys.stderr)
        return 1
    selected = select_asset(assets, board)
    if not selected:
        print(
            f"no supported arm64 Armbian Trixie minimal image for board {board!r} "
            f"in release {release}",
            file=sys.stderr,
        )
        return 1
    _, asset_board, name, download_url, digest, slug = selected
    print("\t".join((download_url, digest, name, slug, asset_board)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
