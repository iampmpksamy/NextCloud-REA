# ADR-016: Separate host agent for backup and updates

**Status:** Accepted with M01-R1, 2026-12-23. Applies from M10.

## Context
Updating containers needs strong rights on the host.

## Decision
A small service with a fixed list of operations, reachable only from the API.

## Rejected alternatives
Giving the API the Docker socket: a flaw in the API would own the host. Manual commands only: fails the installation goal.

## Consequences
One more part to secure and update.
