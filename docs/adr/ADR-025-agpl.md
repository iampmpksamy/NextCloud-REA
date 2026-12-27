# ADR-025: 6DAiNAS Cloud is under the AGPL-3.0

**Status:** Accepted by the owner, 27 December 2026. Takes the place of the open question in ADR-009. Its clean-room rules stay.

## Context
The source can be read by everybody, but without a licence nobody was allowed to use it. The first release needs one.

## Decision
GNU Affero General Public License, version 3 only, for the whole repository.

- Every page of the web app links to the source. Whoever runs a changed version for others changes that link to their own source.
- Contributions come under the same licence.
- The rule of ADR-009 stays: nothing is copied from Nextcloud or other AGPL and GPL projects. The licence would allow some of it now, but not under every condition, and the product stays our own work.

## Rejected alternatives
- Apache-2.0: others could make a closed product or service of it and give nothing back.
- No licence: nobody could use the release.

## Consequences
A version that was given out under this licence stays under it. The owner can offer their own work under other terms as well, but for the work of others only with their agreement. ADR-024 belongs to milestone 04.
