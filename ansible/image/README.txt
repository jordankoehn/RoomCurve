RoomCurve OS setup partition
============================

This small FAT partition lets you customize RoomCurve OS before the first
boot. Edit the text files here before powering the machine on:

- roomcurve.txt        hostname, network mode (Ethernet/Wi-Fi, DHCP/static IP)
                       and optional root SSH key
- roomcurve-wifi.txt   Wi-Fi network name and password
- all.yml              RoomCurve image settings (HTTP port, web token and
                       advertised receiver names); edit this file to change the
                       defaults baked into the image
- all.yml.example      complete reference of every Ansible variable, including
                       optional add-ons (for example iPod) not shipped with this
                       image; copy values you need into all.yml

Defaults:
- Ethernet with DHCP, hostname "roomcurve". Built-in and USB Ethernet adapters
  are both supported. Leave Ethernet enabled as a fallback when using Wi-Fi.
- Wi-Fi is off until you enter an SSID in roomcurve-wifi.txt.
- SSH is disabled. Adding a public key enables SSH for root (key login only).
- RoomCurve web port 80, web token empty: a random code is generated on first
  boot. Within 15 minutes of power-on, open http://<hostname>.local/ and the
  page fills that code in automatically. Set roomcurve_server_key in all.yml
  before first boot to choose a fixed code.

These settings are applied once on the first boot. Then the setup files are
copied to /etc/roomcurve/image-setup/ on the root filesystem, this partition
is removed, and the root filesystem expands to use the whole card or stick.

After first boot, changes to RoomCurve are made by running the Ansible
playbooks from a checkout (see ansible/README.md).
