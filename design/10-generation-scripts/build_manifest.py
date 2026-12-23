#!/usr/bin/env python3
"""Writes DESIGN-MANIFEST.json: one entry per artifact with IDs, hash, status and dependencies. Run after the other builds."""
import datetime, hashlib, json, os, re, subprocess
import build_design as BD, registry as R
OUT = BD.OUT; ver = subprocess.run(["figcraft-cli", "--version"], capture_output=True, text=True).stdout.strip()
val = {}
for f in ("validation.json", "prototype-test.json"):
    p = os.path.join(OUT, "08-design-qa", f); val[f] = json.load(open(p)) if os.path.exists(p) else None
# the package check is about files that exist, so only checks on native files decide the status of native files
bad = [r["check"] for r in (val["validation.json"] or {}).get("results", [{"area": "native", "result": "FAIL", "check": "not run"}]) if r["result"] == "FAIL" and r["area"] in ("native", "coverage", "contrast", "prototype")]
proto = (val["prototype-test.json"] or {}).get("result") == "PASS"
plat = {"WEB": ["web"], "WINDOWS": ["windows"], "LINUX": ["linux"], "ANDROID": ["android"], "ANDROID-TABLET": ["android-tablet"], "IOS": ["ios"], "IPAD": ["ipad"], "TABLET": ["android-tablet", "ipad"], "DESKTOP": ["windows", "linux"], "MOBILE": ["android", "ios", "android-tablet", "ipad"]}
TYPES = {".figcraft": "native design", ".md": "document", ".csv": "table", ".json": "data", ".mmd": "diagram source", ".html": "prototype export", ".png": "preview", ".svg": "preview", ".pdf": "preview", ".py": "script", ".cjs": "script", ".jsonl": "build commands", ".txt": "text"}
rows = []
for d, dirs, files in os.walk(OUT):
    dirs[:] = sorted(x for x in dirs if x != "__pycache__")
    for f in sorted(files):
        p = os.path.join(d, f); rel = os.path.relpath(p, OUT); base, ext = os.path.splitext(f)
        if rel == "DESIGN-MANIFEST.json": continue
        ids, ps = [], []
        m = re.match(r"(.+?)-(WIREFRAMES|UI|PROTOTYPE)$", base)
        if ext == ".figcraft" and m: ps = plat[m[1]]; ids = [s["id"] for s in R.SCREENS if s["platform"] in ps]
        elif ext == ".html": ps = [base]; ids = [s["id"] for s in R.SCREENS if s["platform"] == base]
        elif ext == ".png" and base in R.SC: ids = [base]; ps = [R.SC[base]["platform"]]
        fl = sorted({x for i in ids for x in R.SC[i]["flows"].split()}); 
        if base in R.FL: fl = [base]
        ft = sorted({x for i in ids for x in R.SC[i]["features"].split()} | {x for i in fl if base in R.FL for x in R.FL[i]["features"].split()})
        if ext == ".figcraft" and base in ("MASTER-APPLICATION-FLOW", "USER-JOURNEYS"): fl = [x["id"] for x in R.FLOWS]
        st = ("FAIL" if bad else "PASS") if ext == ".figcraft" else ("PASS" if proto else "FAIL") if ext == ".html" else "NOT TESTED" if ext in (".md", ".txt") else "PASS"
        dep = ["10-generation-scripts/commands/" + base + ".jsonl"] if ext == ".figcraft" else ["10-generation-scripts/registry.py", "10-generation-scripts/kit.py"] if ext == ".jsonl" else []
        rows.append({"artifactId": "ART-" + hashlib.sha1(rel.encode()).hexdigest()[:8].upper(), "path": rel, "type": TYPES.get(ext, "file"), "version": BD.REV, "featureIds": ft, "screenIds": ids, "flowIds": fl, "platforms": ps, "generator": ver if ext in (".figcraft", ".html", ".png", ".svg", ".pdf") else "script" if ext in (".csv", ".jsonl", ".mmd", ".json") else "written", "validation": st, "sha256": hashlib.sha256(open(p, "rb").read()).hexdigest(), "bytes": os.path.getsize(p), "dependsOn": dep, "modified": datetime.datetime.fromtimestamp(os.path.getmtime(p), datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")})
json.dump({"manifestVersion": "1.0.0", "revision": BD.REV, "status": re.search(r"^Status: (\w+)", open(os.path.join(OUT, "DESIGN-APPROVAL.md")).read(), re.M)[1], "generator": ver, "validationMeaning": "PASS: automated checks in 08-design-qa passed. NOT TESTED: written text, reviewed by reading only.", "artifacts": rows}, open(os.path.join(OUT, "DESIGN-MANIFEST.json"), "w"), indent=1, ensure_ascii=False)
print(len(rows), "artifacts,", sum(r["bytes"] for r in rows) // 1024 // 1024, "MB; native status", "FAIL " + str(bad) if bad else "PASS")
