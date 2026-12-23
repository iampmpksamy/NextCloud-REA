#!/usr/bin/env python3
"""Builds every native .figcraft file through `figcraft-cli run`.

  python3 build_design.py              build all files in parallel
  python3 build_design.py WEB-UI ...   build only the named files

The command script behind each file is written to commands/<NAME>.jsonl. Data files, exports and the manifest
come from build_data.py and export_design.py. Set DESIGN_OUT to build somewhere other than design/."""
import os, sys, subprocess, time, json
from concurrent.futures import ThreadPoolExecutor
import registry as R, kit, boards, states
from common import *
import screens_web as W, screens_desktop as D, screens_mobile as M, screens_more as X
HERE = os.path.dirname(os.path.abspath(__file__)); OUT = os.environ.get("DESIGN_OUT", os.path.dirname(HERE))
ALL = {**W.S, **D.S, **M.S, **X.S}
REV = "M01-R2"
SIZES = [(1920, 1080), (1440, 900), (1366, 768), (1024, 768), (768, 1024), (390, 844)]
RESPONSIVE = ["WEB-AUTH-001", "WEB-DASH-001", "WEB-FILES-001", "WEB-PHOTOS-001", "WEB-AI-001"]
PNAME = {"web": "Web", "windows": "Windows", "linux": "Linux", "android": "Android phone", "ios": "iPhone", "android-tablet": "Android tablet", "ipad": "iPad"}
def of(*p): return [s for s in R.SCREENS if s["platform"] in p]
def size(t): return t["p"].get("width") or 1100, t["p"].get("height") or 820  # windows that hug their content

def start(title, about):
    d = Doc(title); d.page("Read me")
    d.tokens(); d.emit(V(T(title, "display"), T(about, w="fill"), T(f"Design revision {REV}. DRAFT, pending review. All names, files and servers shown are invented.", "body", "text/secondary", w="fill"), w=720, gap=16, pad=32, r=14, fill="bg/surface", stroke="border/subtle", name="Read me"), x=0, y=0)
    d.page("Components"); library(d); d.do("annotation.addCategory", name="Specification", color="#006ebb"); return d
def label(d, text, x, y, w=None): d.emit(T(text, "title", w=w), x=x, y=y)
def note(s):
    api = s["api"].replace("*", " (proposed)")
    f = lambda k, v: V(T(k, "caption-strong", "text/muted"), T(v or "None", "caption", w="fill"), w="fill", gap=4, name=k)
    return V(T(s["id"], "title"), T(s["name"], "label", w="fill"), f("Route", s["route"]), f("Role", s["role"]), f("Milestone", s["milestone"]), f("Features", s["features"]), f("Flows", s["flows"]), f("Data and API", api),
             f("States", "populated" + ("".join(", " + x for x in s["states"].split()) if s["states"] else "") + ". Patterns: Shared states page of WEB-WIREFRAMES."), f("Accept when", s["acceptance"]), w=300, gap=12, pad=16, r=10, fill="bg/surface", stroke="border/subtle", name="Specification " + s["id"])
def groups(ss):
    g = {}
    for s in ss: g.setdefault(s["module"], []).append(s)
    return g
def annotate(d, r, s):
    d.do("annotation.add", id=r, label=f"{s['id']}. Route {s['route']}. API: {s['api']}. States: {s['states'] or 'populated'}. {s['acceptance']}", category="Specification")

def place(d, ss, wire):
    """One page per module. Wireframes carry a specification panel; high fidelity shows light and dark together."""
    for mod, items in groups(ss).items():
        d.page(mod); y = 0
        for s in items:
            x = 0; modes = ["Wireframe"] if wire else ["Light", "Dark"]; label(d, f"{s['id']}  {s['name']}" + ("" if wire else "  DRAFT"), 0, y - 48)
            for m in modes:
                t = ALL[s["id"]](); w, h = size(t); r = d.frame(None, f"{s['id']} {s['name']}" + ("" if wire else f" / {m}"), t, x, y, m); x += w + 80
                if m != "Dark": annotate(d, r, s); d.do("export.add", ids=[r], setting={"size": "1x" if wire else "2x", "format": "png"})
            if wire: d.emit(note(s), x=x - 40, y=y)
            y += max(h, 700 if wire else 0) + 160
        d.finish_page()
def responsive(d, mode):
    d.page("Responsive"); y = 0
    for i in RESPONSIVE:
        x = 0
        for w, h in SIZES:
            label(d, f"{i} at {w} x {h}", x, y - 48); d.frame(None, f"{i} {w}x{h}", ALL[i](w, h), x, y, mode); x += w + 80
        y += 1240
    d.finish_page()
def shared(d, mode):
    d.page("Shared states"); y = 0
    for n, (k, name, rule_) in enumerate(R.STATES):
        x, y = (n % 3) * 1640, (n // 3) * 1120
        label(d, f"State {k}: {name}", x, y - 72); d.emit(T(rule_, "body", "text/secondary", w=1400), x=x, y=y - 40)
        d.frame(None, f"STATE-{k} web", states.web(k), x, y, mode); d.frame(None, f"STATE-{k} phone", states.phone(k), x + 1064, y, mode)
    d.finish_page()

def wires(platforms, web=False):
    def f(name):
        d = start(name, f"Low-fidelity wireframes for {' and '.join(PNAME[p] for p in platforms)}. One page per module; each screen has its specification beside it.")
        place(d, of(*platforms), True)
        if web: responsive(d, "Wireframe"); shared(d, "Wireframe")
        return d
    return f
def hifi(platforms, web=False):
    def f(name):
        d = start(name, f"High-fidelity screens for {' and '.join(PNAME[p] for p in platforms)}, in light and dark. Colours are variables: change the Theme mode on a frame to switch it.")
        place(d, of(*platforms), False)
        if web: responsive(d, "Light"); shared(d, "Light")
        return d
    return f
START = {"web": "WEB-AUTH-001", "windows": "WIN-INSTALL-001", "linux": "LNX-INSTALL-001", "android": "AND-SPLASH-001", "ios": "IOS-ONBOARD-001", "android-tablet": "TAB-FILES-001", "ipad": "IPAD-FILES-001"}
def proto(platforms):
    def f(name):
        d = start(name, "Click-through prototype. Links move between screens. Typing, drag and drop, real sign-in, uploads and playback are not simulated, and nothing here contacts a server.")
        links = {}
        for p in platforms:
            d.page(PNAME[p]); ss = of(p); ss.sort(key=lambda s: s["id"] != START[p])
            for n, s in enumerate(ss):
                t = ALL[s["id"]](); w, h = size(t); d.frame(s["id"], f"{s['id']} {s['name']}", t, (n % 8) * (w + 120), (n // 8) * 1200)
            made, miss = d.wire(); d.finish_page(); links[PNAME[p]] = [made, sorted(miss)]
            first = {}
            for fl in R.FLOWS:
                c = next((s["id"] for s in ss if fl["id"] in s["flows"].split()), None)
                if c and c != START[p]: first.setdefault(c, fl["name"])
            d.do("proto.flow.add", start=d.frames[START[p]], name="Start here")
            for c, n in first.items(): d.do("proto.flow.add", start=d.frames[c], name=n)
            os.makedirs(f"{OUT}/06-prototypes/html", exist_ok=True)
            d.do("file.exportPrototypeHtml", path=f"{OUT}/06-prototypes/html/{p}.html")
        d.links_report = links; return d
    return f

def swatches(mode):
    ks = [k for k in COLORS if k != "board/canvas"]; cell = lambda k: H(box(d=None, w=48, h=48, r=8, fill=k, stroke="border/control", name="Swatch"), V(T(k, "label"), T(COLORS[k][THEMES.index(mode)], "mono", "text/secondary"), gap=4, w=190), gap=12, name=k)
    return V(T(f"Colour, {mode.lower()}", "heading"), *[H(*[cell(k) for k in ks[i:i + 4]], gap=16, name="Row") for i in range(0, len(ks), 4)], gap=16, pad=32, w=1130, fill="bg/surface", r=14, stroke="border/subtle", name="Colour " + mode)
def design_system(name):
    d = start(name, "Foundations of 6DAiNAS Cloud: colour, type, spacing, shape and icons. Every value is a variable or a shared style.")
    d.page("Colour")
    for i, m in enumerate(THEMES): d.frame(None, "Colour " + m, swatches(m), 0, i * 760, m)
    d.finish_page(); d.page("Type, space, shape")
    d.frame(None, "Type scale", V(T("Type", "heading"), *[H(T(k, "mono", "text/secondary", w=140), T(f"{v[0]} / {v[2]}, {v[3]} {v[1]}", "caption", "text/muted", w=220), T("Your files, on your own server", k), gap=16, name=k) for k, v in TEXT.items()], gap=20, pad=32, w=960, fill="bg/surface", r=14, name="Type scale"), 0, 0)
    d.frame(None, "Spacing", V(T("Spacing", "heading"), *[H(T(k, "mono", "text/secondary", w=140), box(d=None, w=v, h=16, fill="accent/default", r=0, name="Size"), gap=16, name=k) for k, v in NUMBERS.items() if k.startswith("space")], gap=12, pad=32, w=460, fill="bg/surface", r=14, name="Spacing"), 0, 560)
    d.frame(None, "Radius", V(T("Radius", "heading"), *[H(T(k, "mono", "text/secondary", w=140), box(d=None, w=96, h=48, r=min(v, 24), fill="accent/tint", stroke="accent/default", name="Corner"), gap=16, name=k) for k, v in NUMBERS.items() if k.startswith("radius")], gap=12, pad=32, w=460, fill="bg/surface", r=14, name="Radius"), 500, 560)
    d.finish_page(); d.page("Icons"); ns = list(ICONS)
    d.frame(None, "Icons", V(T(f"Icons, {len(ns)} from Lucide (ISC licence)", "heading"), *[H(*[V(ico(n, 24), T(n, "caption", "text/secondary"), w=96, h=64, gap=8, cross="center", name=n) for n in ns[i:i + 12]], gap=8, name="Row") for i in range(0, len(ns), 12)], gap=16, pad=32, w=1310, fill="bg/surface", r=14, name="Icons"), 0, 0)
    d.finish_page(); return d
def specimen():
    G = lambda t, *c: V(T(t, "title"), *c, gap=16, w="fill", name=t)
    return V(T("Components in use", "display"), G("Buttons", *[H(*[B(k, k, s) for k in ("Primary", "Secondary", "Ghost", "Danger")], gap=12) for s in ("sm", "md", "lg")]),
             G("Inputs", H(*[field(s, "Value", "Hint text", s, w=230) for s in ("Default", "Focus", "Error")], gap=16, cross="min"), H(*[I(c, Label=c.split("/")[0]) for c in ("Checkbox/On", "Checkbox/Off", "Radio/On", "Radio/Off", "Toggle/On", "Toggle/Off")], gap=24)),
             G("Status", H(*[badge(t, t) for t in ("neutral",) + kit.TONES], gap=8), *[alert(t, f"{t.capitalize()} message with one action.", "Action") for t in kit.TONES]), G("Files", V(I("FileHeader", w="fill"), *rows(4, (1,)), w="fill", stroke="border/subtle", r=10, clip=True, name="Table"), H(*cards(4, (0,)), gap=16)),
             G("Assistant", answer(), proposal()), w=1000, gap=32, pad=40, fill="bg/surface", r=14, name="Specimen")
def component_library(name):
    d = start(name, "Component sets with variants and text, icon and visibility properties. Edit a main component here; the same definitions are in every other file.")
    d.page("In use"); d.frame(None, "Specimen Light", specimen(), 0, 0); d.frame(None, "Specimen Dark", specimen(), 1080, 0, "Dark"); d.finish_page(); return d
KEY = {"web": ["WEB-DASH-001", "WEB-FILES-001", "WEB-SHARE-001", "WEB-AI-002", "WEB-BIZ-001", "WEB-WORK-001", "ADMIN-BACKUP-002"], "windows": ["WIN-SETUP-003", "WIN-SYNC-001", "WIN-SYNC-003"], "linux": ["LNX-SYNC-001", "LNX-SETUP-002"], "android": ["AND-HOME-001", "AND-FILES-001", "AND-BACKUP-001", "AND-MAIL-001", "AND-BIZ-001"], "ios": ["IOS-HOME-001", "IOS-FILES-001", "IOS-BACKUP-001", "IOS-CAL-001"], "android-tablet": ["TAB-FILES-001", "TAB-AI-001"], "ipad": ["IPAD-FILES-001", "IPAD-NOTES-001"]}
def master_file(name):
    d = start(name, f"Overview of the 6DAiNAS Cloud design: {len(R.FEATURES)} features, {len(R.FLOWS)} flows, {len(R.SCREENS)} screens on 7 device types. Detail lives in the files listed on the Index page.")
    d.page("Index")
    d.frame(None, "Index", V(T("Design files", "display"), *[H(T(f"{p}/{n}.figcraft", "mono", w=480), T(t, "body", "text/secondary", w="fill"), w="fill", gap=16, name=n) for n, (p, _, t) in FILES_OUT.items()], w=1000, gap=12, pad=40, fill="bg/surface", r=14, name="Index"), 0, 0)
    d.finish_page()
    for p, ids in KEY.items():
        d.page(PNAME[p]); x = 0
        for i in ids:
            if i not in ALL: raise SystemExit("MASTER key screen missing: " + i)
            for m in ("Light", "Dark"): t = ALL[i](); d.frame(None, f"{i} {R.SC[i]['name']} / {m}", t, x, 0, m); x += size(t)[0] + 80
        d.finish_page()
    return d

def board(n): return lambda _: boards.BOARDS[n]()
FILES_OUT = {n: ("02-flowcharts", board(n), t) for n, t in (("MASTER-APPLICATION-FLOW", "First launch to every module, and the site map"), ("USER-JOURNEYS", "Flows by module with failure and recovery"), ("SYSTEM-ARCHITECTURE", "Current and future structure"), ("AUTHENTICATION-FLOW", "Sign-in, sessions and revocation"), ("DATA-FLOW", "Data movement, sync, AI and tables"))}
FILES_OUT.update({k: ("02-flowcharts/architecture", board(k), t) for k, (t, _) in boards.SINGLE.items()}); FILES_OUT.update({k: ("02-flowcharts/flows", board(k), t) for k, (t, _) in boards.GROUPS.items()})
FILES_OUT.update({
    "DESIGN-SYSTEM": ("03-design-system", design_system, "Colour, type, spacing, icons"), "COMPONENT-LIBRARY": ("03-design-system", component_library, "Component sets and specimens"),
    "WEB-WIREFRAMES": ("04-wireframes", wires(["web"], True), "Web wireframes, responsive sizes, shared states"), "WINDOWS-WIREFRAMES": ("04-wireframes", wires(["windows"]), "Windows wireframes"), "LINUX-WIREFRAMES": ("04-wireframes", wires(["linux"]), "Linux wireframes"),
    "ANDROID-WIREFRAMES": ("04-wireframes", wires(["android"]), "Android phone wireframes"), "ANDROID-TABLET-WIREFRAMES": ("04-wireframes", wires(["android-tablet"]), "Android tablet wireframes"), "IOS-WIREFRAMES": ("04-wireframes", wires(["ios"]), "iPhone wireframes"), "IPAD-WIREFRAMES": ("04-wireframes", wires(["ipad"]), "iPad wireframes"),
    "WEB-UI": ("05-high-fidelity", hifi(["web"], True), "Web screens, light and dark"), "WINDOWS-UI": ("05-high-fidelity", hifi(["windows"]), "Windows screens"), "LINUX-UI": ("05-high-fidelity", hifi(["linux"]), "Linux screens"), "ANDROID-UI": ("05-high-fidelity", hifi(["android"]), "Android phone screens"), "IOS-UI": ("05-high-fidelity", hifi(["ios"]), "iPhone screens"), "ANDROID-TABLET-UI": ("05-high-fidelity", hifi(["android-tablet"]), "Android tablet screens"), "IPAD-UI": ("05-high-fidelity", hifi(["ipad"]), "iPad screens"),
    "WEB-PROTOTYPE": ("06-prototypes", proto(["web"]), "Web click-through"), "WINDOWS-PROTOTYPE": ("06-prototypes", proto(["windows"]), "Windows click-through"), "LINUX-PROTOTYPE": ("06-prototypes", proto(["linux"]), "Linux click-through"), "ANDROID-PROTOTYPE": ("06-prototypes", proto(["android"]), "Android phone click-through"), "ANDROID-TABLET-PROTOTYPE": ("06-prototypes", proto(["android-tablet"]), "Android tablet click-through"), "IOS-PROTOTYPE": ("06-prototypes", proto(["ios"]), "iPhone click-through"), "IPAD-PROTOTYPE": ("06-prototypes", proto(["ipad"]), "iPad click-through")})
MASTER = "6DAiNAS-CLOUD-MASTER-DESIGN"
FILES_OUT[MASTER] = (".", master_file, "This overview")

def one(name):
    folder, f, _ = FILES_OUT[name]; path = os.path.normpath(f"{OUT}/{folder}/{name}.figcraft"); os.makedirs(os.path.dirname(path), exist_ok=True)
    d = f(name); warn = d.save(path, f"{OUT}/10-generation-scripts/commands/{name}.jsonl")
    if isinstance(d, boards.Board):
        os.makedirs(f"{OUT}/02-flowcharts/mermaid", exist_ok=True)
        for k, m in d.mm.items(): open(f"{OUT}/02-flowcharts/mermaid/{k}.mmd", "w").write(m)
    # the engine writes absolute output paths into the command script; keep the stored copy relative
    s = f"{OUT}/10-generation-scripts/commands/{name}.jsonl"; t = open(s).read()
    if OUT in t: open(s, "w").write(t.replace(OUT + "/", ""))
    print(json.dumps({"file": name, "kb": os.path.getsize(path) // 1024, "warnings": warn[:5], "links": getattr(d, "links_report", None)}))
if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["--one"]: one(a[1]); sys.exit()
    assert not R.check(), R.check()
    t0 = time.time(); names = a or list(FILES_OUT)
    def run(n):
        t = time.time(); r = subprocess.run([sys.executable, __file__, "--one", n], capture_output=True, text=True); return n, r, time.time() - t
    bad = 0
    with ThreadPoolExecutor(max_workers=min(len(names), os.cpu_count() or 4)) as ex:
        for n, r, s in ex.map(run, names): bad += bool(r.returncode); print(f"{s:5.1f}s", r.stdout.strip() if not r.returncode else f"FAILED {n}\n{r.stderr[-700:]}")
    print(f"{len(names) - bad} built, {bad} failed, {time.time() - t0:.0f}s"); sys.exit(bool(bad))
