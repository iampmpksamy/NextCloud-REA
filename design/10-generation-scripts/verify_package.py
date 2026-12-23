#!/usr/bin/env python3
"""Last check, after build_manifest.py: the manifest matches the files, and Git shows changes in design/ only. Changes nothing."""
import hashlib, json, os, subprocess, sys
import build_design as BD, registry as R
OUT = BD.OUT; bad = 0
def git(*a): return subprocess.run(["git", "-C", OUT, *a], capture_output=True, text=True, check=True).stdout
def rec(name, ok, detail=""):
    global bad; bad += not ok; print("PASS" if ok else "FAIL", name, detail)
m = json.load(open(f"{OUT}/DESIGN-MANIFEST.json")); listed = {a["path"]: a for a in m["artifacts"]}
real = {os.path.relpath(os.path.join(d, f), OUT) for d, _, fs in os.walk(OUT) for f in fs if "__pycache__" not in d} - {"DESIGN-MANIFEST.json"}
rec("Manifest lists every file and no other", real == set(listed), f"{len(real)} files {sorted(real ^ set(listed))[:5] or ''}")
wrong = [p for p, a in listed.items() if p in real and hashlib.sha256(open(os.path.join(OUT, p), "rb").read()).hexdigest() != a["sha256"]]; rec("Manifest hashes match", not wrong, str(wrong[:5] or ""))
rec("Manifest names this revision and the state of the approval page", m["revision"] == BD.REV and f"\nStatus: {m['status']}\n" in open(f"{OUT}/DESIGN-APPROVAL.md").read(), f"{m['revision']} {m['status']}")
rec("Every screen has its picture in the manifest", all(f"09-exports/png/{t}/{s}.png" in listed for s in R.SC for t in ("light", "dark")), str(len(R.SC)))
st = [l for l in git("status", "--porcelain", "--untracked-files=all").splitlines() if "design/" not in l]; df = [l for l in git("diff", "--name-only", "milestone/02-identity-security", "HEAD").splitlines() if not l.startswith("design/")]
rec("Only design/ differs from the approved code branch", not st and not df, str((st + df)[:5] or ""))
rec("R1 is unchanged", git("rev-parse", "milestone/01-design-foundation").startswith("da8097b") and git("rev-parse", "da8097b:design").startswith("b0dffb1b94e5"), "da8097b, design tree b0dffb1b94e5")
big = [f for f in real if os.path.getsize(os.path.join(OUT, f)) > 25 * 2**20 or f.lower().endswith((".msi", ".exe", ".dmg", ".pkg", ".deb", ".appimage", ".flatpak", ".zip", ".env", ".pem", ".key"))]; rec("No binary, secret file or cache", not big and not any("__pycache__" in d for d, _, _ in os.walk(OUT)), str(big or ""))
sys.exit(bool(bad))
