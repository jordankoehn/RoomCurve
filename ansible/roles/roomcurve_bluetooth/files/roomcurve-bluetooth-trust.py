#!/usr/bin/python3
"""Trust BlueZ devices as soon as they become paired.

BlueZ keeps Pairing and Trusted as separate properties. The RoomCurve pairing
agent accepts Just Works pairing requests, and this small D-Bus client marks
newly paired devices as trusted so phones can reconnect without relying on
agent authorization for every profile connection.
"""
import sys

import dbus
import dbus.mainloop.glib
from gi.repository import GLib

BLUEZ = "org.bluez"
DEVICE_IFACE = "org.bluez.Device1"
PROPS_IFACE = "org.freedesktop.DBus.Properties"
OM_IFACE = "org.freedesktop.DBus.ObjectManager"

bus = None


def get_props(path):
    try:
        return dbus.Interface(bus.get_object(BLUEZ, path), PROPS_IFACE).GetAll(DEVICE_IFACE)
    except dbus.DBusException:
        return None


def trust_device(path, props=None):
    if props is None:
        props = get_props(path)
    if not props:
        return
    if bool(props.get("Paired", False)) and not bool(props.get("Trusted", False)):
        try:
            dbus.Interface(bus.get_object(BLUEZ, path), PROPS_IFACE).Set(
                DEVICE_IFACE, "Trusted", dbus.Boolean(True)
            )
            print("trusted %s" % props.get("Address", path), flush=True)
        except dbus.DBusException as exc:
            print("failed to trust %s: %s" % (path, exc), file=sys.stderr, flush=True)


def trust_existing():
    try:
        objects = dbus.Interface(bus.get_object(BLUEZ, "/"), OM_IFACE).GetManagedObjects()
    except dbus.DBusException as exc:
        print("cannot query BlueZ: %s" % exc, file=sys.stderr, flush=True)
        return
    for path, interfaces in objects.items():
        if DEVICE_IFACE in interfaces:
            trust_device(path, interfaces[DEVICE_IFACE])


def on_properties_changed(interface, changed, invalidated, path=None):
    if interface == DEVICE_IFACE and path is not None and ("Paired" in changed or "Trusted" in changed):
        trust_device(path)


def on_interfaces_added(path, interfaces):
    if DEVICE_IFACE in interfaces:
        trust_device(path, interfaces[DEVICE_IFACE])


def main():
    global bus
    dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
    bus = dbus.SystemBus()
    bus.add_signal_receiver(
        on_properties_changed,
        dbus_interface=PROPS_IFACE,
        signal_name="PropertiesChanged",
        bus_name=BLUEZ,
        path_keyword="path",
    )
    bus.add_signal_receiver(
        on_interfaces_added,
        dbus_interface=OM_IFACE,
        signal_name="InterfacesAdded",
        bus_name=BLUEZ,
    )
    trust_existing()
    GLib.MainLoop().run()


if __name__ == "__main__":
    main()
