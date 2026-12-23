# Product vision

6DAiNAS Cloud. "Your Data. Your AI. Your Cloud."

## Project identity

| Item | Value |
|---|---|
| Classification | EXISTING + REA: an existing codebase plus reference analysis |
| Milestone | M01-DESIGN, Design Baseline Recovery and Architecture Approval |
| Repository | `pmpksamy/NextCloud-REA`, public |
| Code examined | `milestone/01-foundation` 1163b70, `milestone/02-identity-security` f44a2ff, `milestone/03-own-server` f6412de |
| Design branch | `milestone/01-design-r2` |
| Design revision | M01-R2, follows the approved M01-R1 |

## The problem

People who want control of their files have to combine a server, several clients and an AI service that reads their documents elsewhere. 6DAiNAS Cloud is one product for this: a server on the person's own machine, and apps for every device. It needs no other cloud server.

## Who it is for

| Role | Needs most |
|---|---|
| Member | Find, share and recover files on every device |
| Workspace owner or manager | Share with a team, set rules, ask the business assistant |
| Administrator | Know the server is healthy, backed up and up to date |
| Guest | Open one shared item without an account |

## Principles

1. Files stay on the person's own server.
2. Never lose an edit. When two versions exist, keep both and ask.
3. The assistant shows its sources, and changes nothing without approval.
4. Say what works. A missing module is hidden, not faked.
5. Respect each system's limits, especially mobile background work.

## Not in scope for 1.0

A connection to Nextcloud, running Nextcloud apps, copying its branding or source, end-to-end encryption, a cluster of servers.

## How we will know it works

Each milestone has one observable completion test, listed in the [roadmap](../07-implementation-plan/MASTER-ROADMAP.md). No usage targets are set: there is no usage data to base them on.
