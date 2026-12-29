"""Parser and validators for roomcurve-installer.txt."""
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
import re

DISK_KEY = 'ROOMCURVE_INSTALL_DISK'
SIZE_KEY = 'ROOMCURVE_INSTALL_DISK_SIZE'
KNOWN_KEYS = (DISK_KEY, SIZE_KEY)
# Size-based selection uses decimal capacities (the numbers printed on drive
# labels) and widens the allowed tolerance for larger drives.
TINY_THRESHOLD_BYTES = 8_000_000_000
TINY_TOLERANCE_BYTES = 2_000_000_000
THRESHOLD_BYTES = 128_000_000_000
SMALL_TOLERANCE_BYTES = 4_000_000_000
LARGE_TOLERANCE_BYTES = 16_000_000_000
STABLE_PREFIXES = ('/dev/disk/by-id/', '/dev/disk/by-path/')
SIZE_RE = re.compile(r'^\s*([0-9]+(?:\.[0-9]+)?)\s*(gb|tb)\s*$', re.IGNORECASE)
DISK_RE = re.compile(r'^/dev/disk/(?:by-id|by-path)/[A-Za-z0-9._:@+#=-]+$')


class ConfigError(ValueError):
    """Invalid or unsafe roomcurve-installer.txt content."""


@dataclass(frozen=True)
class InstallerConfig:
    """Validated automatic-install settings from the setup partition."""

    disk: str = ''
    size_text: str = ''
    size_bytes: int = 0
    tolerance_bytes: int = 0

    @property
    def auto(self):
        """True when the file asks for unattended installation."""
        return bool(self.disk or self.size_text)


def parse_text(text):
    """Parse the small KEY=value file. Unknown KEYS are errors on purpose."""
    values = {}
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith('#') or line.startswith(';'):
            continue
        if '=' not in line:
            raise ConfigError(f'line {number}: expected KEY=value')
        key, value = line.split('=', 1)
        key = key.strip()
        value = value.strip()
        if key not in KNOWN_KEYS:
            raise ConfigError(f'line {number}: unknown setting {key!r}')
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        if key in values:
            raise ConfigError(f'line {number}: duplicate setting {key}')
        values[key] = value
    return values


def parse_size(text):
    """Parse a decimal capacity such as '128gb' or '1.5tb' into bytes."""
    match = SIZE_RE.match(text or '')
    if not match:
        raise ConfigError(
            f'invalid size {text!r}; use a decimal capacity such as 128gb or 1tb')
    try:
        number = Decimal(match.group(1))
        unit = match.group(2).lower()
    except InvalidOperation as e:
        raise ConfigError(f'invalid size {text!r}') from e
    multiplier = 1_000_000_000 if unit == 'gb' else 1_000_000_000_000
    value = int(number * multiplier)
    if value <= 0:
        raise ConfigError('size must be greater than zero')
    if value > 10**18:
        raise ConfigError('size is unreasonably large')
    return value


def tolerance_for(size_bytes):
    """Return the permitted size difference for the requested capacity."""
    if size_bytes <= TINY_THRESHOLD_BYTES:
        return TINY_TOLERANCE_BYTES
    if size_bytes < THRESHOLD_BYTES:
        return SMALL_TOLERANCE_BYTES
    return LARGE_TOLERANCE_BYTES


def format_gb(value):
    """Format a byte count using decimal units, as drive vendors do."""
    if value >= 1_000_000_000_000:
        return f'{value / 1_000_000_000_000:.3f} TB'.replace('.000 TB', ' TB')
    if value >= 1_000_000_000:
        return f'{value / 1_000_000_000:.2f} GB'
    return f'{value / 1_000_000:.1f} MB'


def load_config(path):
    """Read and validate the installer config, tolerating a UTF-8 BOM."""
    try:
        with open(path, encoding='utf-8-sig', errors='replace') as f:
            text = f.read()
    except FileNotFoundError as e:
        raise ConfigError(f'{path} is missing from the setup partition') from e
    return parse_config(text)


def parse_config(text):
    """Combine the raw KEY=value mapping into an InstallerConfig."""
    values = parse_text(text)
    disk = values.get(DISK_KEY, '').strip()
    size_text = values.get(SIZE_KEY, '').strip()
    if disk and size_text:
        raise ConfigError(
            f'set only one of {DISK_KEY} or {SIZE_KEY}; both are filled in')
    if disk:
        if not DISK_RE.match(disk) or '..' in disk:
            raise ConfigError(
                f'{DISK_KEY} must be a stable path under /dev/disk/by-id/ or '
                '/dev/disk/by-path/ (not a kernel name such as /dev/sda)')
    size_bytes = 0
    tolerance = 0
    if size_text:
        size_bytes = parse_size(size_text)
        tolerance = tolerance_for(size_bytes)
    return InstallerConfig(disk, size_text, size_bytes, tolerance)


def choose_by_size(disks, requested_bytes, tolerance_bytes):
    """Return (disk, difference) or raise ConfigError.

    disks are objects with .size and .display(). Only unique closest matches
    are accepted. Equal closest matches are deliberately not broken by device
    name: both disks are equally valid guesses and either could hold data.
    """
    requested = int(requested_bytes)
    candidates = []
    for disk in disks:
        difference = abs(int(disk.size) - requested)
        if difference <= int(tolerance_bytes):
            candidates.append((difference, disk))
    if not candidates:
        raise ConfigError(
            f'no eligible disk is within {format_gb(tolerance_bytes)} of '
            f'{format_gb(requested)}')
    candidates.sort(key=lambda item: item[0])
    best = candidates[0][0]
    tied = [disk for difference, disk in candidates if difference == best]
    if len(tied) != 1:
        names = ', '.join(disk.display() for disk in tied)
        raise ConfigError(
            f'{len(tied)} disks are equally close to {format_gb(requested)} '
            f'(difference {format_gb(best)}): {names}')
    return candidates[0][1], best
