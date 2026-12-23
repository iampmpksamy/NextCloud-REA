# Design QA, M01-R2

PASS, FAIL, BLOCKED or NOT TESTED. Raw results: `validation.json`, `prototype-test.json`.

## Commands and exit codes

Run on Linux on 23 December 2026, on the final files.

| Command | Exit | Result |
|---|---:|---|
| `python3 build_design.py` | 0 | 54 files built, 0 failed, no warning |
| `python3 build_data.py` | 0 | 85 features, 284 screens, 155 tasks, no gap |
| `python3 export_design.py` | 0 | 740 previews |
| `node test_prototypes.cjs` | 0 | 7 prototypes, 1,195 clicks, none wrong |
| `python3 validate_design.py` | 0 | 42 of 42 checks PASS |
| `python3 build_manifest.py` | 0 | Manifest written |
| `python3 verify_package.py` | 0 | Manifest hashes, Git scope and R1 confirmed |

The 34 earlier checks are unchanged. Eight are new: order of milestones, completeness of endpoints, truth of "prototype", adoption matrix, no other cloud server on screens, nothing changed outside `design/`, R1 unchanged, counts in the final status.

## Acceptance

| Area | Result | Evidence |
|---|---|---|
| Registry, features, flows, screens agree | PASS | 85, 30, 284; no orphan |
| Every brief task has a feature or is engineering | PASS | 155 |
| Endpoints | PASS | 155: 31 in the prototype, compared with its source; 124 designed. Each has permission, feature, flow, screen, acceptance |
| Native files | PASS | [M01-R2-FIGCRAFT-VALIDATION.md](M01-R2-FIGCRAFT-VALIDATION.md) |
| Prototype navigation | PASS | 2,299 links; without network; keyboard opens links |
| Platform coverage | PASS | [PLATFORM-MATRIX.csv](../07-implementation-plan/PLATFORM-MATRIX.csv); every tablet page without a drawing has a way in |
| Architecture | PASS | [M01-R2-ARCHITECTURE-AUDIT.md](M01-R2-ARCHITECTURE-AUDIT.md) and review |
| Colours and contrast | PASS | 99 pairs in three modes, lowest 4.6 for text, 3.38 for controls |
| Clickable size | PASS | 24 px web and desktop, 44 iOS, 48 Android |
| Light and dark | PASS | All screens exist in both; the reviewer viewed all in light, 69 in dark; we viewed new ones in both |
| Responsive web | PASS | Five screens at six sizes, viewed; other web screens only at 1440 |
| Previews | PASS | 284 light, 284 dark, none blank |
| Links in documents, required files | PASS | Validator |
| No private data | PASS | Search for addresses, keys, home paths |
| Application source unchanged | PASS | No difference outside `design/` |
| States of every module | NOT TESTED | Drawn for Files only, see DI-09 |
| Screen readers, 200% text, keyboard order | NOT TESTED | Needs built screens |
| Real devices, performance, disaster recovery | NOT TESTED | Nothing is built in this milestone |
| Usability with people | NOT TESTED | No participants |
| Similarity to a reference | BLOCKED | No reference media |
| GitHub issues and project | BLOCKED | No write access |

## Corrections named by the owner

Checked in the rebuilt pictures, not only in the scripts.

| Correction | Result |
|---|---|
| WEB-BIZ-003, chart inside its card | PASS, light and dark |
| Selected weekday readable | PASS, phones and tablets, light and dark |
| Contact list and contact page on phones | PASS, link clicked in both prototypes |
| Backup in the deployment diagram | PASS, worker from M03 |
| Labels in the context diagram | PASS, inside the boxes |
| Sync screens use the change feed | PASS, `GET /sync/changes` on both desktops |
