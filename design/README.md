# 6DAiNAS Cloud: design package, M01-DESIGN

Revision **M01-R2**. Status: **approved by the owner on 2026-12-23**. Nothing here changes the application.

6DAiNAS Cloud is designed as its own server, without any connection to Nextcloud. The approved revision M01-R1 is in Git at `da8097b`.

## Where to start

1. Open `06-prototypes/html/web.html` in a browser and click through it. It works offline.
2. Read [the final status](08-design-qa/M01-R2-FINAL-STATUS.md).
3. See the accepted decisions in [DESIGN-APPROVAL.md](DESIGN-APPROVAL.md).

## Contents

| Folder | What it holds |
|---|---|
| `6DAiNAS-CLOUD-MASTER-DESIGN.figcraft` | Main file: overview with key screens |
| `00-discovery` | Vision, requirements, code audit, reference analysis |
| `01-architecture` | System, database, API, security, proposed decisions |
| `02-flowcharts` | Overview boards; one file per diagram in `architecture/` and per journey in `flows/`; `mermaid/` has text versions |
| `03-design-system` | Tokens, type, components |
| `04-wireframes` | Every screen in plain grey with a specification beside it |
| `05-high-fidelity` | Every screen in light and dark, one file per platform |
| `06-prototypes` | Clickable versions, one per platform; `html/` opens in any browser |
| `07-implementation-plan` | Roadmap, registries, screen specifications, tests |
| `08-design-qa` | Checks, issues, report |
| `09-exports` | PNG, SVG and PDF previews |
| `10-generation-scripts` | Scripts that build and check everything |

`.figcraft` files open in FigCraft 0.21 or later. All names, files and messages in the screens are invented. Version numbers in the screens differ, because each shows the version of its milestone.

## Rebuild and check

```
cd design/10-generation-scripts
python3 build_design.py        # native files and HTML prototypes
python3 build_data.py          # tables and specifications
python3 export_design.py       # previews, needs Pillow
python3 build_manifest.py      # manifest with hashes
python3 validate_design.py     # all checks
node test_prototypes.cjs       # clicks through the prototypes
```

Change `registry.py` (what exists), `kit.py` (tokens, components) or `screens_*.py` (screens), `boards.py` (diagrams), then rebuild. Edits made by hand in a `.figcraft` file are lost at the next rebuild.
