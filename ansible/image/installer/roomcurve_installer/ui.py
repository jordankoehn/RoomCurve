"""Text interface for the RoomCurve OS installer."""
import os
import select
import subprocess
import sys
import time

from .config import (ConfigError, choose_by_size, format_gb, load_config)
from .disks import (PAYLOAD_MOUNT, SETUP_MOUNT, MediaError, discover_disks,
                    find_installer_media, mount_source, resolve_stable_disk,
                    unmount)
from .engine import (InstallError, install_disk, payload_path, read_manifest,
                     read_marker, verify_payload, write_done_marker)
from .system import log, set_log_file

COUNTDOWN_SECONDS = 10
LOG_FILE = '/run/roomcurve-installer.log'


class Console:
    """Line-oriented console helpers usable on a real or serial TTY."""

    def write(self, text=''):
        print(text, flush=True)

    def input(self, prompt):
        sys.stdout.write(prompt)
        sys.stdout.flush()
        line = sys.stdin.readline()
        if not line:
            raise EOFError
        return line.rstrip('\r\n')

    def pause(self, prompt='Press Enter to continue.'):
        """Wait for Enter, ignoring a closed/EOF console."""
        try:
            self.input(prompt)
        except EOFError:
            pass


def poweroff(console=None):
    """Flush disks and ask systemd to power off, with a direct fallback."""
    log('powering off')
    subprocess.run(['sync'], check=False)
    try:
        cp = subprocess.run(['systemctl', 'poweroff'], check=False,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if cp.returncode == 0:
            return
    except OSError:
        pass
    # Only call the direct tool if systemd could not accept the request;
    # calling both makes systemd report "Poweroff already in progress".
    if os.path.exists('/sbin/poweroff'):
        subprocess.run(['/sbin/poweroff'], check=False)


def show_disks(console, disks):
    """Print eligible disks in a table followed by excluded disks and reasons."""
    usable = [d for d in disks if d.eligible]
    excluded = [d for d in disks if not d.eligible]
    console.write()
    console.write(f'{"No.":<4} {"Path":<14} {"Capacity":<11} {"Model / serial":<40} Stable identifier')
    for number, disk in enumerate(usable, 1):
        console.write(f'{number:<4} {disk.path:<14} {format_gb(disk.size):<11} '
                      f'{disk.display_name[:40]:<40} {disk.stable_id or "-"}')
    if excluded:
        console.write()
        console.write('Not available as a target:')
        for disk in excluded:
            console.write(f'  {disk.path:<14} {format_gb(disk.size):<11} '
                          f'{disk.display_name}: {disk.reason}')
    return usable


def countdown(console, seconds=COUNTDOWN_SECONDS):
    """Return True to proceed, False if a key was pressed to cancel."""
    console.write(f'Automatic installation starts in {seconds} seconds; '
                  'press Enter to cancel and choose manually.')
    try:
        fd = sys.stdin.fileno()
    except (AttributeError, OSError, ValueError):
        fd = None
    for remaining in range(seconds, 0, -1):
        if fd is not None:
            ready, _, _ = select.select([fd], [], [], 1)
            if ready:
                try:
                    sys.stdin.readline()
                except OSError:
                    pass
                console.write('Automatic installation cancelled.')
                return False
        else:
            time.sleep(1)
    return True


def select_manually(console, media, manifest, min_bytes):
    """Let the operator choose an eligible disk and type ERASE to confirm."""
    while True:
        disks = discover_disks(min_bytes=min_bytes, installer_disk=media['disk'])
        usable = show_disks(console, disks)
        if not usable:
            console.write('No usable target disk was found. Connect a disk or USB drive and rescan.')
        try:
            answer = console.input(
                '\nSelect the disk number to erase, [r] rescan, [p] power off: ').strip().lower()
        except EOFError:
            return None
        if answer == 'p':
            return None
        if answer == 'r' or not answer:
            continue
        if not answer.isdigit() or not 1 <= int(answer) <= len(usable):
            console.write('Invalid selection.')
            continue
        disk = usable[int(answer) - 1]
        console.write()
        console.write(f'Selected: {disk.display()}')
        console.write(f'Stable identifier: {disk.stable_id or "(none)"}')
        console.write('EVERYTHING on this disk will be erased.')
        try:
            confirm = console.input('Type ERASE to continue: ')
        except EOFError:
            return None
        if confirm != 'ERASE':
            console.write('Cancelled; nothing was written.')
            continue
        return disk


def do_install(console, disk, media, manifest, min_bytes):
    """Run a verified installation and leave the completion marker on success."""
    try:
        install_disk(disk, media, manifest, media['disk'], min_bytes)
    except (InstallError, MediaError, OSError, RuntimeError, subprocess.SubprocessError) as e:
        log(f'INSTALLATION FAILED: {e}', error=True)
        console.write()
        console.write('INSTALLATION FAILED: ' + str(e))
        console.write('The target may be incomplete and is NOT bootable. No automatic retry will be made.')
        return False
    try:
        write_done_marker(media, disk, manifest)
    except Exception as e:
        log(f'could not write completion marker: {e}', error=True)
        console.write('WARNING: installation succeeded but the installer could not mark '
                      'this USB as completed: ' + str(e))
        console.write('Do not boot this USB again before removing it and deleting '
                      'the target drive if necessary.')
        return False
    log(f'success: installed to {disk.path} ({disk.model})')
    console.write()
    console.write(f'RoomCurve OS was installed to {disk.display()}.')
    console.write('The target is ready to boot. Remove the installer USB after power off.')
    return True


def main(argv=None):
    """Mount the installer medium, offer auto/manual install and power off."""
    console = Console()
    os.makedirs('/run', exist_ok=True)
    set_log_file(LOG_FILE)
    log('starting')
    media = None
    try:
        media = find_installer_media()
        log(f'installer drive {media["disk"]}, setup {media["setup"]}, payload {media["payload"]}')
        mount_source(media['payload'], PAYLOAD_MOUNT, readonly=True, fstype='ext4')
        manifest = read_manifest()
        verify_payload(manifest)
        mount_source(media['setup'], SETUP_MOUNT, readonly=True, fstype='vfat')
    except Exception as e:
        log('cannot start: ' + str(e), error=True)
        console.write('RoomCurve OS installer cannot start: ' + str(e))
        console.pause()
        return 1

    min_bytes = max(manifest['payload_raw_size'], 8_000_000_000)
    config = None
    config_error = ''
    try:
        config = load_config(os.path.join(SETUP_MOUNT, 'roomcurve-installer.txt'))
    except ConfigError as e:
        config_error = str(e)
    marker = read_marker()

    console.write('RoomCurve OS installer')
    console.write(f'Payload: {manifest.get("payload_image", manifest["payload_file"])}, '
                  f'version {manifest.get("payload_version", "unknown")}')
    console.write(f'Install size: {format_gb(manifest["payload_raw_size"])}; '
                  f'target disk must be at least {format_gb(min_bytes)}.')

    if config is not None and config.auto:
        if marker:
            console.write()
            console.write('Automatic installation is disabled because this installer USB '
                          'has already completed an installation:')
            console.write('  ' + marker.splitlines()[0])
            console.write('Delete .roomcurve-installer-done from its ROOMCURVE partition '
                          'to allow automatic installation again.')
            console.pause()
        elif config_error == '':
            disk = None
            selection_error = ''
            try:
                all_disks = discover_disks(min_bytes=min_bytes, installer_disk=media['disk'])
                if config.disk:
                    # Resolve the configured path against every enumerated disk so
                    # a path to the installer drive or a partition gets a precise reason.
                    disk = resolve_configured(config.disk, all_disks, min_bytes)
                    console.write(f'Auto-selected disk by identifier: {disk.display()}')
                    console.write(f'Checked size {format_gb(disk.size)} '
                                  f'({disk.size} bytes) and serial {disk.serial or "unknown"}.')
                else:
                    usable = [d for d in all_disks if d.eligible]
                    disk, difference = choose_by_size(
                        usable, config.size_bytes, config.tolerance_bytes)
                    console.write(
                        f'Size selection: requested {format_gb(config.size_bytes)}, '
                        f'tolerance +/- {format_gb(config.tolerance_bytes)}.')
                    console.write(
                        f'Closest eligible disk: {disk.display()}, difference '
                        f'{format_gb(difference)}.')
            except (ConfigError, MediaError) as e:
                selection_error = str(e)
            if selection_error:
                log('AUTOMATIC INSTALLATION DISABLED: ' + selection_error, error=True)
                console.write()
                console.write('AUTOMATIC INSTALLATION DISABLED: ' + selection_error)
                console.write('No disk was written. Continuing to manual selection.')
                console.pause()
            elif disk is not None:
                if countdown(console):
                    ok = do_install(console, disk, media, manifest, min_bytes)
                    if ok:
                        console.write('Powering off. Remove the installer USB before starting the target.')
                        time.sleep(2)
                        poweroff()
                        return 0
                    console.pause('Press Enter to return to manual selection.')
                else:
                    marker = read_marker()
                    # fall through to manual selection
    if config_error:
        log('installer config error: ' + config_error, error=True)
        console.write()
        console.write('roomcurve-installer.txt has an error: ' + config_error)
        console.write('Automatic installation is disabled. No disk was written. '
                      'Continuing to manual selection.')
        console.pause()

    disk = select_manually(console, media, manifest, min_bytes)
    if disk is None:
        console.write('Powering off.')
        poweroff()
        return 0
    ok = do_install(console, disk, media, manifest, min_bytes)
    console.pause('Press Enter to power off.' if ok else 'Press Enter to power off.')
    poweroff()
    return 0 if ok else 1


def resolve_configured(configured, disks, min_bytes):
    """Resolve a configured stable path to an eligible whole disk, with reasons."""
    from .disks import resolve_stable_disk
    try:
        return resolve_stable_disk(configured, disks)
    except MediaError as e:
        # If it exists but was filtered as too small or unavailable, explain why.
        real = os.path.realpath(configured) if os.path.exists(configured) else ''
        for disk in disks:
            if real and os.path.realpath(disk.path) == real:
                if not disk.eligible:
                    raise MediaError(f'{configured}: {disk.reason}') from e
        raise


if __name__ == '__main__':
    try:
        sys.exit(main())
    except EOFError:
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
