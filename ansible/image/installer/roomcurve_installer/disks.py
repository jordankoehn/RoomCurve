"""Discover whole disks and protect the installer's own medium."""
from dataclasses import dataclass, field
import glob
import json
import os
import subprocess

from .config import format_gb
from .system import log

SETUP_LABEL = 'ROOMCURVE'
PAYLOAD_LABEL = 'RC-PAYLOAD'
PAYLOAD_MOUNT = '/run/roomcurve-payload'
SETUP_MOUNT = '/run/roomcurve-setup'
LSBLK_COLUMNS = ('NAME,KNAME,PATH,PKNAME,TYPE,SIZE,MODEL,SERIAL,TRAN,RM,RO,'
                 'MOUNTPOINTS,LABEL,FSTYPE')
IGNORED_TYPES = {'loop', 'ram', 'zram', 'rom', 'fd', 'nbd', 'rbd'}
IGNORED_PREFIXES = ('loop', 'ram', 'zram', 'sr', 'fd')


class MediaError(RuntimeError):
    """The installer medium or a candidate target disk is unusable."""


def lsblk(device=None):
    """Return lsblk's JSON block-device tree for one device or all devices."""
    args = ['lsblk', '--json', '--bytes', '--output', LSBLK_COLUMNS]
    if device:
        args.append(device)
    cp = subprocess.run(args, text=True, capture_output=True, check=False)
    if cp.returncode:
        raise MediaError(f'lsblk failed for {device or "all disks"}: {cp.stderr.strip()}')
    try:
        return json.loads(cp.stdout).get('blockdevices', [])
    except json.JSONDecodeError as e:
        raise MediaError('lsblk returned invalid JSON') from e


def _children(node):
    """Flatten a device and all of its partitions/sub-devices."""
    result = [node]
    for child in node.get('children') or []:
        result.extend(_children(child))
    return result


def _mountpoints(node):
    """Return the non-empty mountpoints reported for one lsblk node."""
    values = node.get('mountpoints') or []
    if isinstance(values, str):
        values = [values]
    return [v for v in values if v]


def _read_swaps():
    """Return real device paths currently used as swap."""
    result = set()
    try:
        with open('/proc/swaps', encoding='utf-8', errors='replace') as f:
            for line in f.readlines()[1:]:
                fields = line.split()
                if fields:
                    result.add(os.path.realpath(fields[0]))
    except OSError:
        pass
    return result


def _has_holders(kname):
    """True when a device is claimed by device-mapper, RAID, LVM or similar."""
    holders = f'/sys/class/block/{kname}/holders'
    try:
        return bool(os.listdir(holders))
    except OSError:
        return False


def _stable_links(dev_dir, subdir):
    """Map canonical /dev/disk/<subdir>/... targets to sorted symlink paths."""
    result = {}
    for prefix in (dev_dir,):
        directory = os.path.join(prefix, subdir)
        try:
            names = sorted(os.listdir(directory))
        except OSError:
            continue
        for name in names:
            link = os.path.join(directory, name)
            if os.path.islink(link):
                target = os.path.realpath(link)
                result.setdefault(target, []).append(link)
    return result


@dataclass
class Disk:
    """One whole block device and the reasons it may or may not be erased."""

    path: str
    kname: str
    size: int
    model: str = ''
    serial: str = ''
    tran: str = ''
    removable: bool = False
    ro: bool = False
    stable_id: str = ''
    stable_ids: list = field(default_factory=list)
    nodes: list = field(default_factory=list)
    mounts: list = field(default_factory=list)
    holders: bool = False
    is_installer: bool = False
    reason: str = ''

    @property
    def eligible(self):
        """Only disks without a rejection reason may be selected."""
        return not self.reason

    @property
    def display_name(self):
        """Human-readable model/serial label for the installer UI."""
        bits = []
        if self.model:
            bits.append(self.model)
        if self.serial:
            bits.append('serial ' + self.serial)
        return ', '.join(bits) or self.kname

    def display(self):
        """One-line summary shown in logs and confirmation prompts."""
        return f'{self.path} ({self.display_name}, {format_gb(self.size)})'


def discover_disks(device_dir='/dev', sys_block='/sys/class/block',
                   swaps=None, min_bytes=0, installer_disk=None):
    """Return all whole disks. Only disks with reason == '' are installable."""
    if swaps is None:
        swaps = _read_swaps()
    by_id = _stable_links(device_dir, 'by-id')
    by_path = _stable_links(device_dir, 'by-path')
    installer_real = os.path.realpath(installer_disk) if installer_disk else None
    disks = []
    for node in lsblk():
        if node.get('type') != 'disk':
            continue
        kname = node.get('kname') or os.path.basename(node.get('name', ''))
        if kname in IGNORED_TYPES or kname.startswith(IGNORED_PREFIXES):
            continue
        path = node.get('path') or os.path.join('/dev', kname)
        if not os.path.isabs(path):
            path = os.path.join(device_dir, node.get('name', kname))
        real = os.path.realpath(path)
        nodes = _children(node)
        mounts = []
        holders = False
        for part in nodes:
            p_name = part.get('kname') or ''
            mounts.extend(_mountpoints(part))
            if p_name and _has_holders(p_name):
                holders = True
        # Swap devices may not show a mountpoint in lsblk, so check /proc/swaps
        # explicitly and mark the whole disk as in use.
        for part in nodes:
            p_path = part.get('path') or os.path.join('/dev', part.get('kname', ''))
            if os.path.realpath(p_path) in swaps:
                mounts.append('swap')
                break
        # Keep whole-disk stable links only; partition links contain '-part'
        # and must never be offered as an automatic target.
        links = []
        for link in by_id.get(real, []):
            if '-part' not in os.path.basename(link):
                links.append(link)
        for link in by_path.get(real, []):
            if '-part' not in os.path.basename(link):
                links.append(link)
        # Prefer by-id over by-path; keep a deterministic order.
        links.sort(key=lambda p: (0 if '/by-id/' in p else 1, p))
        disk = Disk(
            path=real,
            kname=kname,
            size=int(node.get('size') or 0),
            model=(node.get('model') or '').strip(),
            serial=(node.get('serial') or '').strip(),
            tran=(node.get('tran') or '').strip(),
            removable=bool(node.get('rm')),
            ro=bool(node.get('ro')),
            stable_ids=links,
            stable_id=links[0] if links else '',
            nodes=nodes,
            mounts=mounts,
            holders=holders,
            is_installer=bool(installer_real and real == installer_real),
        )
        if disk.is_installer:
            disk.reason = 'this is the installer drive'
        elif disk.ro:
            disk.reason = 'the disk is read-only'
        elif disk.mounts:
            disk.reason = 'a partition is mounted or used as swap'
        elif disk.holders:
            disk.reason = 'the disk is in use by LVM, RAID, encryption or device-mapper'
        elif disk.size < min_bytes:
            disk.reason = f'too small (needs at least {format_gb(min_bytes)})'
        disks.append(disk)
    return sorted(disks, key=lambda d: d.path)


def resolve_stable_disk(configured, disks,
                        prefixes=('/dev/disk/by-id/', '/dev/disk/by-path/')):
    """Resolve a configured by-id/by-path path to exactly one eligible Disk."""
    configured = (configured or '').strip()
    if not any(configured.startswith(prefix) for prefix in prefixes):
        raise MediaError(
            'target must be a stable path under /dev/disk/by-id/ or /dev/disk/by-path/')
    if '..' in configured.split('/'):
        raise MediaError('target path must not contain ..')
    try:
        real = os.path.realpath(configured)
    except OSError as e:
        raise MediaError(f'cannot resolve {configured}: {e}') from e
    if not os.path.exists(configured):
        raise MediaError(f'configured disk {configured} does not exist on this machine')
    for disk in disks:
        if os.path.realpath(disk.path) == real:
            if not disk.eligible:
                raise MediaError(f'{configured} points to {disk.path}, which is not usable: {disk.reason}')
            return disk
    raise MediaError(
        f'{configured} does not point to a whole disk (it must not be a partition)')
    # Note: stable links are also verified against the enumerated whole-disk
    # list, so arbitrary symlinks to /dev/sdX cannot be supplied in the file.


def find_installer_media(root_source=None):
    """Find the setup and payload partitions on the installer's own disk."""
    if root_source is None:
        cp = subprocess.run(['findmnt', '-n', '-o', 'SOURCE', '/'],
                            text=True, capture_output=True, check=False)
        if cp.returncode:
            raise MediaError('cannot determine the root filesystem device')
        root_source = cp.stdout.strip()
    if not root_source.startswith('/dev/'):
        raise MediaError(f'root filesystem is not on a block device ({root_source}); '
                         'the installer must boot directly from its USB image')
    root_source = root_source.split('[', 1)[0]
    cp = subprocess.run(['lsblk', '--noheadings', '--output', 'PKNAME', root_source],
                        text=True, capture_output=True, check=False)
    if cp.returncode or not cp.stdout.strip():
        raise MediaError(f'cannot find the disk holding {root_source}')
    parent = cp.stdout.strip().splitlines()[0].strip()
    disk_path = parent if parent.startswith('/dev/') else '/dev/' + parent
    disk_path = os.path.realpath(disk_path)
    nodes = _children(lsblk(disk_path)[0])
    setups = [n for n in nodes
              if n.get('label') == SETUP_LABEL and n.get('fstype') in ('vfat', 'msdos')]
    payloads = [n for n in nodes
                if n.get('label') == PAYLOAD_LABEL and n.get('fstype') == 'ext4']
    if len(setups) != 1:
        raise MediaError(f'expected one {SETUP_LABEL} FAT partition on {disk_path}, found {len(setups)}')
    if len(payloads) != 1:
        raise MediaError(f'expected one {PAYLOAD_LABEL} ext4 payload partition on {disk_path}, found {len(payloads)}')

    def node_path(n):
        """Return an absolute /dev path for a nested lsblk partition node."""
        path = n.get('path') or ''
        if not os.path.isabs(path):
            path = '/dev/' + (n.get('kname') or n.get('name', ''))
        return path

    return {
        'disk': disk_path,
        'setup': node_path(setups[0]),
        'payload': node_path(payloads[0]),
    }


def mount_source(source, target, readonly=True, fstype=None):
    """Mount a payload/setup partition with conservative mount options."""
    os.makedirs(target, exist_ok=True)
    options = 'ro,nosuid,nodev,noexec' if readonly else 'rw,nosuid,nodev'
    args = ['mount', '-o', options]
    if fstype:
        args += ['-t', fstype]
    args += [source, target]
    subprocess.run(args, check=True, capture_output=True, text=True)


def unmount(target):
    """Unmount a filesystem and raise if the kernel refuses."""
    subprocess.run(['umount', target], check=True, capture_output=True, text=True)
