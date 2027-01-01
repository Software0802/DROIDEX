#!/usr/bin/env python3
# Stands in for the top bar, which GitHub's machines do not have: it takes the
# icon an app registers and picks entries from its menu, over the same D-Bus
# interfaces Ubuntu's AppIndicator extension uses.
#   tray-host.py <state file>                  host until killed
#   tray-host.py <state file> click <label>    pick that entry of the icon's menu
import sys

from gi.repository import Gio, GLib

WATCHER = "org.kde.StatusNotifierWatcher"
INTERFACE = f"""
<node><interface name="{WATCHER}">
  <method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
  <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
</interface></node>
"""


def serve(state):
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)

    def register(_bus, sender, _path, _interface, _method, args, invocation):
        (service,) = args.unpack()
        name = sender if service.startswith("/") else service
        with open(state, "w") as file:
            file.write(name)
        print("registered", name, flush=True)
        invocation.return_value(None)

    bus.register_object(
        "/StatusNotifierWatcher",
        Gio.DBusNodeInfo.new_for_xml(INTERFACE).interfaces[0],
        register,
        lambda *_: GLib.Variant("b", True),
        None,
    )
    Gio.bus_own_name_on_connection(bus, WATCHER, Gio.BusNameOwnerFlags.NONE, None, None)
    GLib.MainLoop().run()


def click(state, label):
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    with open(state) as file:
        name = file.read()

    def call(path, interface, method, args):
        return bus.call_sync(
            name, path, interface, method, args, None, Gio.DBusCallFlags.NONE, 10000, None
        ).unpack()

    (menu,) = call(
        "/StatusNotifierItem",
        "org.freedesktop.DBus.Properties",
        "Get",
        GLib.Variant("(ss)", ("org.kde.StatusNotifierItem", "Menu")),
    )
    _revision, (_id, _properties, entries) = call(
        menu, "com.canonical.dbusmenu", "GetLayout", GLib.Variant("(iias)", (0, -1, []))
    )
    labels = {props.get("label"): number for number, props, _ in entries}
    if label not in labels:
        sys.exit(f"no menu entry {label!r} among {list(labels)}")
    call(
        menu,
        "com.canonical.dbusmenu",
        "Event",
        GLib.Variant("(isvu)", (labels[label], "clicked", GLib.Variant("s", ""), 0)),
    )


if sys.argv[2:3] == ["click"]:
    click(sys.argv[1], sys.argv[3])
else:
    serve(sys.argv[1])
