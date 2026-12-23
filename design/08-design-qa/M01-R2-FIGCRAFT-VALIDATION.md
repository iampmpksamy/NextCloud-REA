# FigCraft validation, M01-R2

Tool: figcraft-cli 0.21.0, the engine that also wrote the files from the scripts in `10-generation-scripts/commands`. No file was renamed or converted from another format.

| Check | Result | Evidence |
|---|---|---|
| Files open in the engine | PASS | 54 of 54 with `info` and `run` |
| Archives intact | PASS | Every part of all 54 archives read, checksums match |
| Engine's own container | PASS | `document.json` with format `figcraft` |
| Editable, not pictures | PASS | 186,803 layers, no image fill |
| Text layers | PASS | 28,512 |
| Components and variants | PASS | 37 component sets; 41,334 instances in all files |
| Variables and tokens | PASS | 28 interface colours and one board colour, 11 sizes; modes Light, Dark, Wireframe; 65,915 layers bound to them |
| Diagrams and flow connectors | PASS | 25 single files and 5 overviews; every exported board opened, the architecture boards viewed |
| Prototype links | PASS | 2,299 stored, no missing target |
| Screen IDs | PASS | 284 of 284 as frames in wireframes, designs and prototypes |
| Light and dark | PASS | Both for every screen |
| Engine design audit | PASS with notes | 41 runs, no unexplained high finding |
| Previews from the same revision | PASS | PNG for all screens and boards, SVG and PDF for key pages, HTML for seven platforms, made after the last build |
| Opened in the FigCraft desktop app | NOT TESTED | Only the command-line engine was used |

## Main file

`design/6DAiNAS-CLOUD-MASTER-DESIGN.figcraft` has 10 pages: read me, components, index, and key screens of each of the seven platforms in light and dark. It is an overview. All screens are in the files of `05-high-fidelity`.

## Notes

- Scroll areas are reported as clipped content. Each was checked for the scroll setting.
- In dark mode the audit measures canvas captions against the light canvas. With the real dark canvas they pass.
- Not claimed, because this version was not shown to do it: live data, typing in prototypes, automatic dark mode in the HTML export.

Fonts are Inter and Liberation Mono. Icons are from Lucide, ISC licence, text included.
