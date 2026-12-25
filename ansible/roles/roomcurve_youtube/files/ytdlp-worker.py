#!/usr/bin/env python3
"""Persistent yt-dlp resolver for the RoomCurve YouTube receiver.

Imports yt_dlp once and answers JSON lines on stdin:
  {"id": "VIDEO_ID"}  ->  {"id": "...", "url": "...", "error": null}
Keeping the process alive avoids the ~4-5 s yt-dlp startup on slow boards
(Orange Pi Zero 2W).
"""
import json
import sys

try:
    import yt_dlp
except Exception as e:  # pragma: no cover - reported to the caller
    sys.stdout.write(json.dumps({"fatal": str(e)}) + "\n")
    sys.stdout.flush()
    raise SystemExit(1)


def resolve(video_id):
    opts = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "format": "bestaudio/best",
        "skip_download": True,
        "socket_timeout": 30,
    }
    url = "https://www.youtube.com/watch?v=" + video_id
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
    if not info:
        return None, "no info"
    if info.get("entries"):
        info = info["entries"][0]
    stream = info.get("url")
    if not stream:
        return None, "no url"
    return stream, None


import threading

# Risolve ogni richiesta in un thread con un limite di tempo, così una richiesta
# bloccata su rete/YouTube non blocca le successive nel worker (serializzato).
# Resolve each request in a thread with a deadline so one stalled network call
# does not block the requests behind it in the serial worker.
# (Stesso significato: DEADLINE_SEC è il tetto oltre il quale si risponde
# "timeout" e si passa alla richiesta successiva.)
# (Same meaning: DEADLINE_SEC is the cap after which the worker answers
# "timeout" and moves on to the next request.)
DEADLINE_SEC = 30


def _run(req, out):
    vid = req.get("id") or ""
    try:
        url, err = resolve(vid)
    except Exception as e:
        url, err = None, str(e)
    out.append((vid, url, err))


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
    except Exception:
        continue
    if req.get("quit"):
        break
    if req.get("warmup"):
        sys.stdout.write(json.dumps({"warmup": True}) + "\n")
        sys.stdout.flush()
        continue
    out = []
    th = threading.Thread(target=_run, args=(req, out), daemon=True)
    th.start()
    th.join(DEADLINE_SEC)
    if th.is_alive() or not out:
        vid = req.get("id") or ""
        sys.stdout.write(json.dumps({"id": vid, "url": None, "error": "timeout"}) + "\n")
        sys.stdout.flush()
        continue
    vid, url, err = out[0]
    sys.stdout.write(json.dumps({"id": vid, "url": url, "error": err}) + "\n")
    sys.stdout.flush()
