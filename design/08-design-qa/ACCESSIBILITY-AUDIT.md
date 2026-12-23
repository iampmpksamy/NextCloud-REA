# Accessibility audit

Revision M01-R2. Target: WCAG 2.2 AA. A design can only be checked in part; the built product needs its own test.

| Check | Result | Evidence |
|---|---|---|
| Text contrast 4.5:1 | PASS | 99 token pairs in three themes, lowest 4.6 |
| Control borders and focus ring 3:1 | PASS | Lowest 3.38 |
| Clickable size | PASS | Smallest: 24 px web and desktop, 44 iOS, 48 Android, measured in the prototypes |
| Colour never the only signal | PASS | By viewing: states carry an icon or word |
| Every drag has another way | PASS | Specified: Move dialog, "Move to", time field |
| Labels on fields and icon buttons | PASS | Specified in COMPONENT-SPECIFICATIONS.md |
| Text at 200% | NOT TESTED | Needs built screens |
| Screen readers, keyboard order | NOT TESTED | Needs built screens |

Text fields on phones are 40 high; label and field form one target of 64.

## Shipped colours against this design

| Colour, light theme | Shipped | Worst ratio found | Needed | Proposed |
|---|---|---:|---:|---|
| Muted text | `#64748b` | 4.27 | 4.5 | `#5a6a80` |
| Accent text on tint | `#0077cc` | 4.03 | 4.5 | `#006ebb` |
| Success on tint | `#0d8a52` | 3.81 | 4.5 | `#0b7a48` |
| Warning on tint | `#b45309` | 4.4 | 4.5 | `#a14a08` |
| Control border | `#b4c4d8` | 1.78 | 3 | `#74859b`, new token |

Ratios are measured on this design's light backgrounds.
