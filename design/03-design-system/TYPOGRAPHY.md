# Typography

Text is set in Inter. Code, paths and times use a monospace face.

| Style | Size / line | Weight | Use |
|---|---|---|---|
| display | 28 / 36 | 600 | One page title |
| heading | 20 / 28 | 600 | Dialog and panel titles |
| title | 16 / 24 | 600 | Section titles |
| body | 14 / 20 | 400 | Default |
| label | 14 / 20 | 600 | Buttons, field labels |
| caption | 12 / 16 | 400 | Secondary details |
| caption-strong | 12 / 16 | 600 | Badges, counts |
| mono | 12 / 16 | 400 | Paths, codes, times |

## Rules

- Sizes are written in rem so browser zoom and text size work. Layouts must hold at 200%.
- iOS maps styles to Dynamic Type; Android uses sp.
- 12 px is the smallest size and never carries the only copy of important information.
- Line length stays under about 75 characters in reading views.
- Sentence case everywhere. Numbers in tables are right-aligned.

## Open point

The shipped TypeScript tokens name Plus Jakarta Sans and JetBrains Mono, while the shipped CSS uses Inter. This design follows the CSS, because that is what people see. Liberation Mono stands in for the monospace face in the design files; the product keeps `ui-monospace`. See decision 3 in [DESIGN-APPROVAL.md](../DESIGN-APPROVAL.md).
