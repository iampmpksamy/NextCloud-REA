# SPDX-License-Identifier: AGPL-3.0-only
"""Signs and a menu for the synced folders of 6DAiNAS Cloud in Nautilus. Needs python3-nautilus.

The app itself knows how files stand. It answers over a socket, see docs/FILE-MANAGERS.md. Without the app there are
no signs and no menu. Nothing here may wait: Nautilus draws its windows in the same thread.
"""

import json
import os
from collections import OrderedDict

import gi

# Nautilus has chosen the versions of these already
from gi.repository import Gio, GLib, GObject, Nautilus

PLACE = "app/com.sixdainas.cloud/files.sock"
# Of a folder with more files only the last ones change their signs by themselves
MOST_KNOWN = 5000
AT_ONCE = 500
MOST_BYTES = 500_000  # The app takes questions up to twice that
AGAIN_AFTER = 10  # seconds
SIGNS = {
    "same": "com.sixdainas.cloud-synced",
    "passing": "com.sixdainas.cloud-syncing",
    "waits": "com.sixdainas.cloud-syncing",
    "two": "com.sixdainas.cloud-two-versions",
}
ACTIONS = [
    ("share", "Share (in web)", False),
    ("link", "Copy link", False),
    ("versions", "Versions (in web)", True),
    ("open", "Open on the web", False),
]


class App:
    """The line to the app, for as long as it runs."""

    def __init__(self):
        self.roots = []
        self.states = OrderedDict()
        self.seen = OrderedDict()  # Shown while the app was not there yet
        self.waiting = {}  # path: those who want to know
        self.answers = {}
        self.count = 0
        self.line = None
        self.out = b""
        self.writing = False
        self.folders = {}  # Those that were asked for as a whole. True: the answer is there
        self.again = []  # What is still to be asked after a change
        self.changed = False
        self.connect()

    # ── The line ──

    def connect(self):
        place = os.path.join(GLib.get_user_runtime_dir(), PLACE)
        address = Gio.UnixSocketAddress.new(place)
        Gio.SocketClient.new().connect_async(address, None, self.connected)
        return GLib.SOURCE_REMOVE

    def connected(self, client, result):
        try:
            self.line = client.connect_finish(result)
        except GLib.Error:
            self.lost()
            return
        self.reader = Gio.DataInputStream.new(self.line.get_input_stream())
        self.read()

    def read(self):
        self.reader.read_line_async(GLib.PRIORITY_DEFAULT, None, self.heard, self.line)

    def lost(self):
        known = list(self.states)
        self.line, self.out, self.writing, self.roots = None, b"", False, []
        self.states.clear()
        self.answers.clear()
        self.folders.clear()
        self.again, self.changed = [], False
        for tell in self.waiting.values():
            for done in tell:
                done()
        self.waiting.clear()
        self.draw(known)
        GLib.timeout_add_seconds(AGAIN_AFTER, self.connect)

    def heard(self, reader, result, line):
        if line is not self.line:
            return
        try:
            text, _ = reader.read_line_finish(result)
            said = json.loads(bytes(text)) if text is not None else None
        except (GLib.Error, ValueError):
            said = None
        if not isinstance(said, dict):
            self.lost()
            return
        if "roots" in said:
            first = not self.roots
            self.roots = [r.rstrip("/") + "/" for r in said["roots"]]
            if first and self.seen:
                self.draw(list(self.seen))  # Shown before the app was there
            self.ask_again()
        else:
            answer = self.answers.pop(said.get("n"), None)
            if answer:
                answer(said)
        self.read()

    def ask(self, question, answer):
        if not self.line:
            return
        self.count += 1
        self.answers[self.count] = answer
        self.out += json.dumps({"n": self.count, **question}, ensure_ascii=False).encode() + b"\n"
        self.write()

    def write(self):
        if self.writing or not self.out or not self.line:
            return
        self.writing = True
        now = GLib.Bytes.new(self.out[:65536])
        self.line.get_output_stream().write_bytes_async(now, GLib.PRIORITY_DEFAULT, None, self.written, self.line)

    def written(self, stream, result, line):
        if line is not self.line:
            return
        self.writing = False
        try:
            self.out = self.out[stream.write_bytes_finish(result):]
        except GLib.Error:
            return  # The reader notices it as well
        self.write()

    # ── How files stand ──

    def is_ours(self, path):
        return any(path.startswith(r) for r in self.roots)

    def look(self, path, done):
        """Whoever asks is told once. Nautilus asks for one file after the other, so the first question is for all."""
        self.waiting.setdefault(path, []).append(done)
        folder = os.path.dirname(path)
        if folder not in self.folders and self.is_ours(folder + "/"):
            self.folders[folder] = False
            self.ask({"folder": folder}, lambda said: self.told(folder, said))
        elif self.folders.get(folder, True):
            # Made since then, or there were too many
            self.ask({"look": [path]}, lambda said: self.tell(path, (said.get("states") or [None])[0]))

    def told(self, folder, said):
        self.folders[folder] = True
        states = said.get("states")
        states = states if isinstance(states, dict) else {}
        for name, state in states.items():
            self.keep(os.path.join(folder, name), state)
        for path in [p for p in self.waiting if os.path.dirname(p) == folder]:
            self.tell(path, states.get(os.path.basename(path)))

    def tell(self, path, state):
        self.keep(path, state)
        for done in self.waiting.pop(path, []):
            done()

    def keep(self, path, state):
        self.states[path] = state
        self.states.move_to_end(path)
        while len(self.states) > MOST_KNOWN:
            gone, _ = self.states.popitem(last=False)
            self.folders.pop(os.path.dirname(gone), None)

    def ask_again(self):
        """After a change. One question at a time: many changes do not make a queue."""
        if self.again:
            self.changed = True
            return
        self.changed = False
        self.again = list(self.states)
        self.ask_some_again()

    def ask_some_again(self):
        paths, size = [], 0
        while self.again and len(paths) < AT_ONCE and size < MOST_BYTES:
            paths.append(self.again.pop())
            size += len(paths[-1].encode()) + 10
        if not paths:
            if self.changed:
                self.ask_again()
            return
        # Not empty until the answer is there
        self.again.insert(0, paths[0])

        def answer(said):
            self.again.pop(0)
            other = []
            for path, state in zip(paths, said.get("states", [])):
                if path in self.states and self.states[path] != state:
                    self.states[path] = state
                    other.append(path)
            self.draw(other)
            self.ask_some_again()

        self.ask({"look": paths}, answer)

    def draw(self, paths):
        for path in paths:
            file = Nautilus.FileInfo.lookup(Gio.File.new_for_path(path))
            if file:
                file.invalidate_extension_info()


APP = App()


def path_of(file):
    place = file.get_location()
    path = place.get_path() if place and file.get_uri_scheme() == "file" else None
    try:
        # A name that is no valid text is never synced, and the app could not read the question
        return path if path and path.encode() else None
    except UnicodeEncodeError:
        return None


class Cloud(GObject.GObject, Nautilus.InfoProvider, Nautilus.MenuProvider):
    __gtype_name__ = "SixDainasCloud"

    def __init__(self):
        super().__init__()
        self.open = set()

    def update_file_info_full(self, provider, handle, closure, file):
        path = path_of(file)
        if path is None:
            return Nautilus.OperationResult.COMPLETE
        if not APP.is_ours(path):
            if not APP.roots:
                APP.seen[path] = True
                while len(APP.seen) > AT_ONCE:
                    APP.seen.popitem(last=False)
            return Nautilus.OperationResult.COMPLETE
        if path in APP.states:
            self.sign(file, path)
            return Nautilus.OperationResult.COMPLETE
        key = (hash(handle), path)

        def done():
            if key not in self.open:
                return  # Nautilus does not want to know it any more
            self.open.discard(key)
            self.sign(file, path)
            Nautilus.info_provider_update_complete_invoke(closure, provider, handle, Nautilus.OperationResult.COMPLETE)

        self.open.add(key)
        APP.look(path, done)
        return Nautilus.OperationResult.IN_PROGRESS

    def cancel_update(self, provider, handle):
        self.open = {k for k in self.open if k[0] != hash(handle)}

    def sign(self, file, path):
        sign = SIGNS.get(APP.states.get(path))
        if sign:
            file.add_emblem(sign)

    # Older versions also hand over the window
    def get_file_items(self, *args):
        files = args[-1]
        if len(files) != 1:
            return []
        path = path_of(files[0])
        if path is None or not APP.is_ours(path):
            return []
        top = Nautilus.MenuItem(name="SixDainasCloud::menu", label="6DAiNAS Cloud", tip="")
        menu = Nautilus.Menu()
        top.set_submenu(menu)
        for what, words, only_files in ACTIONS:
            if only_files and files[0].is_directory():
                continue
            item = Nautilus.MenuItem(name="SixDainasCloud::" + what, label=words, tip="")
            item.connect("activate", self.chosen, what, path)
            menu.append_item(item)
        return [top]

    def get_background_items(self, *args):
        return []

    def chosen(self, _item, what, path):
        APP.ask({"do": what, "path": path}, copy if what == "link" else lambda _: None)


def copy(said):
    text = said.get("link")
    if not text:
        return  # The app has said why
    # Another version than that of Nautilus would do harm in its program
    new = Nautilus._version.startswith("4")
    gi.require_version("Gdk", "4.0" if new else "3.0")
    from gi.repository import Gdk

    if new:
        Gdk.Display.get_default().get_clipboard().set(text)
    else:
        from gi.repository import Gtk

        Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD).set_text(text, -1)
