# Architecture decisions

ADR-001 to ADR-016 are accepted and live in `docs/adr/`; 011 to 016 came with M01-R1 and are repeated here. ADR-017 to 023 are **proposed** with M01-R2 and move to `docs/adr/` after approval.

| ADR | Decision | From | State |
|---|---|---|---|
| [011](ADR-011.md) | Bearer tokens for native apps | M02 | Accepted |
| [012](ADR-012.md) | CSRF token, headers and rate limits before file writes | M02 | Accepted, built |
| [013](ADR-013.md) | Themes as modes of one token set | M02 | Accepted, built |
| [014](ADR-014.md) | Desktop syncs directly with the upstream server | M04 | Accepted; ADR-017 would replace it |
| [015](ADR-015.md) | Approval tied to an exact change list | M08 | Accepted |
| [016](ADR-016.md) | Separate host agent for backup and updates | M10 | Accepted; ADR-020 would limit it to updates |
| [017](ADR-017.md) | Own server, no Nextcloud connection | M02 | **Proposed** |
| [018](ADR-018.md) | Content by checksum, the rest in PostgreSQL | M03 | **Proposed** |
| [019](ADR-019.md) | Apps approved with a code | M02 | **Proposed** |
| [020](ADR-020.md) | Open standards and one worker | M03 | **Proposed** |
| [021](ADR-021.md) | Every file belongs to a space | M02 | **Proposed** |
| [022](ADR-022.md) | File locks | M04 | **Proposed** |
| [023](ADR-023.md) | Push without depending on us | M05 | **Proposed**, owner decides |

ADR-003, 004, 005 and 010 would also be replaced by ADR-017. Their text stays unchanged.
