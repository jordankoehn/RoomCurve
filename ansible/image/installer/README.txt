RoomCurve OS installer USB
==========================

This USB boots the RoomCurve OS installer. It does not run RoomCurve itself
until you install it to a target disk.

This FAT partition is the installer's setup partition. You can edit these
files before booting the installer. The RoomCurve settings files are copied
to the target's own setup partition during installation, so they take effect
on the target's first boot exactly as on a directly flashed image:

- roomcurve.txt          hostname, Ethernet/Wi-Fi, DHCP/static IP, SSH key
- roomcurve-wifi.txt     Wi-Fi network name and password
- all.yml                web port, web token and receiver names
- all.yml.example        complete reference of every Ansible variable
- roomcurve-installer.txt  target selection for automatic installation

By default the installer asks which disk to erase. You can set ONE option in
roomcurve-installer.txt to install without selecting on screen:
- ROOMCURVE_INSTALL_DISK: stable identifier of the target disk, as displayed
  by the installer (a path under /dev/disk/by-id or /dev/disk/by-path).
- ROOMCURVE_INSTALL_DISK_SIZE: RISKY size-based selection, for example 128gb
  or 1tb. It erases the closest eligible disk within +/- 2gb at 8gb or less,
  +/- 4gb above 8gb and below 128gb, or +/- 16gb at 128gb and above. Equal
  closest matches are refused.

On boot, the installer shows the payload version and the disks it can erase.
Manually choose a number and type ERASE to confirm. With an automatic option
it shows the selected disk and a 10-second cancellable countdown, then
installs, verifies the written image, copies these settings to the target,
and powers off. Remove the USB before starting the target.

After a verified installation the installer USB is marked with
.roomcurve-installer-done. Automatic installation will not run again until
that file is deleted. You can delete it when you want to reuse this USB for
another machine. Manual installation is always available.

Installation erases the entire target disk. The installed system keeps its
own ROOMCURVE setup partition until its first boot; it can still be edited
before that first boot. Then the settings are applied, the partition is
removed and the root filesystem expands to use the whole disk.

Logs from the installer are shown on screen and written to the kernel log.
