"""Verify the payload, clone it to a target, and prepare the target setup partition."""
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import time

from .config import format_gb
from .disks import (SETUP_MOUNT, PAYLOAD_MOUNT, SETUP_LABEL, mount_source,
                    unmount)
from .system import log, run

DONE_MARKER = '.roomcurve-installer-done'
# These are the files the installed RoomCurve OS first boot understands. Keep
# README.txt out: the target keeps the normal OS README, not installer notes.
CUSTOM_FILES = ('roomcurve.txt', 'roomcurve-wifi.txt', 'all.yml',
                'all.yml.example')
MANIFEST_REQUIRED = ('payload_file', 'payload_sha256', 'payload_raw_sha256',
                     'payload_raw_size')


class InstallError(RuntimeError):
    """A payload, verification or target-write step failed."""


def _sha256_file(path, size=None):
    """Hash a file in chunks, optionally reading at most *size* bytes."""
    h = hashlib.sha256()
    remaining = size
    with open(path, 'rb', buffering=0) as f:
        while True:
            want = 1024 * 1024 if remaining is None else min(1024 * 1024, remaining)
            if want <= 0:
                break
            chunk = f.read(want)
            if not chunk:
                break
            h.update(chunk)
            if remaining is not None:
                remaining -= len(chunk)
    return h.hexdigest(), (None if remaining is None else size - remaining)


def read_manifest(payload_dir=PAYLOAD_MOUNT):
    """Parse and validate the payload manifest written at image build time."""
    path = os.path.join(payload_dir, 'manifest.txt')
    try:
        with open(path, encoding='utf-8') as f:
            lines = f.read().splitlines()
    except FileNotFoundError as e:
        raise InstallError(f'payload manifest missing at {path}') from e
    manifest = {}
    for raw in lines:
        if not raw.strip() or raw.lstrip().startswith('#'):
            continue
        if '=' not in raw:
            raise InstallError('invalid payload manifest line')
        key, value = raw.split('=', 1)
        manifest[key.strip()] = value.strip()
    for key in MANIFEST_REQUIRED:
        if not manifest.get(key):
            raise InstallError(f'payload manifest has no {key}')
    if os.path.basename(manifest['payload_file']) != manifest['payload_file']:
        raise InstallError('payload_file must be a plain filename')
    try:
        manifest['payload_raw_size'] = int(manifest['payload_raw_size'])
    except ValueError as e:
        raise InstallError('payload_raw_size is not a number') from e
    if manifest['payload_raw_size'] <= 0:
        raise InstallError('payload_raw_size must be positive')
    for key in ('payload_sha256', 'payload_raw_sha256'):
        value = manifest[key].lower()
        if len(value) != 64 or any(c not in '0123456789abcdef' for c in value):
            raise InstallError(f'{key} is not a SHA-256 digest')
        manifest[key] = value
    return manifest


def payload_path(manifest, payload_dir=PAYLOAD_MOUNT):
    """Return the compressed payload path; the manifest forbids path escapes."""
    return os.path.join(payload_dir, manifest['payload_file'])


def verify_payload(manifest, payload_dir=PAYLOAD_MOUNT):
    """Check the compressed payload against the manifest before erasing a disk."""
    path = payload_path(manifest, payload_dir)
    log(f'verifying compressed payload {manifest["payload_file"]} ...')
    try:
        digest, _ = _sha256_file(path)
    except FileNotFoundError as e:
        raise InstallError(f'payload file {path} is missing') from e
    if digest != manifest['payload_sha256']:
        raise InstallError('payload compressed SHA-256 does not match its manifest')
    log(f'payload OK: {manifest.get("payload_image", manifest["payload_file"])}, '
        f'installed size {format_gb(manifest["payload_raw_size"])} '
        f'(compressed {format_gb(os.path.getsize(path))}), '
        f'version {manifest.get("payload_version", "unknown")}')


def _check_target_still_eligible(disk, installer_disk, min_bytes):
    """Re-probe the target just before writing in case media changed."""
    from .disks import discover_disks
    fresh = discover_disks(min_bytes=min_bytes, installer_disk=installer_disk)
    found = next((d for d in fresh if os.path.realpath(d.path) ==
                  os.path.realpath(disk.path)), None)
    if found is None:
        raise InstallError(f'{disk.path} is no longer present; nothing was written')
    if not found.eligible:
        raise InstallError(f'{disk.path} is no longer usable ({found.reason}); '
                           'nothing was written')
    if found.size != disk.size or found.serial != disk.serial:
        raise InstallError(f'{disk.path} changed identity while waiting; '
                           'nothing was written')
    return found


def _zero_signatures(disk):
    """Wipe old partition/filesystem signatures before streaming the image."""
    # Remove signatures on the whole disk and on known old partitions first.
    nodes = [n.get('path') or ('/dev/' + n.get('kname', '')) for n in reversed(disk.nodes)]
    for node in nodes:
        if os.path.exists(node):
            run(['wipefs', '--all', '--force', node], check=False, quiet=True)
    block = b'\0' * (1024 * 1024)
    with open(disk.path, 'r+b', buffering=0) as f:
        f.seek(0, os.SEEK_END)
        size = f.tell()
        for offset in (0, 1024 * 1024, size - 1024 * 1024):
            if offset < 0:
                continue
            f.seek(offset)
            f.write(block)
        os.fsync(f.fileno())


def _write_payload(target, payload_file, raw_size):
    """Stream-decompress the xz payload directly onto the whole target disk."""
    # Pipe xz into dd so the full image never has to fit in RAM; dd's direct
    # I/O and fsync ensure the bytes reach the drive before verification.
    xz = subprocess.Popen(['xz', '-dc', payload_file],
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE)
    dd = subprocess.Popen(
        ['dd', f'of={target}', 'bs=4M', 'iflag=fullblock', 'oflag=direct',
         'conv=fsync', 'status=none'],
        stdin=xz.stdout, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    xz.stdout.close()
    try:
        _, dd_err = dd.communicate()
        _, xz_err = xz.communicate()
    finally:
        if dd.poll() is None:
            dd.kill()
        if xz.poll() is None:
            xz.kill()
    if xz.returncode != 0:
        raise InstallError(
            f'payload decompression failed: {xz_err.decode(errors="replace").strip()}')
    if dd.returncode != 0:
        raise InstallError(
            f'writing the target failed: {dd_err.decode(errors="replace").strip()}')
    # The SHA-256 read-back catches a truncated write as well as bad media.


def _verify_written(target, raw_size, expected_sha256):
    """Read the written bytes back and compare them with the raw image hash."""
    log(f'reading back {format_gb(raw_size)} from {target} for verification ...')
    h = hashlib.sha256()
    total = 0
    next_report = 1024 * 1024 * 1024
    # Use direct, unbuffered reads so the 4 GB read-back neither fills the
    # installer's RAM with page cache nor goes through a slow cached path.
    cp = subprocess.Popen(
        ['dd', f'if={target}', 'bs=4M', 'iflag=count_bytes,fullblock,direct',
         f'count={raw_size}', 'status=none'],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        while True:
            chunk = cp.stdout.read(4 * 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
            total += len(chunk)
            if total >= next_report:
                log(f'verified {format_gb(total)} of {format_gb(raw_size)} ...')
                next_report += 1024 * 1024 * 1024
        read_err = cp.stderr.read().decode(errors='replace').strip()
        rc = cp.wait()
    finally:
        if cp.poll() is None:
            cp.kill()
            cp.wait()
    if rc != 0:
        raise InstallError(f'target read-back failed: {read_err}')
    if total != raw_size:
        raise InstallError(
            f'target verification failed: read only {format_gb(total)} '
            f'of {format_gb(raw_size)}')
    if h.hexdigest() != expected_sha256:
        raise InstallError('target verification failed: read-back SHA-256 does not match')
    log('target write verified by SHA-256')


def _target_setup_partition(target):
    """Find the single FAT ROOMCURVE partition on the freshly written target."""
    cp = subprocess.run(
        ['lsblk', '--json', '--bytes', '--output',
         'PATH,KNAME,PKNAME,TYPE,SIZE,LABEL,FSTYPE', target],
        text=True, capture_output=True, check=False)
    if cp.returncode:
        raise InstallError(f'cannot inspect the freshly written target: {cp.stderr.strip()}')
    try:
        devices = json.loads(cp.stdout).get('blockdevices', [])
    except json.JSONDecodeError as e:
        raise InstallError('lsblk returned invalid JSON for the target') from e

    def walk(node):
        yield node
        for child in node.get('children') or []:
            yield from walk(child)

    found = [n for root in devices for n in walk(root)
             if n.get('type') == 'part' and n.get('label') == SETUP_LABEL
             and n.get('fstype') in ('vfat', 'msdos')]
    if len(found) != 1:
        raise InstallError(
            f'expected one {SETUP_LABEL} setup partition on {target}, found {len(found)}')
    node = found[0]
    path = node.get('path') or ('/dev/' + node.get('kname', ''))
    return path


def _copy_setup_files(src_dir, dst_dir):
    """Copy the operator's setup files and remove installer-only files."""
    if not os.path.isdir(src_dir):
        raise InstallError(f'installer setup directory {src_dir} is not available')
    for name in CUSTOM_FILES:
        src = os.path.join(src_dir, name)
        dst = os.path.join(dst_dir, name)
        if os.path.isfile(src):
            shutil.copyfile(src, dst + '.roomcurve-tmp')
            os.replace(dst + '.roomcurve-tmp', dst)
        else:
            try:
                os.remove(dst)
            except FileNotFoundError:
                pass
    try:
        os.sync()
    except AttributeError:
        pass
    # Confirm the bytes made it to the mounted filesystem.
    for name in CUSTOM_FILES:
        src = os.path.join(src_dir, name)
        dst = os.path.join(dst_dir, name)
        if os.path.isfile(src):
            with open(src, 'rb') as a, open(dst, 'rb') as b:
                if a.read() != b.read():
                    raise InstallError(f'could not copy {name} to the target setup partition')
        elif os.path.exists(dst):
            raise InstallError(f'could not remove {name} from the target setup partition')


def _customize_target_setup(target, src_dir):
    """Mount the target's setup partition read-write and sync setup files."""
    setup = _target_setup_partition(target)
    mount = tempfile.mkdtemp(prefix='roomcurve-target-setup.')
    try:
        mount_source(setup, mount, readonly=False, fstype='vfat')
        try:
            _copy_setup_files(src_dir, mount)
        finally:
            run(['sync'])
            unmount(mount)
    except Exception:
        try:
            umount = subprocess.run(['umount', mount], capture_output=True)
            del umount
        except Exception:
            pass
        raise
    finally:
        try:
            os.rmdir(mount)
        except OSError:
            pass


def install_disk(disk, media, manifest, installer_disk, min_bytes=0,
                 setup_snapshot=SETUP_MOUNT):
    """Install to disk. Returns nothing; raises InstallError on any failure."""
    _check_target_still_eligible(disk, installer_disk, min_bytes)
    if disk.size < manifest['payload_raw_size']:
        raise InstallError(f'{disk.path} is too small for the image')
    payload = payload_path(manifest)
    log(f'WARNING: erasing {disk.display()}, serial {disk.serial or "unknown"}')
    log(f'target stable identifier: {disk.stable_id or "none"}')
    _zero_signatures(disk)
    log('writing RoomCurve OS to ' + disk.path + ' ...')
    _write_payload(disk.path, payload, manifest['payload_raw_size'])
    run(['blockdev', '--rereadpt', disk.path], quiet=True)
    run(['udevadm', 'settle', '--timeout=15'], quiet=True, check=False)
    _verify_written(disk.path, manifest['payload_raw_size'],
                    manifest['payload_raw_sha256'])
    log('copying installation settings to the target setup partition ...')
    _customize_target_setup(disk.path, setup_snapshot)
    log('installation complete on ' + disk.path)


def write_done_marker(media, disk, manifest):
    """Remove write protection from setup, add marker, leave mounted read-only."""
    setup_dev = media['setup']
    try:
        unmount(SETUP_MOUNT)
    except subprocess.CalledProcessError:
        pass
    mount_source(setup_dev, SETUP_MOUNT, readonly=False, fstype='vfat')
    content = (
        'RoomCurve OS installed successfully\n'
        f'time_utc={time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}\n'
        f'target={disk.stable_id or disk.path}\n'
        f'target_model={disk.model}\n'
        f'target_size={disk.size}\n'
        f'payload_version={manifest.get("payload_version", "")}\n'
        f'payload_sha256={manifest["payload_sha256"]}\n'
        'Delete this file to allow automatic installation again.\n'
    )
    path = os.path.join(SETUP_MOUNT, DONE_MARKER)
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(content)
        f.flush()
        os.fsync(f.fileno())
    run(['sync'])
    unmount(SETUP_MOUNT)
    mount_source(setup_dev, SETUP_MOUNT, readonly=True, fstype='vfat')


def read_marker():
    """Return the completion marker text, or '' if this USB has not installed."""
    path = os.path.join(SETUP_MOUNT, DONE_MARKER)
    try:
        with open(path, encoding='utf-8', errors='replace') as f:
            return f.read().strip()
    except FileNotFoundError:
        return ''
