"""Stands in for the bar of a desktop: takes icons of programs, shows their menus, and hears notifications.

One line of JSON for each thing that happens, and for each answer. Commands: "menu", "click <text>".
"""
import json
import sys
import threading

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib  # noqa: E402

WATCHER = """<node><interface name="org.kde.StatusNotifierWatcher">
<method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
<method name="RegisterStatusNotifierHost"><arg type="s" direction="in"/></method>
<property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
<property name="ProtocolVersion" type="i" access="read"/>
<property name="RegisteredStatusNotifierItems" type="as" access="read"/>
<signal name="StatusNotifierHostRegistered"/>
</interface></node>"""
NOTES = """<node><interface name="org.freedesktop.Notifications">
<method name="Notify"><arg type="s" direction="in"/><arg type="u" direction="in"/><arg type="s" direction="in"/>
<arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="as" direction="in"/><arg type="a{sv}" direction="in"/>
<arg type="i" direction="in"/><arg type="u" direction="out"/></method>
<method name="GetCapabilities"><arg type="as" direction="out"/></method>
<method name="GetServerInformation"><arg type="s" direction="out"/><arg type="s" direction="out"/><arg type="s" direction="out"/><arg type="s" direction="out"/></method>
</interface></node>"""

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
item = {}


def say(**what):
    print(json.dumps(what), flush=True)


def watcher(_c, sender, _p, _i, _m, args, call):
    path = args.unpack()[0]
    if _m == "RegisterStatusNotifierItem":
        item.update(name=sender, path=path if path.startswith("/") else "/StatusNotifierItem")
        say(icon=True)
    call.return_value(None)


def prop(_c, _s, _p, _i, name):
    return {
        "IsStatusNotifierHostRegistered": GLib.Variant("b", True),
        "ProtocolVersion": GLib.Variant("i", 0),
        "RegisteredStatusNotifierItems": GLib.Variant("as", []),
    }[name]


def notes(_c, _s, _p, _i, method, args, call):
    if method == "Notify":
        a = args.unpack()
        say(told=a[3], text=a[4])
        call.return_value(GLib.Variant("(u)", (1,)))
    elif method == "GetCapabilities":
        call.return_value(GLib.Variant("(as)", (["body"],)))
    else:
        call.return_value(GLib.Variant("(ssss)", ("bar", "test", "1", "1.2")))


def ask(path, interface, method, args, answer):
    return bus.call_sync(item["name"], path, interface, method, args, GLib.VariantType(answer), 0, 3000, None).unpack()


def menu():
    where = ask(item["path"], "org.freedesktop.DBus.Properties", "Get", GLib.Variant("(ss)", ("org.kde.StatusNotifierItem", "Menu")), "(v)")[0]
    _, (_, _, kids) = ask(where, "com.canonical.dbusmenu", "GetLayout", GLib.Variant("(iias)", (0, -1, [])), "(u(ia{sv}av))")
    return where, [(k[0], k[1].get("label", "-").replace("_", ""), k[1].get("enabled", True)) for k in kids]


def commands():
    for line in sys.stdin:
        word, _, rest = line.strip().partition(" ")
        try:
            where, all_ = menu()
            if word == "click":
                number = next(n for n, text, on in all_ if text == rest and on)
                ask(where, "com.canonical.dbusmenu", "Event", GLib.Variant("(isvu)", (number, "clicked", GLib.Variant("s", ""), 0)), "()")
            say(menu=[text for _, text, _ in all_])
        except Exception as e:  # noqa: BLE001
            say(error=str(e))
    loop.quit()


def own(name, path, xml, call, get=None):
    bus.register_object(path, Gio.DBusNodeInfo.new_for_xml(xml).interfaces[0], call, get, None)
    Gio.bus_own_name_on_connection(bus, name, Gio.BusNameOwnerFlags.NONE, None, None)


if "--no-tray" not in sys.argv:
    own("org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher", WATCHER, watcher, prop)
own("org.freedesktop.Notifications", "/org/freedesktop/Notifications", NOTES, notes)
loop = GLib.MainLoop()
threading.Thread(target=commands, daemon=True).start()
GLib.timeout_add(200, lambda: say(ready=True))
loop.run()
