"""Collects the licence texts of every Rust library in a program, as their licences ask for.
Usage: python3 -I notices.py <Cargo.toml> <name of the program> [target]      Writes to the standard output."""
import io
import json
import pathlib
import subprocess
import sys

manifest, program = sys.argv[1:3]
target = sys.argv[3] if len(sys.argv) > 3 else "x86_64-unknown-linux-gnu"
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", newline="\n")
meta = json.loads(subprocess.run(
    ["cargo", "metadata", "--locked", "--format-version", "1", "--filter-platform", target, "--manifest-path", manifest],
    check=True, stdout=subprocess.PIPE, encoding="utf-8").stdout)
packages = {p["id"]: p for p in meta["packages"]}
nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
start = next(p["id"] for p in meta["packages"] if p["name"] == program and p["source"] is None)

# Only what gets into the program. What is needed to build it, and for tests, is left out
seen, todo = set(), [start]
while todo:
    one = todo.pop()
    if one in seen:
        continue
    seen.add(one)
    todo += [d["pkg"] for d in nodes[one]["deps"] if any(k["kind"] is None for k in d["dep_kinds"])]

NAMES = ("license", "licence", "copying", "copyright", "notice", "unlicense")
texts, bare, listed = {}, [], []
# Texts that are missing in the packages. Where they are from: README.md there
extra = pathlib.Path(__file__).parent / "licences"
for p in sorted((packages[i] for i in seen), key=lambda p: (p["name"], p["version"])):
    if p["source"] is None:
        continue  # Our own
    title = f'{p["name"]} {p["version"]}'
    if not p["license"] and not p["license_file"]:
        sys.exit(f"{title} names no licence")
    listed.append(f'{title}  {p["license"] or "see its text"}')
    folder = pathlib.Path(p["manifest_path"]).parent
    # Also deeper: some bring parts of others
    files = sorted(f for f in folder.rglob("*") if f.is_file() and f.suffix not in (".rs", ".c", ".h", ".py", ".go")
                   and (f.name.lower().startswith(NAMES) or f.parent.name.lower() in ("licenses", "license")))
    if not files and (extra / f'{p["name"]}.txt').is_file():
        files = [extra / f'{p["name"]}.txt']
    if not files:
        bare.append(f'{title}: {p["license"]}, by {", ".join(p["authors"]) or "its authors"}. {p["repository"] or ""}')
    for f in files:
        text = f.read_text(encoding="utf-8", errors="replace").strip()
        texts.setdefault(text, []).append(title)

line = "=" * 80
print(f"{program} contains these {len(listed)} libraries, unchanged. Their sources are at https://crates.io/crates/<name>/<version>.")
print("The standard library of Rust is in it as well: see RUST.html.\n")
print("\n".join(listed))
print(f"\n{line}\nThese give no text of their licence in their package. The texts are those of the same licences below.\n")
print("\n".join(bare) or "None.")
for text, who in texts.items():
    print(f"\n{line}\n{', '.join(who)}\n{line}\n\n{text}")
