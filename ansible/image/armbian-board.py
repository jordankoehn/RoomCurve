#!/usr/bin/python3
"""Resolve an SBC board to a pinned Armbian Trixie minimal image."""
import json
import re
import sys
import urllib.request

RELEASE = sys.argv[2] if len(sys.argv) > 2 else "26.11.0-trunk.181"


def normalize(value):
    return re.sub(r"[^a-z0-9]", "", value.lower())


def select_asset(assets, board):
    want = normalize(board)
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


def main():
    if len(sys.argv) < 2:
        print("usage: armbian-board.py BOARD [ARMBIAN_RELEASE]", file=sys.stderr)
        return 2
    board = sys.argv[1]
    url = f"https://api.github.com/repos/armbian/community/releases/tags/{RELEASE}"
    req = urllib.request.Request(url, headers={"User-Agent": "RoomCurve-build"})
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            assets = json.load(response)["assets"]
    except Exception as exc:
        print(f"could not read Armbian release {RELEASE}: {exc}", file=sys.stderr)
        return 1
    selected = select_asset(assets, board)
    if not selected:
        print(
            f"no Armbian Trixie minimal image for board {board!r} "
            f"in release {RELEASE}",
            file=sys.stderr,
        )
        return 1
    _, asset_board, name, download_url, digest, slug = selected
    print("\t".join((download_url, digest, name, slug, asset_board)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
