#!/usr/bin/python3
"""Boot a real installer image in QEMU and verify installations end to end.

Usage: sudo python3 ansible/image/test-installer.py IMAGE.img [scenario ...]
Scenarios: uefi-boot bios-boot manual size disk tie marker
Architecture: writes large sparse disk images under a temporary directory.
"""
import glob
import http.client
import os
import queue
import re
import select
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time

QEMU = 'qemu-system-x86_64'
GB = 1_000_000_000
TOKEN = 'sim-token-1234'
HOSTNAME = 'simroom'
ALL_YML = (
    'roomcurve_server_port: 80\n'
    f'roomcurve_server_key: "{TOKEN}"\n'
    'roomcurve_receiver_name: "Sim Room"\n'
)
ROOMCURVE_TXT = f'ROOMCURVE_HOSTNAME={HOSTNAME}\nROOMCURVE_NET_ETHERNET_ENABLED=1\n'
KVM = ['-enable-kvm', '-cpu', 'host'] if os.access('/dev/kvm', os.W_OK) else []
BASE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(BASE))


def run(args, **kw):
    """Run a host helper command and return its stdout, raising on failure."""
    return subprocess.run([str(a) for a in args], check=True, text=True,
                          capture_output=True, **kw).stdout


def log(msg):
    print('[test-installer] ' + msg, flush=True)


def find_ovmf():
    """Locate the UEFI firmware image used by the UEFI boot scenarios."""
    for path in ('/usr/share/ovmf/OVMF.fd', '/usr/share/edk2/x64/OVMF.4m.fd',
                 '/usr/share/edk2/x64/OVMF_CODE.4m.fd',
                 '/usr/share/edk2/ovmf/OVMF_CODE.fd'):
        if os.path.exists(path):
            return path
    raise RuntimeError('OVMF firmware not found')


class Loop:
    """Context manager exposing a disk image as loop partitions via losetup."""

    def __init__(self, image):
        self.image = image
        self.dev = run(['losetup', '-fP', '--show', image]).strip()
        subprocess.run(['udevadm', 'settle', '--timeout=5'], check=False)
        time.sleep(0.5)

    def partitions(self):
        """Map loop partition paths to (label, fstype, PARTUUID) tuples."""
        result = {}
        for p in glob.glob(self.dev + 'p*'):
            def probe(key):
                cp = subprocess.run(['blkid', '-s', key, '-o', 'value', p],
                                    text=True, capture_output=True)
                return cp.stdout.strip() if cp.returncode == 0 else ''
            result[p] = (probe('LABEL'), probe('TYPE'), probe('PARTUUID'))
        return result

    def by_label(self, label):
        """Return the single partition device carrying *label*."""
        found = [p for p, (lab, fs, _) in self.partitions().items() if lab == label]
        if len(found) != 1:
            raise RuntimeError(f'expected one {label} partition, found {found}')
        return found[0]

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        subprocess.run(['losetup', '-d', self.dev], check=False,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


class Mount:
    """Context manager mounting a partition in a temporary host directory."""

    def __init__(self, dev, fstype=None, readonly=False):
        self.dev, self.fstype, self.readonly = dev, fstype, readonly
        self.dir = tempfile.mkdtemp(prefix='rc-mnt-')

    def __enter__(self):
        opts = 'ro,nosuid,nodev' if self.readonly else 'rw,nosuid,nodev'
        args = ['mount', '-o', opts]
        if self.fstype:
            args += ['-t', self.fstype]
        run(args + [self.dev, self.dir])
        return self.dir

    def __exit__(self, *exc):
        run(['sync'])
        subprocess.run(['umount', self.dir], check=True)
        os.rmdir(self.dir)


def edit_installer(image, disk_option='', size_option=''):
    """Rewrite the installer USB's setup files for an unattended scenario."""
    with Loop(image) as loop:
        setup = loop.by_label('ROOMCURVE')
        with Mount(setup, 'vfat') as mnt:
            with open(os.path.join(mnt, 'roomcurve-installer.txt'), 'w') as f:
                f.write('ROOMCURVE_INSTALL_DISK=' + disk_option + '\n')
                f.write('ROOMCURVE_INSTALL_DISK_SIZE=' + size_option + '\n')
            with open(os.path.join(mnt, 'roomcurve.txt'), 'w') as f:
                f.write(ROOMCURVE_TXT)
            with open(os.path.join(mnt, 'all.yml'), 'w') as f:
                f.write(ALL_YML)


def extract_kernel(image, dest):
    """Copy the installer root's newest kernel/initrd to the host for QEMU."""
    with Loop(image) as loop:
        parts = loop.partitions()
        root = next(p for p, (label, fs, _) in parts.items()
                    if fs == 'ext4' and label != 'RC-PAYLOAD')
        partuuid = parts[root][2]
        with Mount(root, readonly=True) as mnt:
            kernels = [k for k in glob.glob(os.path.join(mnt, 'boot', 'vmlinuz-*'))
                       if '.old' not in k]
            kernels.sort(key=lambda p: os.path.getmtime(p))
            kernel = kernels[-1]
            version = os.path.basename(kernel)[len('vmlinuz-'):]
            initrd = os.path.join(mnt, 'boot', 'initrd.img-' + version)
            if not os.path.exists(initrd):
                initrds = [i for i in glob.glob(os.path.join(mnt, 'boot', 'initrd.img-*'))
                           if '.old' not in i]
                initrd = sorted(initrds, key=os.path.getmtime)[-1]
            out_k = os.path.join(dest, 'vmlinuz')
            out_i = os.path.join(dest, 'initrd')
            shutil.copyfile(kernel, out_k)
            shutil.copyfile(initrd, out_i)
        return out_k, out_i, partuuid


def target_args(targets):
    """Build QEMU virtio-blk drive arguments with stable serial identifiers."""
    args = []
    for number, target in enumerate(targets):
        name, size, serial = target['name'], target['size'], target['serial']
        path = target['path']
        if not os.path.exists(path):
            with open(path, 'wb') as f:
                f.truncate(size)
        args += ['-drive', f'if=none,id=d{number},file={path},format=raw',
                 '-device', f'virtio-blk-pci,drive=d{number},serial={serial}']
    return args


class DirectQemu:
    """Interactive serial-console QEMU session booting the installer kernel."""

    def __init__(self, installer, kernel, initrd, partuuid, targets, log_path):
        cmd = [QEMU] + KVM + [
            '-m', '2048', '-smp', '2', '-no-reboot', '-display', 'none',
            '-serial', 'stdio', '-monitor', 'none',
            '-kernel', kernel, '-initrd', initrd,
            '-append', (f'root=PARTUUID={partuuid} rootfstype=ext4 rootwait rw '
                        'console=ttyS0,115200n8'),
            '-device', 'qemu-xhci',
            '-drive', f'if=none,id=inst,file={installer},format=raw',
            '-device', 'usb-storage,drive=inst,bootindex=1',
        ] + target_args(targets)
        self.log_path = log_path
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE,
                                     stderr=subprocess.STDOUT, bufsize=0)
        self.data = b''
        self.q = queue.Queue()
        self.lock = threading.Lock()
        self.thread = threading.Thread(target=self._read, daemon=True)
        self.thread.start()

    def _read(self):
        """Background reader draining QEMU serial output into text/queue."""
        fd = self.proc.stdout.fileno()
        while True:
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            with self.lock:
                self.data += chunk
            self.q.put(chunk)
        self.q.put(None)

    def text(self):
        """Return all serial output captured so far."""
        with self.lock:
            return self.data.decode('utf-8', 'replace')

    def wait_for(self, needle, timeout=180, start=0):
        """Wait until *needle* appears after offset *start* in serial output."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            t = self.text()
            if needle in t[start:]:
                return t
            if self.proc.poll() is not None:
                # Drain anything left, then check once more.
                time.sleep(0.2)
                t = self.text()
                if needle in t[start:]:
                    return t
                raise AssertionError(f'QEMU exited before {needle!r}:\n{t[-5000:]}')
            try:
                self.q.get(timeout=0.2)
            except queue.Empty:
                pass
        raise AssertionError(f'timed out waiting for {needle!r}:\n{self.text()[-5000:]}')

    def send(self, text):
        """Send keyboard input to the installer's serial console."""
        self.proc.stdin.write(text.encode())
        self.proc.stdin.flush()

    def wait_exit(self, timeout=360):
        """Wait for the installer to power off and save the serial log."""
        try:
            self.proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            self.stop()
            raise AssertionError('QEMU did not power off:\n' + self.text()[-5000:])
        self.thread.join(timeout=3)
        with open(self.log_path, 'w') as f:
            f.write(self.text())
        return self.proc.returncode, self.text()

    def stop(self):
        """Terminate QEMU and preserve captured output for diagnostics."""
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        self.thread.join(timeout=2)
        with open(self.log_path, 'w') as f:
            f.write(self.text())


def copy_installer(source, dest):
    """Make a cheap sparse/reflink copy so each scenario starts fresh."""
    run(['cp', '--reflink=auto', '--sparse=always', source, dest])


def make_target(tmp, name, gb):
    """Describe a sparse target disk and its QEMU serial identifier."""
    return {'name': name, 'size': int(gb * GB),
            'path': os.path.join(tmp, name + '.img'), 'serial': name}


def install_to_setup(target):
    """Open the target image and locate its ROOMCURVE setup partition."""
    loop = Loop(target)
    setup = loop.by_label('ROOMCURVE')
    return loop, setup


def no_partition_table(path):
    """True when the first 4 MiB are all zero (disk was never written)."""
    with open(path, 'rb') as f:
        head = f.read(4 * 1024 * 1024)
    return all(b == 0 for b in head)


def verify_target_setup(target):
    """Check the installed target's setup partition has custom files only."""
    if isinstance(target, dict):
        target = target['path']
    loop, setup = install_to_setup(target)
    try:
        with Mount(setup, 'vfat', readonly=True) as mnt:
            names = set(os.listdir(mnt))
            for required in ('roomcurve.txt', 'roomcurve-wifi.txt', 'all.yml',
                             'all.yml.example', 'README.txt'):
                assert required in names, f'target setup missing {required}'
            assert 'roomcurve-installer.txt' not in names
            assert '.roomcurve-installer-done' not in names
            assert open(os.path.join(mnt, 'roomcurve.txt')).read() == ROOMCURVE_TXT
            assert open(os.path.join(mnt, 'all.yml')).read() == ALL_YML
            # README is the target OS README, not the installer README.
            assert 'installer USB' not in open(os.path.join(mnt, 'README.txt')).read()
    finally:
        loop.__exit__()


def assert_installer_marker(image):
    """Confirm a successful install wrote the USB completion marker."""
    with Loop(image) as loop:
        setup = loop.by_label('ROOMCURVE')
        with Mount(setup, 'vfat', readonly=True) as mnt:
            marker = os.path.join(mnt, '.roomcurve-installer-done')
            assert os.path.exists(marker), 'completion marker is missing'
            text = open(marker).read()
            assert 'installed successfully' in text


def verify_first_boot(target, disk_bytes, firmware):
    """Boot the installed target, wait for its web redirect, then inspect it."""
    port = 19180 + (os.getpid() % 500)
    monitor = tempfile.mktemp(prefix='rc-qemu-mon-', dir='/var/tmp')
    serial = target + '.boot.log'
    firmware_args = ['-bios', firmware] if firmware else []
    cmd = [QEMU] + KVM + [
        '-m', '2048', '-smp', '2', '-display', 'none', '-no-reboot',
        '-serial', 'file:' + serial] + firmware_args + [
        '-monitor', f'unix:{monitor},server,nowait',
        '-drive', f'if=none,id=sys,file={target},format=raw',
        '-device', 'virtio-blk-pci,drive=sys,bootindex=1',
        '-netdev', f'user,id=n,hostfwd=tcp:127.0.0.1:{port}-:80',
        '-device', 'e1000,netdev=n',
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ok = False
    deadline = time.time() + 240
    location = ''
    try:
        while time.time() < deadline:
            if proc.poll() is not None:
                break
            try:
                conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
                conn.request('GET', '/')
                response = conn.getresponse()
                response.read()
                location = response.getheader('Location') or ''
                conn.close()
                if response.status in (301, 302, 303, 307, 308):
                    ok = True
                    break
            except (OSError, http.client.HTTPException):
                pass
            time.sleep(2)
        assert ok and ('k=' + TOKEN) in location, (
            f'target did not boot with the configured token; status/location={location}\n'
            + (open(serial, errors='replace').read()[-4000:] if os.path.exists(serial) else ''))
    finally:
        if os.path.exists(monitor):
            try:
                s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                s.connect(monitor)
                s.sendall(b'system_powerdown\n')
                time.sleep(1)
                s.close()
            except OSError:
                pass
            try:
                proc.wait(timeout=30)
            except subprocess.TimeoutExpired:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
            try:
                os.unlink(monitor)
            except OSError:
                pass
    # First boot must have applied settings, removed setup, and grown the root.
    with Loop(target) as loop:
        parts = loop.partitions()
        labels = [lab for lab, _, _ in parts.values()]
        assert 'ROOMCURVE' not in labels, 'target setup partition survived first boot'
        roots = [p for p, (label, fs, _) in parts.items()
                 if fs == 'ext4' and label != 'RC-PAYLOAD']
        assert len(roots) == 1, f'expected one ext4 root after first boot, found {roots}'
        with Mount(roots[0], readonly=True) as mnt:
            hostname = open(os.path.join(mnt, 'etc', 'hostname')).read().strip()
            assert hostname == HOSTNAME, f'hostname is {hostname!r}, expected {HOSTNAME!r}'
            assert os.path.exists(os.path.join(mnt, 'etc', 'roomcurve', 'image-setup.done'))
            dropin = os.path.join(mnt, 'etc', 'systemd', 'user',
                                  'roomcurve-server.service.d', '10-image-config.conf')
            assert os.path.exists(dropin)
            setup_copy = os.path.join(mnt, 'etc', 'roomcurve', 'image-setup', 'roomcurve-installer.txt')
            assert not os.path.exists(setup_copy)
        table = __import__('json').loads(run(['sfdisk', '-J', target]))
        root = next(p for p in table['partitiontable']['partitions']
                    if p['node'].endswith(os.path.basename(roots[0])[-1:]))
        sectors = int(root['size'])
        assert sectors * 512 > disk_bytes - 200 * 1024 * 1024, (
            f'root was not grown to use the disk: {sectors * 512} of {disk_bytes}')


def bootloader_smoke(image, tmp, firmware_names, base):
    """Boot the installer through its real UEFI/BIOS bootloader, no targets.

    The installer UI now runs on the VGA console, so this checks the boot
    path through the kernel log messages mirrored to the serial console.
    """
    for mode, firmware in firmware_names:
        overlay = os.path.join(tmp, f'smoke-{mode}.qcow2')
        run(['qemu-img', 'create', '-q', '-f', 'qcow2', '-F', 'raw', '-b', image, overlay])
        log_path = os.path.join(tmp, f'smoke-{mode}.log')
        firmware_args = ['-bios', firmware] if firmware else []
        cmd = [QEMU] + KVM + [
            '-m', '2048', '-smp', '2', '-no-reboot', '-display', 'none',
            '-serial', 'file:' + log_path] + firmware_args + [
            '-device', 'qemu-xhci',
            '-drive', f'if=none,id=u,file={overlay},format=qcow2',
            '-device', 'usb-storage,drive=u,bootindex=1',
        ]
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        ok = False
        try:
            deadline = time.time() + 180
            while time.time() < deadline:
                if os.path.exists(log_path):
                    text = open(log_path, errors='replace').read()
                    if 'roomcurve-installer: payload OK' in text:
                        ok = True
                        break
                if proc.poll() is not None:
                    break
                time.sleep(2)
            assert ok, (f'{mode} installer boot did not reach the installer:\n'
                        + (open(log_path, errors='replace').read()[-5000:]
                           if os.path.exists(log_path) else 'no serial log'))
            text = open(log_path, errors='replace').read()
            assert 'roomcurve-installer: starting' in text
            log(f'{mode} boot reached the installer through its bootloader')
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def main():
    """Run the selected end-to-end installer scenarios against IMAGE.img."""
    if os.geteuid() != 0:
        print('run as root (sudo)', file=sys.stderr)
        return 2
    if len(sys.argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    image = os.path.realpath(sys.argv[1])
    selected = set(sys.argv[2:]) or {'uefi-boot', 'bios-boot', 'manual',
                                      'size', 'disk', 'tie', 'marker'}
    tmp = tempfile.mkdtemp(prefix='rc-installer-test-', dir='/var/tmp')
    ovmf = find_ovmf()
    keep = os.environ.get('ROOMCURVE_TEST_KEEP') == '1'
    try:
        kernel, initrd, partuuid = extract_kernel(image, tmp)
        log(f'extracted kernel/initrd, root PARTUUID={partuuid}')

        if 'uefi-boot' in selected or 'bios-boot' in selected:
            modes = []
            if 'uefi-boot' in selected:
                modes.append(('uefi', ovmf))
            if 'bios-boot' in selected:
                modes.append(('bios', None))
            bootloader_smoke(image, tmp, modes, os.path.dirname(image))

        if 'manual' in selected:
            log('scenario: manual selection, UEFI first boot')
            inst = os.path.join(tmp, 'manual-installer.img')
            copy_installer(image, inst)
            edit_installer(inst)
            target = make_target(tmp, 'manual-target', 256)
            q = DirectQemu(inst, kernel, initrd, partuuid, [target],
                           os.path.join(tmp, 'manual.log'))
            try:
                out = q.wait_for('Select the disk number', 180)
                assert 'manual-target' in out or 'manual-target.' in out or '/dev/vd' in out
                q.send('1\n')
                q.wait_for('Type ERASE to continue:', 30)
                q.send('ERASE\n')
                q.wait_for('installation complete on', 300)
                q.wait_for('Press Enter to power off.', 30)
                q.send('\n')
                q.wait_exit(60)
            except Exception:
                q.stop()
                raise
            assert_installer_marker(inst)
            verify_target_setup(target)
            assert not no_partition_table(target['path'])
            verify_first_boot(target['path'], target['size'], ovmf)
            cleanup(inst, target['path'], target['path'] + '.boot.log')
            log('manual scenario PASS')

        if 'size' in selected:
            log('scenario: automatic size selection (closest within tolerance)')
            inst = os.path.join(tmp, 'size-installer.img')
            copy_installer(image, inst)
            edit_installer(inst, size_option='128gb')
            chosen = make_target(tmp, 'size-chosen', 128)
            near = make_target(tmp, 'size-near', 140)
            far = make_target(tmp, 'size-far', 500)
            q = DirectQemu(inst, kernel, initrd, partuuid, [chosen, near, far],
                           os.path.join(tmp, 'size.log'))
            try:
                out = q.wait_for('Closest eligible disk:', 180)
                assert 'size-chosen' in out or '128.00 GB' in out
                q.wait_for('success: installed to', 500)
                rc, out = q.wait_exit(60)
                assert rc == 0, rc
            except Exception:
                q.stop()
                raise
            assert 'difference 0' in out
            assert_installer_marker(inst)
            verify_target_setup(chosen)
            assert no_partition_table(near['path']), 'closer decoy disk was modified'
            assert no_partition_table(far['path']), 'larger decoy disk was modified'
            verify_first_boot(chosen['path'], chosen['size'], None)  # BIOS boot path
            log('size scenario PASS')

            if 'marker' in selected:
                log('scenario: completion marker blocks another automatic install')
                retry_target = make_target(tmp, 'marker-target', 128)
                before = os.path.getsize(inst)
                q = DirectQemu(inst, kernel, initrd, partuuid, [retry_target],
                               os.path.join(tmp, 'marker.log'))
                try:
                    out = q.wait_for('has already completed an installation', 180)
                    assert 'Automatic installation is disabled' in out
                    time.sleep(3)
                    out = q.text()
                    assert 'writing RoomCurve OS' not in out
                    q.stop()
                except Exception:
                    q.stop()
                    raise
                assert no_partition_table(retry_target['path'])
                cleanup(retry_target['path'], os.path.join(tmp, 'marker.log'))
                log('marker scenario PASS')
            cleanup(inst, chosen['path'], near['path'], far['path'],
                    chosen['path'] + '.boot.log', os.path.join(tmp, 'size.log'))

        if 'disk' in selected:
            log('scenario: automatic selection by stable disk identifier')
            inst = os.path.join(tmp, 'disk-installer.img')
            copy_installer(image, inst)
            # QEMU virtio-blk serials become /dev/disk/by-id/virtio-<serial>.
            edit_installer(inst, disk_option='/dev/disk/by-id/virtio-disk-chosen')
            chosen = make_target(tmp, 'disk-chosen', 200)
            decoy = make_target(tmp, 'disk-decoy', 200)
            q = DirectQemu(inst, kernel, initrd, partuuid, [chosen, decoy],
                           os.path.join(tmp, 'disk.log'))
            try:
                out = q.wait_for('Checked size', 180)
                assert 'Auto-selected disk by identifier:' in out
                assert 'disk-chosen' in out
                q.wait_for('success: installed to', 500)
                rc, out = q.wait_exit(60)
                assert rc == 0, rc
            except Exception:
                q.stop()
                raise
            assert_installer_marker(inst)
            verify_target_setup(chosen)
            assert no_partition_table(decoy['path']), 'same-size decoy disk was modified'
            verify_first_boot(chosen['path'], chosen['size'], ovmf)
            cleanup(inst, chosen['path'], decoy['path'],
                    chosen['path'] + '.boot.log', os.path.join(tmp, 'disk.log'))
            log('disk scenario PASS')

        if 'tie' in selected:
            log('scenario: equal size matches must abort without writing')
            inst = os.path.join(tmp, 'tie-installer.img')
            copy_installer(image, inst)
            edit_installer(inst, size_option='128gb')
            one = make_target(tmp, 'tie-one', 128)
            two = make_target(tmp, 'tie-two', 128)
            q = DirectQemu(inst, kernel, initrd, partuuid, [one, two],
                           os.path.join(tmp, 'tie.log'))
            try:
                out = q.wait_for('equally close', 180)
                assert 'AUTOMATIC INSTALLATION DISABLED' in out
                time.sleep(3)
                out = q.text()
                assert 'writing RoomCurve OS' not in out
                q.stop()
            except Exception:
                q.stop()
                raise
            assert no_partition_table(one['path']), 'first tied disk was modified'
            assert no_partition_table(two['path']), 'second tied disk was modified'
            cleanup(inst, one['path'], two['path'], os.path.join(tmp, 'tie.log'))
            log('tie scenario PASS')

        log('ALL SELECTED INSTALLER TESTS PASSED')
        return 0
    finally:
        if keep:
            log('keeping test files in ' + tmp)
        else:
            shutil.rmtree(tmp, ignore_errors=True)


def cleanup(*paths):
    if os.environ.get('ROOMCURVE_TEST_KEEP') == '1':
        return
    for path in paths:
        try:
            os.remove(path)
        except OSError:
            pass


if __name__ == '__main__':
    try:
        sys.exit(main())
    except AssertionError as e:
        print('FAIL: ' + str(e), file=sys.stderr)
        sys.exit(1)
