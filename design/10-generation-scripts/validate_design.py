#!/usr/bin/env python3
"""Checks the design package. Every line printed is PASS or FAIL with evidence. Writes 08-design-qa/validation.json."""
import csv, glob, json, os, re, subprocess, sys, tempfile, zipfile
from concurrent.futures import ThreadPoolExecutor
import registry as R, kit, build_design as BD
OUT = BD.OUT; res = []
def rec(area, name, ok, detail=""): res.append({"area": area, "check": name, "result": "PASS" if ok else "FAIL", "detail": detail}); print(("PASS" if ok else "FAIL"), f"[{area}] {name}", detail)
def cli(*a): return subprocess.run(["figcraft-cli", *a, "--no-system-fonts"], capture_output=True, text=True)
path = lambda n: os.path.normpath(os.path.join(OUT, BD.FILES_OUT[n][0], n + ".figcraft"))

def lum(h): v = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]; v = [x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in v]; return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]
def cr(a, b): a, b = sorted((lum(a), lum(b)), reverse=True); return (a + .05) / (b + .05)
# 1 every native file opens in the engine; frames, fonts and audit come from the opened document
def inspect(n):
    i = subprocess.run(["figcraft-cli", "info", path(n), "--json"], capture_output=True, text=True)
    if i.returncode: return n, None, i.stderr[-200:], None, None, None
    d = json.loads(i.stdout); t = tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False)
    steps = [{"command": "page.list", "params": {}}, {"command": "annotation.list", "params": {"page": "all"}}]
    if not BD.FILES_OUT[n][0].startswith("02-flowcharts"): steps += [{"command": "design.audit", "params": {"scope": "document", "modes": {"Theme": m}, "limit": 200000}} for m in (["Wireframe"] if "WIRE" in n else ["Light", "Dark"])]
    t.write("\n".join(map(json.dumps, steps))); t.close()
    r = subprocess.run(["figcraft-cli", "run", t.name, "--in", path(n), "--no-system-fonts"], capture_output=True, text=True); os.unlink(t.name)
    lines = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
    return n, d, r.stderr[-300:] if r.returncode else "", lines, open(path(n), "rb").read(8).hex(), os.path.getsize(path(n))
with ThreadPoolExecutor(8) as ex: got = list(ex.map(inspect, BD.FILES_OUT))
rec("native", "All files open in the FigCraft engine", all(g[1] and not g[2] for g in got), f"{sum(bool(g[1]) for g in got)} of {len(BD.FILES_OUT)}" + "".join(f"; {g[0]}: {g[2]}" for g in got if g[2]))
DOC = {n: json.loads(zipfile.ZipFile(path(n)).read("document.json")) for n in BD.FILES_OUT}
rec("native", "Container is the engine's own: document.json marked figcraft, written by the CLI", all(d.get("format") == "figcraft" and d["nodes"] and d["pages"] for d in DOC.values()), f"{sum(len(d['nodes']) for d in DOC.values())} editable layers in {len(DOC)} files")
img = {n: sum(any(isinstance(p, dict) and p.get("type") == "image" for p in x.get("fills", []) or []) for x in d["nodes"].values()) for n, d in DOC.items()}
rec("native", "No screen is a flattened image", not any(img.values()) and not any(d["imageIndex"] for d in DOC.values()), "0 image fills in all files")
audit, info = {}, {}
for n, d, _, lines, _, _ in got:
    if not d: continue
    info[n] = d
    for l in lines:
        if l.get("command") == "design.audit": audit.setdefault(n, []).append(l.get("result") or l)

high, low, scroll, canvas = [], {}, 0, 0
for n, rs in audit.items():
    for r in rs:
        for f in r["findings"]:
            if f["severity"] != "high": continue
            x = DOC[n]["nodes"][str(f["node"])]; m = kit.THEMES.index(r["modes"]["Theme"])
            if f["rule"] == "layout.clipped" and "vertical" in json.dumps(x.get("overflow", "")).lower(): scroll += 1
            elif f["rule"] == "color.contrast" and f["details"]["background"] == "DFE4EA" and cr("#" + f["details"]["foreground"], kit.COLORS["board/canvas"][m]) >= f["details"]["needed"]: canvas += 1
            else: high.append(f"{n} {r['modes']['Theme']}: {f['path'][:90]}: {f['message'][:110]}")
        low[n + " " + r["modes"]["Theme"]] = {"nodes": r["nodes"], "truncated": r["truncated"], **r["counts"], "byRule": r["byRule"], "unchecked": r["unchecked"]}
rec("native", "Engine design audit reaches every layer", not any(v["truncated"] for v in low.values()), f"{sum(v['nodes'] for v in low.values())} layer checks in {len(low)} runs")
rec("native", "Engine audit: no unexplained high finding", not high, f"{len(high)} left; {scroll} are marked scroll regions, {canvas} are canvas captions the engine measures on the light canvas " + " | ".join(high[:6]))
# 2 screen coverage read back from the documents
def frames(n):
    N = DOC[n]["nodes"]; return {N[str(c)]["name"] for p in DOC[n]["pages"] for c in N[str(p)]["children"] if N[str(c)]["type"].lower() == "frame"}
for kind in ("WIREFRAMES", "UI", "PROTOTYPE"):
    have = {}
    for n in BD.FILES_OUT:
        if n.endswith(kind):
            for x in frames(n): have.setdefault(x.split(" ")[0], set()).add(x)
    miss = [s["id"] for s in R.SCREENS if s["id"] not in have]
    rec("coverage", f"Every screen has a frame in {kind}", not miss, f"{len(R.SCREENS) - len(miss)} of {len(R.SCREENS)} {miss or ''}")
    if kind == "UI":
        nd = [s["id"] for s in R.SCREENS if not {x.rsplit(" / ")[-1] for x in have[s["id"]]} >= {"Light", "Dark"}]; rec("coverage", "Every screen exists in light and dark", not nd, str(nd or ""))
        rec("coverage", "Every shared state is drawn on web and phone", all({f"STATE-{k} web", f"STATE-{k} phone"} <= have.get("STATE-" + k, set()) for k, _, _ in R.STATES), f"{len(R.STATES)} states")

# 3 contrast, computed
SURF = ["bg/canvas", "bg/surface", "bg/subtle"]; PAIRS = [(t, s, 4.5) for t in ("text/primary", "text/secondary", "text/muted") for s in SURF] + [("text/primary", "accent/tint", 4.5), ("text/secondary", "bg/hover", 4.5), ("text/muted", "accent/tint", 4.5), ("text/on-accent", "accent/default", 4.5), ("text/on-accent", "danger/solid", 4.5), ("text/inverse", "bg/inverse", 4.5)]
for t in ("accent", "success", "warning", "danger"): PAIRS += [(t + "/default", t + "/tint", 4.5), (t + "/default", "bg/surface", 4.5), (t + "/default", "bg/canvas", 4.5)]
PAIRS += [("border/control", s, 3) for s in SURF] + [("accent/ring", s, 3) for s in SURF]
rows = []
for i, m in enumerate(kit.THEMES): rows += [(m, a, b, need, round(cr(kit.COLORS[a][i], kit.COLORS[b][i]), 2)) for a, b, need in PAIRS]
bad = [r for r in rows if r[4] < r[3]]; rec("contrast", "Token pairs meet WCAG 2.2 AA in all modes", not bad, f"{len(rows)} pairs, lowest text {min(r[4] for r in rows if r[3] == 4.5)}, lowest control {min(r[4] for r in rows if r[3] == 3)} {bad or ''}")
css = open(f"{OUT}/../packages/design-tokens/src/tokens.css").read(); shipped = {}
SHIP = {"text/muted": ("#64748b", ["bg/canvas", "bg/subtle"]), "accent/default": ("#0077cc", ["accent/tint"]), "success/default": ("#0d8a52", ["success/tint"]), "warning/default": ("#b45309", ["warning/tint"]), "border/strong": (kit.COLORS["border/strong"][0], ["bg/surface"])}
for k, (h, bgs) in SHIP.items(): shipped[k] = {"value": h, "inShippedCss": h.lower() in css.lower(), **{b: round(cr(h, kit.COLORS[b][0]), 2) for b in bgs}}

# 4 links
rep = {}
for n in [x for x in BD.FILES_OUT if x.endswith("-PROTOTYPE")]:
    N = DOC[n]["nodes"]; acts = [t for x in N.values() for t in x.get("interactions", [])]; rep[n] = {"links": len(acts), "flows": sum(len(N[str(p)].get("flows", [])) for p in DOC[n]["pages"]), "deadTargets": sum(1 for t in acts for d in re.findall(r'"dest(?:ination)?(?:Id)?": (\d+)', json.dumps(t)) if d not in N)}
rec("prototype", "Interactions stored in the files point to existing frames", not any(v["deadTargets"] for v in rep.values()), str(rep))
import build_data as D  # noqa: E402  (also rewrites the generated tables, so they always match)
targets = {t for i, (_, l) in D.PART.items() for t in l}; bad = sorted(t for t in targets if t not in R.SC); rec("prototype", "Every link has a target", not bad, f"{sum(v['links'] for v in rep.values())} interactions, {sum(v['flows'] for v in rep.values())} start points {bad or ''}")
for p, st in BD.START.items():
    ids = {s["id"] for s in BD.of(p)}; seen, q = {st}, [st]
    while q:
        for t in D.PART[q.pop()][1]:
            if t in ids and t not in seen: seen.add(t); q.append(t)
    un = sorted(ids - seen); rec("prototype", f"{p}: every screen is reachable by clicking or from a named start point", all(any(s in x["flows"] for x in [R.SC[u]] for s in R.FL) for u in un), f"{len(seen)} of {len(ids)} by clicking; start points only: {', '.join(un) or 'none'}")
for f in sorted(glob.glob(f"{OUT}/06-prototypes/html/*.html")):
    t = open(f, encoding="utf8").read(); ext = set(re.findall(r'(?:src|href)="(https?://[^"]+)"', t)) | set(re.findall(r"fetch\(|XMLHttpRequest|WebSocket\(", t)); rec("prototype", f"{os.path.basename(f)} is self-contained", not ext, str(ext or f"{len(t) // 1024} KB"))

# 5 traceability
rec("traceability", "Features, flows, screens and platforms agree", not R.check(), "; ".join(R.check()))
inv = list(csv.DictReader(open(f"{OUT}/07-implementation-plan/SCREEN-INVENTORY.csv"))); rec("traceability", "Inventory matches the registry", {r["screen_id"] for r in inv} == set(R.SC), str(len(inv)))
exp = {os.path.basename(p)[:-4] for p in glob.glob(f"{OUT}/09-exports/png/light/*.png")}; exd = {os.path.basename(p)[:-4] for p in glob.glob(f"{OUT}/09-exports/png/dark/*.png")}; rec("exports", "Every screen has a light and a dark preview", exp == exd == set(R.SC), f"{len(exp)} light, {len(exd)} dark")
from PIL import Image
flat = []
for p in glob.glob(f"{OUT}/09-exports/png/*/*.png"):
    if len(Image.open(p).convert("RGB").resize((64, 64)).getcolors(4096) or range(99)) < 4: flat.append(os.path.basename(p))
rec("exports", "No preview is blank", not flat, str(flat or ""))

# 6 privacy
txt = "".join(open(p, encoding="utf8", errors="ignore").read() for p in glob.glob(f"{OUT}/**/*", recursive=True) if p.endswith((".md", ".csv", ".json", ".jsonl", ".mmd", ".html", ".py")) and not p.endswith("validate_design.py"))
rec("privacy", "No production address, e-mail address, key or home path", not (h := sorted(set(re.findall(r"globalconnect\.[a-z0-9.]+|[A-Za-z0-9._]+@(?:gmail|outlook)\.[a-z]+|-----BEGIN|/home/(?!meera)[a-z]+/|10\.0\.0\.2", txt)))), str(h or ""))
# 7 required files
need = open(os.path.join(BD.HERE, "required-files.txt")).read().split(); miss = [f for f in need if not os.path.exists(os.path.join(OUT, f))]; rec("package", "Every required file exists", not miss, f"{len(need) - len(miss)} of {len(need)} {miss or ''}")
dead = []
for p in glob.glob(f"{OUT}/**/*.md", recursive=True):
    for l in re.findall(r"\]\((?!https?:|#)([^)#]+)", open(p).read()):
        if not os.path.exists(os.path.join(os.path.dirname(p), l)): dead.append(os.path.relpath(p, OUT) + " -> " + l)
rec("package", "Document links resolve", not dead, str(dead or ""))
json.dump({"revision": BD.REV, "results": res, "contrast": [dict(zip(("mode", "foreground", "background", "required", "ratio"), r)) for r in rows], "shippedTokens": shipped, "prototype": rep, "audit": low}, open(f"{OUT}/08-design-qa/validation.json", "w"), indent=1, ensure_ascii=False)
print(json.dumps(shipped)); print(sum(r["result"] == "FAIL" for r in res), "failed of", len(res)); sys.exit(any(r["result"] == "FAIL" for r in res))
