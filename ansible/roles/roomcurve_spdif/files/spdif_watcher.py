#!/usr/bin/env python3
"""RoomCurve CM6202 S/PDIF/Toslink input bridge.

Captures IEC 61937 AC-3 or stereo PCM from an ALSA input, decodes or maps it to
8-channel 48 kHz float PCM, and publishes it to RoomCurve's PipeWire/Pulse sink.
RoomCurve owns CamillaDSP and room correction; this script never talks to
CamillaDSP or replaces its configuration.
"""
import logging
import os
import signal
import subprocess
import sys
import threading
import time
from typing import Optional

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger("roomcurve-spdif")

CAPTURE_DEV = os.getenv("CAPTURE_DEV", "hw:CARD=Device,DEV=0")
SINK = os.getenv("SPDIF_SINK", os.getenv("PULSE_SINK", "roomcurve"))
SAMPLE_RATE = int(os.getenv("SPDIF_SAMPLE_RATE", "48000"))
CHUNK_FRAMES = int(os.getenv("SPDIF_CHUNK_FRAMES", "1024"))
DEBOUNCE_CHUNKS = int(os.getenv("SPDIF_DEBOUNCE_CHUNKS", "8"))
BYTES_PER_FRAME = 4  # 2 channels * 16-bit (2 bytes)
CHUNK_BYTES = CHUNK_FRAMES * BYTES_PER_FRAME

# IEC 61937 sync word Pa (0xF872) + Pb (0x4E1F) in little-endian S16_LE bytes.
IEC61937_SYNC_LE = b"\x72\xf8\x1f\x4e"
# Longest distance between two bursts: 6144 frames (E-AC-3); AC-3 uses 1536.
SYNC_GAP_BYTES = 6144 * BYTES_PER_FRAME

# RoomCurve's virtual sink is 8 channels in WAV/Pulse order:
# FL FR FC LFE BL BR SL SR. AC-3 5.1 is placed in FL FR FC LFE and the side
# channels (SL/SR), leaving the rear pair silent so RoomCurve can fill or
# process it according to the selected speaker layout. Stereo uses FL/FR only.
PAN_5_1_TO_7_1 = "pan=7.1|FL=FL|FR=FR|FC=FC|LFE=LFE|BL=0*FL|BR=0*FL|SL=SL|SR=SR"
PAN_STEREO_TO_7_1 = "pan=7.1|FL=FL|FR=FR|FC=0*FL|LFE=0*FL|BL=0*FL|BR=0*FL|SL=0*FL|SR=0*FL"

DECODER_RETRY_SECONDS = 1.0
SINK_RETRY_SECONDS = 2.0
SINK_LOG_SECONDS = 30.0


def detect_mode(chunk: bytes) -> str:
    return "ac3" if IEC61937_SYNC_LE in chunk else "pcm"


class ModeDetector:
    """Tell coded audio from music across chunks.

    An AC-3 burst comes every 1536 frames, so with 1024-frame chunks one chunk
    in three has no sync word: "N chunks in a row" would never be reached.
    Two sync words close to each other mean coded audio; a lone one is chance.
    """

    def __init__(self) -> None:
        self.mode = "pcm"
        self._tail = b""
        self._pos = 0  # bytes received before the current chunk
        self._last_sync: Optional[int] = None

    def feed(self, chunk: bytes):
        """Return (mode, hold). hold: a sync word was seen, wait before playing."""
        data = self._tail + chunk
        base = self._pos - len(self._tail)
        i = data.find(IEC61937_SYNC_LE)
        while i >= 0:
            at = base + i
            if self._last_sync is not None and at - self._last_sync <= SYNC_GAP_BYTES:
                self.mode = "ac3"
            self._last_sync = at
            i = data.find(IEC61937_SYNC_LE, i + 1)
        self._pos += len(chunk)
        self._tail = data[-(len(IEC61937_SYNC_LE) - 1):]
        quiet = None if self._last_sync is None else self._pos - self._last_sync
        if self.mode == "ac3" and quiet > max(SYNC_GAP_BYTES, DEBOUNCE_CHUNKS * CHUNK_BYTES):
            self.mode = "pcm"
        hold = self.mode == "pcm" and quiet is not None and quiet <= SYNC_GAP_BYTES
        return self.mode, hold


def sink_available() -> bool:
    """Return True when RoomCurve has created its virtual output sink."""
    try:
        result = subprocess.run(
            ["pactl", "list", "short", "sinks"],
            capture_output=True, text=True, timeout=2,
        )
    except Exception:
        return False
    if result.returncode != 0:
        return False
    for line in result.stdout.splitlines():
        cols = line.split("\t")
        if len(cols) > 1 and cols[1] == SINK:
            return True
    return False


def decoder_command(mode: str) -> list:
    base = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "warning"]
    if mode == "ac3":
        # The spdif demuxer needs buffering to collect complete IEC 61937
        # frames; nobuffer/low_delay makes it produce no decoded audio.
        source = ["-f", "spdif", "-i", "pipe:0"]
        pan = PAN_5_1_TO_7_1
    else:
        source = [
            "-fflags", "nobuffer", "-flags", "low_delay",
            "-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "2", "-i", "pipe:0",
        ]
        pan = PAN_STEREO_TO_7_1
    output = [
        "-af", pan,
        "-ar", str(SAMPLE_RATE),
        "-ac", "8",
        "-channel_layout", "7.1",
        "-c:a", "pcm_f32le",
        "-f", "pulse",
        "-device", SINK,
        "-stream_name", "RoomCurve S/PDIF",
        "RoomCurve S/PDIF",
    ]
    return base + source + output


def _log_stderr(proc: subprocess.Popen, mode: str) -> None:
    if proc.stderr is None:
        return
    try:
        for raw in iter(proc.stderr.readline, b""):
            line = raw.decode("utf-8", "replace").strip()
            if line:
                log.warning("ffmpeg %s: %s", mode.upper(), line[-400:])
    except Exception:
        pass


def start_decoder(mode: str) -> subprocess.Popen:
    log.info("Starting ffmpeg in %s mode -> PipeWire/Pulse sink %s", mode.upper(), SINK)
    proc = subprocess.Popen(
        decoder_command(mode),
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    threading.Thread(target=_log_stderr, args=(proc, mode), daemon=True).start()
    return proc


def stop_process(proc: Optional[subprocess.Popen]) -> None:
    if proc is None:
        return
    try:
        if proc.stdin:
            proc.stdin.close()
    except Exception:
        pass
    if proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=1.5)
        except Exception:
            try:
                proc.kill()
                proc.wait(timeout=1.5)
            except Exception:
                pass


def main() -> int:
    running = True

    def handle_sig(_signum, _frame):
        nonlocal running
        running = False

    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGINT, handle_sig)

    capture_cmd = [
        "arecord", "-q",
        "-D", CAPTURE_DEV,
        "-f", "S16_LE",
        "-r", str(SAMPLE_RATE),
        "-c", "2",
        "-t", "raw",
    ]
    log.info("Capturing S/PDIF input %s at %d Hz", CAPTURE_DEV, SAMPLE_RATE)
    capture_proc = subprocess.Popen(capture_cmd, stdout=subprocess.PIPE)

    current_mode: Optional[str] = None
    detector = ModeDetector()
    decoder_proc: Optional[subprocess.Popen] = None
    decoder_retry_at = 0.0
    next_sink_log = 0.0
    exit_code = 0

    try:
        while running:
            if capture_proc.stdout is None:
                break
            chunk = capture_proc.stdout.read(CHUNK_BYTES)
            if not chunk or len(chunk) < CHUNK_BYTES:
                log.error("ALSA capture ended unexpectedly; exiting for systemd restart")
                exit_code = 1
                break

            detected, hold = detector.feed(chunk)
            if hold:
                # Coded data may have just started: never play it as music.
                chunk = bytes(CHUNK_BYTES)
            if detected != current_mode:
                if current_mode is None:
                    log.info("Detected %s input", detected.upper())
                else:
                    log.info("Input mode changed: %s -> %s", current_mode.upper(), detected.upper())
                stop_process(decoder_proc)
                decoder_proc = None
                current_mode = detected
                decoder_retry_at = 0.0
            if decoder_proc is not None and decoder_proc.poll() is not None:
                log.warning("ffmpeg %s exited with code %s; will retry", current_mode.upper(), decoder_proc.returncode)
                stop_process(decoder_proc)
                decoder_proc = None
                decoder_retry_at = time.monotonic() + DECODER_RETRY_SECONDS

            if decoder_proc is None and time.monotonic() >= decoder_retry_at:
                if sink_available():
                    decoder_proc = start_decoder(current_mode)
                else:
                    if time.monotonic() >= next_sink_log:
                        log.info("Waiting for RoomCurve sink %s; start correction in the web UI", SINK)
                        next_sink_log = time.monotonic() + SINK_LOG_SECONDS
                    decoder_retry_at = time.monotonic() + SINK_RETRY_SECONDS

            if decoder_proc is not None:
                try:
                    if decoder_proc.stdin:
                        decoder_proc.stdin.write(chunk)
                        decoder_proc.stdin.flush()
                except (BrokenPipeError, OSError) as exc:
                    log.warning("Writing to ffmpeg failed: %s; will retry", exc)
                    stop_process(decoder_proc)
                    decoder_proc = None
                    decoder_retry_at = time.monotonic() + DECODER_RETRY_SECONDS
    finally:
        stop_process(decoder_proc)
        stop_process(capture_proc)

    return exit_code


if __name__ == "__main__":
    sys.exit(main())
