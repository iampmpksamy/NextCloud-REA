# Product vision

6DAiNAS Cloud. "Your Data. Your AI. Your Cloud."

## Project identity

| Item | Value |
|---|---|
| Classification | E. HYBRID: reference analysis (REA) plus an existing codebase |
| Repository | `pmpksamy/NextCloud-REA`, public |
| Code examined | commit `1163b70` on `milestone/01-foundation` |
| Design branch | `milestone/01-design-foundation` |
| Design revision | M01-R1 |

Hybrid was chosen because working code exists and must be kept, while most of the product is still defined by reference products and an approved brief.

## The problem

People who run their own storage get control of their files, but use several separate clients, and any AI help usually means sending documents elsewhere. 6DAiNAS Cloud is one workspace over a server the person already runs. Files stay on that server.

## Who it is for

| Role | Needs most |
|---|---|
| Member | Find, share and recover files on every device |
| Manager | Share with a team and see what changed |
| Administrator | Know the server is healthy, backed up and up to date |
| Guest | Open one shared item without an account |

## Principles

1. Files stay on the person's server (ADR-004).
2. Never lose an edit. When two versions exist, keep both and ask.
3. The assistant shows its sources, and changes nothing without approval.
4. Say what works. A module the server does not offer is hidden, not faked.
5. Respect each system's limits, especially mobile background work.

## Not in scope for 1.0

An own storage server (M11 is a decision gate), running Nextcloud PHP apps, and copying Nextcloud's branding or source.

## How we will know it works

Each milestone has one observable completion test, listed in the [roadmap](../07-implementation-plan/MASTER-ROADMAP.md). No usage targets are set: there is no usage data to base them on.
