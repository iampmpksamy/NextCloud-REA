# ADR-013: Themes as modes of one token set

**Status:** Accepted with M01-R1, 2026-12-23. Applies from M02.

## Context
Light and dark values are kept in CSS and TypeScript separately, and fonts disagree.

## Decision
One token file generates both. Components use meaning-based names only.

## Rejected alternatives
Separate palettes per theme: drift. A utility CSS framework: large change to working code.

## Consequences
Four light colours change slightly. Contrast is checked by script.
