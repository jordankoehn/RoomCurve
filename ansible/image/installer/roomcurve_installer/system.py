"""Small command helpers with logging to the terminal and kernel log."""
import os
import subprocess
import sys

_log_file = None


def set_log_file(path):
    """Also append every log line to a file under /run for later diagnosis."""
    global _log_file
    _log_file = path


def log(message, error=False):
    """Print, mirror to /dev/kmsg, and optionally append to the log file.

    Writing to /dev/kmsg keeps boot messages visible on every configured
    console even when the interactive UI owns /dev/console.
    """
    line = 'roomcurve-installer: ' + str(message)
    print(line, file=sys.stderr if error else sys.stdout, flush=True)
    try:
        with open('/dev/kmsg', 'w', encoding='utf-8') as f:
            f.write(line + '\n')
    except OSError:
        pass
    if _log_file:
        try:
            import time
            with open(_log_file, 'a', encoding='utf-8') as f:
                f.write(time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()) +
                        ' ' + message + '\n')
        except OSError:
            pass


def run(args, check=True, capture=True, quiet=False, input_text=None):
    """Run a command, log it, and raise on failure unless check=False."""
    if not quiet:
        log('run: ' + ' '.join(map(str, args)))
    cp = subprocess.run(
        [str(a) for a in args], text=True,
        input=input_text,
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.PIPE if capture else None,
        check=False)
    if cp.returncode and check:
        detail = ((cp.stderr or '') + (cp.stdout or '')).strip()
        raise RuntimeError(
            f'command failed ({cp.returncode}): {" ".join(map(str, args))}'
            + (f': {detail}' if detail else ''))
    return cp
