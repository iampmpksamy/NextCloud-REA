# ADR-015: Approval tied to an exact change list

**Status:** Accepted with M01-R1, 2026-12-23. Applies from M08.

## Context
A general permission would let a misled model act.

## Decision
The server stores the proposed changes; approval refers to that record, once, for 15 minutes.

## Rejected alternatives
Approve a tool for the session: too broad. Undo only: sending cannot be undone.

## Consequences
One more step for people. Every action is auditable.
