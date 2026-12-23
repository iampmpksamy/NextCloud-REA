"""FigCraft emitter, design tokens and component library for the 6DAiNAS Cloud design package.

Trees of plain dicts are turned into documented `figcraft-cli run` steps. Nothing here writes .figcraft
bytes itself: every native file is saved by the FigCraft engine. Standard library only.
"""
import json, os, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
ICONS = json.load(open(os.path.join(HERE, "icons.json")))

# ── Tokens ────────────────────────────────────────────────────────────────────────────────────────
# name: (light, dark, wireframe). Values marked "shipped" come from packages/design-tokens/src/tokens.css.
COLORS = {
    "bg/canvas":        ("#f4f7fb", "#090e17", "#f3f3f3"),
    "bg/surface":       ("#ffffff", "#111827", "#ffffff"),
    "bg/subtle":        ("#eef3f9", "#182234", "#ededed"),
    "bg/hover":         ("#e5eef9", "#1f2c43", "#e2e2e2"),
    "bg/inverse":       ("#0f172a", "#e2e8f0", "#333333"),
    "border/subtle":    ("#d6e0ec", "#24324a", "#cfcfcf"),
    "border/strong":    ("#b4c4d8", "#374b6d", "#a8a8a8"),
    "border/control":   ("#74859b", "#6b7f9e", "#7d7d7d"),
    "text/primary":     ("#0f172a", "#f1f5f9", "#1f1f1f"),
    "text/secondary":   ("#475569", "#cbd5e1", "#4a4a4a"),
    "text/muted":       ("#5a6a80", "#94a3b8", "#636363"),
    "text/on-accent":   ("#ffffff", "#041322", "#ffffff"),
    "text/inverse":     ("#f8fafc", "#0f172a", "#ffffff"),
    "accent/default":   ("#006ebb", "#2bb8ff", "#555555"),
    "accent/hover":     ("#0061a8", "#52c6ff", "#444444"),
    "accent/tint":      ("#e0f1fd", "#0f2c45", "#e2e2e2"),
    "accent/ring":      ("#0088d6", "#00d0ff", "#6e6e6e"),
    "success/default":  ("#0b7a48", "#34d399", "#555555"),
    "success/tint":     ("#e1f3ea", "#12322f", "#e8e8e8"),
    "warning/default":  ("#a14a08", "#fbbf24", "#555555"),
    "warning/tint":     ("#fbeedf", "#332b1e", "#e8e8e8"),
    "danger/default":   ("#c81e1e", "#f87171", "#555555"),
    "danger/tint":      ("#fbe7e7", "#36222f", "#e8e8e8"),
    "danger/solid":     ("#c81e1e", "#f87171", "#555555"),
    "media/a":          ("#9fc3dc", "#2c5470", "#d9d9d9"),
    "media/b":          ("#c9d8b8", "#4a5c3c", "#d0d0d0"),
    "media/c":          ("#e0c9b1", "#6a5238", "#dcdcdc"),
    "media/d":          ("#b9bdd9", "#434a72", "#d4d4d4"),
    "board/canvas":     ("#dfe4ea", "#0b0f17", "#dfe4ea"),  # design-file canvas only, not a product colour
}
# What this revision changes against the shipped CSS, with the reason (also written to DESIGN-TOKENS.json).
TOKEN_CHANGES = {
    "text/muted":      "Light #64748b -> #5a6a80: shipped value misses 4.5:1 on bg/canvas and bg/subtle.",
    "accent/default":  "Light #0077cc -> #006ebb: shipped value misses 4.5:1 as text on accent tint.",
    "success/default": "Light #0d8a52 -> #0b7a48: shipped value misses 4.5:1 as text on its tint.",
    "warning/default": "Light #b45309 -> #a14a08: shipped value misses 4.5:1 as text on its tint.",
    "border/control":  "New: border/strong is under 3:1 against surfaces, so form controls fail WCAG 1.4.11.",
}
NUMBERS = {"space/4": 4, "space/8": 8, "space/12": 12, "space/16": 16, "space/20": 20, "space/24": 24, "space/32": 32,
           "radius/sm": 6, "radius/md": 10, "radius/lg": 14, "radius/pill": 999}
SANS, MONO = "Inter", "Liberation Mono"
TEXT = {  # name: (size, weight, line height, family)
    "display": (28, 600, 36, SANS), "heading": (20, 600, 28, SANS), "title": (16, 600, 24, SANS),
    "body": (14, 400, 20, SANS), "label": (14, 600, 20, SANS), "caption": (12, 400, 16, SANS),
    "caption-strong": (12, 600, 16, SANS), "mono": (12, 400, 16, MONO),
}
THEMES = ["Light", "Dark", "Wireframe"]

# ── Tree builders ─────────────────────────────────────────────────────────────────────────────────
def _size(p, w, h):
    for v, dim, s in ((w, "width", "sizingH"), (h, "height", "sizingV")):
        if v in ("fill", "hug"): p[s] = v
        elif v is not None: p[dim] = v; p[s] = "fixed"

def col(c): return {"$var": c} if c in COLORS else c

def box(ch=(), d="vertical", w="hug", h="hug", gap=0, pad=0, fill=None, stroke=None, r=0, main="min", cross="min",
        name=None, sides=None, link=None, wrap=False, clip=False, shadow=False, abs=None, op=None, sw=1):
    p = {"fill": col(fill) if fill else "none", "clip": clip}
    if d: p.update(layout=d, gap=gap, padding=pad, mainAlign=main, crossAlign=cross)
    if wrap: p.update(wrap=True, crossGap=gap)
    _size(p, w, h)
    if stroke: p.update(stroke=col(stroke), strokeWeight=sw, strokeAlign="inside")
    if sides: p["strokeSides"] = sides
    if r: p["cornerRadius"] = r
    if clip and h == "fill": p["overflow"] = "vertical"  # a scrolling region
    if op: p["opacity"] = op
    if shadow: p["effects"] = [{"type": "dropShadow", "color": "#0f172a24", "offset": [0, 8], "radius": 24, "spread": 0}]
    if abs: p["absolute"] = True; p["x"], p["y"] = abs
    return {"t": "frame", "name": name or ("Row" if d == "horizontal" else "Stack"), "p": p, "ch": [c for c in ch if c], "link": link}

def V(*ch, **k): return box(ch, "vertical", **k)
def H(*ch, **k): k.setdefault("cross", "center"); return box(ch, "horizontal", **k)
def _Z(*ch, **k): return box(ch, None, **k)

def _unlink(n):
    n["link"] = None
    for c in n["ch"]: _unlink(c)

def Z(*ch, **k):
    """Stack of layers. What lies under a scrim or menu cannot be clicked; clicking the scrim closes it."""
    ch = [c for c in ch if c]; top = next((i for i, c in enumerate(ch) if c["name"] in ("Scrim", "Pull-down menu")), None)
    if top is not None:
        for c in ch[:top]: _unlink(c)
        (ch[top] if ch[top]["name"] == "Scrim" else ch[0])["link"] = "back"
    return _Z(*ch, **k)

LINK_H = 24  # smallest clickable height: 24 on web and desktop; screens_mobile.py raises it to 48 or 44

def T(s, st="body", c="text/primary", w=None, align=None, name=None, lines=None, link=None):
    size, wt, lh, fam = TEXT[st]
    p = {"fontFamily": fam, "fontSize": size, "fontWeight": wt, "lineHeight": lh, "fill": col(c)}
    if w == "fill": p.update(sizingH="fill", textAutoResize="height")
    elif w: p.update(width=w, sizingH="fixed", textAutoResize="height")
    if lines: p.update(maxLines=lines, textAutoResize="truncate", height=lh * lines, sizingV="fixed")
    if align: p["textAlign"] = align
    n = {"t": "text", "name": name or s[:32], "text": s, "p": p, "style": st, "ch": [], "link": None}
    return H(n, w="fill" if w == "fill" else "hug", h=max(LINK_H, lh), link=link, name=name or s[:32]) if link else n

def I(comp, w=None, h=None, link=None, name=None, tint=None, abs=None, **props):
    """Instance of component `comp` ("Button/Primary/md"). Keyword props set component properties."""
    return {"t": "inst", "comp": comp, "w": w, "h": h, "link": link, "name": name, "tint": tint, "abs": abs, "props": props, "ch": []}

def ico(n, size=20, c=None, link=None): return I("Icon/" + n, w=size, h=size, tint=c, link=link)
def spacer(): return box(d=None, w="fill", h=1, name="Spacer")
def rule(v=False): return box(d=None, w=1 if v else "fill", h="fill" if v else 1, fill="border/subtle", name="Divider")

def pic(w, h, tone="a", r=6, icon="image", label=None, link=None, name="Image placeholder"):
    kids = [ico(icon, 24, "text/secondary")]
    if label: kids.append(T(label, "caption", "text/primary"))
    return V(*kids, w=w, h=h, fill="media/" + tone, r=r, main="center", cross="center", gap=4, link=link, name=name)

def bar(pct, w="fill", tone="accent/default", h=6, total=None):
    """Meter. `total` is the pixel width of the track, needed because fills are fixed-width."""
    total = total or (w if isinstance(w, int) else 200)
    return H(box(d=None, w=max(2, round(total * pct / 100)), h=h, fill=tone, r=3, name="Fill"), w=total if w != "fill" else "fill", h=h,
             fill="bg/hover", r=3, name=f"Meter {pct}%", clip=True)

# ── Emitter ───────────────────────────────────────────────────────────────────────────────────────
class Doc:
    def __init__(self, title, board=False):
        self.steps, self.n, self.title = [], 0, title
        self.comp, self.frames, self.links, self.styles, self.binds = {}, {}, [], {}, {}
        self.pages, self.board = 0, board
        if board: self.do("file.newBoard", name=title)

    def do(self, cmd, **p):
        self.n += 1; a = f"n{self.n}"
        self.steps.append({"command": cmd, "params": p, "as": a}); return a

    @staticmethod
    def ref(a, path=""): return {"$ref": a, "field": path + "id"} if path else {"$ref": a}

    def page(self, name):
        self.pages += 1
        if self.pages == 1: self.do("page.rename", name=name)
        else: self.do("page.add", name=name)
        if not self.board: self.do("page.setBackground", color={"$var": "board/canvas"} if self.pages > 1 else "#dfe4ea")

    def tokens(self):
        self.do("variable.createCollection", name="Theme", modes=THEMES)
        for k, v in COLORS.items():
            self.do("variable.create", collection="Theme", name=k, type="color", values=dict(zip(THEMES, v)))
        self.do("variable.createCollection", name="Dimension", modes=["Default"])
        for k, v in NUMBERS.items():
            self.do("variable.create", collection="Dimension", name=k, type="number", value=v)
        self.do("variable.createCollection", name="Density", modes=["Comfortable", "Compact"])
        self.do("variable.create", collection="Density", name="row/height", type="number", values={"Comfortable": 48, "Compact": 36})
        self.do("page.setBackground", color={"$var": "board/canvas"}); self.do("design.configure", preset="recommended", radii=[3, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 40])

    # pure subtree → nested node.create; anything holding an instance is created level by level
    def _pure(self, n): return n["t"] != "inst" and all(self._pure(c) for c in n["ch"])

    def _params(self, n):
        p = {"type": n["t"], "name": n["name"], "props": n["p"]}
        if n["t"] == "text": p["text"] = n["text"]
        if n["t"] == "vector": p["path"] = n["path"]
        if n["ch"]: p["children"] = [self._params(c) for c in n["ch"]]
        return p

    def _note(self, n, a, path=""):
        n["_ref"] = self.ref(a, path)
        if n.get("style"): self.styles.setdefault(n["style"], []).append(n["_ref"])
        if n.get("link"): self.links.append((n["_ref"], n["link"]))
        self._bind(n["_ref"], n["p"])
        for i, c in enumerate(n["ch"]): self._note(c, a, f"{path}children/{i}/")

    def _bind(self, r, p):
        """Remember which spacing and radius values equal a token, so finish_page() can bind them."""
        pad = p.get("padding", 0); pad = [pad] * 4 if isinstance(pad, (int, float)) else pad * 2 if len(pad) == 2 else pad
        want = [("gap", p.get("gap"), "space/"), ("cornerRadius", p.get("cornerRadius"), "radius/")] + [(f, v, "space/") for f, v in zip(("paddingTop", "paddingRight", "paddingBottom", "paddingLeft"), pad)]
        for f, v, kind in want:
            k = next((k for k, x in NUMBERS.items() if k.startswith(kind) and x == v), None) if isinstance(v, (int, float)) else None
            if k: self.binds.setdefault((f, k), []).append(r)

    def emit(self, n, parent=None, **at):
        base = dict(at)
        if parent: base["parent"] = parent
        if n["t"] == "inst":
            if n["comp"] not in self.comp: raise KeyError(n["comp"])
            a = self.do("instance.create", component=self.ref(self.comp[n["comp"]]), **base); r = self.ref(a)
            if n["props"]:
                pr = {k.replace("_", " "): (self.ref(self.comp["Icon/" + v]) if k == "Icon" else v) for k, v in n["props"].items()}
                self.do("instance.setProperties", ids=[r], properties=pr)
            q = {}; _size(q, n["w"], n["h"])
            if n["name"]: q["name"] = n["name"]
            if n.get("xy"): q["x"], q["y"] = n["xy"]
            if n["abs"]: q["absolute"] = True; q["x"], q["y"] = n["abs"]
            if q: self.do("node.set", ids=[r], props=q)
            if n["tint"]:
                g = self.do("node.get", id=r, depth=2)
                self.do("node.set", ids=[{"$ref": g, "field": "children/0/id"}], props={"stroke": col(n["tint"])})
            n["_ref"] = r
            if n["link"]: self.links.append((r, n["link"]))
            return r
        if self._pure(n):
            a = self.do("node.create", select=False, **self._params(n), **base); self._note(n, a); return self.ref(a)
        flat = dict(n, ch=[]); a = self.do("node.create", select=False, **self._params(flat), **base)
        self._note(flat, a); n["_ref"] = self.ref(a)
        for c in n["ch"]: self.emit(c, n["_ref"])
        return n["_ref"]

    def frame(self, key, name, tree, x, y, mode="Light", w=None, h=None):
        """Place a screen (top-level frame) and remember it as a prototype target."""
        tree = dict(tree, name=name); r = self.emit(tree, x=x, y=y)
        self.do("variable.setMode", ids=[r], collection="Theme", mode=mode)
        if key: self.frames[key] = r
        return r

    def finish_page(self):
        """Apply shared text styles to everything placed since the last call."""
        for st, ids in self.styles.items():
            for i in range(0, len(ids), 400): self.do("style.apply", ids=ids[i:i + 400], style="Text/" + st)
        for (f, k), ids in self.binds.items():
            for i in range(0, len(ids), 400): self.do("variable.bind", ids=ids[i:i + 400], field=f, variable=k)
        self.styles, self.binds = {}, {}

    def wire(self, only=None):
        """Turn recorded links into click interactions; returns (made, targets missing in this file)."""
        made, miss = 0, set()
        for r, dest in self.links:
            if dest == "back": self.do("proto.interaction.add", id=r, trigger={"type": "onClick"}, action={"type": "back"}); made += 1; continue
            if dest not in self.frames: miss.add(dest); continue
            self.do("proto.interaction.add", id=r, trigger={"type": "onClick"}, action={"type": "navigate", "dest": self.frames[dest]},
                    transition={"type": "dissolve"}, durationMs=150); made += 1
        self.links = []; return made, miss

    def save(self, out, script):
        os.makedirs(os.path.dirname(script), exist_ok=True)
        with open(script, "w") as f:
            for s in self.steps: f.write(json.dumps(s, separators=(",", ":"), ensure_ascii=False) + "\n")
        r = subprocess.run(["figcraft-cli", "run", script, "--no-system-fonts", "--out", out], capture_output=True, text=True)
        self.log = r.stdout
        if r.returncode: raise SystemExit(f"{out}: {r.stderr[-900:]}\n{[l for l in r.stdout.splitlines() if '\"ok\":false' in l][:2]}")
        return [l for l in r.stderr.splitlines() if "warning" in l]

# ── Component library ─────────────────────────────────────────────────────────────────────────────
TONES = ("accent", "success", "warning", "danger")

def library(d):
    """Creates text styles, icons and every component set on the current page. Returns {set: [variants]}."""
    seeds = {k: d.emit(T("Aa " + k, k), x=-600, y=i * 60) for i, k in enumerate(TEXT)}
    d.styles = {}
    for k, r in seeds.items(): d.do("style.create", type="text", name="Text/" + k, **{"from": r})
    d.do("edit.delete", ids=list(seeds.values()))
    for i, (k, v) in enumerate(ICONS.items()):
        g = {"t": "vector", "name": "Glyph", "path": v["d"], "ch": [], "p": {"stroke": col("text/secondary"), "strokeWeight": 1.75, "strokeCap": "round",
             "strokeJoin": "round", "fill": "none", "constraints": {"horizontal": "scale", "vertical": "scale"}}}
        a = d.do("node.create", select=False, type="component", name="Icon/" + k, x=(i % 24) * 44, y=(i // 24) * 44, width=24, height=24, props={"fill": "none"}, children=[d._params(g)])
        d.do("node.set", ids=[d.ref(a)], props={"width": 20, "height": 20}); d.comp["Icon/" + k] = a
    out, y = {}, [320]

    def cset(name, variants, desc=""):
        """variants: [(key, 'Prop=Value, …', tree)]. Tree nodes tagged prop=(name, type) become component properties."""
        ids, x, tall, seen = [], 0, 0, {}
        for key, vname, tree, vw, vh in variants:
            tree = dict(tree, name=vname if len(variants) > 1 else name)
            r = d.emit(tree, x=x, y=y[0]); d.do("component.create", ids=[r]); a = r["$ref"]
            d.comp[f"{name}/{key}" if key else name] = a; ids.append((r, tree)); x += vw + 40; tall = max(tall, vh)
        owner = d.ref(d.do("component.combineVariants", ids=[r for r, _ in ids])) if len(ids) > 1 else ids[0][0]
        d.do("node.set", ids=[owner], props={"name": name, "description": desc, **({"fill": {"$var": "bg/surface"}, "cornerRadius": 8} if len(ids) > 1 else {})})
        def walk(n):
            for pr in n.get("prop", ()):
                yield n, pr
            for c in n["ch"]: yield from walk(c)
        for _, tree in ids:
            for n, (pn, ty) in walk(tree):
                if pn not in seen:
                    d.do("component.addProperty", id=owner, name=pn, type=ty, layer=n["_ref"], **({"default": n["text"]} if ty == "text" else {})); seen[pn] = ty
                else:
                    d.do("component.bindProperty", layer=n["_ref"], property=pn, field={"text": "characters", "boolean": "visible", "instanceSwap": "mainComponent"}[ty])
        out[name] = [v[1] for v in variants]; y[0] += tall + 90

    def P(n, *props): n["prop"] = props; return n
    def lab(s, st="label", c="text/primary", pn="Label", **k): return P(T(s, st, c, **k), (pn, "text"))
    def ic(n, c=None, size=20): return P(ico(n, size, c), ("Icon", "instanceSwap"))

    # Actions
    kinds = {"Primary": ("accent/default", None, "text/on-accent"), "Secondary": ("bg/surface", "border/control", "text/primary"),
             "Ghost": (None, None, "accent/default"), "Danger": ("danger/solid", None, "text/on-accent")}
    vs = []
    for k, (f, s, c) in kinds.items():
        for sz, (ph, pv, hh) in {"md": (16, 8, 40), "sm": (12, 4, 32), "lg": (20, 12, 48)}.items():
            vs.append((f"{k}/{sz}", f"Kind={k}, Size={sz}, Content=Text, State=Default", H(lab("Button", c=c), fill=f, stroke=s, r=6, pad=[pv, ph, pv, ph], h=hh, main="center", gap=8), 110, 48))
            vs.append((f"{k}/{sz}/icon", f"Kind={k}, Size={sz}, Content=IconText, State=Default", H(ic("plus", c), lab("Button", c=c), fill=f, stroke=s, r=6, pad=[pv, ph, pv, ph], h=hh, main="center", gap=8), 130, 48))
    for st in ("Hover", "Focus", "Disabled"):
        vs.append((f"Primary/md/{st}", f"Kind=Primary, Size=md, Content=Text, State={st}",
                   H(lab("Button", c="text/on-accent" if st != "Disabled" else "text/muted"), fill={"Hover": "accent/hover", "Focus": "accent/default", "Disabled": "bg/hover"}[st],
                     stroke="accent/ring" if st == "Focus" else None, sw=3, r=6, pad=[8, 16, 8, 16], h=40, main="center"), 110, 48))
    cset("Button", vs, "Primary: one per view. Danger: only on the confirming step. Min target 40 px pointer, 48 px touch (lg).")
    cset("IconButton", [(k, f"Kind={k}", H(ic("more", c), w=s, h=s, fill=f, stroke=st, r=6, main="center", name=k), s, 44)
         for k, f, st, c, s in (("Ghost", None, None, None, 36), ("Outline", "bg/surface", "border/control", None, 36), ("Primary", "accent/default", None, "text/on-accent", 40), ("Touch", None, None, None, 48), ("Danger", "danger/solid", None, "text/on-accent", 48))],
         "Always give an accessible name. Touch variant is 48 px.")
    # Forms
    def field(st):
        b = {"Default": "border/control", "Focus": "accent/ring", "Error": "danger/default", "Disabled": "border/subtle"}[st]
        return V(lab("Label"), H(P(T("Value", "body", "text/muted" if st == "Disabled" else "text/primary", w="fill"), ("Value", "text")), w="fill", h=40, pad=[0, 12, 0, 12], fill="bg/subtle" if st == "Disabled" else "bg/surface", stroke=b, sw=2 if st in ("Focus", "Error") else 1, r=6, name="Control"),
                 P(T("Hint", "caption", "danger/default" if st == "Error" else "text/muted", w="fill"), ("Hint", "text")), gap=4, w=320)
    cset("Input", [(s, f"State={s}", field(s), 320, 84) for s in ("Default", "Focus", "Error", "Disabled")], "Label always visible. Error text says what to change and is tied with aria-describedby.")
    cset("Textarea", [("", "", V(lab("Label"), V(P(T("Value", w="fill"), ("Value", "text")), w="fill", h=88, pad=12, fill="bg/surface", stroke="border/control", r=6, name="Control"), gap=4, w=320), 320, 116)])
    cset("Select", [("", "", V(lab("Label"), H(P(T("Value", w="fill"), ("Value", "text")), ico("chevd"), w="fill", h=40, pad=[0, 12, 0, 12], fill="bg/surface", stroke="border/control", r=6, name="Control"), gap=4, w=240), 240, 66)])
    cset("Search", [(k, f"Size={k}", H(ico("search"), P(T("Search files and people", "body", "text/muted", w="fill"), ("Placeholder", "text")), w=360, h=hh, pad=[0, 12, 0, 12], gap=8, fill="bg/subtle", stroke="border/control", r=6), 360, hh) for k, hh in (("md", 40), ("lg", 48))])
    def ctl(kind, on):
        if kind == "Checkbox": m = H(*([ico("check" if on == "On" else "minus", 16, "text/on-accent")] if on != "Off" else []), w=20, h=20, r=4, main="center", fill="accent/default" if on != "Off" else "bg/surface", stroke="accent/default" if on != "Off" else "border/control", name="Box")
        elif kind == "Radio": m = H(*([box(d=None, w=10, h=10, r=5, fill="accent/default", name="Dot")] if on == "On" else []), w=20, h=20, r=10, main="center", fill="bg/surface", stroke="accent/default" if on == "On" else "border/control", sw=2, name="Ring")
        else: m = H(box(d=None, w=18, h=18, r=9, fill="bg/surface", name="Knob"), w=44, h=24, pad=3, r=12, main="max" if on == "On" else "min", fill="accent/default" if on == "On" else "border/control", name="Track")
        return H(m, lab("Label", "body"), gap=8, h=24)
    for k, opts in (("Checkbox", ("Off", "On", "Mixed")), ("Radio", ("Off", "On")), ("Toggle", ("Off", "On"))):
        cset(k, [(o, f"Checked={o}", ctl(k, o), 130, 24) for o in opts])
    # Status
    cset("Badge", [(t, f"Tone={t}", H(lab("Label", "caption-strong", "text/secondary" if t == "neutral" else t + "/default"), pad=[4, 8, 4, 8], r=6, fill="bg/hover" if t == "neutral" else t + "/tint"), 70, 24) for t in ("neutral",) + TONES], "Tone never carries meaning alone: the label states it.")
    cset("Avatar", [(str(s), f"Size={s}", H(P(T("MN", "caption-strong" if s < 48 else "title", "accent/default"), ("Initials", "text")), w=s, h=s, r=s // 2, main="center", fill="accent/tint"), s, s) for s in (24, 32, 40, 72)])
    cset("Alert", [(t, f"Tone={t}", H(ico({"accent": "info", "success": "checkc", "warning": "warn", "danger": "alert"}[t], 24, t + "/default"), P(T("Message", w="fill"), ("Message", "text")), P(T("Action", "label", t + "/default"), ("Action", "text"), ("Show action", "boolean")), w=480, gap=12, pad=[12, 16, 12, 16], r=10, fill=t + "/tint"), 480, 48) for t in TONES], "Inline and persistent. role=status, or role=alert for danger.")
    cset("Toast", [("", "", H(ico("checkc", 20, "text/inverse"), P(T("Moved 3 items to Projects", "body", "text/inverse", w="fill"), ("Message", "text")), P(T("Undo", "label", "text/inverse"), ("Action", "text")), w=360, gap=12, pad=[12, 16, 12, 16], r=10, fill="bg/inverse"), 360, 44)], "Auto-dismiss after 6 s, pauses on hover and focus. Never the only record of an error.")
    cset("Tooltip", [("", "", H(lab("Tooltip", "caption", "text/inverse"), pad=[4, 8, 4, 8], r=6, fill="bg/inverse"), 70, 24)])
    cset("Progress", [(str(p), f"Value={p}", bar(p, w=240), 240, 6) for p in (0, 25, 60, 100)])
    cset("Skeleton", [("Row", "Shape=Row", H(box(d=None, w=20, h=20, r=4, fill="bg/hover", name="Icon"), box(d=None, w=220, h=12, r=4, fill="bg/hover", name="Line"), spacer(), box(d=None, w=80, h=12, r=4, fill="bg/hover", name="Meta"), w=560, h=48, gap=12, pad=[0, 16, 0, 16]), 560, 48),
                      ("Card", "Shape=Card", V(box(d=None, w="fill", h=96, r=6, fill="bg/hover", name="Media"), box(d=None, w=120, h=12, r=4, fill="bg/hover", name="Line"), w=200, gap=12, pad=12, stroke="border/subtle", r=10), 200, 150)], "Static under reduced motion.")
    cset("EmptyState", [("", "", V(ic("folderopen", "text/muted", 32), P(T("Nothing here yet", "title", w="fill", align="center"), ("Title", "text")), P(T("Say what belongs here and how to add it.", "body", "text/secondary", w="fill", align="center"), ("Body", "text")), w=360, gap=8, cross="center", pad=16), 360, 130)])
    # Navigation
    cset("NavItem", [(s, f"State={s}", H(ic("files", "accent/default" if s == "Active" else None), P(T("Label", "label" if s == "Active" else "body", "accent/default" if s == "Active" else "text/secondary", w="fill"), ("Label", "text")), w=216, h=36, gap=12, pad=[0, 12, 0, 12], r=6, fill={"Active": "accent/tint", "Hover": "bg/subtle"}.get(s)), 216, 36) for s in ("Default", "Hover", "Active")], "aria-current=page on Active.")
    cset("TabItem", [(s, f"State={s}", V(ic("files", "accent/default" if s == "Active" else None), lab("Label", "caption-strong" if s == "Active" else "caption", "accent/default" if s == "Active" else "text/secondary"), w=72, h=52, gap=4, main="center", cross="center"), 72, 52) for s in ("Default", "Active")], "Bottom bar on phones, rail on tablets.")
    cset("Tab", [(s, f"State={s}", H(lab("Label", "label", "accent/default" if s == "Active" else "text/secondary"), h=40, pad=[0, 12, 0, 12], stroke="accent/default" if s == "Active" else None, sides=[False, False, True, False], sw=2), 80, 40) for s in ("Default", "Active")])
    cset("Segment", [(s, f"State={s}", H(lab("Label", "label", "text/primary" if s == "Active" else "text/secondary"), h=32, pad=[0, 12, 0, 12], main="center", r=6, fill="bg/surface" if s == "Active" else None), 80, 32) for s in ("Default", "Active")])
    cset("Crumb", [("Link", "State=Link", H(lab("Files", "body", "accent/default"), ico("chevr", 16), h=24, gap=4), 70, 24), ("Current", "State=Current", H(lab("Projects", "label"), h=24), 70, 24)])
    cset("MenuItem", [(s, f"Tone={s}", H(ic("edit", "danger/default" if s == "Danger" else None), P(T("Label", "body", "danger/default" if s == "Danger" else "text/primary", w="fill"), ("Label", "text")), P(T("Ctrl+X", "caption", "text/muted"), ("Shortcut", "text"), ("Show shortcut", "boolean")), w=248, h=36, gap=12, pad=[0, 12, 0, 12], r=6, fill="bg/subtle" if s == "Hover" else None), 248, 36) for s in ("Default", "Hover", "Danger")])
    cset("Pagination", [("", "", H(I("IconButton/Outline", Icon="chevl"), P(T("1–50 of 214", "body", "text/secondary"), ("Range", "text")), I("IconButton/Outline", Icon="chevr"), gap=12), 180, 36)])
    # Data
    def frow(s):
        return H(I("Checkbox/On" if s == "Selected" else "Checkbox/Off", w=20, name="Select", Label=""), ic("folder", "accent/default"), P(T("Name", "body", w="fill", lines=1), ("Name", "text")),
                 P(T("Shared", "caption", "text/muted", w=120), ("Access", "text")), P(T("—", "body", "text/secondary", w=80, align="right"), ("Size", "text")), P(T("Yesterday", "body", "text/secondary", w=120), ("Modified", "text")),
                 I("IconButton/Ghost", Icon="more"), w=880, h=48, gap=12, pad=[0, 12, 0, 16], fill={"Selected": "accent/tint", "Hover": "bg/subtle"}.get(s), stroke="border/subtle", sides=[False, False, True, False])
    cset("FileRow", [(s, f"State={s}", frow(s), 880, 48) for s in ("Default", "Hover", "Selected")], "Row height follows Density. Enter opens, Space selects, Shift+F10 opens the menu.")
    cset("FileHeader", [("", "", H(I("Checkbox/Off", w=20, name="Select all", Label=""), box(d=None, w=20, h=1, name="Icon gap"), T("Name", "caption-strong", "text/muted", w="fill"), T("Access", "caption-strong", "text/muted", w=120), T("Size", "caption-strong", "text/muted", w=80, align="right"), T("Modified", "caption-strong", "text/muted", w=120), box(d=None, w=36, h=1, name="Menu gap"), w=880, h=36, gap=12, pad=[0, 12, 0, 16], fill="bg/subtle"), 880, 36)])
    cset("ListItem", [(k, f"Trailing={k}", H(ic("folder", "accent/default"), V(P(T("Title", "label" if k == "Unread" else "body", w="fill", lines=1), ("Title", "text")), P(T("Subtitle", "caption", "text/muted", w="fill", lines=1), ("Subtitle", "text")), w="fill", gap=4, name="Text"),
                 {"Menu": lambda: ico("morev"), "Chevron": lambda: ico("chevr"), "Value": lambda: P(T("Value", "body", "text/secondary"), ("Value", "text")), "On": lambda: I("Toggle/On", w=44, Label=""), "Off": lambda: I("Toggle/Off", w=44, Label=""), "Unread": lambda: box(d=None, w=10, h=10, r=5, fill="accent/default", name="Unread"), "None": lambda: None}[k](),
                 w=360, h=60, gap=16, pad=[8, 16, 8, 16], stroke="border/subtle", sides=[False, False, True, False]), 360, 60) for k in ("Menu", "Chevron", "Value", "On", "Off", "Unread", "None")], "Touch list row, 60 px. The whole row is the target.")
    cset("SettingRow", [(k, f"Control={k}", H(V(P(T("Setting", "label", w="fill"), ("Title", "text")), P(T("What it changes.", "body", "text/secondary", w="fill"), ("Body", "text")), w="fill", gap=4, name="Text"),
                 {"On": lambda: I("Toggle/On", w=44, Label=""), "Off": lambda: I("Toggle/Off", w=44, Label=""), "Button": lambda: H(lab("Change", pn="Action"), h=32, pad=[0, 12, 0, 12], stroke="border/control", r=6, name="Action button"), "Value": lambda: P(T("Value", "body", "text/secondary"), ("Value", "text"))}[k](),
                 w=640, gap=24, pad=[16, 0, 16, 0], stroke="border/subtle", sides=[False, False, True, False]), 640, 78) for k in ("On", "Off", "Button", "Value")])
    cset("FileCard", [(s, f"State={s}", V(H(ic("folder", "accent/default", 20), w="fill", h=104, main="center", fill="bg/subtle", r=6, name="Preview"), P(T("Name", "label", w="fill", lines=1), ("Name", "text")), P(T("Meta", "caption", "text/muted", w="fill", lines=1), ("Meta", "text")), w=200, gap=8, pad=12, r=10, fill="accent/tint" if s == "Selected" else "bg/surface", stroke="accent/default" if s == "Selected" else "border/subtle"), 200, 180) for s in ("Default", "Selected")])
    cset("Stat", [("", "", V(P(T("Label", "caption", "text/muted"), ("Label", "text")), P(T("0", "heading"), ("Value", "text")), P(T("Detail", "caption", "text/secondary", w="fill"), ("Detail", "text")), w=220, gap=4, pad=16, r=10, fill="bg/surface", stroke="border/subtle"), 220, 100)])
    cset("Transfer", [(s, f"State={s}", H(ico(i, 20, c), V(P(T("Name", "body", w="fill", lines=1), ("Name", "text")), *([bar(p, w=200, tone=c)] if p else []), P(T("Detail", "caption", c if s == "Failed" else "text/muted", w="fill"), ("Detail", "text")), w="fill", gap=4, name="Text"), I("IconButton/Ghost", Icon=a), w=360, gap=12, pad=[8, 8, 8, 16], stroke="border/subtle", sides=[False, False, True, False]), 360, 66)
         for s, i, c, p, a in (("Active", "upload", "accent/default", 60, "pause"), ("Paused", "pause", "warning/default", 30, "play"), ("Done", "checkc", "success/default", 0, "folderopen"), ("Failed", "alert", "danger/default", 0, "sync"))])
    # Conversation and assistant
    cset("Bubble", [(s, f"From={s}", V(P(T("Name", "caption-strong", "text/secondary"), ("Name", "text")), V(P(T("Message", w="fill"), ("Message", "text")), w="fill", pad=12, r=10, fill="accent/tint" if s == "Me" else "bg/subtle", name="Body"), w=420, gap=4), 420, 66) for s in ("Them", "Me")])
    cset("Citation", [("", "", H(P(T("1", "caption-strong", "accent/default"), ("Number", "text")), P(T("Source.pdf, p. 2", "caption", "text/primary"), ("Source", "text")), h=28, pad=[0, 8, 0, 8], gap=8, r=6, stroke="border/strong", fill="bg/surface"), 140, 28)], "Opens the exact file and passage the answer used.")
    cset("Event", [(t, f"Tone={t}", V(P(T("Event", "caption-strong", t + "/default", w="fill", lines=1), ("Title", "text")), P(T("10:00", "caption", "text/secondary", w="fill", lines=1), ("Time", "text")), w=140, h=48, pad=[4, 8, 4, 8], r=6, fill=t + "/tint"), 140, 48) for t in TONES])
    cset("AppCard", [("", "", V(H(H(ic("puzzle", "accent/default"), w=40, h=40, r=10, main="center", fill="accent/tint", name="Mark"), V(P(T("App", "label"), ("Name", "text")), P(T("Publisher", "caption", "text/muted"), ("Publisher", "text")), gap=4), gap=12), P(T("What it does.", "body", "text/secondary", w="fill", lines=2), ("Body", "text")), H(P(T("2 permissions", "caption", "text/muted", w="fill"), ("Scope", "text")), P(T("Review", "label", "accent/default"), ("Action", "text")), w="fill", gap=8), w=268, gap=12, pad=16, r=10, fill="bg/surface", stroke="border/subtle"), 268, 150)])
    cset("Step", [(s, f"State={s}", H(H(P(T("1", "caption-strong", "text/on-accent" if s != "Todo" else "text/secondary"), ("Number", "text")), w=24, h=24, r=12, main="center", fill={"Done": "success/default", "Current": "accent/default", "Todo": "bg/hover"}[s], name="Marker"), lab("Step", "label" if s == "Current" else "body", "text/primary" if s != "Todo" else "text/secondary"), gap=8, h=32), 120, 32) for s in ("Done", "Current", "Todo")])
    cset("Dialog", [(k, f"Kind={k}", V(P(T("Title", "heading", w="fill"), ("Title", "text")), P(T("Say what happens and whether it can be undone.", "body", "text/secondary", w="fill"), ("Body", "text")), H(spacer(), H(lab("Cancel", pn="Cancel"), h=40, pad=[0, 16, 0, 16], stroke="border/control", r=6, name="Cancel button"), H(lab("Confirm", c="text/on-accent", pn="Confirm"), h=40, pad=[0, 16, 0, 16], r=6, fill="danger/solid" if k == "Destructive" else "accent/default", name="Confirm button"), w="fill", gap=8, name="Actions"), w=440, gap=12, pad=24, r=14, fill="bg/surface", stroke="border/subtle"), 440, 160) for k in ("Default", "Destructive")], "Focus moves to the title, is trapped, and returns to the trigger. Esc cancels.")
    d.finish_page()
    return out
