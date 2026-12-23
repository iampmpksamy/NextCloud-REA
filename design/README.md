# 6DAiNAS Cloud: design package, Milestone 01

Revision **M01-R1**. Status: **waiting for the owner's approval**. Nothing here changes the application.

## Where to start

1. Open `06-prototypes/html/web.html` in a browser and click through it. It works offline.
2. Read [the milestone report](08-design-qa/MILESTONE-01-REPORT.md).
3. Decide the points in [DESIGN-APPROVAL.md](DESIGN-APPROVAL.md).

## Contents

| Folder | What it holds |
|---|---|
| `MASTER-DESIGN.figcraft` | Overview with key screens |
| `00-discovery` | Vision, requirements, code audit, reference analysis |
| `01-architecture` | System, database, API, security, proposed decisions |
| `02-flowcharts` | Editable boards; `mermaid/` has text versions |
| `03-design-system` | Tokens, type, components |
| `04-wireframes` | Every screen in plain grey with a specification beside it |
| `05-high-fidelity` | Every screen in light and dark |
| `06-prototypes` | Clickable versions; `html/` opens in any browser |
| `07-implementation-plan` | Roadmap, registries, screen specifications, tests |
| `08-design-qa` | Checks, issues, report |
| `09-exports` | PNG, SVG and PDF previews |
| `10-generation-scripts` | Scripts that build and check everything |

`.figcraft` files open in FigCraft 0.21 or later. All names, files and messages in the screens are invented.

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

Change `registry.py` (what exists), `kit.py` (tokens, components) or `screens_*.py` (screens), then rebuild. Edits made by hand in a `.figcraft` file are lost at the next rebuild.
