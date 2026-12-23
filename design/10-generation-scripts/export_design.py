#!/usr/bin/env python3
"""Exports review previews to 09-exports: PNG for every screen, PDF and SVG for boards and foundations. Needs Pillow."""
import glob, io, json, os, re, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
import build_design as BD
OUT = BD.OUT; EX = os.path.join(OUT, "09-exports")
def cli(*a):
    r = subprocess.run(["figcraft-cli", *a, "--no-system-fonts"], capture_output=True, text=True)
    if r.returncode: raise RuntimeError(" ".join(a[:3]) + ": " + r.stderr[-300:])
    return r.stdout
def path(n): return os.path.normpath(os.path.join(OUT, BD.FILES_OUT[n][0], n + ".figcraft"))
def pages(n): return [p["name"] for p in json.loads(cli("info", path(n), "--json"))["pages"]]
slug = lambda s: re.sub(r"[^A-Za-z0-9]+", "-", s).strip("-").lower()
def shrink(src, dst):
    os.makedirs(os.path.dirname(dst), exist_ok=True); Image.open(src).convert("RGB").quantize(128, dither=Image.Dither.NONE).save(dst, optimize=True)
def screens(job):
    n, page = job; t = tempfile.mkdtemp(); cli("export", path(n), "-o", t, "--page", page, "--format", "png", "--scale", "1"); k = 0
    for f in glob.glob(t + "/*.png"):
        b = os.path.basename(f)[:-4]
        if b.startswith("Specification") or not re.match(r"(WEB|ADMIN|WIN|LNX|AND|IOS|TAB|IPAD|STATE)-", b): continue
        mode = "dark" if b.endswith("Dark") else "light"
        name = b.split(" ")[0] + ("-" + b.split(" ")[1] if page in ("Responsive", "Shared states") else "")
        shrink(f, f"{EX}/png/{'responsive' if page == 'Responsive' else 'states' if page == 'Shared states' else mode}/{name}.png"); k += 1
    shutil.rmtree(t); return k
def board(job):
    n, page = job; t = tempfile.mkdtemp(); s = f"{n.lower()}--{slug(page)}"
    cli("render", path(n), "-o", t + "/x.png", "--page", page, "--scale", "1"); shrink(t + "/x.png", f"{EX}/png/boards/{s}.png")
    shutil.rmtree(t); return 1
def vector(job):
    n, page, fmt = job; t = tempfile.mkdtemp(); cli("export", path(n), "-o", t, "--page", page, "--format", fmt); d = f"{EX}/{fmt}"; os.makedirs(d, exist_ok=True); k = 0
    for f in glob.glob(f"{t}/*.{fmt}"): shutil.copy(f, f"{d}/{n.lower()}--{slug(os.path.basename(f)[:-len(fmt) - 1])}.{fmt}"); k += 1
    shutil.rmtree(t); return k
if __name__ == "__main__":
    names = sys.argv[1:] or list(BD.FILES_OUT); jobs = []
    for n in names:
        if n.endswith("-UI"): jobs += [(screens, (n, p)) for p in pages(n) if p not in ("Read me", "Components")]
        elif BD.FILES_OUT[n][0] == "02-flowcharts": jobs += [(board, (n, p)) for p in pages(n)]
        elif n in ("DESIGN-SYSTEM", "COMPONENT-LIBRARY", "MASTER-DESIGN"):
            jobs += [(vector, (n, p, f)) for p in pages(n) if p not in ("Read me", "Components") for f in (("pdf",) if n == "MASTER-DESIGN" else ("svg", "pdf"))]
    with ThreadPoolExecutor(6) as ex: r = list(ex.map(lambda j: j[0](j[1]), jobs))
    print(len(jobs), "jobs,", sum(r), "files")
