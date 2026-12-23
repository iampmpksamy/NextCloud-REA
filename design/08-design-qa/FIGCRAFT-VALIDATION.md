# FigCraft validation

Tool: figcraft-cli 0.21.0. Revision M01-R2. All 54 files were created by its `run` command from the scripts in `10-generation-scripts/commands`. No file was renamed or converted from another format.

| Check | Result | Evidence |
|---|---|---|
| Files open in the engine | PASS | 54 of 54 |
| Native container | PASS | Each holds the engine's `document.json`, format `figcraft` |
| Editable, not pictures | PASS | No image fill in any file |
| Library, variables, text styles | PASS | 37 component sets, 29 colour and 11 number variables, Light, Dark and Wireframe modes |
| Real prototype links | PASS | Stored interactions, no missing target |
| Engine design audit | PASS with notes | 41 runs, no unexplained high finding |
| Previews rendered by the engine | PASS | PNG, SVG and PDF in `09-exports`, none blank |
| Opened in the FigCraft desktop app | NOT TESTED | Only the command-line engine was used |

## Notes on the engine audit

- Scroll areas are reported as clipped content. Each was checked for the scroll setting in the file.
- In dark mode the audit measures canvas captions against the light canvas. With the real dark canvas they pass.
- Low and medium notes remain: spacing off the 4 px grid, borders and values equal to a token but not bound. See DI-06.

Fonts are Inter and Liberation Mono. Icons are 114 from Lucide, ISC licence, text included.
